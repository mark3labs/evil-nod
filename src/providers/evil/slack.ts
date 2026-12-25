import { LogLevel, SocketModeClient } from '@slack/socket-mode';
import {
  ConnectorSetupError,
  type ConnectorSetupProvider,
} from '../../ports/evil/connector-setup.ts';
import type { GatewayIngress, GatewayProvider } from '../../ports/evil/gateway.ts';

type Json = Record<string, unknown>;
type Identity = { team: string; user: string; bot: string; app: string };
const installation = (identity: Identity) => `${identity.team}:${identity.app}`;
type Kind = 'shared' | 'direct';
const obj = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= 512 ? v : null;
const codes = new Set([
  'invalid_auth',
  'not_authed',
  'account_inactive',
  'token_revoked',
  'missing_scope',
  'not_in_channel',
  'channel_not_found',
  'user_not_found',
  'bot_not_found',
  'ratelimited',
  'restricted_action',
  'is_archived',
  'invalid_arguments',
  'not_allowed_token_type',
  'invalid_app_token',
  'not_allowed',
  'no_permission',
]);

export class SlackError extends ConnectorSetupError {
  constructor(operation: string, reason: string) {
    const match = /^http_(\d{3})$/.exec(reason);
    super(operation, match ? 'http_error' : reason, match ? Number(match[1]) : undefined);
    this.name = 'SlackError';
  }
}

export class SlackWebApi {
  constructor(
    private readonly token: string,
    private readonly baseUrl = 'https://slack.com/api/',
  ) {}
  async call(method: string, args: Json = {}, signal?: AbortSignal): Promise<Json> {
    const json = method === 'chat.postMessage';
    let response: Response;
    try {
      response = await fetch(new URL(method, this.baseUrl), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded',
        },
        body: json
          ? JSON.stringify(args)
          : new URLSearchParams(Object.entries(args).map(([key, value]) => [key, String(value)])),
        redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]),
      });
    } catch {
      throw new SlackError(method, signal?.aborted ? 'aborted' : 'transport_error');
    }
    if (!response.ok) throw new SlackError(method, `http_${response.status}`);
    let result: Json;
    try {
      result = obj(await response.json());
    } catch {
      throw new SlackError(method, 'invalid_response');
    }
    if (result.ok !== true)
      throw new SlackError(
        method,
        typeof result.error === 'string' && codes.has(result.error)
          ? result.error
          : 'unknown_error',
      );
    return result;
  }
  async identity(): Promise<Identity> {
    const auth = await this.call('auth.test');
    const team = str(auth.team_id),
      user = str(auth.user_id),
      bot = str(auth.bot_id);
    if (!team || !user || !bot) throw new SlackError('identity', 'invalid_response');
    const info = obj((await this.call('bots.info', { bot })).bot);
    const app = str(info.app_id);
    if (info.id !== bot || info.user_id !== user || !app || info.deleted !== false)
      throw new SlackError('identity', 'identity_mismatch');
    return { team, user, bot, app };
  }
  async user(team: string, user: string): Promise<{ bot: boolean }> {
    const info = obj((await this.call('users.info', { user })).user);
    if (
      info.id !== user ||
      info.team_id !== team ||
      info.deleted !== false ||
      info.is_stranger === true ||
      typeof info.is_bot !== 'boolean' ||
      info.is_restricted !== false ||
      info.is_ultra_restricted !== false
    )
      throw new SlackError('user', 'unsupported_or_invalid');
    return { bot: info.is_bot };
  }
  async conversation(
    channel: string,
    participant: string,
    kind: Kind,
    botUser: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const info = obj((await this.call('conversations.info', { channel }, signal)).channel);
    if (kind === 'direct') {
      if (
        info.id !== channel ||
        info.is_im !== true ||
        info.user !== participant ||
        info.is_mpim === true ||
        info.is_archived === true ||
        info.is_ext_shared === true ||
        info.is_shared === true ||
        info.is_org_shared === true
      )
        throw new SlackError('conversation', 'unsupported_or_invalid');
      return;
    }
    if (
      info.id !== channel ||
      info.is_archived !== false ||
      info.is_ext_shared !== false ||
      info.is_shared !== false ||
      info.is_org_shared !== false ||
      info.is_mpim !== false
    )
      throw new SlackError('conversation', 'unsupported_or_invalid');
    if (
      info.is_im !== false ||
      info.is_member !== true ||
      (info.is_channel !== true && info.is_group !== true)
    )
      throw new SlackError('conversation', 'unsupported_or_not_member');
    let cursor: string | undefined;
    const seen = new Set<string>();
    let hasUser = false,
      hasBot = false;
    for (let page = 0; page < 100; page++) {
      const result = await this.call(
        'conversations.members',
        { channel, limit: 200, ...(cursor ? { cursor } : {}) },
        signal,
      );
      if (!Array.isArray(result.members) || !result.members.every((x) => typeof x === 'string'))
        throw new SlackError('conversation', 'invalid_response');
      hasUser ||= result.members.includes(participant);
      hasBot ||= result.members.includes(botUser);
      if (hasUser && hasBot) return;
      const next = obj(result.response_metadata).next_cursor;
      if (next === undefined || next === '') break;
      if (typeof next !== 'string' || next.length > 512 || seen.has(next))
        throw new SlackError('conversation', 'invalid_response');
      seen.add(next);
      cursor = next;
    }
    throw new SlackError('conversation', 'participant_not_member');
  }
  async list(method: 'users.list' | 'conversations.list', args: Json = {}): Promise<Json[]> {
    let cursor: string | undefined;
    const seen = new Set<string>();
    const values: Json[] = [];
    for (let page = 0; page < 100; page++) {
      const result = await this.call(method, {
        ...args,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      const items = method === 'users.list' ? result.members : result.channels;
      if (!Array.isArray(items)) throw new SlackError(method, 'invalid_response');
      values.push(...items.map(obj));
      const next = obj(result.response_metadata).next_cursor;
      if (next === undefined || next === '') return values;
      if (typeof next !== 'string' || next.length > 512 || seen.has(next))
        throw new SlackError(method, 'invalid_response');
      seen.add(next);
      cursor = next;
    }
    throw new SlackError(method, 'pagination_limit');
  }
}

export function normalizeSlackEvent(body: unknown, identity: Identity): GatewayIngress | null {
  const outer = obj(body),
    event = obj(outer.event);
  const messageId = str(event.ts),
    sender = str(event.user),
    conversation = str(event.channel);
  if (
    outer.type !== 'event_callback' ||
    outer.api_app_id !== identity.app ||
    outer.team_id !== identity.team ||
    !str(outer.event_id) ||
    !messageId ||
    !sender ||
    !conversation ||
    typeof event.text !== 'string' ||
    !event.text ||
    event.text.length > 100000 ||
    !['message', 'app_mention'].includes(String(event.type)) ||
    event.subtype !== undefined ||
    event.bot_id !== undefined ||
    sender === identity.user ||
    outer.is_ext_shared_channel === true ||
    event.is_ext_shared_channel === true ||
    (event.user_team !== undefined && event.user_team !== identity.team) ||
    (event.source_team !== undefined && event.source_team !== identity.team)
  )
    return null;
  const kind: Kind = event.channel_type === 'im' ? 'direct' : 'shared';
  if (event.channel_type === 'mpim') return null;
  if (
    kind === 'shared' &&
    event.channel_type !== undefined &&
    event.channel_type !== 'channel' &&
    event.channel_type !== 'group'
  )
    return null;
  const thread = event.thread_ts === undefined ? null : str(event.thread_ts);
  if (event.thread_ts !== undefined && !thread) return null;
  const targets = [
    ...new Set(Array.from(event.text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g), (m) => m[1])),
  ];
  if (targets.length > 100) return null;
  return {
    installation: installation(identity),
    network: identity.team,
    identity: identity.user,
    messageId,
    sender,
    kind,
    conversation,
    thread: kind === 'shared' ? (thread ?? messageId) : thread,
    targets,
    text: event.text,
  };
}

const logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  setLevel() {},
  setName() {},
  getLevel() {
    return LogLevel.ERROR;
  },
};

export class SlackAdapter implements GatewayProvider {
  readonly id = 'slack';
  readonly capabilities = {
    messages: true,
    shared: true,
    directMessages: true,
    threads: true,
    mentions: true,
    discovery: true,
  };
  private readonly api: SlackWebApi;
  private socket: SocketModeClient | null = null;
  private verified = false;
  private running = false;
  private generation = 0;
  private currentIdentity: Identity | null = null;

  constructor(
    private readonly options: {
      botToken: string;
      appToken: string;
      onIngress: (event: GatewayIngress) => Promise<void>;
      onLink?: (event: GatewayIngress) => Promise<boolean>;
      onError?: (error: SlackError) => void;
      apiBaseUrl?: string;
    },
  ) {
    this.api = new SlackWebApi(options.botToken, options.apiBaseUrl);
  }
  async authenticate(): Promise<null> {
    return null;
  }
  async start(): Promise<void> {
    if (this.socket) throw new SlackError('start', 'already_started');
    const generation = this.generation;
    const identity = await this.api.identity();
    if (generation !== this.generation) throw new SlackError('start', 'stopped');
    if (this.socket) throw new SlackError('start', 'already_started');
    this.currentIdentity = identity;
    const socket = new SocketModeClient({
      appToken: this.options.appToken,
      autoReconnectEnabled: false,
      logger,
      clientOptions: { retryConfig: { retries: 0 }, timeout: 10000 },
    });
    this.socket = socket;
    socket.on('error', () => this.options.onError?.(new SlackError('socket', 'transport_error')));
    socket.on('disconnected', () => {
      if (this.socket === socket) {
        this.running = false;
        this.verified = false;
        this.options.onError?.(new SlackError('socket', 'disconnected'));
      }
    });
    socket.on(
      'slack_event',
      ({ ack, type, body }: { ack: () => Promise<void>; type: string; body: unknown }) => {
        void this.handleSocketEvent(type, body, ack).catch((error: unknown) =>
          this.options.onError?.(
            error instanceof SlackError ? error : new SlackError('ingress', 'processing_failed'),
          ),
        );
      },
    );
    try {
      await socket.start();
      if (this.socket !== socket) throw new SlackError('start', 'stopped');
      this.running = true;
      this.verified = this.options.appToken.split('-')[2] === identity.app;
    } catch {
      if (this.socket === socket) this.socket = null;
      await socket.disconnect().catch(() => {});
      throw new SlackError('start', 'socket_connection_failed');
    }
  }
  async stop(): Promise<void> {
    this.generation++;
    this.running = false;
    this.verified = false;
    this.currentIdentity = null;
    const socket = this.socket;
    this.socket = null;
    if (socket)
      await socket.disconnect().catch(() => {
        throw new SlackError('stop', 'socket_disconnect_failed');
      });
  }
  async handleSocketEvent(type: string, body: unknown, ack: () => Promise<void>): Promise<void> {
    const identity = this.currentIdentity;
    if (!this.running || !identity) throw new SlackError('ingress', 'not_running');
    if (type !== 'events_api') {
      await ack();
      return;
    }
    const outer = obj(body);
    if (outer.api_app_id !== identity.app || outer.team_id !== identity.team) {
      await ack();
      return;
    }
    this.verified = true;
    const event = normalizeSlackEvent(body, identity);
    if (!event) {
      await ack();
      return;
    }
    const sender = await this.api.user(identity.team, event.sender);
    if (sender.bot) {
      await ack();
      return;
    }
    await this.api.conversation(event.conversation, event.sender, event.kind, identity.user);
    const bots: string[] = [];
    for (const target of event.targets) {
      if (target === identity.user || (await this.api.user(identity.team, target)).bot)
        bots.push(target);
    }
    event.targets = bots;
    if (event.kind === 'direct' && this.options.onLink && (await this.options.onLink(event))) {
      await ack();
      return;
    }
    await this.options.onIngress(event);
    await ack();
  }
  async verifyRecipient(event: GatewayIngress, signal: AbortSignal) {
    await this.verifyDestination({ ...event, participant: event.sender, signal });
  }
  private async verifyDestination(input: Parameters<GatewayProvider['prepareDelivery']>[0]) {
    const identity = this.currentIdentity;
    if (
      !this.running ||
      !this.verified ||
      !identity ||
      input.installation !== installation(identity) ||
      input.identity !== identity.user ||
      !input.participant
    )
      throw new SlackError('delivery', 'binding_mismatch');
    input.signal.throwIfAborted();
    const current = await this.api.identity();
    if (
      current.team !== identity.team ||
      current.user !== identity.user ||
      current.bot !== identity.bot ||
      current.app !== identity.app
    )
      throw new SlackError('delivery', 'identity_mismatch');
    const user = await this.api.user(identity.team, input.participant);
    if (user.bot) throw new SlackError('delivery', 'participant_not_member');
    await this.api.conversation(
      input.conversation,
      input.participant,
      input.kind,
      identity.user,
      input.signal,
    );
    if (!this.running || !this.verified) throw new SlackError('delivery', 'not_running');
    return identity;
  }
  async prepareDelivery(input: Parameters<GatewayProvider['prepareDelivery']>[0]) {
    const identity = await this.verifyDestination(input);
    return async () => {
      input.signal.throwIfAborted();
      if (!this.running || !this.verified || this.currentIdentity !== identity)
        return 'not-started' as const;
      await this.api.call(
        'chat.postMessage',
        {
          channel: input.conversation,
          ...(input.thread ? { thread_ts: input.thread } : {}),
          text: input.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
          mrkdwn: false,
          unfurl_links: false,
          unfurl_media: false,
          parse: 'none',
        },
        input.signal,
      );
    };
  }
}

export class SlackSetupProvider implements ConnectorSetupProvider {
  readonly id = 'slack';
  readonly capabilities = { messages: true, directMessages: true, mentions: true };
  constructor(private readonly apiBaseUrl?: string) {}
  listenerKey(installation: string): string {
    const [team, app, extra] = installation.split(':');
    if (!team || !app || extra !== undefined)
      throw new SlackError('installation', 'invalid_format');
    return app;
  }
  private api(credentials: Readonly<Record<string, string>>): SlackWebApi {
    if (!credentials.botToken) throw new SlackError('credentials', 'missing_bot_token');
    return new SlackWebApi(credentials.botToken, this.apiBaseUrl);
  }
  async test(
    credentials: Readonly<Record<string, string>>,
  ): Promise<{ installation: string; identity: string }> {
    const identity = await this.api(credentials).identity();
    if (!credentials.appToken) throw new SlackError('credentials', 'missing_app_token');
    if (credentials.appToken.split('-')[2] !== identity.app)
      throw new SlackError('credentials', 'app_mismatch');
    const opened = await new SlackWebApi(credentials.appToken, this.apiBaseUrl).call(
      'apps.connections.open',
    );
    if (typeof opened.url !== 'string' || !opened.url.startsWith('wss://'))
      throw new SlackError('apps.connections.open', 'invalid_response');
    return { installation: installation(identity), identity: identity.user };
  }
  async conversations(
    credentials: Readonly<Record<string, string>>,
  ): Promise<Array<{ id: string; name: string }>> {
    const api = this.api(credentials);
    await api.identity();
    const values = await api.list('conversations.list', {
      types: 'public_channel,private_channel',
      exclude_archived: true,
    });
    return values
      .filter(
        (v) =>
          v.is_member === true &&
          v.is_archived === false &&
          v.is_ext_shared === false &&
          v.is_shared === false &&
          v.is_org_shared === false &&
          v.is_im === false &&
          v.is_mpim === false &&
          (v.is_channel === true || v.is_group === true) &&
          str(v.id) &&
          str(v.name),
      )
      .map((v) => ({ id: v.id as string, name: v.name as string }));
  }
  async user(
    credentials: Readonly<Record<string, string>>,
    userId: string,
  ): Promise<{ id: string; name: string }> {
    const api = this.api(credentials);
    const identity = await api.identity();
    const checked = await api.user(identity.team, userId);
    if (checked.bot) throw new SlackError('user', 'unsupported_or_invalid');
    const info = obj((await api.call('users.info', { user: userId })).user);
    const name = str(info.real_name) ?? str(info.name);
    if (!name) throw new SlackError('user', 'invalid_response');
    return { id: userId, name };
  }
}
