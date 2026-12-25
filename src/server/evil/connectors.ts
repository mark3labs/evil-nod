import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { CredentialKeyStore } from '../../ports/key-store.ts';
import {
  ConnectorSetupError,
  type ConnectorSetupProvider,
} from '../../ports/evil/connector-setup.ts';
import {
  connectorPolicy,
  type ConnectorActivity,
  type ConnectorSummary,
} from '../../shared/evil/connectors.ts';
import { activeTarget, primaryNod } from './gateway-target.ts';
import { transaction } from '../transaction.ts';
import { openVaultValue, sealVaultValue } from '../vault-crypto.ts';

const id = z.string().min(1).max(512);
const credentials = z
  .record(z.string().min(1).max(128), z.string().min(1).max(8192))
  .refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 32);
const save = z.strictObject({
  installation: id,
  revision: z.uuid().nullable(),
  credentials: credentials.optional(),
  policy: connectorPolicy,
});
const target = z.strictObject({ installation: id, revision: z.uuid() });
const lookup = z.strictObject({ installation: id });
type Row = {
  provider: string;
  installation: string;
  identity: string | null;
  revision: string;
  policy: unknown;
  ciphertext: string;
  verified_owner: string | null;
};
const unavailableReason = 'Shared connector runtime is not ready.';
const failure = (message: string, statusCode: number) =>
  Object.assign(new Error(message), { statusCode });
type RuntimeOptions = {
  runtimeReady?: boolean;
  replyCounts?(): Promise<
    | Array<
        Pick<
          ConnectorSummary,
          | 'provider'
          | 'installation'
          | 'identity'
          | 'pendingReplies'
          | 'uncertainReplies'
          | 'blockedReplies'
        >
      >
    | undefined
  >;
  status?(provider: string, installation: string, revision: string): ConnectorActivity | undefined;
};
export function createConnectorSettings(
  pool: Pool,
  owner: string,
  keyStore: CredentialKeyStore,
  providers: readonly ConnectorSetupProvider[],
  options: RuntimeOptions = {},
) {
  const adapter = (provider: string) => {
    const matches = providers.filter((p) => p.id === provider);
    if (matches.length !== 1) throw failure('Connector provider is unavailable.', 503);
    return matches[0];
  };
  const listenerKey = (provider: string, installation: string) =>
    adapter(provider).listenerKey?.(installation) ?? installation;
  const call = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ConnectorSetupError) throw error;
      throw failure('Connector provider request failed: unclassified provider error.', 502);
    }
  };
  const binding = (provider: string, installation: string) => [
    'evil-gateway-installation-v1',
    owner,
    provider,
    installation,
  ];
  const read = async (provider: string, installation: string) => {
    const result = await pool.query<Row>(
      'SELECT provider,installation,identity,revision,policy,ciphertext,verified_owner FROM evil_gateway_installations WHERE owner_id=$1 AND provider=$2 AND installation=$3',
      [owner, provider, installation],
    );
    if (!result.rows[0]) throw failure('Connector installation was not found.', 404);
    return result.rows[0];
  };
  const secret = async (row: Row) =>
    credentials.parse(
      JSON.parse(
        openVaultValue(
          await keyStore.getKey(),
          binding(row.provider, row.installation),
          row.ciphertext,
        ),
      ),
    );
  const summary = (row: Row): ConnectorSummary => ({
    provider: row.provider,
    installation: row.installation,
    identity: row.identity,
    revision: row.revision,
    policy: connectorPolicy.parse(row.policy),
    verifiedOwner: row.verified_owner,
    available: options.runtimeReady === true,
    ...(options.status && {
      activity: options.status(row.provider, row.installation, row.revision),
    }),
    unavailableReason: options.runtimeReady ? null : unavailableReason,
  });
  return {
    async resolve(client: PoolClient, provider: string, installation: string, identity: string) {
      const row = (
        await client.query<Row>(
          'SELECT provider,installation,identity,revision,policy,verified_owner FROM evil_gateway_installations WHERE owner_id=$1 AND provider=$2 AND installation=$3 AND identity=$4 FOR SHARE',
          [owner, provider, installation, identity],
        )
      ).rows[0];
      if (!row?.verified_owner || !options.runtimeReady) return;
      const policy = connectorPolicy.parse(row.policy);
      return {
        provider,
        installation,
        identity,
        nod: policy.botId,
        generation: row.revision,
        revision: row.revision,
        enabled: policy.enabled,
        replyPolicy: policy.replyPolicy ?? 'rules',
        users: [row.verified_owner, ...policy.users],
        conversations: policy.conversations,
        directMessages: policy.directMessages,
        privateOwner:
          policy.enabled && policy.directMessages && policy.privateOwnerDm
            ? row.verified_owner
            : undefined,
        channelSettings: policy.channelSettings,
        publicPersona: policy.publicPersona || undefined,
        strictMentions: policy.mentions,
        allJoined: policy.channels === 'joined',
        everyone: policy.everyone,
        everyMessage: policy.everyMessage,
      };
    },
    async inspect(provider: string, input: Record<string, string>) {
      const setup = adapter(provider);
      return call(() => setup.test(input));
    },
    async initialize() {
      await pool.query(`CREATE TABLE IF NOT EXISTS evil_gateway_installations (
        owner_id text NOT NULL, provider text NOT NULL, installation text NOT NULL, identity text,
        revision uuid NOT NULL, policy jsonb NOT NULL, ciphertext text NOT NULL, verified_owner text,
        PRIMARY KEY(owner_id,provider,installation), UNIQUE(provider,installation)
      ); ALTER TABLE evil_gateway_installations ADD COLUMN IF NOT EXISTS listener_key text;
      CREATE UNIQUE INDEX IF NOT EXISTS evil_gateway_listener ON evil_gateway_installations(provider,listener_key);
      CREATE TABLE IF NOT EXISTS evil_gateway_links (
        owner_id text NOT NULL, provider text NOT NULL, installation text NOT NULL, revision uuid NOT NULL,
        digest text NOT NULL, expires_at timestamptz NOT NULL, PRIMARY KEY(owner_id,provider,installation),
        FOREIGN KEY(owner_id,provider,installation) REFERENCES evil_gateway_installations(owner_id,provider,installation) ON DELETE CASCADE
      )`);
    },
    async list(diagnostics = false) {
      const result = await pool.query<Row>(
        'SELECT provider,installation,identity,revision,policy,ciphertext,verified_owner FROM evil_gateway_installations WHERE owner_id=$1 ORDER BY provider,installation',
        [owner],
      );
      const counts = diagnostics && (await options.replyCounts?.());
      return result.rows.map((row) => {
        const item = summary(row);
        if (!counts) return item;
        const count = counts.find(
          (c) =>
            c.provider === item.provider &&
            c.installation === item.installation &&
            c.identity === item.identity,
        );
        return {
          ...item,
          pendingReplies: count?.pendingReplies ?? 0,
          uncertainReplies: count?.uncertainReplies ?? 0,
          blockedReplies: count?.blockedReplies ?? 0,
        };
      });
    },
    async save(provider: string, input: z.input<typeof save>) {
      const value = save.parse(input);
      if (!value.policy.publicPersona) delete value.policy.publicPersona;
      const { channels, conversations, everyMessage, mentions, everyone } = value.policy;
      if (
        ((channels === 'joined' || channels === 'none') && conversations.length) ||
        (channels === 'none' && (everyone || everyMessage)) ||
        (everyMessage && mentions)
      )
        throw failure('Conflicting channel access or reply settings.', 400);
      if (
        new Set(value.policy.users).size !== value.policy.users.length ||
        new Set(value.policy.conversations).size !== value.policy.conversations.length
      )
        throw failure('Connector allowlists must not contain duplicates.', 400);
      const old = value.revision === null ? null : await read(provider, value.installation);
      if (old && old.revision !== value.revision)
        throw failure('Connector changed. Reload before saving.', 409);
      if (
        old &&
        !value.credentials &&
        (!value.policy.enabled || value.policy.replyPolicy === 'disabled')
      ) {
        const disabled = await pool.query<Row>(
          `UPDATE evil_gateway_installations SET policy=$5,revision=$6 WHERE owner_id=$1 AND provider=$2 AND installation=$3 AND revision=$4 AND (($5::jsonb->>'enabled'='false' AND ('{"privateOwnerDm":false}'::jsonb || policy)=($5::jsonb || '{"enabled":true}'::jsonb))
            OR ($5::jsonb->>'replyPolicy'='disabled' AND ('{"privateOwnerDm":false}'::jsonb || policy)-'replyPolicy'=$5::jsonb-'replyPolicy')) RETURNING provider,installation,identity,revision,policy,verified_owner`,
          [
            owner,
            provider,
            value.installation,
            value.revision,
            JSON.stringify(value.policy),
            randomUUID(),
          ],
        );
        if (disabled.rows[0]) return summary(disabled.rows[0]);
      }
      if (value.policy.enabled && !options.runtimeReady) throw failure(unavailableReason, 503);
      const existing = old ? await secret(old) : null;
      const supplied = value.credentials ?? existing;
      if (!supplied) throw failure('Connector credentials are required.', 400);
      const setup = adapter(provider);
      const verified = await call(() => setup.test(supplied));
      if (
        verified.installation !== value.installation ||
        (verified.identity !== undefined && !id.safeParse(verified.identity).success)
      )
        throw failure('Connector credentials do not match the installation.', 400);
      if (
        value.policy.enabled &&
        (!setup.capabilities.messages ||
          (value.policy.directMessages && !setup.capabilities.directMessages) ||
          (value.policy.mentions && !setup.capabilities.mentions))
      )
        throw failure('Connector provider does not support the requested capabilities.', 400);
      const overrides = value.policy.channelSettings?.map((setting) => setting.channel) ?? [];
      if (
        overrides.length &&
        (provider !== 'slack' ||
          new Set(overrides).size !== overrides.length ||
          (channels !== 'joined' && overrides.some((channel) => !conversations.includes(channel))))
      )
        throw failure('Channel settings require distinct allowed Slack channels.', 400);
      if (conversations.length || overrides.length) {
        const joined = new Set((await call(() => setup.conversations(supplied))).map((v) => v.id));
        if ([...conversations, ...overrides].some((v) => !joined.has(v)))
          throw failure('Connector conversation is unavailable or not joined.', 400);
      }
      for (const user of value.policy.users) {
        if ((await call(() => setup.user(supplied, user))).id !== user)
          throw failure('Connector user could not be verified.', 400);
      }
      const sameCredentials =
        existing !== null &&
        Object.keys(existing).length === Object.keys(supplied).length &&
        Object.keys(existing).every((k) => existing[k] === supplied[k]);
      if (
        !old?.verified_owner ||
        !sameCredentials ||
        old.identity !== (verified.identity ?? null) ||
        connectorPolicy.parse(old.policy).botId !== value.policy.botId ||
        !value.policy.directMessages
      )
        value.policy.privateOwnerDm = false;
      const ciphertext = sealVaultValue(
        await keyStore.getKey(),
        binding(provider, value.installation),
        JSON.stringify(supplied),
      );
      const revision = randomUUID();
      const args = [
        owner,
        provider,
        value.installation,
        revision,
        JSON.stringify(value.policy),
        ciphertext,
        verified.identity ?? null,
      ];
      await transaction(async (client) => {
        if (!(await activeTarget(client, owner, value.policy.botId)))
          throw failure('Connector requires an active bot belonging to this owner.', 400);
        const current = await client.query<Row>(
          'SELECT provider,installation,identity,revision,policy,ciphertext,verified_owner FROM evil_gateway_installations WHERE owner_id=$1 AND provider=$2 AND installation=$3 FOR UPDATE',
          [owner, provider, value.installation],
        );
        const row = current.rows[0];
        if ((row?.revision ?? null) !== value.revision)
          throw failure('Connector changed. Reload before saving.', 409);
        const linked =
          row && sameCredentials && row.identity === (verified.identity ?? null)
            ? row.verified_owner
            : null;
        if (value.policy.enabled && !linked)
          throw failure('Verify the connector owner before activation.', 409);
        if (row) {
          await client.query(
            'UPDATE evil_gateway_installations SET revision=$4,policy=$5,ciphertext=$6,identity=$7,verified_owner=$8 WHERE owner_id=$1 AND provider=$2 AND installation=$3',
            [...args, linked],
          );
        } else {
          const result = await client.query(
            'INSERT INTO evil_gateway_installations(owner_id,provider,installation,revision,policy,ciphertext,identity,verified_owner,listener_key) VALUES($1,$2,$3,$4,$5,$6,$7,NULL,$8) ON CONFLICT DO NOTHING',
            [...args, listenerKey(provider, value.installation)],
          );
          if (!result.rowCount)
            throw failure('Connector installation or app listener is already in use.', 409);
        }
        await client.query(
          'DELETE FROM evil_gateway_links WHERE owner_id=$1 AND provider=$2 AND installation=$3',
          [owner, provider, value.installation],
        );
      }, pool);
      return summary(await read(provider, value.installation));
    },
    async disconnect(provider: string, input: z.infer<typeof target>) {
      const value = target.parse(input);
      const result = await pool.query(
        'DELETE FROM evil_gateway_installations WHERE owner_id=$1 AND provider=$2 AND installation=$3 AND revision=$4',
        [owner, provider, value.installation, value.revision],
      );
      if (!result.rowCount)
        throw failure('Connector changed or was removed. Reload before disconnecting.', 409);
    },
    async test(provider: string, installation: string) {
      const row = await read(provider, installation);
      const providerAdapter = adapter(provider);
      const result = await call(async () => providerAdapter.test(await secret(row)));
      if (result.installation !== installation || (result.identity ?? null) !== row.identity)
        throw failure('Connector credentials do not match the installation.', 409);
      return { ok: true };
    },
    async conversations(provider: string, installation: string) {
      const row = await read(provider, installation);
      const providerAdapter = adapter(provider);
      return call(async () => providerAdapter.conversations(await secret(row)));
    },
    async user(provider: string, installation: string, userId: string) {
      const row = await read(provider, installation);
      const providerAdapter = adapter(provider);
      return call(async () => providerAdapter.user(await secret(row), id.parse(userId)));
    },
    async beginLink(provider: string, installation: string, revision: string) {
      const code = randomBytes(24).toString('base64url');
      const digest = createHash('sha256').update(code).digest('hex');
      const result = await pool.query(
        `INSERT INTO evil_gateway_links(owner_id,provider,installation,revision,digest,expires_at)
        SELECT owner_id,provider,installation,revision,$5,clock_timestamp()+interval '10 minutes' FROM evil_gateway_installations WHERE owner_id=$1 AND provider=$2 AND installation=$3 AND revision=$4
        ON CONFLICT(owner_id,provider,installation) DO UPDATE SET revision=EXCLUDED.revision,digest=EXCLUDED.digest,expires_at=EXCLUDED.expires_at`,
        [owner, provider, installation, revision, digest],
      );
      if (!result.rowCount) throw failure('Connector changed. Reload before linking.', 409);
      return { code, expiresInSeconds: 600 };
    },
    async handleLink(
      provider: string,
      installation: string,
      sender: string,
      text: string,
      revision?: string,
    ) {
      if (!id.safeParse(sender).success || !/^[A-Za-z0-9_-]{32}$/.test(text)) return false;
      const digest = createHash('sha256').update(text).digest('hex');
      return transaction(async (client) => {
        const consumed = await client.query<{ revision: string }>(
          `DELETE FROM evil_gateway_links WHERE owner_id=$1 AND provider=$2 AND installation=$3 AND digest=$4 AND ($5::uuid IS NULL OR revision=$5) AND expires_at > clock_timestamp() RETURNING revision`,
          [owner, provider, installation, digest, revision],
        );
        if (!consumed.rowCount) return false;
        const result = await client.query(
          `UPDATE evil_gateway_installations SET verified_owner=$5,revision=$6,policy=policy || '{"privateOwnerDm":false}'::jsonb WHERE owner_id=$1 AND provider=$2 AND installation=$3 AND revision=$4`,
          [owner, provider, installation, consumed.rows[0].revision, sender, randomUUID()],
        );
        return result.rowCount === 1;
      }, pool);
    },
    async withRuntimeConfig<T>(
      provider: string,
      installation: string,
      revision: string,
      callback: (config: {
        credentials: Readonly<Record<string, string>>;
        policy: z.infer<typeof connectorPolicy>;
        verifiedOwner: string | null;
        identity: string | null;
        revision: string;
      }) => Promise<T>,
    ) {
      if (!options.runtimeReady) throw failure(unavailableReason, 503);
      const row = await read(provider, installation);
      const policy = connectorPolicy.parse(row.policy);
      const key = listenerKey(provider, installation);
      const claimed = await pool.query(
        `UPDATE evil_gateway_installations SET listener_key=$4 WHERE owner_id=$1 AND provider=$2 AND installation=$3 AND revision=$5 AND (listener_key IS NULL OR listener_key=$4)`,
        [owner, provider, installation, key, revision],
      );
      if (!claimed.rowCount) throw failure('Connector listener binding changed.', 409);
      if (row.revision !== revision || (policy.enabled && !row.verified_owner))
        throw failure('Connector is no longer active.', 409);
      if (!(await activeTarget(pool, owner, policy.botId)))
        throw failure('Connector bot is no longer active.', 409);
      return callback({
        credentials: await secret(row),
        policy,
        verifiedOwner: row.verified_owner,
        identity: row.identity,
        revision: row.revision,
      });
    },
  };
}

export async function registerConnectors(
  app: FastifyInstance,
  pool: Pool,
  owner: string,
  keyStore: CredentialKeyStore,
  providers: readonly ConnectorSetupProvider[],
  options: RuntimeOptions = {},
) {
  const store = createConnectorSettings(pool, owner, keyStore, providers, options);
  await store.initialize();
  await app.register(async (routes) => {
    routes.setErrorHandler((error, _request, reply) => {
      if (error instanceof ConnectorSetupError)
        return reply.code(502).send({ error: error.message });
      throw error;
    });
    const path = '/api/evil/connectors';
    routes.get(path, async (_request, reply) => {
      reply.header('Cache-Control', 'no-store');
      return {
        bots: [
          { id: primaryNod, name: 'Nod (Primary)' },
          ...(
            await pool.query(
              'SELECT id,name FROM bots WHERE owner_id=$1 AND archived_at IS NULL ORDER BY name',
              [owner],
            )
          ).rows,
        ],
        installations: await store.list(true),
        available: options.runtimeReady === true,
        unavailableReason: options.runtimeReady ? null : unavailableReason,
      };
    });
    routes.post(path + '/slack/inspect', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = z.strictObject({ credentials }).safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Invalid connector credentials.' });
      return store.inspect('slack', parsed.data.credentials);
    });
    routes.put(path + '/slack', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = save.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Invalid connector settings.' });
      return store.save('slack', parsed.data);
    });
    routes.delete(path + '/slack', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = target.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Invalid connector revision.' });
      await store.disconnect('slack', parsed.data);
      return { ok: true };
    });
    routes.post(path + '/slack/link', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = target.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Invalid connector revision.' });
      return store.beginLink('slack', parsed.data.installation, parsed.data.revision);
    });
    routes.post(path + '/slack/test', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = lookup.safeParse(request.body);
      if (!parsed.success)
        return reply.code(400).send({ error: 'Invalid connector installation.' });
      return store.test('slack', parsed.data.installation);
    });
    routes.post(path + '/slack/conversations', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = lookup.safeParse(request.body);
      if (!parsed.success)
        return reply.code(400).send({ error: 'Invalid connector installation.' });
      return { conversations: await store.conversations('slack', parsed.data.installation) };
    });
    routes.post(path + '/slack/user', async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const parsed = lookup.extend({ userId: id }).safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: 'Invalid connector user.' });
      return {
        user: await store.user('slack', parsed.data.installation, parsed.data.userId),
        ownerVerified: false,
      };
    });
  });
  return store;
}
