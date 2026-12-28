import { useState, useSyncExternalStore } from 'react';
import {
  defaultPermissions,
  type PermissionSettings,
  type PermissionContext,
} from '../../shared/evil/permissions';
import { navigate } from '../lib/navigation';
import { Switch } from '../ui/switch';
import Select from '../ui/select';
import { SettingRow } from '../ui/setting-row';
import { Button } from '../ui/button';
import { SearchField } from '../ui/search-field';
import {
  changePolicy,
  coverage,
  includeTools,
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

function policyOptions<T extends Override>(options: { value: T; label: string }[], total: number) {
  return total
    ? options
    : options.map((option) => ({ ...option, disabled: option.value === 'auto' }));
}

const noTools = 'No tools listed. Refresh tools before selecting Auto-approve.';

type Editor = {
  settings: PermissionSettings;
  edit: (update: (draft: PermissionSettings) => void) => void;
};

export function Defaults({ settings, edit, catalog }: Editor & { catalog: Account[] }) {
  const { total, summary } = coverage(settings, catalog);
  return (
    <>
      <section className="account-region">
        <SettingRow
          label="Global policy"
          description="Auto-approve allows all listed tools, including API secret methods, in enabled contexts. New or changed tools stay on Standard."
        >
          <Select
            aria-label="Global policy"
            options={policyOptions(policies, total)}
            value={settings.policy}
            onValueChange={(value) =>
              edit((draft) => {
                changePolicy(draft, catalog, value);
              })
            }
          />
        </SettingRow>
        <SettingRow
          label={`${total} ${total === 1 ? 'tool' : 'tools'} across ${catalog.length} ${catalog.length === 1 ? 'account' : 'accounts'}`}
          description={total ? summary : noTools}
        >
          <Button size="sm" variant="secondary" onClick={() => navigate('/evil-settings/apps')}>
            Manage apps
          </Button>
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

type AppsProps = Editor & {
  catalog: Account[];
  refresh: (target: Account) => void;
  refreshing: boolean | string;
  disabled: boolean;
};

export function Apps(props: AppsProps) {
  const search = useSyncExternalStore(subscribe, () => location.search);
  return <Accounts key={search} {...props} target={new URLSearchParams(search)} />;
}

function Accounts({
  catalog,
  settings,
  edit,
  target,
  refresh,
  refreshing,
  disabled,
}: AppsProps & { target: URLSearchParams }) {
  const [query, setQuery] = useState('');
  const account = target.get('account'),
    tool = target.get('tool');
  const matches = (label: string) => label.toLowerCase().includes(query.trim().toLowerCase());
  const visible = catalog.flatMap((item) => {
    if (account !== null && item.account !== account) return [];
    const tools = item.tools.filter(
      (t) => (tool === null || t.tool === tool) && (matches(item.label) || matches(t.label)),
    );
    return tools.length || (tool === null && matches(item.label)) ? [{ item, tools }] : [];
  });
  function update(id: string, value: Override, key?: string) {
    edit((draft) => {
      if (!key) return changePolicy(draft, catalog, value, id);
      const entry = (draft.accounts[id] ??= { policy: 'inherit', tools: {} });
      if (value === 'inherit' && parent(draft, id).policy !== 'auto') delete entry.tools[key];
      else entry.tools[key] = value;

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
          placeholder="Search apps and tools"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery('')}
        />
        <SettingRow
          label={enabled.length ? `Applies to: ${enabled.join(', ')}` : 'All contexts use Standard'}
          description="Tool overrides take priority. New tools stay outside automatic grants. API secret methods cover all paths on the saved origin. HTTP and CLI connections list only exact checks."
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
      {visible.map(({ item, tools }) => {
        const { account: id, label } = item;
        const { missing, total, summary } = coverage(settings, [item]);
        const entry = settings.accounts[id];
        const base = parent(settings, id);
        return (
          <section className="account-region" key={id}>
            <h3 className="evil-account-label">{label}</h3>
            <div className="evil-refresh">
              <span role="status">
                {total ? `${total} ${total === 1 ? 'tool' : 'tools'} · ${summary}` : noTools}
              </span>
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Refresh tools for ${label}`}
                disabled={disabled}
                onClick={() => refresh(item)}
              >
                {refreshing === id ? 'Refreshing…' : 'Refresh tools'}
              </Button>
            </div>
            <SettingRow
              label="Account policy"
              description={
                base.policy === 'auto' && !total
                  ? 'No tools available to verify. Refresh before reviewing access.'
                  : `${labels[base.policy]} · ${base.source}`
              }
            >
              <Select
                aria-label={`${label} account policy`}
                options={policyOptions(overrides, total)}
                value={entry?.policy ?? 'inherit'}
                onValueChange={(value) => update(id, value)}
              />
            </SettingRow>
            {missing > 0 && (
              <SettingRow
                label={`${missing} ${missing === 1 ? 'tool is' : 'tools are'} not included`}
                description="These tools use Standard. Include all unassigned tools on this account, even those hidden by search. Explicit overrides stay unchanged."
              >
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => edit((draft) => includeTools(draft, item))}
                >
                  Include all current tools
                </Button>
              </SettingRow>
            )}
            {total > 0 && (
              <details
                className="evil-tools"
                open={!!query || !!tool || catalog.length === 1 || undefined}
              >
                <summary>
                  {tools.length === total
                    ? 'Individual tools'
                    : `Showing ${tools.length} of ${total} tools`}
                </summary>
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
              </details>
            )}
            {entry && Object.keys(entry.tools).length > 0 && (
              <SettingRow
                label="Reset tools"
                description="Remove all tool overrides and automatic inclusions for this account."
              >
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    edit((draft) => {
                      draft.accounts[id].tools = {};
                    })
                  }
                >
                  Reset tools
                </Button>
              </SettingRow>
            )}
          </section>
        );
      })}
    </>
  );
}

export function History({ catalog, history }: Permissions) {
  return (
    <section className="account-region">
      <p className="field-hint">
        Last 100 app decisions. An allowed action can still fail before it completes.
      </p>
      {!history.length && <p role="status">No permission decisions yet.</p>}
      {history.map((event, index) => {
        const account = catalog.find((item) => item.account === event.account);
        const tool = account?.tools.find((item) => item.tool === event.tool);
        return (
          <SettingRow
            key={index}
            label={event.policy}
            description={
              <>
                {account?.label ?? 'Unavailable account'} · {tool?.label ?? 'Unlisted tool'}
                <br />
                {new Date(event.at).toLocaleString()} · {event.context} · {event.source}
              </>
            }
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
