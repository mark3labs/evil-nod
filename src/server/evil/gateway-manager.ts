import { EventEmitter, once } from 'node:events';
import type { Pool } from 'pg';
import type { GatewayFactory, GatewayListener, GatewayRuntime } from '../../ports/evil/gateway.ts';
import { primaryNod } from './gateway-target.ts';
import { GatewayError } from './gateway-error.ts';
import type { ConnectorActivity, ConnectorSummary } from '../../shared/evil/connectors.ts';
import type { ThreadDependencies } from '../thread.ts';
import type { createConnectorSettings } from './connectors.ts';
import { createGatewayStore } from './gateway-store.ts';
import { createGateway } from './gateway.ts';
import { ConnectorSetupError } from '../../ports/evil/connector-setup.ts';

type Options = Parameters<typeof createGateway>[0];
type Entry = {
  revision: string;
  activity: ConnectorActivity;
  listener?: GatewayListener;
  error?: string;
  attempts: number;
  next: number;
};
function failure(entry: Entry, message: string) {
  entry.activity.failure = message;
  entry.activity.failedAt = Date.now();
}
const key = (provider: string, installation: string) => JSON.stringify([provider, installation]);
export async function createGatewayManager(options: {
  pool: Pool;
  owner: string;
  settings: ReturnType<typeof createConnectorSettings>;
  factories: Map<string, GatewayFactory>;
  runtime: GatewayRuntime;
  modelBlock?(): Promise<'configuration' | 'limit' | undefined>;
  enqueue: Options['enqueue'];
  authorize: (
    threadId: string,
    provider: string,
    input: Parameters<Options['authorize']>[0],
  ) => ReturnType<Options['authorize']>;
  admit(work: () => Promise<void>): Promise<void> | undefined;
}) {
  const { pool, owner, settings, enqueue, runtime } = options;
  const store = createGatewayStore(pool, owner, settings.resolve);
  await store.initialize();
  const entries = new Map<string, Entry>();
  const changes = new EventEmitter();
  let closed = false;
  const stop = async (entry: Entry) => {
    const listener = entry.listener;
    entry.listener = undefined;
    await listener?.stop().catch(() => {});
  };
  async function connect(item: ConnectorSummary, entry: Entry) {
    const { provider, installation, revision, identity } = item;
    const factory = options.factories.get(provider);
    if (!factory || !identity) return;
    const current = () => !closed && entries.get(key(provider, installation)) === entry;
    const failed = (error: unknown) => {
      entry.error =
        error instanceof ConnectorSetupError
          ? error.message
          : 'Connector startup failed: transport unavailable.';
      entry.activity.connected = false;
      failure(entry, entry.error);
      entry.next =
        Date.now() +
        Math.min(60000, 1000 * 2 ** Math.min(6, entry.attempts++)) * (0.5 + Math.random() / 2);
    };
    try {
      await settings.withRuntimeConfig(
        provider,
        installation,
        revision,
        async ({ credentials }) => {
          if (!current()) return;
          const listener = factory({
            credentials,
            onError: failed,
            onIngress: async (event) => {
              if (
                !current() ||
                entry.listener !== listener ||
                event.installation !== installation ||
                event.identity !== identity
              )
                return;
              const pending = options.admit(async () => {
                entry.activity.receivedAt = Date.now();
                if (event.kind === 'direct' && /^[A-Za-z0-9_-]{32}$/.test(event.text)) {
                  await settings.handleLink(
                    provider,
                    installation,
                    event.sender,
                    event.text,
                    revision,
                  );
                  return;
                }
                if (!item.policy.enabled || !item.verifiedOwner) return;
                if (item.policy.replyPolicy === 'disabled') {
                  if (event.kind === 'direct' || event.targets.includes(event.identity))
                    failure(entry, new GatewayError('disabled').message);
                  return;
                }
                const result = await gateway.accept(event);
                if (
                  result !== 'accepted' &&
                  result !== 'duplicate' &&
                  (event.kind === 'direct' || event.targets.includes(event.identity))
                )
                  failure(entry, new GatewayError('access').message);
              });
              if (!pending) throw new Error('Gateway intake paused.');
              await pending;
            },
          });
          const gateway = createGateway({
            store,
            revision,
            provider: listener,
            enqueue,
            runtime,
            authorize: async () => false,
          });
          entry.listener = listener;
          await listener.start();
          if (!current()) await stop(entry);
          else if (!entry.error) {
            entry.activity.connected = true;
            changes.emit('change');
          }
        },
      );
    } catch (error) {
      failed(error);
      await stop(entry);
    }
  }
  let reconciling = false;
  async function reconcile() {
    if (closed || reconciling) return;
    reconciling = true;
    try {
      const items = await settings.list();
      if (closed) return;
      for (const [id, entry] of entries) {
        if (
          !items.some(
            (i) => key(i.provider, i.installation) === id && i.revision === entry.revision,
          )
        ) {
          entries.delete(id);
          await stop(entry);
        }
      }
      for (const item of items) {
        const id = key(item.provider, item.installation);
        const previous = entries.get(id);
        if (previous && (!previous.error || Date.now() < previous.next)) continue;
        if (previous) await stop(previous);
        if (closed) return;
        const entry = {
          activity: { ...previous?.activity, connected: false },
          revision: item.revision,
          attempts: previous?.attempts ?? 0,
          next: 0,
        };
        entries.set(id, entry);
        void connect(item, entry);
      }
    } finally {
      reconciling = false;
      changes.emit('change');
    }
  }
  const run: NonNullable<ThreadDependencies['runGatewayTurn']> = async (
    turn,
    signal,
    current,
    privateDm,
  ) => {
    const id = turn.sourceId.slice('evil.gateway:'.length);
    const nod = turn.botId ?? primaryNod;
    while (true) {
      signal.throwIfAborted();
      const work = await current((client) =>
        store.load(client, id, turn.sessionId, nod, 'pending'),
      );
      if (!work || !options.factories.has(work.provider)) return false;
      if (closed) return work.reply !== null ? 'deferred' : false;
      const route = key(work.provider, work.event.installation);
      const entry = entries.get(route);
      if (entry && entry.revision !== work.revision)
        return work.reply !== null ? 'deferred' : false;
      if (!entry?.activity.connected || !entry.listener || entry.error) {
        if (work.reply !== null) return 'deferred';
        await once(changes, 'change', { signal });
        continue;
      }
      const unavailable = new Error('Gateway listener changed before model start.');
      const gateway = createGateway({
        store,
        revision: entry.revision,
        provider: entry.listener,
        privateDm,
        connected: () =>
          !closed && entries.get(route) === entry && !!entry.listener && !entry.error,
        runtime: {
          respond(input) {
            signal.throwIfAborted();
            if (closed || entries.get(route) !== entry || entry.error || !entry.listener)
              throw unavailable;
            return runtime.respond(input);
          },
        },
        enqueue,
        authorize: (input) => options.authorize(turn.threadId, work.provider, input),
      });
      let stage: 'model' | 'trust' | 'delivery' | 'changed' = 'changed';
      try {
        const blocked = work.reply === null && (await options.modelBlock?.());
        if (blocked) throw new GatewayError(blocked);
        const result = await gateway.process({
          firstAttempt: turn.firstAttempt,
          deferred: (error) => failure(entry, error.message),
          stage: (value) => {
            stage = value;
          },
          id,
          sessionId: turn.sessionId,
          nod,
          turnId: turn.id,
          signal,
          current,
        });
        if (result === 'deferred') return result;
        if (!result) throw new GatewayError('changed');
        entry.activity.repliedAt = Date.now();
        return true;
      } catch (error) {
        if (error === unavailable) continue;
        if (signal.aborted) throw error;
        const problem = error instanceof GatewayError ? error : new GatewayError(stage, error);
        failure(entry, problem.message);
        await current((client) => store.block(client, id));
        throw problem;
      }
    }
  };
  const refresh = () => void reconcile().catch(() => {});
  const timer = setInterval(refresh, 3000);
  timer.unref();
  refresh();
  return {
    run,
    recover: store.recover,
    counts: store.counts,
    status(provider: string, installation: string, revision: string) {
      const entry = entries.get(key(provider, installation));
      return entry?.revision === revision ? { ...entry.activity } : undefined;
    },
    async close() {
      closed = true;
      changes.emit('change');
      clearInterval(timer);
      await Promise.all([...entries.values()].map(stop));
      entries.clear();
    },
  };
}
