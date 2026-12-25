import { ConnectorSetupError } from '../../ports/evil/connector-setup.ts';
import { GatewayError } from './gateway-error.ts';
import type { PoolClient } from 'pg';
import type { GatewayProvider, GatewayRuntime } from '../../ports/evil/gateway.ts';
import {
  gatewayIngress,
  type GatewayBinding,
  type GatewayIngress,
} from '../../shared/evil/gateway.ts';
import type { GatewayStore } from './gateway-store.ts';

function transient(error: unknown) {
  return (
    error instanceof ConnectorSetupError &&
    (error.code === 'transport_error' ||
      error.code === 'ratelimited' ||
      error.code === 'not_running' ||
      error.status === 429 ||
      (error.status ?? 0) >= 500)
  );
}

type Current = <T>(operation: (client: PoolClient) => Promise<T>) => Promise<T>;
export type PrivateDm = (
  input: Parameters<GatewayRuntime['respond']>[0],
  check: () => Promise<void>,
) => Promise<string>;
export type GatewayAuthorization = {
  id: string;
  turnId: string;
  nod: string;
  replyPolicy: NonNullable<GatewayBinding['replyPolicy']>;
  delivery: Delivery;
  channelAccess?: { joined: boolean; verifiedMember: boolean; trigger: string };
};
type Delivery = Parameters<GatewayProvider['prepareDelivery']>[0];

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
  privateDm?: PrivateDm;
  enqueue(client: PoolClient, item: { id: string; sessionId: string; nod: string }): Promise<void>;
  connected?(): boolean;
  authorize(input: GatewayAuthorization): Promise<false | ((client: PoolClient) => Promise<void>)>;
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
      firstAttempt?: boolean;
      deferred?(error: GatewayError): void;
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
      let text = initial.reply;
      if (text === null) {
        input.stage?.('model');
        const request = {
          text: initial.event.text,
          transcript: initial.transcript,
          sessionId,
          turnId,
          signal,
        };
        const check = async () => {
          if (!provider.verifyRecipient) throw new GatewayError('preflight');
          await provider.verifyRecipient(initial.event, signal);
          const valid = await current((client) =>
            store.load(client, id, sessionId, nod, 'pending'),
          );
          if (
            !valid ||
            valid.privateDm !== initial.privateDm ||
            valid.webSearch !== initial.webSearch ||
            options.connected?.() === false
          )
            throw new GatewayError('changed');
        };
        if (initial.privateDm) {
          if (!options.privateDm) throw new GatewayError('preflight');
          input.stage?.('delivery');
          try {
            await check();
          } catch (error) {
            signal.throwIfAborted();
            if (!input.firstAttempt || !transient(error)) throw error;
            input.deferred?.(new GatewayError('verifying', error));
            return 'deferred' as const;
          }
          input.stage?.('model');
          text = await options.privateDm(request, check);
        } else
          text = await runtime.respond({
            ...request,
            publicPersona: initial.publicPersona,
            checkWebSearch: initial.webSearch ? check : undefined,
          });
        signal.throwIfAborted();
        if (typeof text !== 'string' || !text.trim() || text.length > 100_000)
          throw new Error('Gateway runtime returned an invalid response.');
        const reply = text;
        const prepared = await current(async (client) => {
          if (!(await store.load(client, id, sessionId, nod, 'pending'))) return false;
          return store.prepare(client, id, reply);
        });
        if (!prepared) return false;
      }
      if (options.connected?.() === false) return 'deferred' as const;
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
        id,
        replyPolicy: initial.replyPolicy,
        turnId,
        nod,
        delivery,
        channelAccess: initial.channelAccess,
      });
      if (!validate) throw new GatewayError('rule');
      if (options.connected?.() === false) return 'deferred' as const;
      input.stage?.('delivery');
      let send;
      try {
        send = await provider.prepareDelivery(delivery);
      } catch (error) {
        signal.throwIfAborted();
        if (options.connected?.() === false || transient(error)) {
          input.deferred?.(new GatewayError('waiting', error));
          return 'deferred' as const;
        }
        throw new GatewayError('preflight', error);
      }
      if (options.connected?.() === false) return 'deferred' as const;
      const attempted = await current(async (client) => {
        const valid = await store.load(client, id, sessionId, nod, 'pending');
        if (
          !valid ||
          valid.reply !== text ||
          valid.provider !== provider.id ||
          !supportsGatewayIngress(provider, valid.event)
        )
          return false;
        signal.throwIfAborted();
        await validate(client);
        if (options.connected?.() === false) return 'deferred' as const;
        return store.markAttempt(client, id);
      });
      if (attempted !== true) return attempted;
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
        if ((await send()) === 'not-started') {
          await store.deferAttempt(client, id, text);
          return 'deferred' as const;
        }
        signal.throwIfAborted();
        await store.finish(client, id, text);
        return true;
      });
    },
  };
}
