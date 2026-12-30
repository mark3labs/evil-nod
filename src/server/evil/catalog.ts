import { secretMethods, type ApiSecret } from '../../shared/evil/secrets.ts';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { connectionCode } from '../../ports/integrations.ts';
import { serviceFailureReason } from '../analytics-connections.ts';
import { abortable } from '../../shared/abortable.ts';
import { appRequestUrl } from '../app-requests.ts';
import type { createIntegrations } from '../integrations.ts';
import type { TurnRef } from '../thread.ts';
import { permissionTarget } from './permissions.ts';

type Integrations = Awaited<ReturnType<typeof createIntegrations>>;
type Account = Awaited<ReturnType<Integrations['permissionAccounts']>>[number];
type Operation = {
  action: string;
  label: string;
  definition?: unknown;
  fingerprint?: string;
  pathId?: string;
  matches?: (prepared: Record<string, unknown>, details?: unknown) => boolean;
};

function operations(account: Account): Operation[] {
  if ('tools' in account)
    return account.tools.map(({ action, fingerprint }) => ({
      action,
      label: action,
      fingerprint,
    }));
  return account.paths.flatMap(({ path, tools }, index): Operation[] => {
    const pathId = path.id;
    const prefix = account.paths.length > 1 ? `Path ${index + 1} · ` : '';
    if (path.kind === 'cli') {
      if (!path.testArgv?.length || !path.source || !path.env) return [];
      return [
        {
          action: 'CONNECTED_CLI',
          pathId,
          label: `${prefix}CLI connection check`,
          definition: path,
          matches: (args) =>
            isDeepStrictEqual(args.argv, path.testArgv) &&
            (args.timeoutSeconds === undefined || args.timeoutSeconds === path.testTimeoutSeconds),
        },
      ];
    }
    if (path.kind === 'http') {
      if (!path.testPath) return [];
      const method = path.testMethod ?? 'GET';
      const url = appRequestUrl(path.endpoint, path.testPath);
      const request = { method, url, ...(method === 'POST' ? { body: path.testBody } : {}) };
      return [
        {
          action: 'CONNECTED_HTTP',
          pathId,
          label: `${prefix}HTTP ${method} connection check`,
          definition: path,
          matches: (args, details) =>
            args.method === method &&
            args.path === path.testPath &&
            isDeepStrictEqual(args.body, path.testBody) &&
            (details === undefined ||
              (details !== null &&
                typeof details === 'object' &&
                'request' in details &&
                isDeepStrictEqual(details.request, request))),
        },
      ];
    }
    const names = new Set<string>();
    const duplicates = new Set<string>();
    for (const { name } of tools) {
      if (names.has(name)) duplicates.add(name);
      names.add(name);
    }
    return tools.flatMap((tool): Operation[] => {
      if (
        duplicates.has(tool.name) ||
        typeof tool.name !== 'string' ||
        /[\p{C}\p{Zl}\p{Zp}]/u.test(tool.name) ||
        !tool.name.trim() ||
        tool.name.length > 150 ||
        tool.name.includes('[redacted]') ||
        !tool.inputSchema ||
        typeof tool.inputSchema !== 'object' ||
        Array.isArray(tool.inputSchema)
      )
        return [];
      return [
        {
          action: 'CONNECTED_MCP_CALL',
          pathId,
          label: `${prefix}MCP · ${tool.name}`,
          definition: tool,
          matches: (args, details) =>
            args.tool === tool.name &&
            (details === undefined ||
              (details !== null &&
                typeof details === 'object' &&
                'tool' in details &&
                isDeepStrictEqual(details.tool, tool))),
        },
      ];
    });
  });
}

function target(account: Account, operation: Operation) {
  if (operation.fingerprint)
    return {
      account: permissionTarget(account.connectionId, account.binding, 'account', 'account')
        .account,
      tool: operation.fingerprint,
    };
  return permissionTarget(
    account.connectionId,
    account.binding,
    JSON.stringify([operation.action, operation.pathId]),
    JSON.stringify(operation.definition),
  );
}

export function createPermissionCatalog(
  integrations: Integrations,
  secrets?: { list(): Promise<ApiSecret[]> },
) {
  function secretTarget(secret: ApiSecret, method: string) {
    const connectionId = 'evil.secret.' + secret.id;
    const binding = secret.version;
    return {
      ...permissionTarget(connectionId, binding, method, 'evil.secret.json.v1'),
      connectionId,
      binding,
    };
  }
  async function secretEntries() {
    return ((await secrets?.list()) ?? []).map((secret) => ({
      account: secretTarget(secret, 'GET').account,
      label: `API secret · ${secret.name} · ${secret.origin}`,
      tools: secretMethods.map((method) => ({
        tool: secretTarget(secret, method).tool,
        label: `${method} · all paths`,
      })),
    }));
  }
  function accountId(entry: Account) {
    return permissionTarget(entry.connectionId, entry.binding, 'account', 'account').account;
  }
  async function list() {
    const accounts = await integrations.permissionAccounts();
    return [
      ...(await secretEntries()),
      ...accounts.map((entry) => {
        const account = accountId(entry);
        const tools = operations(entry).map((operation) => ({
          tool: target(entry, operation).tool,
          label: operation.label,
        }));
        return { account, label: `${entry.label} · ${account.slice(0, 8)}`, tools };
      }),
    ];
  }
  async function refresh(selected?: string) {
    const errors: string[] = [];
    function failed(source: string, error: unknown) {
      const fields = Object(error);
      const status = [fields.upstreamStatus, fields.status, fields.statusCode].find(
        (value) => Number.isInteger(value) && value >= 100 && value <= 599,
      );
      const reason =
        connectionCode(fields.code) ??
        serviceFailureReason({ status, reason: fields.reason, name: fields.name });
      const details = [reason === 'unknown' ? undefined : reason, status && `HTTP ${status}`]
        .filter(Boolean)
        .join(', ');
      errors.push(`${source} tool discovery failed${details ? ` (${details})` : ''}.`);
    }
    const accounts = (await integrations.permissionAccounts()).filter(
      (entry) => !selected || accountId(entry) === selected,
    );
    if (
      selected &&
      !accounts.length &&
      !(await secretEntries()).some((entry) => entry.account === selected)
    )
      throw Object.assign(new Error('This connected account changed. Reload permissions.'), {
        statusCode: 409,
      });
    const queue = accounts.values();
    const deadline = AbortSignal.timeout(45_000);
    async function worker() {
      for (const entry of queue) {
        const signal = AbortSignal.any([deadline, AbortSignal.timeout(15_000)]);
        try {
          signal.throwIfAborted();
          await abortable(integrations.refreshPermissionTools(entry, signal), signal);
        } catch (error) {
          failed(`${entry.label} · ${accountId(entry).slice(0, 8)}`, error);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, accounts.length) }, worker));
    const catalog = await list().catch((error) => {
      failed('App', error);
      return [];
    });
    return { catalog, errors };
  }
  let refreshing: { selected?: string; result: ReturnType<typeof refresh> } | undefined;
  return {
    secretTarget,
    async unlisted(connectionId: string, action: string) {
      if (!z.uuid().safeParse(connectionId).success) return;
      const binding = await integrations.binding(connectionId);
      if (binding)
        return {
          ...permissionTarget(connectionId, binding, action, 'unlisted'),
          binding,
          connectionId,
        };
    },
    list,
    refresh(selected?: string) {
      if (refreshing) {
        if (refreshing.selected === selected) return refreshing.result;
        throw Object.assign(new Error('Another tool refresh is in progress.'), { statusCode: 409 });
      }
      const result = refresh(selected).finally(() => {
        refreshing = undefined;
      });
      refreshing = { selected, result };
      return result;
    },
    async identify(
      action: string,
      prepared: Record<string, unknown>,
      details?: unknown,
      turn?: TurnRef | false,
    ) {
      if (action === 'NOD_secret_request') {
        const secret = (await secrets?.list())?.find(
          (item) => item.id === prepared.id && item.version === prepared.version,
        );
        const method = secretMethods.find((item) => item === prepared.method);
        return secret && method ? secretTarget(secret, method) : undefined;
      }
      const { connectionId } = prepared;
      if (!z.uuid().safeParse(connectionId).success || typeof connectionId !== 'string') return;
      const accounts = await integrations.permissionAccounts(
        connectionId,
        action,
        typeof prepared.pathId === 'string' ? prepared.pathId : undefined,
        turn,
      );
      const [entry] = accounts;
      if (accounts.length !== 1 || !entry || entry.connectionId !== connectionId) return;
      const { binding } = entry;
      if (
        details !== undefined &&
        (!details ||
          typeof details !== 'object' ||
          !('verifiedBinding' in details) ||
          details.verifiedBinding !== binding)
      )
        return;
      const matches = operations(entry).filter(
        (op) =>
          op.action === action &&
          (op.pathId === undefined || op.pathId === prepared.pathId) &&
          (!op.matches || op.matches(prepared, details)),
      );
      if (matches.length !== 1) return;
      return { ...target(entry, matches[0]!), binding, connectionId };
    },
  };
}
