import type { ApiSecret } from '../../shared/evil/secrets.ts';

export type SecretRequest = (
  secret: ApiSecret,
  value: string,
  path: string,
  signal: AbortSignal,
) => Promise<{ status: number; data: unknown }>;
