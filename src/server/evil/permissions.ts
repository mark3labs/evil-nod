import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import type { createPermissionCatalog } from './catalog.ts';
import type { Pool, PoolClient } from 'pg';
import {
  defaultPermissions,
  permissionSettings,
  type PermissionContext,
  type PermissionSettings,
} from '../../shared/evil/permissions.ts';

export function permissionTarget(
  connectionId: string,
  binding: string,
  operation: string,
  definition: string,
) {
  if (![connectionId, binding, operation, definition].every((value) => value.trim()))
    throw new Error('Permission target requires a bound account and a defined operation.');
  const fingerprint = (...parts: string[]) =>
    createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  return { account: fingerprint(connectionId, binding), tool: fingerprint(operation, definition) };
}

export function resolvePermission(
  settings: PermissionSettings,
  context: PermissionContext,
  target: ReturnType<typeof permissionTarget>,
) {
  return settings.contexts[context] ? toolPermission(settings, target) : standard;
}

const standard = { policy: 'standard', source: 'default' } as const;

function toolPermission(settings: PermissionSettings, target: ReturnType<typeof permissionTarget>) {
  const account = settings.accounts[target.account];
  const tool = account?.tools[target.tool];
  if (tool && tool !== 'inherit') return { policy: tool, source: 'tool' } as const;
  const source = account && account.policy !== 'inherit' ? 'account' : 'global';
  const policy = account && account.policy !== 'inherit' ? account.policy : settings.policy;
  if (policy === 'auto' && tool !== 'inherit') return standard;
  return { policy, source } as const;
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const permissionScope = z.strictObject({
  account: hash,
  tool: hash,
  context: permissionSettings.shape.contexts.keyof(),
  source: z.enum(['default', 'global', 'account', 'tool']),
});

type Catalog = ReturnType<typeof createPermissionCatalog>;

async function validateGrants(
  catalog: Catalog,
  previous: PermissionSettings,
  next: PermissionSettings,
) {
  const expanded = (Object.keys(next.contexts) as PermissionContext[]).some(
    (key) => next.contexts[key] && !previous.contexts[key],
  );
  const added: ReturnType<typeof permissionTarget>[] = [];
  let global = false;
  for (const [account, entry] of Object.entries(next.accounts)) {
    let scoped = false;
    for (const tool of Object.keys(entry.tools)) {
      const target = { account, tool };
      const grant = toolPermission(next, target);
      if (grant.policy !== 'auto') continue;
      if (grant.source === 'account') scoped = true;
      if (grant.source === 'global') global = true;
      const old = toolPermission(previous, target);
      if (expanded || old.policy !== 'auto' || old.source !== grant.source) added.push(target);
    }
    if (entry.policy === 'auto' && previous.accounts[account]?.policy !== 'auto' && !scoped)
      return 'Select at least one inherited tool for app auto-approval.';
  }
  if (next.policy === 'auto' && previous.policy !== 'auto' && !global)
    return 'Select at least one inherited tool for global auto-approval.';
  if (!added.length) return;
  if (!Object.values(next.contexts).some(Boolean)) return 'Select a context for auto-approval.';
  const available = new Set(
    (await catalog.list()).flatMap(({ account, tools }) => tools.map(({ tool }) => account + tool)),
  );
  if (added.some(({ account, tool }) => !available.has(account + tool)))
    throw Object.assign(
      new Error('The selected account or tool changed. Refresh permissions before saving.'),
      { statusCode: 409 },
    );
}

export function createPermissionStore(pool: Pool, ownerId: string) {
  return {
    async initialize() {
      await pool.query(`CREATE TABLE IF NOT EXISTS evil_permissions (
        owner_id text PRIMARY KEY, revision uuid NOT NULL, settings jsonb NOT NULL
      );CREATE TABLE IF NOT EXISTS evil_permission_history (
        owner_id text NOT NULL, id bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(),
        decision jsonb NOT NULL, PRIMARY KEY(owner_id,id)
      )`);
    },
    async validate(client: PoolClient, revision: string | null) {
      const result = await client.query(
        'SELECT revision FROM evil_permissions WHERE owner_id=$1 FOR SHARE',
        [ownerId],
      );
      if ((result.rows[0]?.revision ?? null) !== revision)
        throw Object.assign(new Error('App permissions changed. Request the action again.'), {
          notRun: true,
        });
    },
    async record(
      client: PoolClient,
      decision: z.infer<typeof permissionScope> & { policy: string },
    ) {
      await client.query(
        `WITH inserted AS (INSERT INTO evil_permission_history(owner_id,decision) VALUES ($1,$2))
         DELETE FROM evil_permission_history WHERE owner_id=$1 AND id <= (SELECT id FROM evil_permission_history WHERE owner_id=$1 ORDER BY id DESC OFFSET 99 LIMIT 1)`,
        [ownerId, decision],
      );
    },
    async history() {
      const result = await pool.query(
        'SELECT at,decision FROM evil_permission_history WHERE owner_id=$1 ORDER BY id DESC LIMIT 100',
        [ownerId],
      );
      return result.rows.map(({ at, decision }) => ({ at, ...decision }));
    },
    async read() {
      const {
        rows: [row],
      } = await pool.query<{ revision: string; settings: unknown }>(
        'SELECT revision, settings FROM evil_permissions WHERE owner_id=$1',
        [ownerId],
      );
      return row
        ? { revision: row.revision, settings: permissionSettings.parse(row.settings) }
        : { revision: null, settings: defaultPermissions() };
    },
    async save(revision: string | null, input: PermissionSettings) {
      const settings = permissionSettings.parse(input);
      const next = randomUUID();
      const values = [ownerId, next, JSON.stringify(settings)];
      const result =
        revision === null
          ? await pool.query(
              'INSERT INTO evil_permissions(owner_id,revision,settings) VALUES($1,$2,$3) ON CONFLICT (owner_id) DO NOTHING',
              values,
            )
          : await pool.query(
              'UPDATE evil_permissions SET revision=$2, settings=$3 WHERE owner_id=$1 AND revision=$4',
              [...values, revision],
            );
      if (!result.rowCount)
        throw Object.assign(
          new Error('Permissions changed in another session. Reload before saving.'),
          { statusCode: 409 },
        );
      return { revision: next, settings };
    },
  };
}

const update = z.strictObject({ revision: z.uuid().nullable(), settings: permissionSettings });

export async function registerPermissions(
  app: FastifyInstance,
  pool: Pool,
  ownerId: string,
  catalog?: Catalog,
) {
  const store = createPermissionStore(pool, ownerId);
  await store.initialize();
  const path = '/api/evil/permissions';
  const snapshot = async () => ({ ...(await store.read()), history: await store.history() });
  app.get(path, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { ...(await snapshot()), catalog: (await catalog?.list()) ?? [] };
  });
  app.post(`${path}/refresh`, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const parsed = z.strictObject({ account: hash }).optional().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid permission account.' });
    const refreshed = catalog
      ? await catalog.refresh(parsed.data?.account)
      : { catalog: [], errors: [] };
    return { ...refreshed, ...(await snapshot()) };
  });
  app.put(path, { bodyLimit: 256 * 1024 }, async (request, reply) => {
    const parsed = update.safeParse(request.body);
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid permission settings or revision.' });
    const { revision, settings } = parsed.data;
    if (catalog) {
      const current = await store.read();
      if (revision !== current.revision)
        return reply
          .code(409)
          .send({ error: 'Permissions changed in another session. Reload before saving.' });
      const error = await validateGrants(catalog, current.settings, settings);
      if (error) return reply.code(400).send({ error });
    }
    return store.save(revision, settings);
  });
}
