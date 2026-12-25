import {
  validPath,
  secretMethods,
  secretPayload,
  type SecretInput,
} from '../../shared/evil/secrets.ts';
import type { Pool } from 'pg';
import type { SecretRequest } from '../../ports/evil/secret-request.ts';
import { turnOrigin, type ApprovalExecutionContext, type createApprovals } from '../approvals.ts';
import { withTurnLock, type TurnRef } from '../thread.ts';
import { askedBecause, type createTrust } from '../trust.ts';
import { createPermissionStore, resolvePermission } from './permissions.ts';
import { permissionContext, permissionReview } from './review.ts';
import type { createPermissionCatalog } from './catalog.ts';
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
  return {
    async propose(
      turn: TurnRef,
      input: SecretInput,
      signal: AbortSignal,
      trust: ReturnType<typeof createTrust>,
      approvals: Awaited<ReturnType<typeof createApprovals>>,
      catalog: ReturnType<typeof createPermissionCatalog>,
    ) {
      const { id, path, method = 'GET' } = input;
      const origin = await turnOrigin(turn.turnId);
      if (!origin) throw new Error('This turn is no longer running.');
      if (!Object.keys(input).length) {
        const verdict = await trust.check(turn, secretAction, input, signal);
        if (verdict.confirm) throw new Error('API secret listing requires permission.');
        const context = permissionContext(origin);
        let secrets = await store.list();
        const { settings } = await createPermissionStore(pool, ownerId).read();
        if (context === 'schedule' || context === 'background') {
          secrets = secrets.filter((secret) =>
            secretMethods.some(
              (method) =>
                resolvePermission(settings, context, catalog.secretTarget(secret, method))
                  .policy === 'auto',
            ),
          );
        } else if (settings.policy === 'deny' && settings.contexts[context])
          throw new Error('API requests are denied by Evil Settings.');
        return secrets.map(({ id, name, origin }) => ({ id, name, origin }));
      }
      const secret = (await store.list()).find((item) => item.id === id);
      if (!secret)
        throw new Error('This API secret is no longer available. List the saved secrets again.');
      if (!path || !validPath(path))
        throw new Error(
          'Use an API path starting with /, up to 1024 characters, without a fragment or traversal.',
        );
      const body = JSON.stringify(input.body);
      secretPayload(method, body);
      const args = { ...secret, method, path, body };
      const permission = await permissionReview(
        pool,
        ownerId,
        catalog,
        origin,
        secretAction,
        args,
        turn,
      );
      if (!permission?.known) throw new Error('The saved API secret changed. List secrets again.');
      const verdict = await trust.check(turn, secretAction, args, signal, undefined, permission);
      return approvals.request(turn, secretAction, args, {
        allowed: !verdict.confirm,
        ...(verdict.confirm ? {} : { basis: verdict.basis }),
        validate: permission.validate,
        signal,
        details: {
          ...(verdict.confirm ? askedBecause(verdict) : {}),
          permissionRevision: permission.revision,
          permissionScope: permission.scope,
        },
        presentation: {
          action: 'Send ' + method,
          question:
            'Send ' +
            method +
            ' ' +
            literal(secret.origin + path) +
            ' with the saved API secret ' +
            literal(JSON.stringify(secret.name)) +
            ' in ' +
            secret.header +
            (body === undefined ? '' : ' with JSON body ' + literal(body)) +
            '? The response will be shared with the model.',
        },
      });
    },
    async execute(args: Record<string, unknown>, { turnId, signal }: ApprovalExecutionContext) {
      if (!signal || typeof args.path !== 'string') throw new Error('Missing API request context.');
      const method = args.method === undefined ? 'GET' : String(args.method);
      const body = args.body === undefined ? undefined : String(args.body);
      secretPayload(method, body);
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
      return send(secret, value, args.path, signal, method, body);
    },
  };
}
