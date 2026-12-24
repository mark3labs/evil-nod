import { GatewayError } from './gateway-error.ts';
import type { PoolClient } from 'pg';
import type { GatewayProvider, GatewayRuntime } from '../../ports/evil/gateway.ts';
import { gatewayIngress, type GatewayIngress } from '../../shared/evil/gateway.ts';
import type { GatewayStore } from './gateway-store.ts';

type Current = <T>(operation: (client: PoolClient) => Promise<T>) => Promise<T>;
type Delivery = {
  installation: string;
  identity: string;
  kind: 'shared' | 'direct';
  conversation: string;
  thread: string | null;
  participant: string | null;
  text: string;
  signal: AbortSignal;
};

export function supportsGatewayIngress(provider: GatewayProvider, event: GatewayIngress) {
  const cap = provider.capabilities;
  if (!cap.messages || (event.thread !== null && !cap.threads)) return false;
  if (event.kind === 'shared') {
    return (
      cap.shared &&
      cap.mentions &&
      cap.threads &&
      ((event.targets.length === 0 && !!event.thread) ||
        (event.targets.length === 1 && event.targets[0] === event.identity))
    );
  }
  return (
    cap.directMessages &&
    (event.targets.length === 0 ||
      (event.targets.length === 1 && event.targets[0] === event.identity))
  );
}

export function createGateway(options: {
  revision?: string;
  store: GatewayStore;
  provider: GatewayProvider;
  runtime: GatewayRuntime;
  enqueue(client: PoolClient, item: { id: string; sessionId: string; nod: string }): Promise<void>;
  authorize(input: {
    turnId: string;
    nod: string;
    delivery: Delivery;
    channelAccess?: { joined: boolean; verifiedMember: boolean; trigger: string };
  }): Promise<false | ((client: PoolClient) => Promise<void>)>;
}) {
  const { store, provider, runtime, enqueue, authorize } = options;
  async function accept(received: GatewayIngress) {
    const parsed = gatewayIngress.safeParse(received);
    if (!parsed.success) return 'invalid' as const;
    if (!supportsGatewayIngress(provider, parsed.data)) return 'unsupported' as const;
    return store.intake(provider.id, parsed.data, enqueue, options.revision);
  }
  return {
    accept,
    async ingress(input: { headers: Readonly<Record<string, string>>; body: Uint8Array }) {
      const received = await provider.authenticate(input);
      if (!received) return 'unauthenticated' as const;
      return accept(received);
    },
    async process(input: {
      id: string;
      sessionId: string;
      nod: string;
      turnId: string;
      signal: AbortSignal;
      current: Current;
      stage?(stage: 'model' | 'trust' | 'delivery'): void;
    }) {
      const { id, sessionId, nod, turnId, signal, current } = input;
      signal.throwIfAborted();
      const initial = await current((client) => store.load(client, id, sessionId, nod, 'pending'));
      if (
        !initial ||
        (options.revision && options.revision !== initial.revision) ||
        initial.provider !== provider.id ||
        !supportsGatewayIngress(provider, initial.event)
      )
        return false;
      input.stage?.('model');
      const text = await runtime.respond({
        text: initial.event.text,
        transcript: initial.transcript,
        sessionId,
        turnId,
        signal,
      });
      signal.throwIfAborted();
      if (typeof text !== 'string' || !text.trim() || text.length > 100_000)
        throw new Error('Gateway runtime returned an invalid response.');
      const event = initial.event;
      const delivery: Delivery = {
        installation: event.installation,
        identity: event.identity,
        kind: event.kind,
        conversation: event.conversation,
        thread: event.thread,
        participant: event.sender,
        text,
        signal,
      };
      input.stage?.('trust');
      const validate = await authorize({
        turnId,
        nod,
        delivery,
        channelAccess: initial.channelAccess,
      });
      if (!validate) throw new GatewayError('rule');
      const attempted = await current(async (client) => {
        const valid = await store.load(client, id, sessionId, nod, 'pending');
        if (
          !valid ||
          valid.provider !== provider.id ||
          !supportsGatewayIngress(provider, valid.event)
        )
          return false;
        signal.throwIfAborted();
        await validate(client);
        return store.markAttempt(client, id);
      });
      if (!attempted) return false;
      return current(async (client) => {
        const valid = await store.load(client, id, sessionId, nod, 'attempting');
        if (
          !valid ||
          valid.provider !== provider.id ||
          !supportsGatewayIngress(provider, valid.event)
        )
          return false;
        signal.throwIfAborted();
        await validate(client);
        input.stage?.('delivery');
        await provider.deliver(delivery);
        signal.throwIfAborted();
        await store.finish(client, id, text);
        return true;
      });
    },
  };
}
