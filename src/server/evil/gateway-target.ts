import type { Pool, PoolClient } from 'pg';

export const primaryNod = '00000000-0000-0000-0000-000000000000';

export function gatewayBotId(nod: string) {
  return nod === primaryNod ? null : nod;
}

export async function activeTarget(client: Pool | PoolClient, owner: string, nod: string) {
  if (nod === primaryNod) return true;
  const result = await client.query(
    'SELECT 1 FROM bots WHERE owner_id=$1 AND id=$2 AND archived_at IS NULL FOR SHARE',
    [owner, nod],
  );
  return !!result.rowCount;
}
