import { z } from 'zod';
const id = z.string().min(1).max(512);
export const connectorPolicy = z.strictObject({
  botId: z.uuid(),
  enabled: z.boolean(),
  replyPolicy: z.enum(['automatic', 'rules', 'disabled']).optional(),
  conversations: z.array(id).max(500),
  users: z.array(id).max(500),
  directMessages: z.boolean(),
  privateOwnerDm: z.boolean().default(false),
  channelSettings: z
    .array(
      z.strictObject({ channel: id, webSearch: z.boolean(), persona: z.string().trim().max(2000) }),
    )
    .max(500)
    .optional(),
  publicPersona: z.string().trim().max(2000).optional(),
  mentions: z.boolean(),
  channels: z.enum(['joined', 'selected', 'none']).optional(),
  everyone: z.boolean().optional(),
  everyMessage: z.boolean().optional(),
});
export type ConnectorPolicy = z.infer<typeof connectorPolicy>;
export type ConnectorActivity = {
  connected: boolean;
  receivedAt?: number;
  repliedAt?: number;
  failedAt?: number;
  failure?: string;
};
export type ConnectorSummary = {
  activity?: ConnectorActivity;
  pendingReplies?: number;
  uncertainReplies?: number;
  blockedReplies?: number;
  provider: string;
  installation: string;
  identity: string | null;
  revision: string;
  policy: ConnectorPolicy;
  verifiedOwner: string | null;
  available: boolean;
  unavailableReason: string | null;
};
