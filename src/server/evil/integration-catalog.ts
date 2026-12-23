import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { TurnRef } from '../thread.ts';
import { transaction } from '../transaction.ts';
import { permissionTarget } from './permissions.ts';
import { IntegrationError } from '../integration-connection.ts';
import { isLocalFilesAction } from '../local-files.ts';
import type { createDiscoveredConnections } from '../discovered-connections.ts';

type Discovered = Awaited<ReturnType<typeof createDiscoveredConnections>>;

export function createIntegrationCatalog<
  Row extends {
    id: string;
    permission_tools: unknown;
    slug: string;
    account_email: string | null;
    account_name: string | null;
  },
>(source: {
  pool: Pool;
  configuredOwner: string;
  rows(): Promise<Row[]>;
  name(slug: string): string;
  permissionBinding(row: Row): string | undefined;
  knownServices(rows: Row[]): Set<string>;
  matchingService(action: string, services: Iterable<string>): string | undefined;
  hasFullToolSchema(schema: Record<string, unknown>): boolean;
  search(row: Row, signal: AbortSignal, action?: string): Promise<unknown>;
  discovered?: Pick<Discovered, 'permissionAccounts' | 'refreshPermissionTools'>;
  signal: AbortSignal;
  maxCachedSchemas: number;
  schemaTtlMs: number;
}) {
  const {
    pool,
    configuredOwner,
    permissionBinding,
    knownServices,
    matchingService,
    hasFullToolSchema,
    maxCachedSchemas,
    schemaTtlMs,
  } = source;
  const storedPermissionTools = z.object({
    scope: z.string(),
    tools: z
      .array(
        z.object({
          action: z
            .string()
            .max(200)
            .regex(/^[A-Z][A-Z0-9_]*_[A-Z0-9_]+$/),
          fingerprint: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .nullable(),
          cachedAt: z.number().int().nonnegative(),
        }),
      )
      .max(maxCachedSchemas),
  });
  function permissionCache(row: Row, services: Set<string>) {
    const scope = createHash('sha256')
      .update(JSON.stringify([configuredOwner, row.id, row.slug, permissionBinding(row)]))
      .digest('hex');
    const stored = storedPermissionTools.safeParse(row.permission_tools);
    const tools = stored.success && stored.data.scope === scope ? stored.data.tools : [];
    return {
      scope,
      tools: new Map(
        tools
          .filter(
            ({ action }) =>
              !isLocalFilesAction(action) && matchingService(action, services) === row.slug,
          )
          .map((tool) => [tool.action, tool]),
      ),
    };
  }
  async function rememberPermissionTools(
    row: Row,
    services: Set<string>,
    tools: unknown,
    replace = false,
    turn?: TurnRef,
    signal?: AbortSignal,
  ) {
    const binding = permissionBinding(row);
    if (!binding) return;
    if (!tools || typeof tools !== 'object' || Array.isArray(tools))
      throw new IntegrationError('Invalid app tool catalog.', 502);
    const cachedAt = Date.now();
    const save = async (client: PoolClient) => {
      const current = (
        await client.query<Row>(
          'SELECT * FROM app_connections WHERE owner_id=$1 AND id=$2 FOR UPDATE',
          [configuredOwner, row.id],
        )
      ).rows[0];
      if (!current || current.slug !== row.slug || permissionBinding(current) !== binding)
        throw new IntegrationError('This connected account changed.', 409);
      const entry = permissionCache(current, services);
      if (replace) for (const tool of entry.tools.values()) tool.fingerprint = null;
      for (const [action, value] of Object.entries(tools)) {
        if (
          !/^[A-Z][A-Z0-9_]*_[A-Z0-9_]+$/.test(action) ||
          action.length > 200 ||
          isLocalFilesAction(action) ||
          matchingService(action, services) !== row.slug
        )
          continue;
        const schema = value as Record<string, unknown>;
        if (
          !schema ||
          !hasFullToolSchema(schema) ||
          (schema.toolkit !== undefined && schema.toolkit !== row.slug) ||
          (schema.toolSlug !== undefined && schema.toolSlug !== action)
        ) {
          const known = entry.tools.get(action);
          if (known) known.fingerprint = null;
          continue;
        }
        const fingerprint = permissionTarget(
          row.id,
          binding,
          JSON.stringify([action, null]),
          JSON.stringify(schema),
        ).tool;
        entry.tools.delete(action);
        entry.tools.set(action, { action, fingerprint, cachedAt });
      }
      const cache = {
        scope: entry.scope,
        tools: [...entry.tools.values()].slice(-maxCachedSchemas),
      };
      signal?.throwIfAborted();
      await client.query(
        'UPDATE app_connections SET permission_tools=$3 WHERE owner_id=$1 AND id=$2',
        [configuredOwner, row.id, cache],
      );
      return cache;
    };
    const lock = turn ? (await import('../thread.ts')).withTurnLock : undefined;
    row.permission_tools = await transaction(
      (client) => (turn && lock ? lock(turn.turnId, save, client) : save(client)),
      pool,
      signal,
    );
  }
  async function loadPermissionTools(
    row: Row,
    services: Set<string>,
    signal: AbortSignal,
    action?: string,
    turn?: TurnRef,
  ) {
    const tools = await source.search(row, signal, action);
    await rememberPermissionTools(row, services, tools, !action, turn, signal);
  }
  async function refreshPermissionTools(
    account: Awaited<ReturnType<typeof permissionAccounts>>[number],
    deadline: AbortSignal,
  ) {
    const signal = AbortSignal.any([source.signal, deadline]);
    signal.throwIfAborted();
    if ('paths' in account)
      return source.discovered?.refreshPermissionTools(
        account.connectionId,
        account.binding,
        signal,
      );
    const rows = await source.rows();
    const row = rows.find((item) => item.id === account.connectionId);
    if (!row || permissionBinding(row) !== account.binding)
      throw new IntegrationError('This connected account changed.', 409);
    await loadPermissionTools(row, knownServices(rows), signal);
  }
  async function permissionAccounts(
    connectionId?: string,
    action?: string,
    pathId?: string,
    turn?: TurnRef | false,
  ) {
    const rows = await source.rows();
    const services = knownServices(rows);
    function fresh(tool: { fingerprint: string | null; cachedAt: number }) {
      const age = Date.now() - tool.cachedAt;
      return tool.fingerprint && age >= 0 && age < schemaTtlMs;
    }
    if (connectionId && action) {
      const row = rows.find((row) => row.id === connectionId && permissionBinding(row));
      const known = row && permissionCache(row, services).tools.get(action);
      if (row && known && !fresh(known) && turn !== false) {
        await loadPermissionTools(
          row,
          services,
          AbortSignal.any([source.signal, AbortSignal.timeout(15_000)]),
          action,
          turn,
        );
        const updated = permissionCache(row, services).tools.get(action);
        if (!updated || !fresh(updated))
          throw new IntegrationError(
            'Cannot verify the connected tool definition. Refresh app permissions.',
            409,
          );
      }
    }
    const managed = rows.flatMap((row) => {
      const binding = permissionBinding(row);
      if (!binding || (connectionId && row.id !== connectionId)) return [];
      const tools = Array.from(permissionCache(row, services).tools.values()).flatMap((tool) =>
        tool.fingerprint && fresh(tool)
          ? [{ action: tool.action, fingerprint: tool.fingerprint }]
          : [],
      );
      return [
        {
          connectionId: row.id,
          binding,
          label: [source.name(row.slug), row.account_email || row.account_name]
            .filter(Boolean)
            .join(' · '),
          tools,
        },
      ];
    });
    const discovered =
      (await source.discovered?.permissionAccounts(
        connectionId,
        action === 'CONNECTED_MCP_CALL' ? pathId : undefined,
      )) ?? [];
    return [...managed, ...discovered];
  }

  return { rememberPermissionTools, refreshPermissionTools, permissionAccounts };
}
