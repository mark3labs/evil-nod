import { useEffect, useRef, useState } from 'react';
import type { ConnectorPolicy, ConnectorSummary } from '../../shared/evil/connectors';
import { api, ApiError, errorMessage, post } from '../lib/api';
import { Checkbox, Switch } from '../ui/check-controls';
import Select from '../ui/select';
import { SettingRow } from '../ui/setting-row';
import { Button, Field, Input, Loading, Notice } from '../ui/ui';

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

function failure(reason: unknown) {
  const status = reason instanceof ApiError ? ' (HTTP ' + reason.status + ')' : '';
  return errorMessage(reason).replace(/(?:xox[baprs]|xapp)-[\w-]+/gi, '[redacted]') + status;
}

export function Connectors() {
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  function refresh() {
    setLoading(true);
    setReload((value) => value + 1);
  }
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api<Settings>(path, { signal })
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
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reload]);
  const items = settings?.installations.filter((item) => item.provider === 'slack') ?? [];
  return (
    <>
      <section className="account-region" aria-labelledby="evil-connectors-slack">
        <h3 id="evil-connectors-slack">Slack</h3>
        <Notice kind="info">
          Shared conversations never use your private chat, memory, workspace, connected apps or
          approvals. Tools are unavailable. Telegram and WhatsApp are unchanged.
        </Notice>
        <SettingRow
          label="Socket Mode"
          description="Use a dedicated Slack app with Socket Mode enabled. Invite the app to each channel you want to use."
        >
          <Button variant="secondary" disabled={loading} onClick={refresh}>
            Refresh status
          </Button>
        </SettingRow>
        {error && <Notice>{error}</Notice>}
        {loading && <Loading />}
        {settings?.unavailableReason && <Notice>{settings.unavailableReason}</Notice>}
        {settings &&
          (!settings.bots.length ? (
            <Notice kind="info">Create an active bot before adding Slack.</Notice>
          ) : (
            !adding && <Button onClick={() => setAdding(true)}>Add Slack installation</Button>
          ))}
      </section>
      {settings &&
        [...(adding ? [undefined] : []), ...items].map((item) => (
          <Installation
            key={item?.revision ?? 'new'}
            item={item}
            bots={settings.bots}
            refresh={refresh}
            cancel={() => setAdding(false)}
            update={(saved) => {
              if (!item) setAdding(false);
              setSettings((current) => {
                if (!current) return current;
                const installations = current.installations.filter(
                  (entry) => entry.revision !== item?.revision,
                );
                return {
                  ...current,
                  installations: saved ? [saved, ...installations] : installations,
                };
              });
            }}
          />
        ))}
    </>
  );
}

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
  const [policy, setPolicy] = useState<ConnectorPolicy>(
    item?.policy ?? {
      botId: '',
      enabled: false,
      mentions: true,
      directMessages: false,
      users: [],
      conversations: [],
    },
  );
  const [members, setMembers] = useState(policy.users.join(', '));
  const [channels, setChannels] = useState<Choice[]>();
  const [link, setLink] = useState<Link>();
  const [mode, setMode] = useState<'settings' | 'tokens' | 'disconnect'>(
    item ? 'settings' : 'tokens',
  );
  const [inspected, setInspected] = useState<Identity>();
  const botToken = useRef<HTMLInputElement>(null);
  const appToken = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const target = { installation: item?.installation, revision: item?.revision };
  const validBot = bots.some((bot) => bot.id === policy.botId);
  useEffect(() => {
    if (!link) return;
    const timer = window.setTimeout(() => setLink(undefined), link.expiresInSeconds * 1000);
    return () => window.clearTimeout(timer);
  }, [link]);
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
      const users = [...new Set(members.split(/[\s,]+/).filter(Boolean))];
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
      update(saved);
    });
  }
  const choices = new Map(channels?.map((channel) => [channel.id, channel.name]));
  for (const id of policy.conversations)
    if (!choices.has(id)) choices.set(id, channels ? 'No longer joined' : 'Selected channel');
  return (
    <section className="account-region" aria-busy={busy} data-analytics-private>
      <h3>{item ? 'Slack workspace ' + item.installation : 'New Slack installation'}</h3>
      {item && (
        <SettingRow
          label={item.identity ? 'Slack bot ' + item.identity : 'Slack bot'}
          description={
            item.unavailableReason ??
            (item.verifiedOwner ? 'Linked owner: ' + item.verifiedOwner : 'Owner not linked')
          }
        >
          {!item.available ? 'Suspended' : item.policy.enabled ? 'Enabled' : 'Disabled'}
        </SettingRow>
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
            onValueChange={(botId) => setPolicy({ ...policy, botId })}
          />
        </SettingRow>
      )}
      {mode === 'tokens' && (
        <>
          {item && (
            <Notice kind="info">
              Rotation keeps saved access settings, disables the installation and requires linking
              the owner again when tokens change.
            </Notice>
          )}
          <Field label="Bot token">
            <Input
              ref={botToken}
              type="password"
              autoComplete="off"
              placeholder="xoxb-…"
              disabled={busy}
              onChange={() => setInspected(undefined)}
            />
          </Field>
          <Field label="App token">
            <Input
              ref={appToken}
              type="password"
              autoComplete="off"
              placeholder="xapp-…"
              disabled={busy}
              onChange={() => setInspected(undefined)}
            />
          </Field>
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
                if (item) setMode('settings');
                else cancel();
              }}
            >
              Cancel
            </Button>
            {inspected ? (
              <Button disabled={busy || (!item && !validBot)} onClick={save}>
                {item ? 'Rotate tokens' : 'Add disabled'}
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
                    setInspected({ installation: result.installation, identity: result.identity });
                  })
                }
              >
                Test tokens
              </Button>
            )}
          </div>
        </>
      )}
      {item && mode === 'settings' && (
        <>
          <SettingRow
            label="Owner verification"
            description="Link your Slack account before enabling replies."
          >
            <Button
              variant="secondary"
              disabled={busy || !item.available}
              onClick={() =>
                void run('generate owner code', async () =>
                  setLink(await post<Link>(slack + '/link', target)),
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
                hint="Send only this code in a DM to the Slack bot within 10 minutes. Never share it in a channel. Check status before editing access."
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
          <SettingRow
            label="Joined channels"
            description="Only selected channels are allowed. Start each thread with a direct mention."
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
            <SettingRow compact key={id} label={name} description={id}>
              <Checkbox
                aria-label={name + ' ' + id}
                disabled={busy}
                checked={policy.conversations.includes(id)}
                onCheckedChange={(checked) =>
                  setPolicy({
                    ...policy,
                    conversations: checked
                      ? [...policy.conversations, id]
                      : policy.conversations.filter((value) => value !== id),
                  })
                }
              />
            </SettingRow>
          ))}
          <Field
            label="Allowed Slack member IDs"
            hint="Separate IDs with commas or spaces. The linked owner is always included."
          >
            <Input
              disabled={busy}
              value={members}
              onChange={(event) => setMembers(event.target.value)}
            />
          </Field>
          <SettingRow
            label="Require a mention every turn"
            description="Otherwise, allowed members can continue an active thread without a mention when only one bot has replied."
          >
            <Switch
              aria-label="Require a mention every turn"
              disabled={busy}
              checked={policy.mentions}
              onCheckedChange={(mentions) => setPolicy({ ...policy, mentions })}
            />
          </SettingRow>
          <SettingRow label="Direct messages" description="Allow listed members to DM the bot.">
            <Switch
              aria-label="Direct messages"
              disabled={busy}
              checked={policy.directMessages}
              onCheckedChange={(directMessages) => setPolicy({ ...policy, directMessages })}
            />
          </SettingRow>
          <SettingRow
            label="Enabled"
            description="Save to apply these settings. Saving invalidates any pending owner code."
          >
            <Switch
              aria-label="Enabled"
              disabled={busy || (!policy.enabled && (!item.available || !item.verifiedOwner))}
              checked={policy.enabled}
              onCheckedChange={(enabled) => setPolicy({ ...policy, enabled })}
            />
          </SettingRow>
          <div className="dialog-actions">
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
                busy || !validBot || (policy.enabled && (!item.available || !item.verifiedOwner))
              }
              onClick={save}
            >
              Save settings
            </Button>
          </div>
          <SettingRow label="Credentials">
            <Button variant="secondary" disabled={busy} onClick={() => setMode('tokens')}>
              Rotate tokens
            </Button>
          </SettingRow>
          <SettingRow label="Remove installation">
            <Button variant="ghost" disabled={busy} onClick={() => setMode('disconnect')}>
              Disconnect
            </Button>
          </SettingRow>
        </>
      )}
      {mode === 'disconnect' && (
        <>
          <Notice kind="info">
            Disconnect this workspace and remove its saved tokens, owner link and access settings?
          </Notice>
          <div className="dialog-actions">
            <Button variant="secondary" disabled={busy} onClick={() => setMode('settings')}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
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
