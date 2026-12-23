import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import {
  collaborationRule,
  type Collaboration,
  type CollaborationEvent,
  type CollaborationRule,
} from '../../shared/evil/collaboration.ts';
import { transaction } from '../transaction.ts';

const update = z.strictObject({ revision: z.uuid().nullable(), rules: z.array(collaborationRule) });
type Database = Pool | PoolClient;

async function policy(client: Database, ownerId: string, lock = false) {
  const result = await client.query<{ revision: string; rules: CollaborationRule[] }>(
    'SELECT revision,rules FROM evil_collaboration WHERE owner_id=$1' + (lock ? ' FOR UPDATE' : ''),
    [ownerId],
  );
  return result.rows[0] ?? { revision: null, rules: [] };
}

async function activeBots(client: Database, ownerId: string, lock = false) {
  const result = await client.query<{ id: string }>(
    'SELECT id FROM bots WHERE owner_id=$1 AND archived_at IS NULL' + (lock ? ' FOR SHARE' : ''),
    [ownerId],
  );
  return new Set(result.rows.map(({ id }) => id));
}

export async function collaborationPeers(
  client: Database,
  ownerId: string,
  from: string,
): Promise<CollaborationRule[]> {
  const bots = await activeBots(client, ownerId);
  if (!bots.has(from)) return [];
  const { rules } = await policy(client, ownerId);
  return rules.filter((rule) => rule.from === from && bots.has(rule.to));
}

export async function recordCollaboration(
  client: PoolClient,
  ownerId: string,
  event: Omit<CollaborationEvent, 'createdAt' | 'id'>,
) {
  const { group, body, taskId, sentId, receivedId } = event;
  const from = event.from.toLowerCase();
  const to = event.to.toLowerCase();
  const { rules } = await policy(client, ownerId, true);
  const rule = rules.find((r) => r.from === from && r.to === to);
  const kind = taskId === null ? 'message' : 'task';
  if (rule?.[kind] !== 'automatic')
    throw new Error('Collaboration ' + kind + ' requires an automatic rule.');
  const bots = await activeBots(client, ownerId, true);
  if (from === to || !bots.has(from) || !bots.has(to))
    throw new Error('Collaboration requires two active bots belonging to this owner.');
  const result = await client.query(
    `INSERT INTO evil_collaboration_events(owner_id,id,group_id,from_id,to_id,body,task_id,sent_id,received_id)
     SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9
     WHERE (SELECT count(*) FROM evil_collaboration_events WHERE owner_id=$1 AND group_id=$3)<20`,
    [ownerId, randomUUID(), group, from, to, body, taskId, sentId, receivedId],
  );
  if (!result.rowCount)
    throw new Error('Collaboration reached the limit of 20 events for this owner message.');
}

async function snapshot(client: Database, ownerId: string, botId?: string): Promise<Collaboration> {
  const { revision, rules } = await policy(client, ownerId);
  const bots = await activeBots(client, ownerId);
  const events = await client.query<Omit<CollaborationEvent, 'createdAt'> & { createdAt: Date }>(
    `SELECT id,group_id AS "group",from_id AS "from",to_id AS "to",body,created_at AS "createdAt",
      task_id AS "taskId",sent_id AS "sentId",received_id AS "receivedId"
     FROM evil_collaboration_events WHERE owner_id=$1 AND group_id IN (
        SELECT group_id FROM evil_collaboration_events WHERE owner_id=$1 AND ($2::uuid IS NULL OR from_id=$2 OR to_id=$2)
        GROUP BY group_id ORDER BY max(created_at) DESC LIMIT 100
      ) ORDER BY created_at,id`,
    [ownerId, botId],
  );
  return {
    revision,
    rules: rules.filter((r) => bots.has(r.from) && bots.has(r.to)),
    events: events.rows.map((event) => ({ ...event, createdAt: event.createdAt.toISOString() })),
  };
}

export async function registerCollaboration(app: FastifyInstance, pool: Pool, ownerId: string) {
  await pool.query(`CREATE TABLE IF NOT EXISTS evil_collaboration (
    owner_id text PRIMARY KEY, revision uuid NOT NULL, rules jsonb NOT NULL
  ); CREATE TABLE IF NOT EXISTS evil_collaboration_events (
    owner_id text NOT NULL, id uuid NOT NULL, group_id uuid NOT NULL, from_id uuid NOT NULL,
    to_id uuid NOT NULL, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    task_id uuid, sent_id uuid NOT NULL, received_id uuid NOT NULL, PRIMARY KEY(owner_id,id)
  ); CREATE INDEX IF NOT EXISTS evil_collaboration_group ON evil_collaboration_events(owner_id,group_id)`);
  const path = '/api/evil/collaboration';
  app.get(path, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { botId } = z.object({ botId: z.uuid().optional() }).parse(_request.query);
    return snapshot(pool, ownerId, botId);
  });
  app.put(path, async (request, reply) => {
    const parsed = update.safeParse(request.body);
    if (!parsed.success)
      return reply.code(400).send({ error: 'Invalid collaboration rules or revision.' });
    const { revision, rules } = parsed.data;
    if (
      new Set(rules.map((r) => r.from + r.to)).size !== rules.length ||
      rules.some((r) => r.from === r.to)
    )
      return reply.code(400).send({
        error: 'Each collaboration rule must name a unique directed pair of distinct bots.',
      });
    return transaction(async (client) => {
      const args = [ownerId, randomUUID(), JSON.stringify(rules)];
      const saved =
        revision === null
          ? await client.query(
              'INSERT INTO evil_collaboration(owner_id,revision,rules) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
              args,
            )
          : await client.query(
              'UPDATE evil_collaboration SET revision=$2,rules=$3 WHERE owner_id=$1 AND revision=$4',
              [...args, revision],
            );
      if (!saved.rowCount)
        throw Object.assign(new Error('Collaboration rules changed. Reload before saving.'), {
          statusCode: 409,
        });
      const bots = await activeBots(client, ownerId, true);
      if (rules.some((r) => !bots.has(r.from) || !bots.has(r.to)))
        throw Object.assign(
          new Error('Collaboration rules must name active bots belonging to this owner.'),
          { statusCode: 400 },
        );
      return snapshot(client, ownerId);
    }, pool);
  });
}
