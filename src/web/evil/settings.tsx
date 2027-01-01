import { useEffect, useRef, useState } from 'react';
import type { PermissionSettings } from '../../shared/evil/permissions';
import { api, ApiError, errorMessage } from '../lib/api';
import { guardNavigation, navigate } from '../lib/navigation';
import { SquaresFourIcon, CalendarDotsIcon, ShieldCheckIcon } from '../ui/common-icons';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../ui/dialog';
import { Loading } from '../ui/loading';
import { Notice } from '../ui/notice';
import { SettingRow } from '../ui/setting-row';
import './permissions.css';
import { ArrowsClockwiseIcon, WrenchIcon } from '../ui/icons';
import { EvilIcon } from './icon';
import { Connectors } from './connectors';
import { Apps, Builtins, Defaults, History } from './panels';
import { changes, coverage, type Account, type Permissions, type Snapshot } from './permissions';
import { evilSection, sections } from './routes';
import '../components/account-settings.css';
import '../components/account-region.css';

const endpoint = '/api/evil/permissions';
const icons = {
  General: EvilIcon,
  Apps: SquaresFourIcon,
  'Built-in tools': WrenchIcon,
  History: CalendarDotsIcon,
  Permissions: ShieldCheckIcon,
  Connectors: SquaresFourIcon,
};

function failure(reason: unknown) {
  const status = reason instanceof ApiError ? ` (HTTP ${reason.status})` : '';
  return `${status}: ${errorMessage(reason)}`;
}

function General() {
  const build = import.meta.env?.VITE_EVIL_BUILD || 'Local build';
  return (
    <section className="account-region" aria-labelledby="evil-about">
      <h3 id="evil-about">About Evil Nod</h3>
      <SettingRow label="Build" description="Evil Nod is an independent fork of Nod by n8n.">
        {build}
      </SettingRow>
      <SettingRow
        label="Project"
        description={
          <>
            <a href="https://github.com/mark3labs/evil-nod" target="_blank" rel="noreferrer">
              Source code
            </a>{' '}
            ·{' '}
            <a
              href="https://github.com/mark3labs/evil-nod/releases"
              target="_blank"
              rel="noreferrer"
            >
              Release notes
            </a>
          </>
        }
      />
    </section>
  );
}

export default function EvilSettings({
  section,
  onClose,
}: {
  section: keyof typeof icons;
  onClose(): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const activeTab = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    activeTab.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [section]);
  const [data, setData] = useState<Permissions>();
  const [draft, setDraft] = useState<PermissionSettings>();
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [review, setReview] = useState(false);
  const [exit, setExit] = useState<() => void>();
  const [reload, setReload] = useState(0);
  const [refreshing, setRefreshing] = useState<boolean | string>(false);
  const [status, setStatus] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const needed = section !== 'General' && section !== 'Connectors';
  useEffect(() => {
    if (!needed || data) return;
    setError('');
    const controller = new AbortController();
    api<Permissions>(endpoint, { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted)
          setData({
            ...response,
            catalog: response.catalog ?? [],
            history: response.history ?? [],
          });
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(`Failed to load permissions${failure(reason)}`);
      });
    return () => controller.abort();
  }, [needed, data, reload]);
  const settings = draft ?? data?.settings;
  async function refresh(target?: Account) {
    if (refreshing || saving || !data) return;
    setRefreshing(target?.account ?? true);
    setStatus('');
    setRefreshError('');
    try {
      const history = section === 'History';
      const next = await api<Permissions>(
        history ? endpoint : `${endpoint}/refresh`,
        history
          ? {}
          : {
              method: 'POST',
              body: target ? JSON.stringify({ account: target.account }) : undefined,
            },
      );
      if (next.revision !== data.revision && dirty) {
        setStale(true);
        setError('Permissions changed elsewhere.');
        return;
      }
      if (!dirty) setDraft(undefined);
      setData(next);
      const count = target
        ? (next.catalog.find((item) => item.account === target.account)?.tools.length ?? 0)
        : next.catalog.reduce((n, item) => n + item.tools.length, 0);
      setStatus(
        history
          ? 'History updated.'
          : `${target ? target.label + ': ' : ''}Found ${count} ${count === 1 ? 'tool' : 'tools'}. No permissions changed.`,
      );
    } catch (reason) {
      setRefreshError(`Refresh failed${failure(reason)}`);
    } finally {
      setRefreshing(false);
    }
  }
  const diff = data && settings && draft ? changes(data.settings, settings, data.catalog) : [];
  const dirty = diff.length > 0;
  useEffect(() => {
    if (!dirty) return;
    return guardNavigation((path, proceed) => {
      if (evilSection(path.split(/[?#]/, 1)[0])) return true;
      if (!saving) setExit(() => proceed);
      return false;
    });
  }, [dirty, saving]);
  function edit(update: (settings: PermissionSettings) => void) {
    if (!data || saving || stale || refreshing) return;
    setStatus('');
    const next = structuredClone(dirty && draft ? draft : data.settings);
    update(next);
    setDraft(next);
    setError('');
  }
  function discard() {
    setDraft(undefined);
    setError('');
    setExit(undefined);
    if (stale || !data) {
      setData(undefined);
      setStale(false);
      setReload((n) => n + 1);
    }
  }
  async function save() {
    if (!data || !settings || saving || stale) return;
    setSaving(true);
    try {
      const result = await api<Snapshot>(endpoint, {
        method: 'PUT',
        body: JSON.stringify({ revision: data.revision, settings }),
      });
      setData({ ...data, ...result });
      setStatus('Permissions saved.');
      setDraft(undefined);
      setError('');
    } catch (reason) {
      setError(`Failed to save permissions${failure(reason)}`);
      setStale(reason instanceof ApiError && reason.status === 409);
    } finally {
      setSaving(false);
      setReview(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        if (dirty) details.cancel();
        onClose();
      }}
    >
      <DialogContent
        bare
        className="account-settings settings-dialog evil-dialog"
        initialFocus={() => heading.current}
        finalFocus={false}
      >
        <DialogTitle className="sr-only">Evil Settings</DialogTitle>
        <nav className="settings-nav" aria-label="Evil Settings sections">
          <ul>
            {sections.map(({ path, label }) => {
              const Icon = icons[label];
              return (
                <li key={path}>
                  <a
                    ref={section === label ? activeTab : undefined}
                    href={path}
                    className="settings-nav-item"
                    aria-current={section === label ? 'page' : undefined}
                    onClick={(event) => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      setStatus('');
                      navigate(path, () => requestAnimationFrame(() => heading.current?.focus()));
                    }}
                  >
                    <Icon />
                    <span>{label}</span>
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="settings-main">
          <div key={section} className="settings-scroll">
            <div className="account-settings-body">
              <section className="settings-category" aria-labelledby="evil-heading">
                <h2 id="evil-heading" tabIndex={-1} ref={heading}>
                  {section}
                </h2>
                {data && settings && needed && section !== 'Built-in tools' && !stale && (
                  <>
                    <div className="evil-refresh" aria-busy={!!refreshing}>
                      <span role="status">
                        {status ||
                          (section === 'History'
                            ? 'Review what happened and why.'
                            : 'Refresh to discover tools from connected services. This won’t change permissions.')}
                      </span>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={saving || !!refreshing}
                        onClick={() => void refresh()}
                      >
                        <ArrowsClockwiseIcon size="sm" aria-hidden="true" />
                        {refreshing === true
                          ? 'Refreshing…'
                          : section === 'History'
                            ? 'Refresh history'
                            : 'Refresh all tools'}
                      </Button>
                    </div>
                    {refreshError && (
                      <Notice onDismiss={() => setRefreshError('')}>{refreshError}</Notice>
                    )}
                    {data.errors?.map((message, i) => (
                      <Notice key={i}>{message}</Notice>
                    ))}
                  </>
                )}
                {section === 'General' ? (
                  <General />
                ) : section === 'Connectors' ? (
                  <Connectors />
                ) : !data || !settings ? (
                  error ? null : (
                    <Loading />
                  )
                ) : stale ? (
                  <Notice kind="info">
                    Permissions changed elsewhere. Reload to discard your edits and view the latest
                    settings.
                  </Notice>
                ) : section === 'Permissions' ? (
                  <Defaults catalog={data.catalog} settings={settings} edit={edit} />
                ) : section === 'Built-in tools' ? (
                  <>
                    {status && <p role="status">{status}</p>}
                    <Builtins settings={settings} edit={edit} />
                  </>
                ) : section === 'Apps' ? (
                  <Apps
                    refresh={refresh}
                    refreshing={refreshing}
                    disabled={saving || !!refreshing}
                    catalog={data.catalog}
                    settings={settings}
                    edit={edit}
                  />
                ) : (
                  <History {...data} />
                )}
              </section>
            </div>
          </div>
          {(dirty || error) && (
            <footer className="settings-save-bar">
              {error ? (
                <p role="alert" className="settings-save-error">
                  {error}
                </p>
              ) : (
                <span>Unsaved changes</span>
              )}
              <div className="settings-save-actions">
                {stale || !data ? (
                  <Button onClick={discard}>Reload</Button>
                ) : (
                  <>
                    <Button variant="ghost" onClick={discard} disabled={saving}>
                      Discard
                    </Button>
                    <Button disabled={saving || !!refreshing} onClick={() => setReview(true)}>
                      Save changes
                    </Button>
                  </>
                )}
              </div>
            </footer>
          )}
        </div>
        <Dialog
          open={review || !!exit}
          onOpenChange={(open, details) => {
            if (saving) details.cancel();
            else if (!open) {
              setReview(false);
              setExit(undefined);
            }
          }}
        >
          <DialogContent className="settings-review-dialog">
            <DialogTitle>
              {exit ? 'Discard permission changes?' : 'Save permission changes?'}
            </DialogTitle>
            <DialogDescription>
              {exit
                ? 'Leaving will discard your edits.'
                : 'Saving invalidates pending app and built-in confirmations tied to these permissions. Auto-approve skips model review for eligible built-in operations and listed app tools in enabled contexts.'}
            </DialogDescription>
            {!exit && data && settings && (
              <p>Apps: {coverage(settings, data.catalog).summary} · after saving</p>
            )}
            <dl className="settings-change-list evil-changes">
              {diff.map(({ label, before, after }, index) => (
                <div key={index}>
                  <dt>{label}</dt>
                  <dd>
                    <span>{before}</span> → <strong>{after}</strong>
                  </dd>
                </div>
              ))}
            </dl>
            <div className="dialog-actions">
              <Button
                variant="ghost"
                disabled={saving}
                onClick={() => {
                  setExit(undefined);
                  setReview(false);
                }}
              >
                Keep editing
              </Button>
              {exit ? (
                <Button
                  variant="destructive"
                  onClick={() => {
                    discard();
                    exit();
                  }}
                >
                  Discard
                </Button>
              ) : (
                <Button disabled={saving} onClick={() => void save()}>
                  {saving ? 'Saving…' : 'Confirm save'}
                </Button>
              )}
            </div>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}
