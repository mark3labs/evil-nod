import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import {
  ConnectorSetupError,
  type ConnectorSetupProvider,
} from '../src/ports/evil/connector-setup.ts';
import { registerLocalAccess } from '../src/server/access.ts';
import { registerConnectors } from '../src/server/evil/connectors.ts';
import { openVaultValue } from '../src/server/vault-crypto.ts';

const databaseUrl = process.env.TEST_DATABASE_URL;
const options = { skip: !databaseUrl, timeout: 30_000 };
const url = '/api/evil/connectors';
const headers = { host: 'localhost:4310', cookie: 'nod-access-4310=synthetic-owner-key' };
const installation = 'synthetic-workspace';
const identity = 'synthetic-bot';

async function fixture(t: TestContext, runtimeReady: boolean) {
  const schema = `test_evil_connectors_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Pool({ connectionString: databaseUrl });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
  const apps = [Fastify(), Fastify()];
  t.after(async () => {
    await Promise.all(apps.map((app) => app.close()));
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  const botId = randomUUID();
  const foreign = randomUUID();
  const archived = randomUUID();
  await pool.query(
    'CREATE TABLE bots (id uuid PRIMARY KEY, owner_id text NOT NULL, name text NOT NULL, archived_at timestamptz)',
  );
  await pool.query(
    `INSERT INTO bots VALUES ($1,'owner-0','Active',NULL), ($2,'owner-1','Other',NULL), ($3,'owner-0','Archived',now())`,
    [botId, foreign, archived],
  );
  const key = randomBytes(32);
  const keyStore = { id: 'synthetic', configured: true, getKey: async () => key };
  const credentials = { token: randomUUID() };
  const replacement = { token: randomUUID() };
  const provider: ConnectorSetupProvider = {
    id: 'slack',
    capabilities: { messages: true, directMessages: true, mentions: true },
    async test({ token }) {
      if (token !== credentials.token && token !== replacement.token)
        throw new ConnectorSetupError('auth.test', 'invalid_auth', 401);
      return { installation, identity };
    },
    async conversations() {
      throw new Error('Unexpected provider access');
    },
    async user() {
      throw new Error('Unexpected identity lookup');
    },
  };
  const stores = [];
  for (const [index, app] of apps.entries()) {
    app.setErrorHandler((_error, _request, reply) => reply.code(500).send({ error: 'internal' }));
    registerLocalAccess(app, 4310, { key: 'synthetic-owner-key' });
    stores.push(
      await registerConnectors(app, pool, 'owner-' + index, keyStore, [provider], { runtimeReady }),
    );
  }
  const [owner, other] = stores;
  const policy = {
    botId,
    enabled: false,
    conversations: [],
    users: [],
    directMessages: true,
    mentions: true,
  };
  const input = { installation, revision: null, credentials, policy };
  return { app: apps[0], owner, other, pool, key, foreign, archived, input, replacement };
}

test(
  'connector setup requires local access and refuses activation without a runtime',
  options,
  async (t) => {
    const { app, owner, input } = await fixture(t, false);
    const unauthorized = await app.inject({ method: 'GET', url, headers: { host: headers.host } });
    assert.equal(unauthorized.statusCode, 401);
    const response = await app.inject({ method: 'GET', url, headers });
    assert.equal(response.statusCode, 200, response.body);
    assert.match(response.headers['cache-control'] ?? '', /no-store/);
    assert.equal(response.json().available, false);
    assert.deepEqual(response.json().installations, []);
    const marker = randomUUID();
    const invalid = await app.inject({
      method: 'POST',
      url: url + '/slack/inspect',
      headers,
      payload: { credentials: { token: marker } },
    });
    assert.equal(invalid.statusCode, 502);
    assert.match(invalid.json().error, /invalid_auth/);
    assert.match(invalid.json().error, /401/);
    assert.ok(!invalid.body.includes(marker));
    await assert.rejects(
      owner.save('slack', { ...input, policy: { ...input.policy, enabled: true } }),
      { statusCode: 503 },
    );
  },
);

test(
  'connector credentials persist encrypted and installations require an active owner bot',
  options,
  async (t) => {
    const { app, owner, other, pool, key, foreign, archived, input } = await fixture(t, true);
    for (const botId of [foreign, archived]) {
      await assert.rejects(owner.save('slack', { ...input, policy: { ...input.policy, botId } }), {
        statusCode: 400,
      });
    }
    const saved = await owner.save('slack', input);
    assert.equal(saved.identity, identity);
    const {
      rows: [row],
    } = await pool.query('SELECT * FROM evil_gateway_installations');
    assert.ok(!JSON.stringify(row).includes(input.credentials.token));
    assert.deepEqual(
      JSON.parse(
        openVaultValue(
          key,
          ['evil-gateway-installation-v1', 'owner-0', 'slack', installation],
          row.ciphertext,
        ),
      ),
      input.credentials,
    );
    const response = await app.inject({ method: 'GET', url, headers });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().installations, [saved]);
    for (const secret of [input.credentials.token, row.ciphertext])
      assert.ok(!response.body.includes(secret));
    assert.deepEqual(await other.list(), []);
    await assert.rejects(other.test('slack', installation), { statusCode: 404 });
    await assert.rejects(other.disconnect('slack', { installation, revision: saved.revision }), {
      statusCode: 409,
    });
    await assert.rejects(
      other.save('slack', { ...input, policy: { ...input.policy, botId: foreign } }),
      { statusCode: 409 },
    );
    assert.deepEqual(await owner.list(), [saved]);
  },
);

test(
  'link challenges are owner scoped and single use; activation rechecks revision, credentials and bot',
  options,
  async (t) => {
    const { owner, other, pool, input, replacement } = await fixture(t, true);
    const { revision } = await owner.save('slack', input);
    const policy = { ...input.policy, enabled: true };
    const enable = { installation, revision, policy };
    await assert.rejects(owner.save('slack', enable), { statusCode: 409 });
    const { code } = await owner.beginLink('slack', installation, revision);
    assert.equal(await other.handleLink('slack', installation, 'stranger', code), false);
    assert.equal(await owner.handleLink('slack', installation, 'sender', code), true);
    assert.equal(await owner.handleLink('slack', installation, 'stranger', code), false);
    const [linked] = await owner.list();
    assert.equal(linked.verifiedOwner, 'sender');
    assert.notEqual(linked.revision, revision);
    await assert.rejects(owner.save('slack', enable), { statusCode: 409 });
    await assert.rejects(owner.disconnect('slack', { installation, revision }), {
      statusCode: 409,
    });
    const active = await owner.save('slack', { ...enable, revision: linked.revision });
    assert.notEqual(active.revision, linked.revision);
    const runtime = (revision: string) =>
      owner.withRuntimeConfig(
        'slack',
        installation,
        revision,
        async (config) => config.credentials,
      );
    await assert.rejects(runtime(linked.revision), { statusCode: 409 });
    assert.deepEqual(await runtime(active.revision), input.credentials);
    await pool.query('UPDATE bots SET archived_at=now() WHERE id=$1', [policy.botId]);
    await assert.rejects(runtime(active.revision), { statusCode: 409 });
    await pool.query('UPDATE bots SET archived_at=NULL WHERE id=$1', [policy.botId]);
    const rotate = { ...input, revision: active.revision, credentials: replacement };
    await assert.rejects(owner.save('slack', { ...rotate, policy }), { statusCode: 409 });
    const pending = await owner.beginLink('slack', installation, active.revision);
    const reset = await owner.save('slack', rotate);
    assert.equal(reset.verifiedOwner, null);
    assert.equal(await owner.handleLink('slack', installation, 'sender', pending.code), false);
    await assert.rejects(owner.save('slack', { ...enable, revision: reset.revision }), {
      statusCode: 409,
    });
    const fresh = await owner.beginLink('slack', installation, reset.revision);
    assert.equal(await owner.handleLink('slack', installation, 'sender', fresh.code), true);
    const [relinked] = await owner.list();
    const restored = await owner.save('slack', { ...enable, revision: relinked.revision });
    assert.deepEqual(await runtime(restored.revision), replacement);
  },
);

test(
  'linked messaging routes only authorized DMs and fences pending replies on disconnect',
  options,
  async (t) => {
    const { owner, pool, input } = await fixture(t, true);
    const saved = await owner.save('slack', input);
    const { code } = await owner.beginLink('slack', installation, saved.revision);
    await owner.handleLink('slack', installation, 'alice', code);
    const [linked] = await owner.list();
    const active = await owner.save('slack', {
      installation,
      revision: linked.revision,
      policy: { ...input.policy, enabled: true },
    });
    const { createGatewayManager } = await import('../src/server/evil/gateway-manager.ts');
    const { transaction } = await import('../src/server/transaction.ts');
    type Accept = (e: import('../src/shared/evil/gateway.ts').GatewayIngress) => Promise<void>;
    let started!: (accept: Accept) => void;
    const ready = new Promise<Accept>((resolve) => {
      started = resolve;
    });
    const pending: Array<{ id: string; sessionId: string; nod: string }> = [];
    const delivered: string[] = [];
    const received: string[] = [];
    const manager = await createGatewayManager({
      pool,
      owner: 'owner-0',
      settings: owner,
      admit: (fn) => fn(),
      factories: new Map([
        [
          'slack',
          ({ onIngress }) => ({
            id: 'slack',
            capabilities: {
              messages: true,
              directMessages: true,
              threads: true,
              shared: true,
              mentions: true,
              discovery: true,
            },
            async start() {
              started(onIngress);
            },
            async stop() {},
            async authenticate() {
              return null;
            },
            async deliver(d) {
              delivered.push(`${d.conversation}:${d.participant}:${d.text}`);
            },
          }),
        ],
      ]),
      runtime: {
        async respond({ text }) {
          received.push(text);
          return 'answer';
        },
      },
      async enqueue(_client, work) {
        pending.push(work);
      },
      async authorize() {
        return async () => {};
      },
    });
    t.after(() => manager.close());
    const accept = await ready;
    const dm = {
      installation,
      identity,
      kind: 'direct' as const,
      conversation: 'inbox',
      sender: 'alice',
      messageId: '1',
      thread: null,
      targets: [],
      text: 'question',
    };
    await accept({ ...dm, sender: 'other', text: 'private-marker' });
    await Promise.all([accept(dm), accept(dm)]);
    assert.equal(pending.length, 1);
    const run = (work: (typeof pending)[number]) =>
      manager.run(
        {
          id: randomUUID(),
          threadId: randomUUID(),
          sessionId: work.sessionId,
          botId: work.nod,
          prompt: '',
          sourceId: 'evil.gateway:' + work.id,
        },
        new AbortController().signal,
        (fn) => transaction(fn, pool),
      );
    assert.equal(await run(pending[0]), true);
    await accept({ ...dm, messageId: '2' });
    await owner.disconnect('slack', { installation, revision: active.revision });
    assert.equal(await run(pending[1]), false);
    assert.deepEqual(received, ['question']);
    assert.deepEqual(delivered, ['inbox:alice:answer']);
  },
);
