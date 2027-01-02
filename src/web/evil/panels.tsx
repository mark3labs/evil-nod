import { useState, useSyncExternalStore } from 'react';
import {
  builtinGroups,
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
          label="Global app policy"
          description="Auto-approve allows all listed app tools, including API secret methods, in enabled contexts. New or changed tools stay on Standard."
        >
          <Select
            aria-label="Global app policy"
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
          When off, Standard applies to apps and built-in tools regardless of overrides.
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
          description="Restore the default policy and contexts and remove all app and built-in tool overrides."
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
          label={contextSummary(settings)}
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

function contextSummary(settings: PermissionSettings) {
  const enabled = (Object.keys(contexts) as PermissionContext[])
    .filter((key) => settings.contexts[key])
    .map((key) => contexts[key]);
  return enabled.length ? 'Applies to: ' + enabled.join(', ') : 'All contexts use Standard';
}

function builtinOptions(ask: boolean, auto: boolean) {
  return policies.filter(({ value }) => (ask || value !== 'ask') && (auto || value !== 'auto'));
}

export function Builtins({ settings, edit }: Editor) {
  const search = useSyncExternalStore(subscribe, () => location.search);
  const target = new URLSearchParams(search);
  const account = target.get('account');
  const operation = target.get('tool');
  const { builtins } = settings;
  function update(id: string, value: PermissionSettings['builtins'][string] | 'inherit') {
    edit((draft) => {
      if (value === 'inherit') delete draft.builtins[id];
      else draft.builtins[id] = value;
    });
  }
  return (
    <>
      <section className="account-region">
        <SettingRow
          label={contextSummary(settings)}
          description="Operations inherit their group policy unless overridden. Auto-approve skips model review and confirmation for eligible operations. The model won’t check for conflicting instructions."
        >
          {account && (
            <Button variant="secondary" onClick={() => navigate('/evil-settings/builtins')}>
              Show all
            </Button>
          )}
        </SettingRow>
      </section>
      {builtinGroups
        .filter((group) => !account || group.id === account)
        .map((group) => {
          const base = builtins[group.id] ?? 'standard';
          const ask = group.tools.every((tool) => tool.ask);
          const auto = group.tools.some((tool) => tool.auto);
          const count = group.tools.filter((tool) => builtins[tool.id]).length;
          return (
            <section className="account-region" key={group.id}>
              <h3>{group.label}</h3>
              <SettingRow
                label="Group policy"
                description={
                  auto && !ask
                    ? 'Group Auto-approve applies only to operations that offer it below.'
                    : undefined
                }
              >
                <Select
                  aria-label={group.label + ' group policy'}
                  options={builtinOptions(ask, auto)}
                  value={base}
                  onValueChange={(value) =>
                    update(group.id, value === 'standard' ? 'inherit' : value)
                  }
                />
              </SettingRow>
              <details className="evil-tools" open={!!account || undefined}>
                <summary>
                  Individual operations · {count} {count === 1 ? 'override' : 'overrides'}
                </summary>
                {group.tools
                  .filter((tool) => !account || !operation || operation === tool.id)
                  .map((tool) => {
                    const value = builtins[tool.id];
                    return (
                      <SettingRow
                        key={tool.id}
                        label={tool.label}
                        description={
                          value
                            ? labels[value] + ' · operation'
                            : base === 'auto' && !tool.auto
                              ? 'Standard · not eligible for Auto-approve'
                              : labels[base] + ' · group'
                        }
                      >
                        <Select
                          aria-label={group.label + ' · ' + tool.label}
                          options={[
                            { value: 'inherit' as const, label: labels.inherit },
                            ...builtinOptions(tool.ask, tool.auto),
                          ]}
                          value={value ?? 'inherit'}
                          onValueChange={(policy) => update(tool.id, policy)}
                        />
                      </SettingRow>
                    );
                  })}
              </details>
              {(builtins[group.id] || count > 0) && (
                <SettingRow
                  label="Reset group"
                  description="Restore Standard and remove all operation overrides in this group."
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      edit((draft) => {
                        delete draft.builtins[group.id];
                        for (const tool of group.tools) delete draft.builtins[tool.id];
                      })
                    }
                  >
                    Reset group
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
        Last 100 app and built-in tool decisions. An allowed action can still fail before it
        completes.
      </p>
      {!history.length && <p role="status">No permission decisions yet.</p>}
      {history.map((event, index) => {
        const account = catalog.find((item) => item.account === event.account);
        const group = builtinGroups.find((item) => item.id === event.account);
        const tool = group
          ? group.tools.find((item) => item.id === event.tool)
          : account?.tools.find((item) => item.tool === event.tool);
        return (
          <SettingRow
            key={index}
            label={event.policy}
            description={
              <>
                {group?.label ?? account?.label ?? 'Unavailable account'} ·{' '}
                {tool?.label ?? 'Unlisted tool'}
                <br />
                {new Date(event.at).toLocaleString()} · {event.context} · {event.source}
              </>
            }
          >
            {tool && (
              <Button
                variant="secondary"
                onClick={() =>
                  navigate(
                    '/evil-settings/' +
                      (group ? 'builtins' : 'apps') +
                      '?' +
                      new URLSearchParams({ account: event.account, tool: event.tool }),
                  )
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
