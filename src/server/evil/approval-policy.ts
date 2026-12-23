import type { Pool, PoolClient } from 'pg';
import { createPermissionStore, permissionScope } from './permissions.ts';

export function actionDetails(details: Record<string, unknown>, formatting = false) {
  const copy = { ...details };
  delete copy.permissionScope;
  delete copy.permissionTarget;
  delete copy.permissionRevision;
  if (formatting) delete copy.permissionAccount;
  return copy;
}

export function createApprovalPolicy(pool: Pool, ownerId: string) {
  const store = createPermissionStore(pool, ownerId);
  async function recordConfirmation(
    client: PoolClient,
    details: Record<string, unknown> | null,
    policy: string,
  ) {
    if (!details?.permissionScope) return;
    const scope = permissionScope.safeParse(details.permissionScope);
    if (scope.success) await store.record(client, { ...scope.data, policy });
  }

  async function validatePermission(client: PoolClient, details: Record<string, unknown> | null) {
    if (!details || !('permissionRevision' in details)) return;
    const revision = details.permissionRevision;
    if (revision !== null && typeof revision !== 'string')
      throw Object.assign(new Error('Invalid app permission revision.'), { notRun: true });
    await store.validate(client, revision);
  }
  return { recordConfirmation, validatePermission };
}
