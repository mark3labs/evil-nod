import { ModelRequestError, type ModelFailure } from '../../ports/agent.ts';
import { ConnectorSetupError } from '../../ports/evil/connector-setup.ts';

const failures = {
  access: 'Access denied. Check the member, channel, DM and mention settings.',
  changed: 'The bot, access settings or conversation changed before delivery.',
  model: 'The model failed to produce a usable reply.',
  configuration: 'No model is configured for replies.',
  limit: 'The spending limit was reached before the reply could start.',
  trust: 'Trust could not verify permission to reply.',
  rule: 'Trust blocked this reply. Check for a missing or conflicting owner rule.',
  disabled: 'The saved reply policy is disabled.',
  verifying: 'Waiting to verify the Slack recipient before starting the reply.',
  waiting: 'Reply saved. Waiting for the connector before sending.',
  preflight: 'The connector could not verify the recipient before sending.',
  delivery: 'Delivery could not be confirmed. Check Slack before sending again.',
} as const;

const modelKinds = new Set<ModelFailure['kind']>([
  'authentication',
  'permission',
  'rate_limited',
  'timeout',
  'unavailable',
  'invalid_request',
  'unknown',
  'tools_unsupported',
  'quota_exhausted',
  'context_too_large',
  'output_limit',
  'invalid_tool_calls',
  'preparation_limit',
]);

function detail(cause: unknown) {
  if (cause instanceof ConnectorSetupError) return ' ' + cause.message;
  if (!(cause instanceof ModelRequestError) || !cause.failure) return '';
  const { kind, status } = cause.failure;
  const reason = modelKinds.has(kind) ? ` ${kind}` : '';
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
    ? `${reason} (HTTP ${status})`
    : reason;
}

export class GatewayError extends Error {
  constructor(reason: keyof typeof failures, cause?: unknown) {
    super(failures[reason] + detail(cause));
  }
}
