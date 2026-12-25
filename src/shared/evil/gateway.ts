import type { ConnectorPolicy } from './connectors.ts';
import { z } from 'zod';

const id = z.string().min(1).max(512);
export const gatewayIngress = z.strictObject({
  installation: id,
  network: id.optional(),
  identity: id,
  messageId: id,
  sender: id,
  kind: z.enum(['shared', 'direct']),
  conversation: id,
  thread: id.nullable(),
  targets: z.array(id).max(100),
  text: z.string().min(1).max(100_000),
});
export type GatewayIngress = z.infer<typeof gatewayIngress>;
export type GatewayBinding = {
  provider: string;
  installation: string;
  identity: string;
  nod: string;
  generation: string;
  revision: string;
  enabled: boolean;
  replyPolicy?: ConnectorPolicy['replyPolicy'];
  directMessages?: boolean;
  privateOwner?: string;
  channelSettings?: ConnectorPolicy['channelSettings'];
  publicPersona?: string;
  strictMentions?: boolean;
  allJoined?: boolean;
  everyone?: boolean;
  everyMessage?: boolean;
  users: string[];
  conversations: string[];
};
export type GatewayMessage = { role: 'external' | 'assistant'; text: string };
