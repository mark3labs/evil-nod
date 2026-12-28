export type ComputerCall = {
  name: string;
  args?: Record<string, string | number | boolean>;
};

const fields = new Map<string, string[]>([
  ['read', ['path', 'offset', 'limit']],
  ['write', ['path']],
  ['edit', ['path']],
  ['ls', ['path', 'limit']],
  ['find', ['path', 'pattern', 'limit']],
  ['grep', ['path', 'pattern', 'glob', 'limit']],
  ['share_file', ['path', 'name']],
  ['files', ['action', 'path', 'overwrite']],
  ['web_search', ['query']],
  ['tool_search', ['query']],
  ['skills', ['action', 'name']],
  ['browser', ['action', 'direction', 'amount', 'waitMs', 'full']],
  ['chrome', ['action']],
  ['computer', ['action']],
  ['apps', ['action']],
  ['manage_apps', ['action']],
  ['task', ['action']],
  ['bot', ['action']],
  ['nod', ['action']],
  ['memory', ['action']],
  ['secret_request', ['method']],
]);

export function computerCall(
  name: string,
  input: unknown,
  redact: (text: string) => string,
): ComputerCall {
  const args: NonNullable<ComputerCall['args']> = {};
  const params = (input ?? {}) as Record<string, unknown>;
  for (const key of fields.get(name) ?? []) {
    const value = params[key];
    if (typeof value === 'string') args[key] = redact(value).slice(0, 512);
    else if (typeof value === 'number' || typeof value === 'boolean') args[key] = value;
  }
  if (
    ['browser', 'chrome', 'fetch_content'].includes(name) &&
    typeof params.url === 'string' &&
    URL.canParse(params.url)
  ) {
    const { hostname } = new URL(params.url);
    if (hostname) args.host = redact(hostname).slice(0, 255);
  }
  return { name: redact(name).slice(0, 160), ...(Object.keys(args).length && { args }) };
}
