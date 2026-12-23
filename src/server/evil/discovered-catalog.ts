import type { Pool } from 'pg';
import type { AccountRow } from '../discovered-connections.ts';
import type { DiscoveredTool, DiscoveredCatalog } from '../../ports/discovered.ts';

type Path = AccountRow['paths'][number];
export function createDiscoveredCatalog(source: {
  rows(connectionId?: string): Promise<AccountRow[]>;
  catalog(
    row: AccountRow,
    path: Extract<Path, { kind: 'mcp' }>,
    signal: AbortSignal,
    mode?: 'refresh',
  ): Promise<DiscoveredCatalog>;
  name(service: string): string | undefined;
  pool: Pool;
  owner: string;
  catalogMs: number;
  catalogKey(row: AccountRow, path: Path): string;
  cached(key: string): { at: number; current?: DiscoveredCatalog } | undefined;
  error(message: string, status: number): Error;
}) {
  const { pool, owner, catalogMs, catalogKey, catalog, error } = source;
  async function refreshPermissionTools(
    connectionId: string,
    expected: string,
    signal: AbortSignal,
  ) {
    const [row] = await source.rows(connectionId);
    if (!row || JSON.stringify([row.account_id, row.paths]) !== expected)
      throw error('This connected account changed.', 409);
    let failure: unknown;
    for (const path of row.paths) {
      if (path.kind !== 'mcp') continue;
      signal.throwIfAborted();
      try {
        const key = catalogKey(row, path);
        const pending = catalog(row, path, signal, 'refresh');
        const entry = source.cached(key);
        const { tools } = await pending;
        signal.throwIfAborted();
        if (!entry || source.cached(key) !== entry) throw error('The tool catalog changed.', 409);
        const at = entry.at;
        const saved = await pool.query(
          `UPDATE discovered_connections SET permission_tools=permission_tools || $5::jsonb
         WHERE owner_id=$1 AND id=$2 AND account_id=$3 AND paths=$4::jsonb AND NOT reconnect_required`,
          [
            owner,
            row.id,
            row.account_id,
            JSON.stringify(row.paths),
            { [path.id]: { binding: key, at, definition: JSON.stringify(tools) } },
          ],
        );
        if (!saved.rowCount)
          throw Object.assign(error('This connected account changed.', 409), { notRun: true });
      } catch (cause) {
        failure ??= cause;
      }
    }
    if (failure) throw failure;
  }
  async function permissionAccounts(connectionId?: string, pathId?: string) {
    const rows = await source.rows(connectionId);
    const row = rows[0];
    if (connectionId && pathId && row) {
      const path = row.paths.find((item) => item.id === pathId);
      if (path?.kind === 'mcp') await catalog(row, path, AbortSignal.timeout(15_000));
    }
    return rows.map((row) => ({
      connectionId: row.id,
      binding: JSON.stringify([row.account_id, row.paths]),
      label: [row.display_name ?? source.name(row.service) ?? row.name, row.account_name]
        .filter(Boolean)
        .join(' · '),
      paths: row.paths.map((path) => {
        const key = catalogKey(row, path);
        const cached = source.cached(key);
        const saved = row.permission_tools[path.id];
        if (
          !connectionId &&
          !cached?.current &&
          saved?.binding === key &&
          saved.at <= Date.now() &&
          Date.now() - saved.at < catalogMs
        )
          return { path, tools: JSON.parse(saved.definition) as DiscoveredTool[] };
        const tools =
          cached && Date.now() - cached.at < catalogMs ? cached.current?.tools : undefined;
        return { path, tools: tools ?? [] };
      }),
    }));
  }

  return { permissionAccounts, refreshPermissionTools };
}
