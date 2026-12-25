import { validPath } from '../../shared/evil/secrets.ts';
import type { Pool } from 'pg';
import type { SecretRequest } from '../../ports/evil/secret-request.ts';
import type { ApprovalExecutionContext, createApprovals } from '../approvals.ts';
import { withTurnLock, type TurnRef } from '../thread.ts';
import { askedBecause, type createTrust } from '../trust.ts';
import { createPermissionStore } from './permissions.ts';
import type { createApiSecrets } from './secrets.ts';

export const secretAction = 'NOD_secret_request';

function literal(text: string) {
  const fence = '`'.repeat(1 + Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)));
  return fence + ' ' + text + ' ' + fence;
}

export function secretRequests(
  pool: Pool,
  ownerId: string,
  store: Awaited<ReturnType<typeof createApiSecrets>>,
  send: SecretRequest,
) {
  const permissions = createPermissionStore(pool, ownerId);
  return {
    async propose(
      turn: TurnRef,
      input: { id?: string; path?: string },
      signal: AbortSignal,
      trust: ReturnType<typeof createTrust>,
      approvals: Awaited<ReturnType<typeof createApprovals>>,
    ) {
      const { id, path } = input;
      const { settings, revision } = await permissions.read();
      if (
        settings.policy === 'deny' &&
        settings.contexts[turn.taskMessageId ? 'task' : 'conversation']
      )
        throw new Error('API requests are denied by Evil Settings.');
      const verdict = await trust.check(turn, secretAction, input, signal);
      if (!verdict.confirm) throw new Error('An API secret requires explicit approval.');
      const secrets = await store.list();
      if (id === undefined && path === undefined)
        return secrets.map(({ id, name, origin }) => ({ id, name, origin }));
      const secret = secrets.find((item) => item.id === id);
      if (!secret)
        throw new Error('This API secret is no longer available. List the saved secrets again.');
      if (!path || !validPath(path))
        throw new Error(
          'Use an API path starting with /, up to 1024 characters, without a fragment or traversal.',
        );
      return approvals.request(
        turn,
        secretAction,
        { ...secret, path },
        {
          allowed: false,
          signal,
          details: { ...askedBecause(verdict), permissionRevision: revision },
          presentation: {
            action: 'Send GET',
            question:
              'Send GET ' +
              literal(secret.origin + path) +
              ' with the saved API secret ' +
              literal(JSON.stringify(secret.name)) +
              ' in ' +
              secret.header +
              '? The response will be shared with the model.',
          },
        },
      );
    },
    async execute(args: Record<string, unknown>, { turnId, signal }: ApprovalExecutionContext) {
      if (!signal || typeof args.path !== 'string') throw new Error('Missing API request context.');
      const { secret, value } = await withTurnLock({ turnId, signal }, async (client) => {
        const claimed = await store.claim(client, String(args.id), String(args.version));
        if (Object.entries(claimed.secret).some(([field, val]) => args[field] !== val))
          throw Object.assign(new Error('The saved API secret changed. Request approval again.'), {
            notRun: true,
          });
        return claimed;
      }).catch((error: unknown) => {
        if (error instanceof Error) Object.assign(error, { notRun: true });
        throw error;
      });
      signal.throwIfAborted();
      return send(secret, value, args.path, signal);
    },
  };
}
