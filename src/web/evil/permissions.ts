import { builtinGroups, type PermissionSettings } from '../../shared/evil/permissions';

export type Account = { account: string; label: string; tools: { tool: string; label: string }[] };
export type Snapshot = { settings: PermissionSettings; revision: string | null };
export type Permissions = Snapshot & {
  catalog: Account[];
  errors?: string[];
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

function resolve(settings: PermissionSettings, id: string, tool: string) {
  const value = settings.accounts[id]?.tools[tool];
  if (value && value !== 'inherit') return { policy: value, source: 'tool' };
  const base = parent(settings, id);
  if (base.policy === 'auto' && !value)
    return { policy: 'standard', source: 'not included in auto-approval' } as const;
  return base;
}

export function effective(settings: PermissionSettings, id: string, tool: string) {
  const { policy, source } = resolve(settings, id, tool);
  return `${labels[policy]} · ${source}`;
}

export function coverage(settings: PermissionSettings, catalog: Account[]) {
  const counts = { auto: 0, standard: 0, ask: 0, deny: 0 };
  let missing = 0,
    total = 0;
  for (const { account, tools } of catalog) {
    for (const { tool } of tools) {
      const result = resolve(settings, account, tool);
      counts[result.policy]++;
      if (result.source === 'not included in auto-approval') missing++;
      total++;
    }
  }
  const summary = [
    `${counts.auto} auto-approved`,
    `${counts.standard} standard`,
    ...(counts.ask ? [`${counts.ask} always ask`] : []),
    ...(counts.deny ? [`${counts.deny} denied`] : []),
  ].join(' · ');
  return { total, missing, summary };
}

export function includeTools(settings: PermissionSettings, { account, tools }: Account) {
  if (!tools.length || parent(settings, account).policy !== 'auto') return;
  const entry = (settings.accounts[account] ??= { policy: 'inherit', tools: {} });
  for (const { tool } of tools) entry.tools[tool] ??= 'inherit';
}

export function changePolicy(
  settings: PermissionSettings,
  catalog: Account[],
  value: Override,
  id?: string,
) {
  if (id) {
    const entry = (settings.accounts[id] ??= { policy: 'inherit', tools: {} });
    entry.policy = value;
    if (value === 'inherit' && !Object.keys(entry.tools).length) delete settings.accounts[id];
  } else if (value !== 'inherit') settings.policy = value;
  for (const item of catalog) {
    const entry = settings.accounts[item.account];
    if (id ? item.account !== id : entry && entry.policy !== 'inherit') continue;
    if (value === 'auto') includeTools(settings, item);
    if (entry && parent(settings, item.account).policy !== 'auto') {
      for (const [key, policy] of Object.entries(entry.tools))
        if (policy === 'inherit') delete entry.tools[key];
      if (entry.policy === 'inherit' && !Object.keys(entry.tools).length)
        delete settings.accounts[item.account];
    }
  }
}

export function changes(saved: PermissionSettings, next: PermissionSettings, catalog: Account[]) {
  const list: { label: string; before: string; after: string }[] = [];
  function add(label: string, before: string, after: string) {
    if (before !== after) list.push({ label, before, after });
  }
  add('Global app policy', labels[saved.policy], labels[next.policy]);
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
      const describe = (settings: PermissionSettings) => {
        const explicit = settings.accounts[id]?.tools[tool];
        return explicit === 'inherit'
          ? `Inherit: ${effective(settings, id, tool)}`
          : effective(settings, id, tool);
      };
      const a = before?.tools[tool],
        b = after?.tools[tool];
      if (a !== b || a === 'inherit') add(`${name} · ${label}`, describe(saved), describe(next));
    }
  }
  for (const group of builtinGroups) {
    const describe = ({ builtins }: PermissionSettings, id: string, eligible = true) => {
      const value = builtins[id];
      if (value) return labels[value];
      const parent = builtins[group.id] ?? 'standard';
      return id === group.id
        ? 'Standard (default)'
        : `Inherit: ${labels[parent === 'auto' && !eligible ? 'standard' : parent]}`;
    };
    add(group.label, describe(saved, group.id), describe(next, group.id));
    for (const tool of group.tools) {
      if (saved.builtins[tool.id] !== next.builtins[tool.id])
        add(
          `${group.label} · ${tool.label}`,
          describe(saved, tool.id, tool.auto),
          describe(next, tool.id, tool.auto),
        );
    }
  }
  return list;
}
