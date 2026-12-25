import type { ApiSecret } from '../../shared/evil/secrets.ts';

export type SecretRequest = (
  secret: ApiSecret,
  value: string,
  path: string,
  signal: AbortSignal,
  method?: string,
  body?: string,
) => Promise<{ status: number; data: unknown }>;
