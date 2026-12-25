import type { Pool, PoolClient } from 'pg';
import type { TurnRef } from '../thread.ts';
import type { turnOrigin } from '../approvals.ts';
import type { createPermissionCatalog } from './catalog.ts';
import { createPermissionStore, resolvePermission } from './permissions.ts';

type Origin = NonNullable<Awaited<ReturnType<typeof turnOrigin>>>;
type Catalog = ReturnType<typeof createPermissionCatalog>;

export function permissionContext(origin: Origin) {
  return origin.source === 'event'
    ? 'background'
    : origin.source === 'schedule' || origin.scheduledResume
      ? 'schedule'
      : origin.taskId || origin.source === 'task'
        ? 'task'
        : 'conversation';
}

export async function permissionReview(
  pool: Pool,
  ownerId: string,
  catalog: Catalog,
  origin: Origin | undefined,
  action: string,
  prepared: Record<string, unknown>,
  turn: TurnRef,
  details?: unknown,
) {
  if (!origin || !['user', 'event', 'schedule', 'task'].includes(origin.source)) return;
  const context = permissionContext(origin);
  const store = createPermissionStore(pool, ownerId);
  const { revision, settings } = await store.read();
  const target = await catalog.identify(action, prepared, details, turn);
  const fallback =
    !target && typeof prepared.connectionId === 'string'
      ? await catalog.unlisted(prepared.connectionId, action)
      : undefined;
  const selected = target ?? fallback;
  if (!selected) {
    if (settings.contexts[context] && (settings.policy === 'deny' || settings.policy === 'ask'))
      throw new Error('Cannot verify the connected account for your app permission policy.');
    return;
  }
  const { account, tool, binding, connectionId } = selected;
  const decision = resolvePermission(settings, context, { account, tool });
  const policy = !target && decision.policy === 'auto' ? 'standard' : decision.policy;
  const scope = { account, tool, context, source: decision.source } as const;
  return {
    scope,
    account,
    tool,
    connectionId,
    binding,
    policy,
    context,
    source: decision.source,
    revision,
    known: !!target,
    async record(client: PoolClient, outcome: string) {
      await store.record(client, { ...scope, policy: outcome });
    },
    async validate(client: PoolClient) {
      await store.validate(client, revision);
      if (target && policy === 'auto') {
        const current = await catalog.identify(action, prepared, details, false);
        if (current?.account !== account || current.tool !== tool)
          throw Object.assign(new Error('The connected tool changed before execution.'), {
            notRun: true,
          });
      }
    },
  };
}
export type AppPermission = NonNullable<Awaited<ReturnType<typeof permissionReview>>>;
