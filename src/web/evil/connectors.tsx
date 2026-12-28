import { useEffect, useRef, useState } from 'react';
import type { ConnectorPolicy, ConnectorSummary } from '../../shared/evil/connectors';
import { api, ApiError, errorMessage, post } from '../lib/api';
import { Checkbox } from '../ui/checkbox';
import { Switch } from '../ui/switch';
import Select from '../ui/select';
import { SettingRow } from '../ui/setting-row';
import { Button } from '../ui/button';
import { Field } from '../ui/field';
import { Input } from '../ui/input';
import { Loading } from '../ui/loading';
import { Notice } from '../ui/notice';
import { SlackManifest } from './slack-manifest';
import './connectors.css';

const path = '/api/evil/connectors';
const slack = path + '/slack';
type Choice = { id: string; name: string };
type Settings = {
  bots: Choice[];
  installations: ConnectorSummary[];
  unavailableReason?: string | null;
};
type Identity = Pick<ConnectorSummary, 'installation' | 'identity'>;
type Link = { code: string; expiresInSeconds: number };

function redact(value: string) {
  return value.replace(/(?:xox[baprs]|xapp)-[\w-]+/gi, '[redacted]');
}

function failure(reason: unknown) {
  const status = reason instanceof ApiError ? ' (HTTP ' + reason.status + ')' : '';
  return redact(errorMessage(reason)) + status;
}

export function Connectors() {
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const pending = useRef<AbortController | null>(null);
  function refresh() {
    pending.current?.abort();
    setLoading(true);
    setReload((value) => value + 1);
  }
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    let timer: number;
    function poll() {
      void api<Settings>(path, { signal })
        .then((result) => {
          if (!signal.aborted) {
            setSettings({ ...result, bots: result.bots ?? [] });
            setError('');
          }
        })
        .catch((reason) => {
          if (!signal.aborted) setError('Failed to load connectors: ' + failure(reason));
        })
        .finally(() => {
          if (signal.aborted) return;
          setLoading(false);
          timer = window.setTimeout(poll, 8000);
        });
    }
    poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [reload]);
  const items = settings?.installations.filter((item) => item.provider === 'slack') ?? [];
  return (
    <>
      <section className="account-region" aria-labelledby="evil-connectors-slack">
        <h3 id="evil-connectors-slack" className="evil-slack-heading">
          Slack
          <Button size="sm" variant="ghost" disabled={loading} onClick={refresh}>
            {loading && settings ? 'Refreshing…' : 'Refresh status'}
          </Button>
        </h3>
        <SettingRow
          label="Connect a workspace"
          description="Use one Slack app per bot and workspace. Shared chats have no tools or access to your private chats, memory, files, apps or approvals."
        >
          {settings && settings.bots.length > 0 && !adding && (
            <Button onClick={() => setAdding(true)}>Add workspace</Button>
          )}
        </SettingRow>
        {error && <Notice>{error}</Notice>}
        {loading && !settings && <Loading />}
        {settings?.unavailableReason && <Notice>{redact(settings.unavailableReason)}</Notice>}
        {settings && !settings.bots.length && (
          <Notice kind="info">Create an active bot before adding Slack.</Notice>
        )}
      </section>
      {settings &&
        [...(adding ? [undefined] : []), ...items].map((item) => (
          <Installation
            key={item ? 'slack:' + item.installation : 'new'}
            item={item}
            bots={settings.bots}
            refresh={refresh}
            cancel={() => setAdding(false)}
            update={(saved) => {
              refresh();
              if (!item) setAdding(false);
              setSettings((current) => {
                if (!current) return current;
                const installations = current.installations.flatMap((entry) =>
                  entry.provider === 'slack' && entry.installation === item?.installation
                    ? saved
                      ? [saved]
                      : []
                    : [entry],
                );
                if (!item && saved) installations.unshift(saved);
                return { ...current, installations };
              });
            }}
          />
        ))}
    </>
  );
}

function timestamp(ms?: number) {
  return ms === undefined
    ? '—'
    : new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function SlackStatus({ item }: { item: ConnectorSummary }) {
  const { activity, pendingReplies, uncertainReplies, blockedReplies } = item;
  return (
    <div className="evil-slack-panel">
      <div className="evil-slack-heading">
        <strong>Workspace {item.installation}</strong>
        <span className="evil-slack-state" data-active={item.available && item.policy.enabled}>
          {!item.available ? 'Suspended' : item.policy.enabled ? 'Enabled' : 'Disabled'}
        </span>
      </div>
      <p className="field-hint">
        Slack bot {item.identity ?? '—'} ·{' '}
        {item.verifiedOwner ? 'Owner ' + item.verifiedOwner : 'Owner not linked'}
      </p>
      {activity && (
        <dl className="evil-slack-activity">
          <div>
            <dt>Socket Mode</dt>
            <dd>{activity.connected ? 'Connected' : 'Disconnected'}</dd>
          </div>
          <div>
            <dt>Last received</dt>
            <dd>{timestamp(activity.receivedAt)}</dd>
          </div>
          <div>
            <dt>Last reply</dt>
            <dd>{timestamp(activity.repliedAt)}</dd>
          </div>
        </dl>
      )}
      {(pendingReplies !== undefined ||
        uncertainReplies !== undefined ||
        blockedReplies !== undefined) && (
        <dl className="evil-slack-activity">
          <div>
            <dt>Pending replies</dt>
            <dd>{pendingReplies ?? '—'}</dd>
          </div>
          <div>
            <dt>Uncertain replies</dt>
            <dd>{uncertainReplies ?? '—'}</dd>
          </div>
          <div>
            <dt>Blocked replies</dt>
            <dd>{blockedReplies ?? '—'}</dd>
          </div>
        </dl>
      )}
      {!!uncertainReplies && (
        <Notice>Delivery is uncertain. Check Slack before asking again to avoid duplicates.</Notice>
      )}
      {!!blockedReplies && (
        <Notice kind="info">
          Check the saved reply policy, access settings and Slack membership
          {(item.policy.replyPolicy ?? 'rules') === 'rules' && ', and review your owner rules'}.
        </Notice>
      )}
      {item.unavailableReason && <Notice>{redact(item.unavailableReason)}</Notice>}
      {(activity?.failure || activity?.failedAt !== undefined) && (
        <Notice>
          Last failure{activity.failedAt !== undefined && ' · ' + timestamp(activity.failedAt)}
          {activity.failure && ': ' + redact(activity.failure)}
        </Notice>
      )}
    </div>
  );
}

const emptyPolicy: ConnectorPolicy = {
  botId: '',
  replyPolicy: 'automatic',
  enabled: false,
  mentions: true,
  directMessages: false,
  privateOwnerDm: false,
  users: [],
  conversations: [],
};

function Installation({
  item,
  bots,
  refresh,
  cancel,
  update,
}: {
  item?: ConnectorSummary;
  bots: Choice[];
  refresh(): void;
  cancel(): void;
  update(saved?: ConnectorSummary): void;
}) {
  const [draft, setDraft] = useState<{
    policy: ConnectorPolicy;
    members: string;
    base?: string;
    selectMembers?: boolean;
  }>();
  const policy = draft?.policy ?? item?.policy ?? emptyPolicy;
  const replyPolicy = policy.replyPolicy ?? 'rules';
  const members = draft?.members ?? policy.users.join(', ');
  const users = [...new Set(members.split(/[\s,]+/).filter(Boolean))];
  const disablingReplies =
    item &&
    replyPolicy === 'disabled' &&
    JSON.stringify({ ...policy, users, replyPolicy }) ===
      JSON.stringify({ ...item.policy, replyPolicy });
  const stale = !!draft && draft.base !== item?.revision;
  const scope =
    policy.channels ??
    (policy.directMessages && !policy.conversations.length ? 'none' : 'selected');
  const audience = policy.everyone
    ? 'everyone'
    : members || draft?.selectMembers
      ? 'selected'
      : 'owner';
  const team = scope === 'joined' && policy.everyone && !policy.mentions && !policy.everyMessage;
  function setPolicy(next: ConnectorPolicy, users = members, selectMembers = draft?.selectMembers) {
    setMessage('');
    setDraft({ policy: next, members: users, selectMembers, base: draft?.base ?? item?.revision });
  }
  const [channels, setChannels] = useState<Choice[]>();
  const [pendingLink, setLink] = useState<Link & { revision: string }>();
  const link = pendingLink?.revision === item?.revision ? pendingLink : undefined;
  const [action, setAction] = useState<{ mode: 'tokens' | 'disconnect'; revision: string }>();
  const mode = !item ? 'tokens' : (action?.mode ?? 'settings');
  const changed = !!action && action.revision !== item?.revision;
  const [inspected, setInspected] = useState<Identity>();
  const botToken = useRef<HTMLInputElement>(null);
  const appToken = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const target = { installation: item?.installation, revision: item?.revision };
  const validBot = bots.find((bot) => bot.id === policy.botId);
  useEffect(() => {
    if (!pendingLink) return;
    const timer = window.setTimeout(() => setLink(undefined), pendingLink.expiresInSeconds * 1000);
    return () => window.clearTimeout(timer);
  }, [pendingLink]);
  async function run(action: string, task: () => Promise<void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task();
    } catch (reason) {
      setError('Failed to ' + action + ': ' + failure(reason));
    } finally {
      setBusy(false);
    }
  }
  function credentials() {
    return { botToken: botToken.current?.value.trim(), appToken: appToken.current?.value.trim() };
  }
  function save() {
    void run('save Slack installation', async () => {
      const tokens = mode === 'tokens';
      const next = tokens ? { ...(item?.policy ?? policy), enabled: false } : { ...policy, users };
      const saved = await api<ConnectorSummary>(slack, {
        method: 'PUT',
        body: JSON.stringify({
          installation: item?.installation ?? inspected?.installation,
          revision: item?.revision ?? null,
          credentials: tokens ? credentials() : undefined,
          policy: next,
        }),
      });
      setDraft(undefined);
      setInspected(undefined);
      setAction(undefined);
      setMessage(tokens ? 'Tokens saved. Replies are disabled.' : 'Settings saved.');
      update(saved);
    });
  }
  const overrides = policy.channelSettings ?? [];
  function updateChannel(channel: string, patch: { webSearch?: boolean; persona?: string }) {
    const next = {
      channel,
      webSearch: false,
      persona: '',
      ...overrides.find((row) => row.channel === channel),
      ...patch,
    };
    setPolicy({
      ...policy,
      channelSettings: [
        ...overrides.filter((row) => row.channel !== channel),
        ...(next.webSearch || next.persona ? [next] : []),
      ],
    });
  }
  const choices = new Map(channels?.map((channel) => [channel.id, channel.name]));
  for (const id of [...policy.conversations, ...overrides.map((row) => row.channel)])
    if (!choices.has(id)) choices.set(id, channels ? 'No longer joined' : 'Selected channel');
  return (
    <section className="account-region" aria-busy={busy} data-analytics-private>
      <h3>
        {item
          ? (bots.find((bot) => bot.id === item.policy.botId)?.name ?? 'Slack workspace')
          : 'New Slack workspace'}
      </h3>
      {item && <SlackStatus item={item} />}
      {changed && (
        <Notice>Workspace settings changed. Cancel and review them before continuing.</Notice>
      )}
      {stale && (
        <Notice>
          Saved settings changed. Review your edits before reloading.{' '}
          <Button variant="secondary" size="sm" onClick={() => setDraft(undefined)}>
            Discard edits and reload
          </Button>
        </Notice>
      )}
      {(!item || mode === 'settings') && (
        <SettingRow
          label="Nod bot"
          description={!validBot && item ? 'Choose an active bot before saving.' : undefined}
        >
          <Select
            aria-label="Nod bot"
            disabled={busy}
            options={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
            value={validBot ? policy.botId : ''}
            placeholder="Choose a bot"
            onValueChange={(botId) => setPolicy({ ...policy, botId, privateOwnerDm: false })}
          />
        </SettingRow>
      )}
      {!item && validBot && (
        <SlackManifest key={validBot.id + ':' + validBot.name} name={validBot.name} />
      )}
      {mode === 'tokens' && (
        <>
          {item && (
            <Notice kind="info">
              Rotation keeps saved access settings, disables the installation and requires linking
              the owner again when tokens change.
            </Notice>
          )}
          {(item || validBot) && (
            <>
              <h4 className="evil-slack-section">
                {item ? 'Replace credentials' : 'Install the app and add tokens'}
              </h4>
              <ol className="evil-slack-token-steps">
                <li>
                  In <strong>OAuth &amp; Permissions</strong>, install the app to your workspace and
                  copy the bot user OAuth token.
                </li>
                <li>
                  In <strong>Basic Information</strong>, generate an app-level token with only this
                  scope:
                  <div className="evil-slack-scope">
                    Required permission <code>connections:write</code>
                  </div>
                </li>
              </ol>
              <p className="field-hint">Paste both tokens below. Keep them out of chat.</p>
              <div className="evil-slack-fields">
                <Field label="Bot user OAuth token">
                  <Input
                    ref={botToken}
                    type="password"
                    autoComplete="off"
                    placeholder="xoxb-…"
                    disabled={busy}
                    onChange={() => setInspected(undefined)}
                  />
                </Field>
                <Field label="App-level token">
                  <Input
                    ref={appToken}
                    type="password"
                    autoComplete="off"
                    placeholder="xapp-…"
                    disabled={busy}
                    onChange={() => setInspected(undefined)}
                  />
                </Field>
              </div>
            </>
          )}
          {inspected && (
            <Notice kind="success">
              Workspace {inspected.installation} · Slack bot {inspected.identity}
            </Notice>
          )}
          <div className="dialog-actions">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setError('');
                setInspected(undefined);
                if (item) setAction(undefined);
                else cancel();
              }}
            >
              Cancel
            </Button>
            {(item || validBot) &&
              (inspected ? (
                <Button disabled={busy || changed || (!item && !validBot)} onClick={save}>
                  {item ? 'Rotate tokens' : 'Save with replies off'}
                </Button>
              ) : (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run('inspect Slack tokens', async () => {
                      const result = await post<Identity>(slack + '/inspect', {
                        credentials: credentials(),
                      });
                      if (item && result.installation !== item.installation)
                        throw new Error('These tokens belong to another workspace.');
                      setInspected({
                        installation: result.installation,
                        identity: result.identity,
                      });
                    })
                  }
                >
                  Test tokens
                </Button>
              ))}
          </div>
        </>
      )}
      {item && mode === 'settings' && (
        <>
          <SettingRow
            label="Owner verification"
            description={
              item.verifiedOwner
                ? 'Slack account linked.'
                : 'Link your Slack account before enabling replies.'
            }
          >
            <Button
              variant="secondary"
              disabled={busy || !item.available}
              onClick={() =>
                void run('generate owner code', async () =>
                  setLink({
                    ...(await post<Link>(slack + '/link', target)),
                    revision: item.revision,
                  }),
                )
              }
            >
              {link ? 'Replace code' : item.verifiedOwner ? 'Relink owner' : 'Get DM code'}
            </Button>
          </SettingRow>
          {link && (
            <>
              <Field
                label="Private owner code"
                hint="Send only this code in a DM to the Slack bot within 10 minutes. Never share it in a channel. Status updates automatically."
              >
                <Input
                  readOnly
                  value={link.code}
                  data-secret-input
                  onFocus={(event) => event.currentTarget.select()}
                />
              </Field>
              <Button variant="secondary" onClick={refresh}>
                Check link status
              </Button>
            </>
          )}
          <h4 className="evil-slack-section">Channel access</h4>
          {!team && item.verifiedOwner && (
            <SettingRow
              label="Team bot"
              description="Enable mentions and follow-ups for everyone in current and future joined channels. DMs stay separate."
            >
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  setPolicy(
                    {
                      ...policy,
                      channels: 'joined',
                      conversations: [],
                      everyone: true,
                      mentions: false,
                      everyMessage: false,
                      enabled: policy.enabled || !!(item.verifiedOwner && item.available),
                    },
                    policy.directMessages ? members : '',
                  )
                }
              >
                Use team preset
              </Button>
            </SettingRow>
          )}
          <SettingRow
            label="Channels"
            description={
              scope === 'joined'
                ? 'Invite the bot in Slack. Includes new public and private channels automatically.'
                : scope === 'selected'
                  ? 'Invite the bot in Slack, then select channels below.'
                  : 'Channel messages are ignored.'
            }
          >
            <Select
              aria-label="Channels"
              disabled={busy}
              options={
                [
                  { value: 'joined', label: 'All joined channels' },
                  { value: 'selected', label: 'Selected channels' },
                  { value: 'none', label: 'DMs only' },
                ] as const
              }
              value={scope}
              onValueChange={(channels) =>
                setPolicy(
                  {
                    ...policy,
                    channels,
                    channelSettings: undefined,
                    conversations: [],
                    ...(channels === 'none'
                      ? { directMessages: true, everyone: false, everyMessage: false }
                      : {}),
                  },
                  policy.everyone && !policy.directMessages ? '' : members,
                )
              }
            />
          </SettingRow>
          {scope !== 'none' && (
            <>
              <SettingRow
                label="Joined channels"
                description="Load channels to customize the public persona or allow web searches. Search queries go to a search provider. Private Nod data stays unavailable."
              >
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run('load joined channels', async () =>
                      setChannels(
                        (
                          await post<{ conversations: Choice[] }>(slack + '/conversations', {
                            installation: item.installation,
                          })
                        ).conversations,
                      ),
                    )
                  }
                >
                  {channels ? 'Refresh channels' : 'Load channels'}
                </Button>
              </SettingRow>
              {channels?.length === 0 && (
                <Notice kind="info">Invite the app to a channel, then refresh channels.</Notice>
              )}
              {[...choices].map(([id, name]) => (
                <div key={id}>
                  <SettingRow compact label={name} description={id}>
                    {scope === 'selected' && (
                      <Checkbox
                        aria-label={name + ' ' + id}
                        disabled={busy}
                        checked={policy.conversations.includes(id)}
                        onCheckedChange={(checked) =>
                          setPolicy({
                            ...policy,
                            channelSettings: checked
                              ? policy.channelSettings
                              : overrides.filter((row) => row.channel !== id),
                            conversations: checked
                              ? [...policy.conversations, id]
                              : policy.conversations.filter((value) => value !== id),
                          })
                        }
                      />
                    )}
                  </SettingRow>
                  {(scope === 'joined' || policy.conversations.includes(id)) && (
                    <details className="evil-slack-panel">
                      <summary>
                        Channel settings · Web search{' '}
                        {overrides.find((row) => row.channel === id)?.webSearch ? 'on' : 'off'}
                      </summary>
                      <SettingRow label="Public web search">
                        <Switch
                          aria-label={'Web search for ' + name}
                          disabled={busy}
                          checked={overrides.find((row) => row.channel === id)?.webSearch ?? false}
                          onCheckedChange={(webSearch) => updateChannel(id, { webSearch })}
                        />
                      </SettingRow>
                      <Field
                        label="Channel persona"
                        hint="Overrides the public persona here. Use only information everyone in this channel may see."
                      >
                        <Input
                          disabled={busy}
                          maxLength={2000}
                          value={overrides.find((row) => row.channel === id)?.persona ?? ''}
                          onChange={(event) => updateChannel(id, { persona: event.target.value })}
                        />
                      </Field>
                    </details>
                  )}
                </div>
              ))}
            </>
          )}
          {scope !== 'none' && (
            <>
              <SettingRow
                label="Who can interact"
                description="Everyone in the channel can see replies."
              >
                <Select
                  aria-label="Who can interact"
                  disabled={busy}
                  options={
                    [
                      { value: 'owner', label: 'Only me' },
                      { value: 'selected', label: 'Selected members' },
                      { value: 'everyone', label: 'Everyone in channel' },
                    ] as const
                  }
                  value={audience}
                  onValueChange={(value) =>
                    setPolicy(
                      { ...policy, everyone: value === 'everyone' },
                      value === 'owner' || (value === 'everyone' && !policy.directMessages)
                        ? ''
                        : members,
                      value === 'selected',
                    )
                  }
                />
              </SettingRow>
              <SettingRow
                label="Respond to"
                description={
                  policy.everyMessage
                    ? 'Every eligible human message can trigger a paid model call, even without a mention.'
                    : policy.mentions
                      ? 'Mention the bot on every turn.'
                      : 'Mention to start. Continue without a mention after only this bot has replied.'
                }
              >
                <Select
                  aria-label="Respond to"
                  disabled={busy}
                  options={
                    [
                      { value: 'mentions', label: 'Mentions only' },
                      { value: 'threads', label: 'Mentions + follow-ups' },
                      { value: 'all', label: 'Every message' },
                    ] as const
                  }
                  value={policy.everyMessage ? 'all' : policy.mentions ? 'mentions' : 'threads'}
                  onValueChange={(value) =>
                    setPolicy({
                      ...policy,
                      mentions: value === 'mentions',
                      everyMessage: value === 'all',
                    })
                  }
                />
              </SettingRow>
              <SettingRow
                label="Direct messages"
                description="Only you and explicitly listed members can DM the bot."
              >
                <Switch
                  aria-label="Direct messages"
                  disabled={busy}
                  checked={policy.directMessages}
                  onCheckedChange={(directMessages) =>
                    setPolicy(
                      { ...policy, channels: scope, directMessages, privateOwnerDm: false },
                      policy.everyone && !directMessages ? '' : members,
                    )
                  }
                />
              </SettingRow>
            </>
          )}
          {(scope === 'none' ||
            audience === 'selected' ||
            (policy.everyone && policy.directMessages)) && (
            <Field
              label={
                scope === 'none' || policy.everyone
                  ? 'Additional DM member IDs'
                  : 'Allowed Slack member IDs'
              }
              hint="Separate IDs with commas or spaces. The linked owner is always included."
            >
              <Input
                disabled={busy}
                value={members}
                onChange={(event) => setPolicy(policy, event.target.value)}
              />
            </Field>
          )}
          <SettingRow
            label="Private owner DMs"
            description="Let the linked account receive answers from private chat history, memory, schedules, tasks, files and connected apps in Slack. Read-only. Relinking, changing bots or replacing credentials turns this off."
          >
            <Switch
              aria-label="Private owner DMs"
              disabled={
                busy ||
                !item.verifiedOwner ||
                !policy.directMessages ||
                policy.botId !== item.policy.botId
              }
              checked={policy.privateOwnerDm}
              onCheckedChange={(privateOwnerDm) => setPolicy({ ...policy, privateOwnerDm })}
            />
          </SettingRow>
          <Field
            label="Public persona (optional)"
            hint="Describe how the bot should respond in shared conversations. Leave out private information."
          >
            <Input
              disabled={busy}
              maxLength={2000}
              value={policy.publicPersona ?? ''}
              onChange={(event) => setPolicy({ ...policy, publicPersona: event.target.value })}
            />
          </Field>
          <SettingRow
            label="Reply policy"
            description={
              replyPolicy === 'automatic'
                ? 'Reply only in the same Slack thread or DM. Written owner rules are not checked.'
                : replyPolicy === 'rules'
                  ? 'Only reply when a matching owner rule allows it. Manage rules in your private Nod chat.'
                  : 'Never send replies, even when the connector is enabled.'
            }
          >
            <Select
              aria-label="Reply policy"
              disabled={busy}
              options={
                [
                  { value: 'automatic', label: 'Automatic (recommended)' },
                  { value: 'rules', label: 'Owner rules' },
                  { value: 'disabled', label: 'Disabled' },
                ] as const
              }
              value={replyPolicy}
              onValueChange={(replyPolicy) => setPolicy({ ...policy, replyPolicy })}
            />
          </SettingRow>
          <SettingRow
            label="Enabled"
            description="Saving resets conversation histories and cancels pending replies and owner codes."
          >
            <Switch
              aria-label="Enabled"
              disabled={busy || (!policy.enabled && (!item.available || !item.verifiedOwner))}
              checked={policy.enabled}
              onCheckedChange={(enabled) => setPolicy({ ...policy, enabled })}
            />
          </SettingRow>
          <div className="dialog-actions">
            {draft && !stale && (
              <Button variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>
                Discard edits
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void run('test Slack connection', async () => {
                  await post(slack + '/test', { installation: item.installation });
                  setMessage('Slack credentials verified.');
                })
              }
            >
              Test connection
            </Button>
            <Button
              disabled={
                busy ||
                !draft ||
                stale ||
                !validBot ||
                (policy.enabled && !disablingReplies && (!item.available || !item.verifiedOwner))
              }
              onClick={save}
            >
              {policy.enabled && !item.policy.enabled ? 'Save and enable' : 'Save settings'}
            </Button>
          </div>
          <div className="evil-slack-actions">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !!draft}
              onClick={() => setAction({ mode: 'tokens', revision: item.revision })}
            >
              Rotate tokens
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setAction({ mode: 'disconnect', revision: item.revision })}
            >
              Disconnect
            </Button>
          </div>
        </>
      )}
      {mode === 'disconnect' && (
        <>
          <Notice kind="info">
            Disconnect this workspace and remove its saved tokens, owner link and access settings?
          </Notice>
          <div className="dialog-actions">
            <Button variant="secondary" disabled={busy} onClick={() => setAction(undefined)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || changed}
              onClick={() =>
                void run('disconnect Slack', async () => {
                  await api(slack, { method: 'DELETE', body: JSON.stringify(target) });
                  update();
                })
              }
            >
              Disconnect
            </Button>
          </div>
        </>
      )}
      {busy && <Loading />}
      {error && <Notice>{error}</Notice>}
      {message && <Notice kind="success">{message}</Notice>}
    </section>
  );
}
