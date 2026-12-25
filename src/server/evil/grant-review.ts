import type { AppPermission } from './review.ts';
import type { TrustBasis } from '../trust-basis.ts';

export function permissionBypass(
  permission: AppPermission | undefined,
  action: string,
  change: boolean,
): boolean {
  return Boolean(
    permission?.policy === 'auto' &&
    permission.known &&
    !change &&
    (!action.startsWith('NOD_') ||
      (action === 'NOD_secret_request' && permission.connectionId.startsWith('evil.secret.'))),
  );
}

export function allowedPolicy(permission: AppPermission, basis: TrustBasis, bypassed = false) {
  const scope = permission.source === 'account' ? 'app' : permission.source;
  if (bypassed) return `Allowed by Evil Settings: ${scope} grant`;
  const authority = {
    read: 'read',
    message: 'owner message',
    rule: 'owner rule',
    standing: 'standing instruction',
    schedule: 'schedule instruction',
    scheduleApproval: 'schedule approval',
    approved: 'confirmation',
  }[basis.kind];
  return `Allowed by review: ${authority}`;
}
