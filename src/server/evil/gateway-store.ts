import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { activeTarget, primaryNod } from './gateway-target.ts';
import { transaction } from '../transaction.ts';

import {
  gatewayIngress,
  type GatewayIngress,
  type GatewayBinding,
} from '../../shared/evil/gateway.ts';

type TranscriptEntry = { role: 'external' | 'assistant'; text: string };
type Message = {
  id: string;
  sessionId: string;
  nod: string;
  provider: string;
  event: GatewayIngress;
  generation: string;
  revision: string;
  reply: string | null;
};

function allowed(binding: GatewayBinding, event: GatewayIngress) {
  if (!binding.enabled || binding.replyPolicy === 'disabled') return false;
  const listed = binding.users.includes(event.sender);
  if (event.kind === 'direct') return binding.directMessages === true && listed;
  if (!listed && !binding.everyone) return false;
  if (!binding.allJoined && !binding.conversations.includes(event.conversation)) return false;
  if (event.targets.length)
    return event.targets.length === 1 && event.targets[0] === event.identity;
  return !!event.thread && (binding.everyMessage === true || binding.strictMentions === false);
}

export function createGatewayStore(
  pool: Pool,
  owner: string,
  resolve?: (
    client: PoolClient,
    provider: string,
    installation: string,
    identity: string,
  ) => Promise<GatewayBinding | undefined>,
) {
  async function binding(
    client: PoolClient,
    provider: string,
    installation: string,
    identity: string,
  ) {
    if (resolve) return resolve(client, provider, installation, identity);
    const result = await client.query<GatewayBinding>(
      `SELECT provider,installation,identity,nod,generation,enabled,users,conversations,revision,reply_policy AS "replyPolicy"
       FROM evil_gateway_bindings WHERE owner_id=$1 AND provider=$2 AND installation=$3 AND identity=$4 FOR SHARE`,
      [owner, provider, installation, identity],
    );
    return result.rows[0];
  }

  return {
    async initialize() {
      await pool.query(`CREATE TABLE IF NOT EXISTS evil_gateway_bindings (
        owner_id text NOT NULL, provider text NOT NULL, installation text NOT NULL, identity text NOT NULL,
        nod uuid NOT NULL, generation uuid NOT NULL, enabled boolean NOT NULL, users text[] NOT NULL,
        conversations text[] NOT NULL, revision uuid NOT NULL,
        PRIMARY KEY(owner_id,provider,installation,identity)
      ); ALTER TABLE evil_gateway_bindings ADD COLUMN IF NOT EXISTS reply_policy text NOT NULL DEFAULT 'rules' CHECK(reply_policy IN ('rules','automatic','disabled'));
      CREATE TABLE IF NOT EXISTS evil_gateway_sessions (
        owner_id text NOT NULL, scope text NOT NULL, id uuid NOT NULL,
        PRIMARY KEY(owner_id,scope), UNIQUE(owner_id,id)
      ); CREATE TABLE IF NOT EXISTS evil_gateway_messages (
        owner_id text NOT NULL, id uuid NOT NULL, session_id uuid NOT NULL, nod uuid NOT NULL,
        provider text NOT NULL, installation text NOT NULL, identity text NOT NULL, conversation text NOT NULL,
        message_id text NOT NULL, generation uuid NOT NULL, revision uuid NOT NULL, event jsonb NOT NULL,
        status text NOT NULL CHECK(status IN ('pending','attempting','delivered')),
        PRIMARY KEY(owner_id,id), UNIQUE(owner_id,provider,installation,identity,conversation,message_id)
      ); ALTER TABLE evil_gateway_messages ADD COLUMN IF NOT EXISTS reply text;
      ALTER TABLE evil_gateway_messages ADD COLUMN IF NOT EXISTS blocked boolean NOT NULL DEFAULT false;
      CREATE INDEX IF NOT EXISTS evil_gateway_outbox ON evil_gateway_messages(owner_id,provider,installation,identity) WHERE status <> 'delivered';
      CREATE TABLE IF NOT EXISTS evil_gateway_transcript (
        owner_id text NOT NULL, session_id uuid NOT NULL, message_id uuid NOT NULL,
        role text NOT NULL CHECK(role IN ('external','assistant')), text text NOT NULL,
        sequence bigint GENERATED ALWAYS AS IDENTITY, PRIMARY KEY(owner_id,sequence),
        UNIQUE(owner_id,message_id,role)
      ); CREATE INDEX IF NOT EXISTS evil_gateway_transcript_session ON evil_gateway_transcript(owner_id,session_id,sequence)`);
    },

    async recover() {
      await pool.query(
        `UPDATE turns t SET status='queued', started_at=NULL, lease_expires_at=NULL, fence_token=fence_token+1
         FROM evil_gateway_messages m WHERE t.owner_id=$1 AND m.owner_id=t.owner_id
         AND t.source='event' AND t.channel='evil_gateway' AND t.source_id='evil.gateway:'||m.id::text
         AND t.session_id=m.session_id AND t.bot_id IS NOT DISTINCT FROM NULLIF(m.nod,$2::uuid) AND t.status='running'
         AND m.status='pending' AND m.reply IS NOT NULL AND NOT m.blocked`,
        [owner, primaryNod],
      );
    },
    async counts() {
      const result = await pool.query<{
        provider: string;
        installation: string;
        identity: string;
        pendingReplies: number;
        uncertainReplies: number;
        blockedReplies: number;
      }>(
        `SELECT m.provider,m.installation,m.identity,
         count(*) FILTER(WHERE m.reply IS NOT NULL AND t.status IN ('running','queued'))::int AS "pendingReplies",
         count(*) FILTER(WHERE m.status='attempting' AND t.status IS DISTINCT FROM 'running')::int AS "uncertainReplies",
         count(*) FILTER(WHERE m.blocked OR (m.reply IS NOT NULL AND t.status NOT IN ('running','queued')))::int AS "blockedReplies"
         FROM evil_gateway_messages m LEFT JOIN turns t ON t.owner_id=m.owner_id AND t.source_id='evil.gateway:'||m.id::text
         WHERE m.owner_id=$1 AND m.status<>'delivered' GROUP BY m.provider,m.installation,m.identity`,
        [owner],
      );
      return result.rows;
    },
    async putBinding(
      input: Omit<GatewayBinding, 'generation' | 'revision'>,
    ): Promise<GatewayBinding> {
      if (
        !input.provider ||
        !input.installation ||
        !input.identity ||
        !input.nod ||
        typeof input.enabled !== 'boolean' ||
        !Array.isArray(input.users) ||
        !input.users.every((v) => typeof v === 'string' && !!v) ||
        !Array.isArray(input.conversations) ||
        !input.conversations.every((v) => typeof v === 'string' && !!v)
      )
        throw new Error('Invalid gateway binding.');
      return transaction(async (client) => {
        const result = { ...input, generation: randomUUID(), revision: randomUUID() };
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          JSON.stringify([owner, input.provider, input.installation, input.identity]),
        ]);
        if (!(await activeTarget(client, owner, input.nod)))
          throw new Error('Gateway binding requires an active bot belonging to this owner.');
        await client.query(
          `INSERT INTO evil_gateway_bindings(owner_id,provider,installation,identity,nod,generation,enabled,users,conversations,revision,reply_policy)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT(owner_id,provider,installation,identity) DO UPDATE SET
           nod=excluded.nod,generation=excluded.generation,enabled=excluded.enabled,users=excluded.users,
           conversations=excluded.conversations,revision=excluded.revision,reply_policy=excluded.reply_policy`,
          [
            owner,
            input.provider,
            input.installation,
            input.identity,
            input.nod,
            result.generation,
            input.enabled,
            input.users,
            input.conversations,
            result.revision,
            input.replyPolicy ?? 'rules',
          ],
        );
        return result;
      }, pool);
    },

    async intake(
      provider: string,
      event: GatewayIngress,
      enqueue: (
        client: PoolClient,
        work: { id: string; sessionId: string; nod: string },
      ) => Promise<void>,
      revision?: string,
    ): Promise<'accepted' | 'duplicate' | 'denied'> {
      if (typeof provider !== 'string' || !provider || !gatewayIngress.safeParse(event).success)
        return 'denied';
      return transaction(async (client) => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
          JSON.stringify([owner, provider, event.installation, event.identity]),
        ]);
        const current = await binding(client, provider, event.installation, event.identity);
        if (
          !current ||
          (revision && current.revision !== revision) ||
          !allowed(current, event) ||
          !(await activeTarget(client, owner, current.nod))
        )
          return 'denied';
        const existing = await client.query(
          `SELECT 1 FROM evil_gateway_messages WHERE owner_id=$1 AND provider=$2 AND installation=$3
           AND identity=$4 AND conversation=$5 AND message_id=$6`,
          [
            owner,
            provider,
            event.installation,
            event.identity,
            event.conversation,
            event.messageId,
          ],
        );
        if (existing.rowCount) return 'duplicate';
        const scope = JSON.stringify([
          provider,
          event.installation,
          event.identity,
          current.nod,
          current.generation,
          event.kind,
          event.conversation,
          event.thread,
          event.kind === 'direct' ? event.sender : null,
        ]);
        if (event.kind === 'shared' && !event.targets.length && !current.everyMessage) {
          const roots = await client.query<{ identity: string }>(
            `SELECT DISTINCT identity FROM evil_gateway_messages WHERE owner_id=$1 AND provider=$2 AND conversation=$3 AND event->>'thread'=$4 AND status='delivered' AND event->>'kind'='shared' AND COALESCE(event->>'network',installation)=$5`,
            [
              owner,
              provider,
              event.conversation,
              event.thread,
              event.network ?? event.installation,
            ],
          );
          if (roots.rows.length !== 1 || roots.rows[0].identity !== event.identity) return 'denied';
          const active = await client.query(
            'SELECT 1 FROM evil_gateway_sessions s JOIN evil_gateway_transcript t ON s.owner_id=t.owner_id AND s.id=t.session_id WHERE s.owner_id=$1 AND s.scope=$2 LIMIT 1',
            [owner, scope],
          );
          if (!active.rowCount) return 'denied';
        }
        const session = await client.query<{ id: string }>(
          `INSERT INTO evil_gateway_sessions(owner_id,scope,id) VALUES($1,$2,$3)
           ON CONFLICT(owner_id,scope) DO UPDATE SET scope=excluded.scope RETURNING id`,
          [owner, scope, randomUUID()],
        );
        const work = { id: randomUUID(), sessionId: session.rows[0].id, nod: current.nod };
        await client.query(
          `INSERT INTO evil_gateway_messages(owner_id,id,session_id,nod,provider,installation,identity,conversation,
           message_id,generation,revision,event,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending')`,
          [
            owner,
            work.id,
            work.sessionId,
            work.nod,
            provider,
            event.installation,
            event.identity,
            event.conversation,
            event.messageId,
            current.generation,
            current.revision,
            JSON.stringify(event),
          ],
        );
        await enqueue(client, work);
        return 'accepted';
      }, pool);
    },

    async load(
      client: PoolClient,
      id: string,
      sessionId: string,
      nod: string,
      status: 'pending' | 'attempting',
    ) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify([owner, sessionId]),
      ]);
      const result = await client.query<Message>(
        `SELECT id,session_id AS "sessionId",nod,provider,event,generation,revision,reply FROM evil_gateway_messages
         WHERE owner_id=$1 AND id=$2 AND session_id=$3 AND nod=$4 AND status=$5 AND NOT blocked FOR UPDATE`,
        [owner, id, sessionId, nod, status],
      );
      const message = result.rows[0];
      if (!message || !gatewayIngress.safeParse(message.event).success) return null;
      const current = await binding(
        client,
        message.provider,
        message.event.installation,
        message.event.identity,
      );
      if (
        !current ||
        current.nod !== nod ||
        current.generation !== message.generation ||
        current.revision !== message.revision ||
        !allowed(current, message.event) ||
        !(await activeTarget(client, owner, nod))
      )
        return null;
      const channel =
        message.provider === 'slack' && message.event.kind === 'shared'
          ? current.channelSettings?.find(
              (setting) => setting.channel === message.event.conversation,
            )
          : undefined;
      const transcript = await client.query<TranscriptEntry>(
        'SELECT role,text FROM (SELECT role,text,sequence FROM evil_gateway_transcript WHERE owner_id=$1 AND session_id=$2 ORDER BY sequence DESC LIMIT 30) recent ORDER BY sequence',
        [owner, sessionId],
      );
      return {
        id,
        sessionId,
        nod,
        provider: message.provider,
        revision: message.revision,
        reply: message.reply,
        replyPolicy: current.replyPolicy ?? 'rules',
        event: message.event,
        privateDm:
          message.provider === 'slack' &&
          message.event.kind === 'direct' &&
          current.privateOwner === message.event.sender,
        publicPersona: channel?.persona || current.publicPersona,
        webSearch: channel?.webSearch === true,
        channelAccess:
          message.event.kind === 'shared'
            ? {
                joined: true,
                verifiedMember: true,
                trigger: message.event.targets.length
                  ? 'mention'
                  : current.everyMessage
                    ? 'message'
                    : 'follow-up',
              }
            : undefined,
        transcript: transcript.rows,
      };
    },

    async prepare(client: PoolClient, id: string, text: string) {
      const result = await client.query(
        "UPDATE evil_gateway_messages SET reply=$3 WHERE owner_id=$1 AND id=$2 AND status='pending' AND reply IS NULL AND NOT blocked",
        [owner, id, text],
      );
      return result.rowCount === 1;
    },
    async block(client: PoolClient, id: string) {
      await client.query(
        "UPDATE evil_gateway_messages SET blocked=true,reply=NULL WHERE owner_id=$1 AND id=$2 AND status='pending' AND reply IS NOT NULL",
        [owner, id],
      );
    },
    async markAttempt(client: PoolClient, id: string) {
      const result = await client.query(
        "UPDATE evil_gateway_messages SET status='attempting',reply=NULL WHERE owner_id=$1 AND id=$2 AND status='pending' AND reply IS NOT NULL AND NOT blocked",
        [owner, id],
      );
      return result.rowCount === 1;
    },

    async deferAttempt(client: PoolClient, id: string, text: string) {
      const result = await client.query(
        "UPDATE evil_gateway_messages SET status='pending',reply=$3 WHERE owner_id=$1 AND id=$2 AND status='attempting'",
        [owner, id, text],
      );
      if (!result.rowCount) throw new Error('Gateway message is not attempting.');
    },
    async finish(client: PoolClient, id: string, text: string) {
      const result = await client.query<{ sessionId: string; event: GatewayIngress }>(
        `UPDATE evil_gateway_messages SET status='delivered' WHERE owner_id=$1 AND id=$2 AND status='attempting'
         RETURNING session_id AS "sessionId",event`,
        [owner, id],
      );
      const message = result.rows[0];
      if (!message) throw new Error('Gateway message is not attempting.');
      await client.query(
        `INSERT INTO evil_gateway_transcript(owner_id,session_id,message_id,role,text)
         VALUES($1,$2,$3,'external',$4),($1,$2,$3,'assistant',$5)`,
        [owner, message.sessionId, id, message.event.text, text],
      );
    },
  };
}

export type GatewayStore = ReturnType<typeof createGatewayStore>;
