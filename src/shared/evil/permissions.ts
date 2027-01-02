import { z } from 'zod';

function group(id: string, label: string, direct: string[], confirmable: string[] = []) {
  return {
    id,
    label,
    tools: [...direct, ...confirmable].map((name) => ({
      id: `${id}.${name}`,
      label: name[0].toUpperCase() + name.slice(1).replaceAll('_', ' '),
      ask: confirmable.includes(name),
      auto: confirmable.includes(name) && !(id === 'schedule' && name === 'create'),
    })),
  };
}

export const builtinGroups = [
  group(
    'browser',
    'Browser',
    [
      'open',
      'back',
      'forward',
      'reload',
      'tab_list',
      'tab_switch',
      'snapshot',
      'screenshot',
      'share_screenshot',
      'scroll',
      'hover',
      'wait',
      'fill',
      'type',
      'dismiss_dialog',
      'download',
      'evaluate',
      'run_script',
      'handoff',
      'sign_in',
      'pay',
    ],
    ['click', 'press', 'drag', 'select', 'check', 'uncheck', 'accept_dialog', 'upload'],
  ),
  group('web', 'Web', ['search', 'fetch_content']),
  group('workspace', 'Workspace', ['bash', 'read', 'write', 'edit', 'share_file']),
  group(
    'computer',
    'Computer use',
    ['apps', 'snapshot', 'find', 'screenshot', 'focus', 'keep_out'],
    ['open', 'press', 'set_value', 'type', 'select', 'key'],
  ),
  group(
    'chrome',
    'Personal Chrome',
    ['status', 'tabs', 'snapshot'],
    ['open', 'navigate', 'click', 'type', 'press', 'focus', 'close'],
  ),
  group(
    'files',
    'Local files',
    ['keep_out'],
    ['list', 'read', 'import', 'create_folder', 'move', 'trash', 'write', 'edit', 'export'],
  ),
  group('schedule', 'Schedules', ['list', 'record_observation'], ['create', 'update', 'pause']),
  group('notification_preferences', 'Notification preferences', ['get'], ['update']),
  group('settings', 'Nod settings', [], ['model_select', 'limits_update']),
];

const policy = z.enum(['standard', 'auto', 'ask', 'deny']);
const supported = new Map(
  builtinGroups.flatMap(({ id, tools }) => [
    [id, { ask: tools.every((tool) => tool.ask), auto: tools.some((tool) => tool.auto) }] as const,
    ...tools.map((tool) => [tool.id, tool] as const),
  ]),
);
const builtins = z.record(z.string(), policy).refine((values) =>
  Object.entries(values).every(([key, value]) => {
    const modes = supported.get(key);
    return modes && (value === 'standard' || value === 'deny' || modes[value]);
  }),
);

const override = policy.or(z.literal('inherit'));
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);

export const permissionSettings = z.strictObject({
  builtins: builtins.default({}),
  policy,
  contexts: z.strictObject({
    conversation: z.boolean(),
    task: z.boolean(),
    schedule: z.boolean(),
    background: z.boolean(),
  }),
  accounts: z.record(
    fingerprint,
    z.strictObject({
      policy: override,
      tools: z.record(fingerprint, override),
    }),
  ),
});

export type PermissionSettings = z.infer<typeof permissionSettings>;
export type PermissionContext = keyof PermissionSettings['contexts'];

export function defaultPermissions(): PermissionSettings {
  return {
    builtins: {},
    policy: 'standard',
    contexts: { conversation: true, task: true, schedule: false, background: false },
    accounts: {},
  };
}
