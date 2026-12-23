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
  const standard = { policy: 'standard', source: 'default' } as const;
  if (!settings.contexts[context]) return standard;
  const account = settings.accounts[target.account];
  const tool = account?.tools[target.tool];
  if (tool && tool !== 'inherit') return { policy: tool, source: 'tool' } as const;
  const source = account && account.policy !== 'inherit' ? 'account' : 'global';
  const policy = account && account.policy !== 'inherit' ? account.policy : settings.policy;
  if (policy === 'auto' && tool !== 'inherit') return standard;
  return { policy, source } as const;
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
      decision: {
        account: string;
        tool: string;
        context: PermissionContext;
        policy: string;
        source: string;
      },
    ) {
      await client.query('INSERT INTO evil_permission_history(owner_id,decision) VALUES ($1,$2)', [
        ownerId,
        decision,
      ]);
      await client.query(
        `DELETE FROM evil_permission_history WHERE owner_id=$1 AND id <= (SELECT id FROM evil_permission_history WHERE owner_id=$1 ORDER BY id DESC OFFSET 100 LIMIT 1)`,
        [ownerId],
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
  catalog?: ReturnType<typeof createPermissionCatalog>,
) {
  const store = createPermissionStore(pool, ownerId);
  await store.initialize();
  const path = '/api/evil/permissions';
  app.get(path, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      ...(await store.read()),
      history: await store.history(),
      catalog: (await catalog?.list()) ?? [],
    };
  });
  app.put(path, { bodyLimit: 256 * 1024 }, async (request, reply) => {
    const parsed = update.safeParse(request.body);
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid permission settings or revision.' });
    return store.save(parsed.data.revision, parsed.data.settings);
  });
}
