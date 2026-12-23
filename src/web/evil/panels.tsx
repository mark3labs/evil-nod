import { useState, useSyncExternalStore } from 'react';
import {
  defaultPermissions,
  type PermissionSettings,
  type PermissionContext,
} from '../../shared/evil/permissions';
import { navigate } from '../lib/navigation';
import { Switch } from '../ui/check-controls';
import Select from '../ui/select';
import { SettingRow } from '../ui/setting-row';
import { Button, SearchField } from '../ui/ui';
import {
  contexts,
  effective,
  labels,
  parent,
  type Account,
  type Override,
  type Permissions,
} from './permissions';

const policies = (['standard', 'ask', 'deny', 'auto'] as const).map((value) => ({
  value,
  label: labels[value],
}));
const overrides = [{ value: 'inherit' as const, label: labels.inherit }, ...policies];

type Editor = {
  settings: PermissionSettings;
  edit: (update: (draft: PermissionSettings) => void) => void;
};

export function Defaults({ settings, edit }: Editor) {
  return (
    <>
      <section className="account-region">
        <SettingRow
          label="Global policy"
          description="Auto-approve adds an owner rule for currently listed tools. Trust still checks each action and can ask you. New or changed tools stay on Standard."
        >
          <Select
            aria-label="Global policy"
            options={policies}
            value={settings.policy}
            onValueChange={(value) =>
              edit((draft) => {
                draft.policy = value;
              })
            }
          />
        </SettingRow>
      </section>
      <section className="account-region">
        <h3>Execution contexts</h3>
        <p className="field-hint">
          When off, Standard applies even if an account or tool has an override.
        </p>
        {(Object.keys(contexts) as PermissionContext[]).map((key) => (
          <SettingRow key={key} label={contexts[key]}>
            <Switch
              aria-label={contexts[key]}
              checked={settings.contexts[key]}
              onCheckedChange={(value) =>
                edit((draft) => {
                  draft.contexts[key] = value;
                })
              }
            />
          </SettingRow>
        ))}
      </section>
      <section className="account-region">
        <SettingRow
          label="Reset permissions"
          description="Restore the default policy and contexts and remove all account and tool overrides."
        >
          <Button
            variant="secondary"
            onClick={() => edit((draft) => Object.assign(draft, defaultPermissions()))}
          >
            Reset all
          </Button>
        </SettingRow>
      </section>
    </>
  );
}

function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener);
  return () => window.removeEventListener('popstate', listener);
}

export function Apps(props: Editor & { catalog: Account[] }) {
  const search = useSyncExternalStore(subscribe, () => location.search);
  return <Accounts key={search} {...props} target={new URLSearchParams(search)} />;
}

function Accounts({
  catalog,
  settings,
  edit,
  target,
}: Editor & { catalog: Account[]; target: URLSearchParams }) {
  const [query, setQuery] = useState('');
  const account = target.get('account'),
    tool = target.get('tool');
  const matches = (label: string) => label.toLowerCase().includes(query.trim().toLowerCase());
  const visible = catalog.flatMap((item) => {
    if (account !== null && item.account !== account) return [];
    const tools = item.tools.filter(
      (t) => (tool === null || t.tool === tool) && (matches(item.label) || matches(t.label)),
    );
    return tools.length || (tool === null && matches(item.label)) ? [{ ...item, tools }] : [];
  });
  function update(id: string, value: Override, key?: string) {
    edit((draft) => {
      const entry = (draft.accounts[id] ??= { policy: 'inherit', tools: {} });
      if (key) {
        if (value === 'inherit' && parent(draft, id).policy !== 'auto') delete entry.tools[key];
        else entry.tools[key] = value;
      } else entry.policy = value;
      if (entry.policy === 'inherit' && !Object.keys(entry.tools).length) delete draft.accounts[id];
    });
  }
  const enabled = (Object.keys(contexts) as PermissionContext[])
    .filter((key) => settings.contexts[key])
    .map((key) => contexts[key]);
  return (
    <>
      <section className="account-region">
        <SearchField
          aria-label="Search accounts and tools"
          placeholder="Search accounts and tools"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery('')}
        />
        <SettingRow
          label={enabled.length ? `Applies to: ${enabled.join(', ')}` : 'All contexts use Standard'}
          description="Tool overrides take priority. Only recently discovered tools and exact HTTP or CLI connection checks are listed. Reopen after tool discovery to refresh."
        >
          {(account !== null || tool !== null) && (
            <Button variant="secondary" onClick={() => navigate('/evil-settings/apps')}>
              Show all
            </Button>
          )}
        </SettingRow>
      </section>
      {!visible.length && (
        <p role="status">
          {query
            ? 'No matches.'
            : account !== null || tool !== null
              ? 'This account or tool is no longer available.'
              : 'No accounts available.'}
        </p>
      )}
      {visible.map(({ account: id, label, tools }) => {
        const entry = settings.accounts[id];
        const base = parent(settings, id);
        return (
          <section className="account-region" key={id}>
            <h3>{label}</h3>
            <SettingRow
              label="Account policy"
              description={`${labels[base.policy]} · ${base.source}`}
            >
              <Select
                aria-label={`${label} account policy`}
                options={overrides}
                value={entry?.policy ?? 'inherit'}
                onValueChange={(value) => update(id, value)}
              />
            </SettingRow>
            {entry && Object.keys(entry.tools).length > 0 && (
              <SettingRow
                label="Tool overrides"
                description="Remove overrides for this account, including unavailable tools."
              >
                <Button
                  variant="secondary"
                  onClick={() =>
                    edit((draft) => {
                      if (draft.accounts[id]) draft.accounts[id].tools = {};
                    })
                  }
                >
                  Reset tools
                </Button>
              </SettingRow>
            )}
            {tools.map((t) => {
              const value = entry?.tools[t.tool];
              const excluded = !value && base.policy === 'auto';
              return (
                <SettingRow
                  key={t.tool}
                  label={t.label}
                  description={effective(settings, id, t.tool)}
                >
                  <Select
                    aria-label={`${label} · ${t.label}`}
                    placeholder="Not included"
                    options={overrides}
                    value={excluded ? '' : (value ?? 'inherit')}
                    onValueChange={(policy) => update(id, policy, t.tool)}
                  />
                </SettingRow>
              );
            })}
          </section>
        );
      })}
    </>
  );
}

export function History({ catalog, history }: Permissions) {
  return (
    <section className="account-region">
      {!history.length && <p role="status">No permission decisions yet.</p>}
      {history.map((event, index) => {
        const account = catalog.find((item) => item.account === event.account);
        const tool = account?.tools.find((item) => item.tool === event.tool);
        return (
          <SettingRow
            key={index}
            label={`${account?.label ?? 'Unavailable account'} · ${tool?.label ?? 'Unavailable tool'}`}
            description={`${new Date(event.at).toLocaleString()} · ${event.context} · ${event.policy} (${event.source})`}
          >
            {tool && (
              <Button
                variant="secondary"
                onClick={() =>
                  navigate(`/evil-settings/apps?account=${event.account}&tool=${event.tool}`)
                }
              >
                Manage
              </Button>
            )}
          </SettingRow>
        );
      })}
    </section>
  );
}
