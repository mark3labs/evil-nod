import { ConnectorSetupError } from '../../ports/evil/connector-setup.ts';

const failures = {
  access: 'Access denied. Check the member, channel, DM and mention settings.',
  changed: 'The bot, access settings or conversation changed before delivery.',
  model: 'The model failed to produce a usable reply.',
  configuration: 'No model is configured for replies.',
  limit: 'The spending limit was reached before the reply could start.',
  trust: 'Trust could not verify permission to reply.',
  rule: 'Trust blocked this reply. Check for a missing or conflicting owner rule.',
  delivery: 'Delivery could not be confirmed. Check Slack before sending again.',
} as const;

export class GatewayError extends Error {
  constructor(reason: keyof typeof failures, cause?: unknown) {
    super(failures[reason] + (cause instanceof ConnectorSetupError ? ' ' + cause.message : ''));
  }
}
