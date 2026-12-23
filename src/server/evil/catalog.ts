import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { connectionCode } from '../../ports/integrations.ts';
import { serviceFailureReason } from '../analytics-connections.ts';
import { appRequestUrl } from '../app-requests.ts';
import type { createIntegrations } from '../integrations.ts';
import { permissionTarget } from './permissions.ts';

type Integrations = Awaited<ReturnType<typeof createIntegrations>>;
type Account = Awaited<ReturnType<Integrations['permissionAccounts']>>[number];
type Operation = {
  action: string;
  label: string;
  definition: unknown;
  pathId?: string;
  matches?: (prepared: Record<string, unknown>, details?: unknown) => boolean;
};

function operations(account: Account): Operation[] {
  if ('tools' in account)
    return account.tools.map(({ action, schema }) => ({
      action,
      label: action,
      definition: schema,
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
  return permissionTarget(
    account.connectionId,
    account.binding,
    JSON.stringify([operation.action, operation.pathId]),
    JSON.stringify(operation.definition),
  );
}

export function createPermissionCatalog(integrations: Integrations) {
  async function list() {
    const accounts = await integrations.permissionAccounts();
    return accounts.map((entry) => {
      const { account } = permissionTarget(entry.connectionId, entry.binding, 'account', 'account');
      const tools = operations(entry).map((operation) => ({
        tool: target(entry, operation).tool,
        label: operation.label,
      }));
      return { account, label: `${entry.label} · ${account.slice(0, 8)}`, tools };
    });
  }
  async function refresh() {
    const errors: string[] = [];
    function failed(source: string, error: unknown) {
      if (errors.length >= 10) return;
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
    await integrations.refreshPermissionTools(failed).catch((error) => failed('App', error));
    const catalog = await list().catch((error) => {
      failed('App', error);
      return [];
    });
    return { catalog, errors };
  }
  let refreshing: ReturnType<typeof refresh> | undefined;
  return {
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
    refresh() {
      return (refreshing ??= refresh().finally(() => {
        refreshing = undefined;
      }));
    },
    async identify(action: string, prepared: Record<string, unknown>, details?: unknown) {
      const { connectionId } = prepared;
      if (!z.uuid().safeParse(connectionId).success || typeof connectionId !== 'string') return;
      const accounts = await integrations.permissionAccounts(
        connectionId,
        action,
        typeof prepared.pathId === 'string' ? prepared.pathId : undefined,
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
