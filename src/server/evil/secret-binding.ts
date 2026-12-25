import type { ApiSecret } from '../../shared/evil/secrets.ts';

export function apiSecretBinding(owner: string, secret: ApiSecret | Record<string, string>) {
  return [
    'evil-api-secret-v1',
    owner,
    secret.id,
    secret.version,
    secret.name,
    secret.origin,
    secret.header,
    String(secret.bearer),
  ];
}
