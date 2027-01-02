import type { Pool, PoolClient } from 'pg';
import {
  builtinGroups,
  type PermissionSettings,
  type PermissionContext,
} from '../../shared/evil/permissions.ts';
import { createPermissionStore } from './permissions.ts';
import { permissionContext } from './review.ts';
import type { turnOrigin } from '../approvals.ts';

const operations = new Map<string, { group: string; auto: boolean }>();
for (const group of builtinGroups)
  for (const tool of group.tools) operations.set(tool.id, { group: group.id, auto: tool.auto });

function management(action: string) {
  for (const prefix of ['schedule', 'notification_preferences'])
    if (action.startsWith(prefix + '_')) return prefix + '.' + action.slice(prefix.length + 1);
  return 'settings.' + action;
}

export function builtinOperation(name: string, action?: string) {
  if (name === 'browser_run') return 'browser.run_script';
  if (name === 'pay' || name === 'sign_in') return 'browser.' + name;
  if (name === 'web_search') return 'web.search';
  if (['get_search_content', 'source_check', 'fetch_content'].includes(name))
    return 'web.fetch_content';
  if (['bash', 'read', 'write', 'edit', 'share_file'].includes(name)) return 'workspace.' + name;
  if (!action) return;
  if (name === 'nod' || name === 'memory') return management(action);
  if (['browser', 'computer', 'chrome', 'files'].includes(name)) return name + '.' + action;
}

function reviewedOperation(action: string, args: Record<string, unknown>) {
  if (action === 'NOD_browser') return 'browser.' + String(args.step);
  if (action === 'NOD_sign_in') return 'browser.sign_in';
  if (action.startsWith('NOD_')) return management(action.slice(4));
  for (const [prefix, group] of [
    ['LOCAL_FILES_', 'files'],
    ['COMPUTER_', 'computer'],
    ['CHROME_', 'chrome'],
  ])
    if (action.startsWith(prefix)) return group + '.' + action.slice(prefix.length).toLowerCase();
}

export function resolveBuiltin(
  settings: PermissionSettings,
  context: PermissionContext,
  tool: string,
) {
  const operation = operations.get(tool);
  if (!operation || !settings.contexts[context]) return;
  const account = operation.group;
  const policy = settings.builtins[tool] ?? settings.builtins[account];
  if (!policy || policy === 'standard' || (policy === 'auto' && !operation.auto)) return;
  return {
    policy,
    scope: {
      account,
      tool,
      context,
      source: settings.builtins[tool] ? ('tool' as const) : ('account' as const),
    },
  };
}

type Origin = NonNullable<Awaited<ReturnType<typeof turnOrigin>>>;
export function builtinPermissions(
  pool: Pool,
  ownerId: string,
  originOf: typeof turnOrigin,
  lock: <T>(turnId: string, run: (client: PoolClient) => Promise<T>) => Promise<T>,
) {
  const store = createPermissionStore(pool, ownerId);
  async function check(turnId: string, tool: string | undefined, origin?: Origin) {
    if (!tool) return;
    const group = operations.get(tool)?.group;
    if (!group) return;
    const { settings, revision } = await store.read();
    if (!origin && !settings.builtins[tool] && !settings.builtins[group]) return;
    const current = origin ?? (await originOf(turnId));
    if (!current) throw new Error('Cannot verify the turn for built-in permissions.');
    const decision = resolveBuiltin(settings, permissionContext(current), tool);
    if (decision?.policy === 'deny' || (origin && decision?.policy === 'ask')) {
      const denied = decision.policy === 'deny';
      await lock(turnId, async (client) => {
        await store.validate(client, revision);
        await store.record(client, {
          ...decision.scope,
          policy: denied ? 'Denied' : 'Confirmation required',
        });
      });
      if (denied)
        throw Object.assign(new Error(`The owner denied ${tool} in Evil Settings.`), {
          notRun: true,
        });
    }
    const grant =
      decision?.policy === 'auto' &&
      origin &&
      ['user', 'task', 'schedule', 'event'].includes(origin.source)
        ? decision.scope
        : undefined;
    return {
      revision,
      ask: decision?.policy === 'ask',
      rule: grant ? `Allowed by Evil Settings: ${grant.tool}` : undefined,
      validateWrite: (client: PoolClient) => store.validate(client, revision),
      async dispatch<T>(start: () => Promise<T>) {
        const { result } = await lock(turnId, async (client) => {
          await store.validate(client, revision);
          return {
            result: start().then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            ),
          };
        });
        const outcome = await result;
        if ('error' in outcome) throw outcome.error;
        return outcome.value;
      },
      async validate(client: PoolClient, automatic: boolean) {
        await store.validate(client, revision);
        if (grant && automatic)
          await store.record(client, {
            ...grant,
            policy: 'Allowed by Evil Settings: built-in grant',
          });
      },
    };
  }
  return {
    async before(turnId: string, name: string, action?: string) {
      return (await check(turnId, builtinOperation(name, action)))?.ask ?? false;
    },
    review(turnId: string, origin: Origin, action: string, args: Record<string, unknown>) {
      return check(turnId, reviewedOperation(action, args), origin);
    },
  };
}
