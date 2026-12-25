import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, serve } from '@emulators/core';
import { getSlackStore, seedFromConfig, slackPlugin } from '@emulators/slack';
import { SocketModeClient } from '@slack/socket-mode';
import {
  SlackAdapter,
  SlackError,
  SlackSetupProvider,
  SlackWebApi,
  normalizeSlackEvent,
} from '../src/providers/evil/slack.ts';

const identity = { team: 'T000000001', user: 'UBOT1', bot: 'BTEST1', app: 'ATEST1' };
const event = {
  type: 'event_callback',
  event_id: 'EV1',
  api_app_id: identity.app,
  team_id: identity.team,
  event: {
    type: 'message',
    ts: '123.000001',
    user: 'U1',
    channel: 'C1',
    channel_type: 'channel',
    text: '<@UBOT1> hi <@U2>',
  },
};

test('Slack normalizes logical IDs and all targets consistently across subscriptions', () => {
  const message = normalizeSlackEvent(event, identity);
  const mention = normalizeSlackEvent(
    { ...event, event_id: 'EV2', event: { ...event.event, type: 'app_mention' } },
    identity,
  );
  assert.deepEqual(message, mention);
  assert.equal(message?.messageId, '123.000001');
  assert.equal(message?.sender, 'U1');
  assert.deepEqual(message?.targets, ['UBOT1', 'U2']);
  assert.equal(message?.thread, '123.000001');
  assert.equal(normalizeSlackEvent({ ...event, api_app_id: 'OTHER' }, identity), null);
  assert.equal(
    normalizeSlackEvent(
      { ...event, event: { ...event.event, subtype: 'message_changed' } },
      identity,
    ),
    null,
  );
  assert.equal(
    normalizeSlackEvent({ ...event, event: { ...event.event, source_team: 'TOTHER' } }, identity),
    null,
  );
  const dm = normalizeSlackEvent(
    { ...event, event: { ...event.event, channel_type: 'im', thread_ts: '121.000001' } },
    identity,
  );
  assert.equal(dm?.kind, 'direct');
  assert.equal(dm?.thread, '121.000001');
});

test('Slack emulator identity metadata gaps fail closed, membership and native delivery remain observable', async () => {
  const emulator = createServer(slackPlugin);
  seedFromConfig(emulator.store, emulator.baseUrl, {
    users: [{ name: 'alice' }],
    channels: [{ name: 'project' }],
    oauth_apps: [
      {
        app_id: identity.app,
        client_id: 'client',
        client_secret: 'synthetic-secret',
        name: 'bot',
        redirect_uris: [],
        bot_id: identity.bot,
        bot_user_id: identity.user,
      },
    ],
    tokens: [
      {
        token: 'synthetic-bot-token',
        type: 'bot',
        user_id: identity.user,
        app_id: identity.app,
        bot_id: identity.bot,
        bot_user_id: identity.user,
        team_id: identity.team,
      },
    ],
  });
  const server = serve({ fetch: emulator.app.fetch, port: 0 });
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = `http://127.0.0.1:${address.port}/api/`;
    const api = new SlackWebApi('synthetic-bot-token', base);
    const store = getSlackStore(emulator.store);
    const alice = store.users.all().find((x) => x.name === 'alice')!;
    const channel = store.channels.all().find((x) => x.name === 'project')!;
    store.channels.update(channel.id, { members: [alice.user_id, identity.user] });
    assert.equal((await api.call('auth.test')).user_id, identity.user);
    const bot = (await api.call('bots.info', { bot: identity.bot })).bot as Record<string, unknown>;
    assert.equal(bot.id, identity.bot);
    assert.equal(bot.app_id, undefined);
    await assert.rejects(api.identity(), /identity_mismatch/);
    await assert.rejects(api.user(identity.team, alice.user_id), /unsupported_or_invalid/);
    await assert.rejects(
      api.conversation(channel.channel_id, alice.user_id, 'shared', identity.user),
      /unsupported_or_invalid/,
    );
    const result = await api.call('chat.postMessage', {
      channel: channel.channel_id,
      thread_ts: '123.000001',
      text: 'hello',
    });
    assert.equal(result.ok, true);
    assert.equal(store.messages.all().at(-1)?.thread_ts, '123.000001');
    emulator.store.setData('slack.strict_scopes', true);
    const bad = new SlackWebApi('private-invalid-token', base);
    await assert.rejects(
      bad.identity(),
      (error: Error) =>
        !error.message.includes('private-invalid-token') && error.message.includes('invalid_auth'),
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('Socket acknowledgement follows durable acceptance and is withheld on failure', async () => {
  const order: string[] = [];
  let rejectIntake = false;
  const adapter = new SlackAdapter({
    botToken: 'synthetic',
    appToken: 'synthetic',
    onIngress: async () => {
      order.push('intake');
      if (rejectIntake) throw new Error('storage unavailable');
    },
  });
  const internal = adapter as unknown as {
    currentIdentity: typeof identity;
    running: boolean;
    api: { user: () => Promise<{ bot: boolean }>; conversation: () => Promise<void> };
  };
  internal.currentIdentity = identity;
  internal.running = true;
  internal.api.user = async () => ({ bot: false });
  internal.api.conversation = async () => {};
  await adapter.handleSocketEvent('events_api', event, async () => {
    order.push('ack');
  });
  assert.deepEqual(order, ['intake', 'ack']);
  order.length = 0;
  rejectIntake = true;
  await assert.rejects(
    adapter.handleSocketEvent('events_api', event, async () => {
      order.push('ack');
    }),
  );
  assert.deepEqual(order, ['intake']);
});

test('Slack listener keys identify the app across workspaces', () => {
  const provider = new SlackSetupProvider();
  assert.equal(provider.listenerKey('T1:A1'), 'A1');
  assert.equal(provider.listenerKey('T2:A1'), 'A1');
  assert.throws(() => provider.listenerKey('T1:'), SlackError);
});

test('Slack reads send bearer-authenticated form fields and preserve pagination cursors', async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    requests.push(new Request(url, init));
    return Response.json({ ok: true });
  });
  const api = new SlackWebApi('synthetic');
  for (const [method, args] of Object.entries({
    'bots.info': { bot: identity.bot },
    'users.info': { user: 'U1' },
    'conversations.info': { channel: 'C1' },
    'conversations.members': { channel: 'C1', limit: 200, cursor: 'a+b/=&' },
    'conversations.list': { exclude_archived: true, types: 'public_channel,private_channel' },
  })) {
    await api.call(method, args);
    const request = requests.pop()!;
    assert.equal(request.headers.get('authorization'), 'Bearer synthetic');
    assert.match(request.headers.get('content-type')!, /^application\/x-www-form-urlencoded/);
    const fields = await request.formData();
    for (const [key, value] of Object.entries(args)) assert.equal(fields.get(key), String(value));
  }
});

test('Slack resumes a stored reply after socket startup without a new inbound event', async (t) => {
  t.mock.method(SocketModeClient.prototype, 'start', async () => ({ ok: true }));
  t.mock.method(SlackWebApi.prototype, 'identity', async () => identity);
  t.mock.method(SlackWebApi.prototype, 'user', async () => ({ bot: false }));
  t.mock.method(SlackWebApi.prototype, 'conversation', async () => {});
  const post = t.mock.method(SlackWebApi.prototype, 'call', async () => ({ ok: true }));
  const adapter = new SlackAdapter({
    botToken: 'synthetic',
    appToken: 'synthetic-app-' + identity.app,
    onIngress: async () => assert.fail(),
  });
  await adapter.start();
  t.after(() => adapter.stop());
  const input = {
    installation: identity.team + ':' + identity.app,
    identity: identity.user,
    kind: 'shared' as const,
    conversation: 'C1',
    thread: '123.000001',
    participant: 'U1',
    text: 'hello',
    signal: new AbortController().signal,
  };
  await assert.rejects(adapter.prepareDelivery({ ...input, identity: 'other' }), {
    code: 'binding_mismatch',
  });
  const send = await adapter.prepareDelivery(input);
  assert.equal(post.mock.callCount(), 0);
  await send();
  assert.equal(post.mock.callCount(), 1);
  assert.equal(post.mock.calls[0].arguments[0], 'chat.postMessage');
  const pending = await adapter.prepareDelivery(input);
  await adapter.stop();
  assert.equal(await pending(), 'not-started');
  assert.equal(post.mock.callCount(), 1);
});

test('Slack stop invalidates startup while identity is pending', async (t) => {
  const start = t.mock.method(SocketModeClient.prototype, 'start', async () => ({ ok: true }));
  t.mock.method(SlackWebApi.prototype, 'identity', async () => identity);
  const adapter = new SlackAdapter({
    botToken: 'synthetic',
    appToken: 'synthetic',
    onIngress: async () => {},
  });
  const pending = adapter.start();
  await adapter.stop();
  await assert.rejects(pending, { operation: 'start', code: 'stopped' });
  assert.equal(start.mock.callCount(), 0);
});

test('Slack socket ingress retains safe API failures but redacts unknown errors', async (t) => {
  const start = t.mock.method(SocketModeClient.prototype, 'start', async () => ({ ok: true }));
  t.mock.method(SlackWebApi.prototype, 'identity', async () => identity);
  const errors: SlackError[] = [];
  const adapter = new SlackAdapter({
    botToken: 'synthetic',
    appToken: 'synthetic',
    onIngress: async () => {},
    onError: (error) => errors.push(error),
  });
  await adapter.start();
  const socket = start.mock.calls[0].this as SocketModeClient;
  t.after(() => adapter.stop());
  let failure: Error;
  t.mock.method(SlackWebApi.prototype, 'user', async () => {
    throw failure;
  });
  const ack = t.mock.fn(async () => {});
  for (failure of [
    new SlackError('users.info', 'missing_scope'),
    new SlackError('users.info', 'http_429'),
    new Error('private synthetic detail'),
  ]) {
    socket.emit('slack_event', { type: 'events_api', body: event, ack });
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.equal(ack.mock.callCount(), 0);
  assert.deepEqual(
    errors.map(({ operation, code, status }) => [operation, code, status]),
    [
      ['users.info', 'missing_scope', null],
      ['users.info', 'http_error', 429],
      ['ingress', 'processing_failed', null],
    ],
  );
  assert.doesNotMatch(errors[2].message, /private synthetic detail/);
});
