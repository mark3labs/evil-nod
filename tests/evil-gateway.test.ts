import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { createGatewayStore } from '../src/server/evil/gateway-store.ts';
import { createGateway } from '../src/server/evil/gateway.ts';
import type { GatewayProvider } from '../src/ports/evil/gateway.ts';
import type { GatewayIngress } from '../src/shared/evil/gateway.ts';

const database = process.env.TEST_DATABASE_URL;

test(
  'durable gateway admission, isolation, fencing and uncertain delivery',
  { skip: !database },
  async () => {
    const schema = `gateway_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: database });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
    try {
      await pool.query(
        'CREATE TABLE bots (owner_id text NOT NULL, id uuid NOT NULL, archived_at timestamptz)',
      );
      const nod = randomUUID();
      await pool.query('INSERT INTO bots(owner_id,id) VALUES($1,$2)', ['owner', nod]);
      const store = createGatewayStore(pool, 'owner');
      const other = createGatewayStore(pool, 'other');
      await store.initialize();
      const binding = {
        provider: 'provider',
        installation: 'install',
        identity: 'bot',
        nod,
        enabled: true,
        users: ['alice', 'bob'],
        conversations: ['room'],
      };
      await store.putBinding(binding);
      let event: GatewayIngress | null = {
        installation: 'install',
        identity: 'bot',
        messageId: 'one',
        sender: 'alice',
        kind: 'shared',
        conversation: 'room',
        thread: null,
        targets: ['bot'],
        text: 'first',
      };
      const deliveries: string[] = [];
      const queued: Array<{ id: string; sessionId: string; nod: string }> = [];
      const histories: string[][] = [];
      let revoke = false;
      let eligible = true;
      let leaveDuringReview = false;
      const provider: GatewayProvider = {
        id: 'provider',
        capabilities: {
          messages: true,
          shared: true,
          directMessages: true,
          threads: true,
          mentions: true,
          discovery: false,
        },
        async authenticate() {
          return event;
        },
        async prepareDelivery({ text }) {
          if (!eligible) throw new Error('member left');
          return async () => {
            deliveries.push(text);
          };
        },
      };
      const gateway = createGateway({
        store,
        provider,
        async enqueue(_client, work) {
          queued.push(work);
        },
        async authorize() {
          if (leaveDuringReview) eligible = false;
          return async () => {};
        },
        runtime: {
          async respond({ transcript }) {
            histories.push(transcript.map((m) => m.text));
            if (revoke) await store.putBinding({ ...binding, enabled: false });
            return 'response';
          },
        },
      });
      const input = { headers: {}, body: new Uint8Array() };
      const current = async <T>(fn: (client: pg.PoolClient) => Promise<T>) => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn(client);
          await client.query('COMMIT');
          return result;
        } catch (e) {
          await client.query('ROLLBACK');
          throw e;
        } finally {
          client.release();
        }
      };
      const run = (work: (typeof queued)[number]) =>
        gateway.process({
          ...work,
          turnId: randomUUID(),
          signal: new AbortController().signal,
          current,
        });
      event = null;
      assert.equal(await gateway.ingress(input), 'unauthenticated');
      event = {
        installation: 'install',
        identity: 'bot',
        messageId: 'one',
        sender: 'eve',
        kind: 'shared',
        conversation: 'room',
        thread: null,
        targets: ['bot'],
        text: 'bad',
      };
      assert.equal(await gateway.ingress(input), 'denied');
      event = { ...event, sender: 'alice', targets: ['another'] };
      assert.equal(await gateway.ingress(input), 'unsupported');
      event = { ...event, targets: ['bot'], text: 'first' };
      assert.equal(await gateway.ingress(input), 'accepted');
      assert.equal(await gateway.ingress(input), 'duplicate');
      assert.equal(await other.intake('provider', event, async () => {}), 'denied');
      const secondNod = randomUUID();
      await pool.query('INSERT INTO bots(owner_id,id) VALUES($1,$2)', ['owner', secondNod]);
      await store.putBinding({ ...binding, identity: 'bot2', nod: secondNod });
      const otherIdentity = { ...event, identity: 'bot2', targets: ['bot2'] };
      await assert.rejects(
        store.intake('provider', otherIdentity, async () => {
          throw new Error('enqueue failed');
        }),
        /enqueue failed/,
      );
      assert.equal(await store.intake('provider', otherIdentity, async () => {}), 'accepted');
      assert.equal(await store.intake('provider', otherIdentity, async () => {}), 'duplicate');

      assert.equal(await run(queued[0]), true);
      event = { ...event, messageId: 'two', sender: 'bob', text: 'second' };
      assert.equal(await gateway.ingress(input), 'accepted');
      assert.equal(queued[0].sessionId, queued[1].sessionId);
      assert.equal(await run(queued[1]), true);
      assert.deepEqual(histories, [[], ['first', 'response']]);
      event = { ...event, messageId: 'three', thread: 'thread', text: 'thread' };
      assert.equal(await gateway.ingress(input), 'accepted');
      assert.notEqual(queued[1].sessionId, queued[2].sessionId);
      revoke = true;
      assert.equal(await run(queued[2]), false);
      assert.deepEqual(deliveries, ['response', 'response']);
      assert.equal(await run(queued[2]), false);
      await store.putBinding(binding);
      event = { ...event, messageId: 'four' };
      assert.equal(await gateway.ingress(input), 'accepted');
      revoke = false;
      leaveDuringReview = true;
      await assert.rejects(run(queued[3]), /verify the recipient/);
      assert.equal(deliveries.length, 2);
      leaveDuringReview = false;
      eligible = true;
      const prepare = provider.prepareDelivery;
      provider.prepareDelivery = async () => async () => 'not-started' as const;
      assert.equal(await run(queued[3]), 'deferred');
      const generations = histories.length;
      provider.prepareDelivery = prepare;
      assert.equal(await run(queued[3]), true);
      assert.equal(histories.length, generations);
      assert.equal(deliveries.length, 3);
      event = { ...event, messageId: 'five' };
      assert.equal(await gateway.ingress(input), 'accepted');
      provider.prepareDelivery = async () => async () => {
        throw new Error('uncertain');
      };
      await assert.rejects(run(queued[4]), /uncertain/);
      assert.equal(await run(queued[4]), false);
    } finally {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
