import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { ModelRequestError } from '../src/ports/agent.ts';
import { gatewayBotId, primaryNod } from '../src/server/evil/gateway-target.ts';
import { createGatewayRuntime } from '../src/server/evil/gateway-runtime.ts';
import {
  ConnectorSetupError,
  type ConnectorSetupProvider,
} from '../src/ports/evil/connector-setup.ts';
import { registerLocalAccess } from '../src/server/access.ts';
import { createConnectorSettings, registerConnectors } from '../src/server/evil/connectors.ts';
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
    listenerKey: () => 'shared-app',
    async test({ token, workspace }) {
      if (token !== credentials.token && token !== replacement.token)
        throw new ConnectorSetupError('auth.test', 'invalid_auth', 401);
      return { installation: workspace ?? installation, identity };
    },
    async conversations() {
      return [{ id: 'new-channel', name: 'Synthetic' }];
    },
    async user(_credentials, user) {
      if (user === 'bob') return { id: user, name: 'Synthetic member' };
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
  return {
    app: apps[0],
    owner,
    other,
    pool,
    key,
    keyStore,
    foreign,
    archived,
    input,
    replacement,
    provider,
  };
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
  'a second workspace cannot claim the same listener and an outage cannot block disabling',
  options,
  async (t) => {
    const { owner, input, provider, pool, keyStore } = await fixture(t, true);
    const saved = await owner.save('slack', input);
    await assert.rejects(
      owner.save('slack', {
        ...input,
        installation: 'other',
        credentials: { ...input.credentials, workspace: 'other' },
      }),
      { statusCode: 409 },
    );
    const { code } = await owner.beginLink('slack', installation, saved.revision);
    await owner.handleLink('slack', installation, 'sender', code);
    const [linked] = await owner.list();
    const active = await owner.save('slack', {
      installation,
      revision: linked.revision,
      policy: { ...input.policy, enabled: true },
    });
    provider.test = async () => {
      throw new ConnectorSetupError('auth.test', 'unavailable', 503);
    };
    const offline = createConnectorSettings(pool, 'owner-0', keyStore, [provider], {
      runtimeReady: false,
    });
    await assert.rejects(
      offline.save('slack', {
        installation,
        revision: active.revision,
        policy: { ...active.policy, replyPolicy: 'disabled', everyone: true },
      }),
      { statusCode: 503 },
    );
    const off = await offline.save('slack', {
      installation,
      revision: active.revision,
      policy: { ...active.policy, replyPolicy: 'disabled' },
    });
    const disable = {
      installation,
      revision: off.revision,
      policy: { ...off.policy, enabled: false },
    };
    await assert.rejects(
      owner.save('slack', { ...disable, policy: { ...input.policy, users: ['other'] } }),
      ConnectorSetupError,
    );
    const paused = await owner.save('slack', disable);
    assert.equal(paused.policy.enabled, false);
    assert.equal(paused.verifiedOwner, 'sender');
    await assert.rejects(owner.save('slack', disable), { statusCode: 409 });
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
  'primary Nod waits for reconnect and fences cancelled or disconnected DMs without sub-bots',
  options,
  async (t) => {
    const { app, owner, pool, input } = await fixture(t, true);
    await pool.query("DELETE FROM bots WHERE owner_id='owner-0'");
    const response = await app.inject({ method: 'GET', url, headers });
    const targets = response.json().bots;
    assert.deepEqual(
      targets.map((target: { id: string }) => target.id),
      [primaryNod],
    );
    input.policy.botId = targets[0].id;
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
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
    let fail!: (error: Error) => void;
    let started!: (accept: Accept) => void;
    const ready = new Promise<Accept>((resolve) => {
      started = resolve;
    });
    const pending: Array<{ id: string; sessionId: string; nod: string }> = [];
    const delivered: string[] = [];
    const received: string[] = [];
    let allow = true;
    const manager = await createGatewayManager({
      pool,
      owner: 'owner-0',
      settings: owner,
      admit: (fn) => fn(),
      factories: new Map([
        [
          'slack',
          ({ onIngress, onError }) => ({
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
              fail = onError;
              started(onIngress);
            },
            async stop() {},
            async authenticate() {
              return null;
            },
            async prepareDelivery(d) {
              return async () => {
                assert.equal(onError, fail);
                if (d.text === 'uncertain') {
                  onError(new Error('offline'));
                  throw new Error('delivery uncertain');
                }
                delivered.push(`${d.conversation}:${d.participant}:${d.text}`);
              };
            },
          }),
        ],
      ]),
      runtime: {
        async respond(request) {
          const { text } = request;
          if (text === 'limited') {
            const cause = new ModelRequestError('private-marker');
            cause.failure = { kind: 'rate_limited', status: 429 };
            return createGatewayRuntime({
              runTurn: async () => ({ status: 'failed', cause }),
            }).respond(request);
          }
          received.push(text);
          if (text === 'bad response') throw new Error('private-marker');
          return text === 'third' ? 'uncertain' : 'answer';
        },
      },
      async enqueue(_client, work) {
        pending.push(work);
      },
      async authorize() {
        if (!allow) return false;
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
    const status = () => manager.status('slack', installation, active.revision);
    assert.ok(status()?.failedAt);
    assert.ok(!JSON.stringify(status()).includes('private-marker'));
    assert.equal(manager.status('slack', installation, randomUUID()), undefined);
    await Promise.all([accept(dm), accept(dm)]);
    assert.equal(pending.length, 1);
    const run = async (work: (typeof pending)[number]) => {
      const controller = new AbortController();
      let loaded!: () => void;
      const checked = new Promise<void>((resolve) => {
        loaded = resolve;
      });
      const result = manager.run(
        {
          id: randomUUID(),
          threadId: randomUUID(),
          sessionId: work.sessionId,
          botId: gatewayBotId(work.nod),
          prompt: '',
          sourceId: 'evil.gateway:' + work.id,
        },
        controller.signal,
        async (fn) => {
          const value = await transaction(fn, pool);
          loaded();
          return value;
        },
      );
      await checked;
      return { result, controller };
    };
    fail(new Error('offline'));
    const queued = await run(pending[0]);
    const reconnected = new Promise<Accept>((resolve) => {
      started = resolve;
    });
    t.mock.timers.tick(3000);
    const next = await reconnected;
    assert.equal(await queued.result, true);
    assert.ok(status()?.repliedAt);
    await next(dm);
    assert.equal(pending.length, 1);
    await next({ ...dm, messageId: '2' });
    await next({ ...dm, messageId: '3' });
    await next({ ...dm, messageId: '4', text: 'third' });
    allow = false;
    await next({ ...dm, messageId: '5', text: 'blocked' });
    const blocked = await run(pending[4]);
    await assert.rejects(blocked.result, /Trust/);
    assert.match(status()?.failure ?? '', /Trust/);
    allow = true;
    await next({ ...dm, messageId: '6', text: 'bad response' });
    const failed = await run(pending[5]);
    await assert.rejects(failed.result, /model/);
    assert.doesNotMatch(JSON.stringify(status()), /private-marker/);
    await next({ ...dm, messageId: '7', text: 'limited' });
    const limited = await run(pending[6]);
    await assert.rejects(limited.result, /rate_limited.*429/);
    assert.match(status()?.failure ?? '', /rate_limited.*429/);
    assert.doesNotMatch(JSON.stringify(status()), /private-marker/);
    const uncertain = await run(pending[3]);
    await assert.rejects(uncertain.result, /Delivery/);
    assert.equal(status()?.connected, false);
    const cancelled = await run(pending[1]);
    cancelled.controller.abort();
    await assert.rejects(cancelled.result, { name: 'AbortError' });
    const revoked = await run(pending[2]);
    await owner.disconnect('slack', { installation, revision: active.revision });
    t.mock.timers.tick(3000);
    assert.equal(await revoked.result, false);
    assert.deepEqual(received, ['question', 'blocked', 'bad response', 'third']);
    assert.deepEqual(delivered, ['inbox:alice:answer']);
  },
);

test(
  'joined channels admit new members without granting DMs or bypassing reply modes',
  options,
  async (t) => {
    const { owner, pool, input } = await fixture(t, true);
    const saved = await owner.save('slack', input);
    const { code } = await owner.beginLink('slack', installation, saved.revision);
    await owner.handleLink('slack', installation, 'alice', code);
    const [linked] = await owner.list();
    const { createGatewayStore } = await import('../src/server/evil/gateway-store.ts');
    const { transaction } = await import('../src/server/transaction.ts');
    const store = createGatewayStore(pool, 'owner-0', owner.resolve);
    await store.initialize();
    const event = {
      installation,
      identity,
      kind: 'shared' as const,
      conversation: 'new-channel',
      thread: 'one',
      messageId: 'one',
      sender: 'bob',
      targets: [identity],
      text: 'question',
    };
    const queued: Array<{ id: string; sessionId: string; nod: string }> = [];
    const intake = (patch: Partial<import('../src/shared/evil/gateway.ts').GatewayIngress>) =>
      store.intake('slack', { ...event, ...patch }, async (_, work) => {
        queued.push(work);
      });
    const team = {
      ...input.policy,
      enabled: true,
      channels: 'joined' as const,
      everyone: true,
      mentions: false,
    };
    const active = await owner.save('slack', {
      installation,
      revision: linked.revision,
      policy: team,
    });
    assert.equal(
      await intake({ kind: 'direct', conversation: 'dm', targets: [], thread: null }),
      'denied',
    );
    assert.equal(await intake({ targets: [] }), 'denied');
    assert.equal(await intake({}), 'accepted');
    assert.equal(await intake({ messageId: 'two', targets: [] }), 'denied');
    await transaction(async (client) => {
      const work = queued[0];
      const message = await store.load(client, work.id, work.sessionId, work.nod, 'pending');
      assert.equal(message?.replyPolicy, 'rules');
      await store.prepare(client, work.id, 'response');
      await store.markAttempt(client, work.id);
      await store.finish(client, work.id, 'response');
    }, pool);
    assert.equal(await intake({ messageId: 'two', targets: [] }), 'accepted');
    assert.equal(await intake({ messageId: 'other', thread: 'other', targets: [] }), 'denied');
    const all = await owner.save('slack', {
      installation,
      revision: active.revision,
      policy: { ...team, everyMessage: true },
    });
    const previous = queued[1];
    assert.equal(
      await transaction(
        (client) => store.load(client, previous.id, previous.sessionId, previous.nod, 'pending'),
        pool,
      ),
      null,
    );
    assert.equal(await intake({ messageId: 'other', thread: 'other', targets: [] }), 'accepted');
    assert.equal(await intake({ messageId: 'different', targets: ['another-bot'] }), 'denied');
    const restricted = await owner.save('slack', {
      installation,
      revision: all.revision,
      policy: { ...team, mentions: true, everyone: false },
    });
    assert.equal(await intake({ messageId: 'restricted' }), 'denied');
    assert.equal(await intake({ messageId: 'restricted', sender: 'alice' }), 'accepted');
    assert.equal(
      await intake({ messageId: 'unmentioned', sender: 'alice', targets: [] }),
      'denied',
    );
    const privatePolicy = {
      ...team,
      users: ['bob'],
      privateOwnerDm: true,
      publicPersona: 'Synthetic guide',
      channelSettings: [{ channel: 'new-channel', persona: 'Research guide', webSearch: true }],
    };
    const optedIn = await owner.save('slack', {
      installation,
      revision: restricted.revision,
      policy: privatePolicy,
    });
    const { createGateway: gatewayForDm } = await import('../src/server/evil/gateway.ts');
    const sentDm: string[] = [];
    let verified = false;
    let revoked = false;
    const gateway = gatewayForDm({
      store,
      revision: optedIn.revision,
      provider: {
        id: 'slack',
        capabilities: {
          messages: true,
          directMessages: true,
          shared: true,
          threads: true,
          mentions: true,
          discovery: false,
        },
        authenticate: async () => null,
        async verifyRecipient(event) {
          assert.equal(event.sender, 'alice');
          if (event.messageId === 'limited-dm')
            throw new ConnectorSetupError('users.info', 'ratelimited', 429);
          if (!verified) throw new Error('recipient mismatch');
        },
        async prepareDelivery(delivery) {
          return async () => {
            sentDm.push(delivery.text);
          };
        },
      },
      async privateDm(request, check) {
        await check();
        assert.ok(verified);
        if (revoked) {
          const link = await owner.beginLink('slack', installation, optedIn.revision);
          await owner.handleLink('slack', installation, 'new-owner', link.code);
        }
        return 'synthetic-private';
      },
      runtime: {
        async respond(request) {
          if (request.text === 'channel') {
            assert.equal(request.publicPersona, 'Research guide');
            await request.checkWebSearch!();
          } else {
            assert.equal(request.checkWebSearch, undefined);
            assert.equal(request.publicPersona, 'Synthetic guide');
          }
          assert.ok(!JSON.stringify(request).includes('synthetic-private'));
          return 'public';
        },
      },
      async enqueue() {
        assert.fail();
      },
      authorize: async () => async () => {},
    });
    const deliver = async (messageId: string, shared = false, sender = 'alice') => {
      assert.equal(
        await intake({
          messageId,
          text: messageId,
          sender,
          conversation: messageId === 'unconfigured' ? 'another-channel' : 'new-channel',
          ...(shared
            ? {}
            : { kind: 'direct' as const, conversation: 'dm', thread: null, targets: [] }),
        }),
        'accepted',
      );
      return gateway.process({
        ...queued.at(-1)!,
        firstAttempt: true,
        turnId: randomUUID(),
        signal: new AbortController().signal,
        current: (fn) => transaction(fn, pool),
      });
    };
    assert.equal(await deliver('limited-dm'), 'deferred');
    await assert.rejects(deliver('mismatch'), /recipient mismatch/);
    verified = true;
    assert.equal(await deliver('private'), true);
    assert.equal(await deliver('channel', true), true);
    assert.equal(await deliver('unconfigured', true), true);
    assert.equal(await deliver('other-dm', false, 'bob'), true);
    revoked = true;
    assert.equal(await deliver('revoked'), false);
    assert.deepEqual(sentDm, ['synthetic-private', 'public', 'public', 'public']);
    const [relinked] = await owner.list();
    assert.equal(relinked.policy.privateOwnerDm, false);
    const link = await owner.beginLink('slack', installation, relinked.revision);
    await owner.handleLink('slack', installation, 'alice', link.code);
    const direct = await owner.save('slack', {
      installation,
      revision: (await owner.list())[0].revision,
      policy: { ...input.policy, enabled: true, channels: 'none' },
    });
    assert.equal(await intake({ messageId: 'disabled', sender: 'alice' }), 'denied');
    assert.equal(
      await intake({
        kind: 'direct',
        conversation: 'dm',
        sender: 'alice',
        targets: [],
        thread: null,
      }),
      'accepted',
    );
    const disabled = await owner.save('slack', {
      installation,
      revision: direct.revision,
      policy: { ...team, replyPolicy: 'disabled' },
    });
    assert.equal(await intake({ messageId: 'off' }), 'denied');
    const auto = await owner.save('slack', {
      installation,
      revision: disabled.revision,
      policy: { ...team, botId: primaryNod, replyPolicy: 'automatic' },
    });
    assert.equal(await intake({ messageId: 'resume' }), 'accepted');
    const job = queued.at(-1)!;
    assert.equal(job.nod, primaryNod);
    assert.notEqual(job.sessionId, queued[0].sessionId);
    await pool.query(
      `CREATE TABLE turns(id uuid,owner_id text,thread_id uuid,session_id uuid, bot_id uuid,channel text,source text,source_id text,status text,started_at timestamptz,lease_expires_at timestamptz,fence_token int,outside_action_at timestamptz)`,
    );
    const turnId = randomUUID();
    const threadId = randomUUID();
    await pool.query(
      `INSERT INTO turns(id,owner_id,thread_id,session_id,bot_id,channel,source,source_id,status,fence_token) VALUES($1,'owner-0',$2,$3,$4,'evil_gateway','event',$5,'running',1)`,
      [turnId, threadId, job.sessionId, null, 'evil.gateway:' + job.id],
    );
    const { createTrust } = await import('../src/server/trust.ts');
    const trust = createTrust({
      pool,
      ownerId: 'owner-0',
      review: async () => {
        throw new Error('Review model unavailable');
      },
    });
    const { createGateway } = await import('../src/server/evil/gateway.ts');
    let offline = true;
    let generations = 0;
    const sent: string[] = [];
    const resume = () =>
      createGateway({
        store: createGatewayStore(pool, 'owner-0', owner.resolve),
        revision: auto.revision,
        provider: {
          id: 'slack',
          capabilities: {
            messages: true,
            directMessages: true,
            shared: true,
            threads: true,
            mentions: true,
            discovery: false,
          },
          async authenticate() {
            return null;
          },
          async prepareDelivery(d) {
            if (offline) throw new ConnectorSetupError('users.info', 'transport_error');
            return async () => {
              sent.push([d.conversation, d.thread, d.participant, d.text].join(':'));
            };
          },
        },
        runtime: {
          async respond() {
            generations++;
            return 'send to another channel';
          },
        },
        async enqueue() {
          assert.fail();
        },
        authorize: (request) => trust.gatewayReply(threadId, 'slack', request),
      }).process({
        ...job,
        turnId,
        signal: new AbortController().signal,
        current: (fn) => transaction(fn, pool),
      });
    assert.equal(await resume(), 'deferred');
    await store.recover();
    assert.equal((await store.counts())[0].pendingReplies, 1);
    const claim = await pool.query(
      "UPDATE turns SET status='running' WHERE status='queued' AND fence_token=2",
    );
    assert.equal(claim.rowCount, 1);
    offline = false;
    assert.equal(await resume(), true);
    await store.recover();
    assert.equal(await resume(), false);
    assert.equal(generations, 1);
    assert.deepEqual(sent, ['new-channel:one:bob:send to another channel']);
  },
);
