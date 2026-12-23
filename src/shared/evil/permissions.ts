import { z } from 'zod';

const policy = z.enum(['standard', 'auto', 'ask', 'deny']);
const override = policy.or(z.literal('inherit'));
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);

export const permissionSettings = z.strictObject({
  policy,
  contexts: z.strictObject({
    conversation: z.boolean(),
    task: z.boolean(),
    schedule: z.boolean(),
    background: z.boolean(),
  }),
  accounts: z.record(
    fingerprint,
    z.strictObject({
      policy: override,
      tools: z.record(fingerprint, override),
    }),
  ),
});

export type PermissionSettings = z.infer<typeof permissionSettings>;
export type PermissionContext = keyof PermissionSettings['contexts'];

export function defaultPermissions(): PermissionSettings {
  return {
    policy: 'standard',
    contexts: { conversation: true, task: true, schedule: false, background: false },
    accounts: {},
  };
}
