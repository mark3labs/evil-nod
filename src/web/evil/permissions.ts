import type { PermissionSettings } from '../../shared/evil/permissions';

export type Account = { account: string; label: string; tools: { tool: string; label: string }[] };
export type Snapshot = { settings: PermissionSettings; revision: string | null };
export type Permissions = Snapshot & {
  catalog: Account[];
  history: {
    at: string;
    account: string;
    tool: string;
    policy: string;
    source: string;
    context: string;
  }[];
};
export type Override = PermissionSettings['accounts'][string]['policy'];
export const labels = {
  standard: 'Standard',
  auto: 'Auto-approve',
  ask: 'Always ask',
  deny: 'Deny',
  inherit: 'Inherit',
};
export const contexts = {
  conversation: 'Conversations',
  task: 'Tasks',
  schedule: 'Schedules',
  background: 'Background work',
};

export function parent(settings: PermissionSettings, id: string) {
  const policy = settings.accounts[id]?.policy;
  return policy && policy !== 'inherit'
    ? { policy, source: 'account' }
    : { policy: settings.policy, source: 'global' };
}

export function effective(settings: PermissionSettings, id: string, tool: string) {
  const value = settings.accounts[id]?.tools[tool];
  if (value && value !== 'inherit') return `${labels[value]} · tool`;
  const base = parent(settings, id);
  if (base.policy === 'auto' && !value) return 'Standard · not included in auto-approval';
  return `${labels[base.policy]} · ${base.source}`;
}

export function prepare(saved: PermissionSettings, draft: PermissionSettings, catalog: Account[]) {
  const settings = structuredClone(draft);
  for (const { account, tools } of catalog) {
    const previous = parent(saved, account);
    const next = parent(settings, account);
    if (next.policy !== 'auto' || (previous.policy === 'auto' && previous.source === next.source))
      continue;
    for (const { tool } of tools) {
      const entry = (settings.accounts[account] ??= { policy: 'inherit', tools: {} });
      entry.tools[tool] ??= 'inherit';
    }
  }
  return settings;
}

export function changes(saved: PermissionSettings, next: PermissionSettings, catalog: Account[]) {
  const list: { label: string; before: string; after: string }[] = [];
  function add(label: string, before: string, after: string) {
    if (before !== after) list.push({ label, before, after });
  }
  add('Global policy', labels[saved.policy], labels[next.policy]);
  for (const key of Object.keys(contexts) as (keyof typeof contexts)[]) {
    add(
      contexts[key],
      saved.contexts[key] ? 'Enabled' : 'Standard',
      next.contexts[key] ? 'Enabled' : 'Standard',
    );
  }
  for (const id of new Set([...Object.keys(saved.accounts), ...Object.keys(next.accounts)])) {
    const account = catalog.find((a) => a.account === id);
    const name = account?.label ?? `Unavailable account ${id.slice(0, 8)}`;
    const before = saved.accounts[id];
    const after = next.accounts[id];
    add(name, labels[before?.policy ?? 'inherit'], labels[after?.policy ?? 'inherit']);
    for (const tool of new Set([
      ...Object.keys(before?.tools ?? {}),
      ...Object.keys(after?.tools ?? {}),
    ])) {
      const label =
        account?.tools.find((t) => t.tool === tool)?.label ??
        `Unavailable tool ${tool.slice(0, 8)}`;
      const describe = (settings: PermissionSettings) =>
        settings.accounts[id]?.tools[tool] === 'inherit'
          ? `Inherit: ${effective(settings, id, tool)}`
          : effective(settings, id, tool);
      const a = before?.tools[tool],
        b = after?.tools[tool];
      if (a !== b || a === 'inherit') add(`${name} · ${label}`, describe(saved), describe(next));
    }
  }
  return list;
}
