import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { BrowserActionError, type Computer } from '../../../ports/computer.ts';
import { browserErrorMessage } from '../../../shared/browser-errors.ts';
import { activeHandoffSql } from '../../thread.ts';

const selection = z
  .strictObject({ threadId: z.uuid(), taskId: z.uuid().optional(), botId: z.uuid().optional() })
  .refine((v) => !v.taskId || !v.botId);

export function registerComputerScreen(
  app: FastifyInstance,
  pool: Pool,
  ownerId: string,
  computer?: Pick<Computer, 'screenshot' | 'screenStatus'>,
) {
  app.get('/api/evil/computer/screen', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { threadId, taskId, botId } = selection.parse(request.query);
    async function binding() {
      const { rows } = await pool.query<{
        id: string;
        browser: string;
        fence: number;
        protected: boolean;
        observable: boolean;
      }>(
        `SELECT w.id,w.session_id AS browser,w.fence_token AS fence,
           (w.waiting_reason IS NOT DISTINCT FROM 'credentials' OR w.handoff_browser_id IS NOT NULL OR EXISTS (
             SELECT 1 FROM turns u WHERE u.owner_id=w.owner_id AND u.thread_id=w.thread_id
             AND u.handoff_browser_id=w.session_id::text AND ${activeHandoffSql}
           )) AS protected,
           (w.status='running' AND w.waiting_reason IS NULL AND COALESCE(w.lease_expires_at>now(),false)
            AND EXISTS (SELECT 1 FROM turn_events e WHERE e.turn_id=w.id
              AND e.session_id=w.session_id AND e.browser_id=w.session_id::text
              AND e.parent_run_id IS NULL AND e.type IN ('tool_start','tool_complete')
              AND (e.summary='browser' OR e.summary LIKE 'browser %'))) AS observable
         FROM turns w JOIN threads th ON th.owner_id=w.owner_id AND th.id=w.thread_id
         WHERE w.owner_id=$1 AND w.thread_id=$2 AND th.archived_at IS NULL
           AND w.session_id=COALESCE($3::uuid,$4::uuid,$2::uuid) AND w.status IN ('running','waiting')
           AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM bots b WHERE b.owner_id=w.owner_id AND b.id=$4 AND b.archived_at IS NULL))
           AND ($3 IS NOT NULL OR w.bot_id IS NOT DISTINCT FROM $4::uuid)
           AND NOT w.withdrawn AND w.task_id IS NOT DISTINCT FROM $3::uuid
           AND ($3 IS NOT NULL OR $4 IS NOT NULL OR w.created_at>=GREATEST(th.chat_restarted_at,th.chat_cleared_at,'-infinity'))
           AND NOT starts_with(COALESCE(w.source_id,''),'evil.gateway:')
           AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM tasks t WHERE t.owner_id=w.owner_id
             AND t.id=$3 AND t.session_id=t.id AND t.turn_id=w.id AND t.state='open'))
         ORDER BY w.created_at DESC,w.id DESC LIMIT 1`,
        [ownerId, threadId, taskId ?? null, botId ?? null],
      );
      return rows[0];
    }
    const paused = () => reply.code(423).send({ error: 'Browser observation is protected.' });
    const unavailable = () => reply.code(404).send({ error: 'No live browser for this work.' });
    const before = await binding();
    if (before?.protected) return paused();
    if (!before?.observable || !computer) return unavailable();
    let frame: Buffer | null;
    try {
      frame = await computer.screenshot(before.browser, request.signal);
    } catch (error) {
      if (error instanceof Error && 'statusCode' in error && error.statusCode === 423)
        return paused();
      if (error instanceof BrowserActionError)
        return reply.code(409).send({ code: error.code, error: browserErrorMessage(error.code) });
      return reply.code(502).send({ error: 'Browser capture failed.' });
    }
    const status = computer.screenStatus(before.browser);
    const after = await binding();
    if (after?.protected) return paused();
    if (
      !after?.observable ||
      before.id !== after.id ||
      before.browser !== after.browser ||
      before.fence !== after.fence
    )
      return reply.code(409).send({ error: 'The browser session changed.' });
    if (
      !frame?.length ||
      status.state !== 'live' ||
      !status.capturedAt ||
      !z.iso.datetime().safeParse(status.capturedAt).success ||
      Math.abs(Date.now() - Date.parse(status.capturedAt)) > 10000
    )
      return unavailable();
    return reply
      .header('X-Screen-State', status.state)
      .header('X-Screen-Captured-At', status.capturedAt)
      .type('image/png')
      .send(frame);
  });
}
