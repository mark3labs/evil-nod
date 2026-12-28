import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { ComputerEvent } from '../../../shared/evil/computer.ts';

const selection = z
  .strictObject({ threadId: z.uuid(), taskId: z.uuid().optional(), botId: z.uuid().optional() })
  .refine((v) => !v.taskId || !v.botId);

const activity = `WITH selected AS (
  SELECT th.id,th.owner_id,GREATEST(th.chat_cleared_at,th.chat_restarted_at) AS cleared,COALESCE(t.session_id,$4::uuid,th.id) AS session_id
  FROM threads th LEFT JOIN tasks t ON t.owner_id=th.owner_id AND t.id=$3
  WHERE th.owner_id=$1 AND th.id=$2 AND th.archived_at IS NULL
    AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM bots b WHERE b.owner_id=th.owner_id AND b.id=$4 AND b.archived_at IS NULL))
    AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM turns u WHERE u.id=t.turn_id
      AND u.owner_id=th.owner_id AND u.thread_id=th.id AND u.task_id=t.id AND u.session_id=t.session_id))
), recent AS (
  SELECT u.id,u.status,u.created_at,u.started_at,u.finished_at FROM selected s JOIN turns u
    ON u.owner_id=s.owner_id AND u.thread_id=s.id AND u.session_id=s.session_id
  WHERE u.task_id IS NOT DISTINCT FROM $3::uuid AND NOT u.withdrawn AND ($3 IS NOT NULL OR u.bot_id IS NOT DISTINCT FROM $4::uuid)
    AND NOT starts_with(COALESCE(u.source_id,''),'evil.gateway:')
    AND ($3 IS NOT NULL OR $4 IS NOT NULL OR u.created_at>=COALESCE(s.cleared,'-infinity'))
  ORDER BY u.created_at DESC,u.id DESC LIMIT 100
), timeline AS (
  SELECT COALESCE(b.id,e.id) AS id,e.created_at AS at,
    CASE WHEN e.summary='bash' THEN 'terminal'
      WHEN e.summary='browser' OR starts_with(e.summary,'browser ') THEN 'browser'
      WHEN e.summary IN ('read','write','edit','ls','find','share file') THEN 'files'
      WHEN e.summary='apps' OR starts_with(e.summary,'mcp  ') THEN 'app'
      ELSE 'tool' END AS kind,
    CASE WHEN e.type='tool_failed' THEN 'failed'
      WHEN e.type='tool_complete' AND e.summary='bash' AND jsonb_typeof(e.command->'exitCode')='number'
        AND e.command->>'exitCode' ~ '^(0|[1-9][0-9]{0,2})$' THEN 'exit ' || (e.command->>'exitCode')
      WHEN e.type='tool_complete' THEN 'completed'
      WHEN u.status<>'running' THEN 'interrupted'
      ELSE 'started' END AS status,
    b.created_at AS since,
    COALESCE(b.command,e.command)->'call' AS call,
    CASE WHEN e.summary='bash' THEN COALESCE(b.command,e.command)->>'command' END AS command,
    CASE WHEN e.summary='bash' THEN e.command->>'output' END AS output
  FROM recent u JOIN turn_events e ON e.turn_id=u.id
  LEFT JOIN LATERAL (
    SELECT id,created_at,command FROM turn_events
    WHERE turn_id=u.id AND call_id=e.call_id AND type='tool_start'
    ORDER BY created_at,id LIMIT 1
  ) b ON e.type<>'tool_start'
  WHERE e.type IN ('tool_start','tool_complete','tool_failed')
    AND (e.type<>'tool_start' OR NOT EXISTS (SELECT 1 FROM turn_events c WHERE c.turn_id=u.id
      AND c.call_id=e.call_id AND c.type IN ('tool_complete','tool_failed')))
  UNION ALL
  SELECT a.id,a.created_at,'approval',a.status,NULL,NULL,NULL,NULL FROM recent u JOIN approvals a ON a.turn_id=u.id
  WHERE a.owner_id=$1 AND a.thread_id=$2 AND a.status IN
    ('pending','confirmed','executing','completed','declined','cancelled','expired','uncertain')
  UNION ALL
  SELECT id,started_at,'task','started',NULL,NULL,NULL,NULL FROM recent WHERE started_at IS NOT NULL
  UNION ALL
  SELECT id,COALESCE(finished_at,started_at,created_at),'task',status,started_at,NULL,NULL,NULL FROM recent
  WHERE status IN ('waiting','succeeded','failed','cancelled','interrupted','queued')
  ORDER BY at DESC,id DESC LIMIT 100
)
SELECT kind,status,at,since,call,command,output,
  encode(sha256(uuid_send(timeline.id)), 'hex') AS identity
FROM selected LEFT JOIN timeline ON true ORDER BY at,timeline.id`;

export function registerComputerActivity(app: FastifyInstance, pool: Pool, ownerId: string) {
  app.get('/api/evil/computer', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { threadId, taskId, botId } = selection.parse(request.query);
    const { rows } = await pool.query<{
      identity: string;
      kind: ComputerEvent['kind'] | null;
      status: string;
      at: Date;
      since: Date | null;
      call: ComputerEvent['call'] | null;
      command: string | null;
      output: string | null;
    }>(activity, [ownerId, threadId, taskId ?? null, botId ?? null]);
    if (!rows.length) return reply.code(404).send({ error: 'Conversation or task not found.' });
    const events: ComputerEvent[] = [];
    for (const { identity, kind, status, at, since, call, command, output } of rows) {
      if (!kind) continue;
      events.push({
        key: kind === 'task' && status === 'started' ? `start:${identity}` : identity,
        kind,
        status,
        at: at.toISOString(),
        ...(call && { call }),
        ...(command && { command }),
        ...(output && { output }),
        ...(since && since <= at ? { durationMs: at.getTime() - since.getTime() } : {}),
      });
    }
    return { events };
  });
}
