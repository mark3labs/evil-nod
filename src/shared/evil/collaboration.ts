import { z } from 'zod';

const mode = z.enum(['automatic', 'ask', 'disabled']);
export type Mode = z.infer<typeof mode>;

export const collaborationRule = z.strictObject({
  from: z.uuid().toLowerCase(),
  to: z.uuid().toLowerCase(),
  message: mode.default('ask'),
  task: mode.default('ask'),
});

export type CollaborationRule = z.infer<typeof collaborationRule>;

export type CollaborationEvent = {
  id: string;
  group: string;
  from: string;
  to: string;
  body: string;
  createdAt: string;
  taskId: string | null;
  sentId: string;
  receivedId: string;
};

export type Collaboration = {
  revision: string | null;
  rules: CollaborationRule[];
  events: CollaborationEvent[];
};
