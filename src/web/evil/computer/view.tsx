import { Button } from '../../ui/button';
import { Notice } from '../../ui/notice';
import { Component, type ReactNode, useEffect, useRef, useState } from 'react';
import type { AppState, ArtifactEntry } from '../../../shared/contracts';
import type { ComputerEvent } from '../../../shared/evil/computer';
import { taskLabels } from '../../../shared/task-status';
import { BotAvatar, NodAvatar } from '../../components/bot-avatar';
import { ArtifactWorkspace } from '../../components/artifact-workspace';
import { useArtifactDrawer } from '../../components/artifact-context';
import { usePageData } from '../../hooks/use-page-data';
import { errorMessage, post } from '../../lib/api';
import { focusMessage } from '../../lib/bots';
import { formatDateTime, formatTime } from '../../lib/date-format';
import { desktopSettingsAvailable } from '../../lib/desktop';
import { navigate } from '../../lib/navigation';
import { pageDataCache } from '../../lib/page-data-cache';
import {
  ArrowUpRightIcon,
  SquaresFourIcon,
  CaretRightIcon,
  ClockIcon,
  CodeIcon,
  ArrowSquareOutIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  GridFourIcon,
  ListBulletsIcon,
  ArrowsOutSimpleIcon,
  ArrowCounterClockwiseIcon,
  ShieldCheckIcon,
  ArrowsSplitIcon,
  XIcon,
} from '../../ui/icons';
import { Screen } from './screen';
import { Windows, type Tool } from './windows';
import { CodeView } from '../../components/attachment-code';
import '../../components/artifact-preview.css';
import './view.css';

const kinds = {
  browser: ['Browser', GlobeIcon],
  terminal: ['Command', CodeIcon],
  files: ['Files', FolderIcon],
  app: ['Connected app', SquaresFourIcon],
  task: ['Work', ClockIcon],
  approval: ['Approval', ShieldCheckIcon],
  tool: ['Tool', ArrowsSplitIcon],
} as const;
const targets: Record<ComputerEvent['kind'], Tool> = {
  browser: 'Browser',
  terminal: 'Terminal',
  files: 'Files',
  app: 'Activity',
  task: 'Activity',
  approval: 'Activity',
  tool: 'Activity',
};
function duration(ms: number) {
  return ms < 1000
    ? `${ms} ms`
    : ms < 60000
      ? `${(ms / 1000).toFixed(1)} s`
      : `${Math.floor(ms / 60000)}m ${Math.floor((ms % 60000) / 1000)}s`;
}
function CallDetails({ event, preview }: { event: ComputerEvent; preview: boolean }) {
  const { call, command, output } = event;
  const [open, setOpen] = useState(false);
  const args = call?.args;
  const hint = args && Object.values(args).join(' · ');
  if (preview) return command || hint ? <code className="ec-hint">{command || hint}</code> : null;
  return (
    <>
      {command && <CodeView text={command} language="shellscript" wrap numbers={false} />}
      {(args || output) && (
        <details onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>
            <CaretRightIcon size="sm" />
            {args ? 'Arguments' : 'Output'}
            <code className="ec-hint">{hint || output?.trimStart().split('\n', 1)[0]}</code>
          </summary>
          {open &&
            (args ? (
              <CodeView text={JSON.stringify(args, null, 2)} language="json" wrap numbers={false} />
            ) : (
              <pre>{output}</pre>
            ))}
        </details>
      )}
    </>
  );
}
function Timeline({
  events,
  terminal = false,
  preview = false,
}: {
  events: ComputerEvent[];
  terminal?: boolean;
  preview?: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const entries = terminal ? events.filter((e) => e.kind === 'terminal') : events;
  useEffect(() => {
    const node = list.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [events]);
  return (
    <div className="ec-history" data-terminal={terminal}>
      {!preview && (
        <div className="ec-row">
          <span>{terminal ? 'Read only · Execution history' : 'Recent activity'}</span>
          <button
            onClick={() => {
              following.current = true;
              if (list.current) list.current.scrollTop = list.current.scrollHeight;
            }}
          >
            Latest ↓
          </button>
        </div>
      )}
      <div
        ref={list}
        className="ec-lines"
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20;
        }}
      >
        {!entries.length && (
          <p>{terminal ? 'No commands in recent activity.' : 'No recent activity.'}</p>
        )}
        {(preview ? entries.slice(-3) : entries).map((event) => {
          const { kind, status, at, durationMs, call } = event;
          const [label, Icon] = kinds[kind];
          return (
            <div key={`${at}-${kind}-${status}-${call?.name ?? ''}`} className="ec-entry">
              <div className="ec-line">
                <Icon size="nav" />
                <span>
                  <strong>{call?.name ?? label}</strong> · {status}
                  {durationMs !== undefined && ` · ${duration(durationMs)}`}
                </span>
                <time title={formatDateTime(at)} dateTime={at}>
                  {formatTime(at)}
                </time>
              </div>
              <CallDetails event={event} preview={preview} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
function Files({ entries, preview = false }: { entries: ArtifactEntry[]; preview?: boolean }) {
  const drawer = useArtifactDrawer();
  return (
    <div className="ec-files">
      <div className="ec-row">
        <span>Shared across tasks</span>
        <button onClick={() => navigate('/artifacts')}>
          Artifacts <ArrowUpRightIcon size="sm" />
        </button>
      </div>
      {!entries.length && <p>No shared files yet.</p>}
      {(preview ? entries.slice(0, 3) : entries).map((entry) => (
        <button
          key={entry.artifact.id}
          onClick={(e) =>
            drawer.open(entry.artifact.id, { element: e.currentTarget, keyboard: e.detail === 0 })
          }
        >
          <FileTextIcon size="nav" />
          <span>{entry.artifact.name}</span>
          <time title={formatDateTime(entry.createdAt)}>{formatTime(entry.createdAt)}</time>
        </button>
      ))}
    </div>
  );
}
function StopTask({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await post(`/api/tasks/${id}/stop`);
          } catch (cause) {
            setError(errorMessage(cause));
            setBusy(false);
          }
        }}
      >
        {busy ? 'Stopping…' : 'Stop task'}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}

type Props = {
  state: AppState;
  connected: boolean;
  taskId?: string;
  compact?: boolean;
  onClose: () => void;
  onExpand?: () => void;
};
class ViewerBoundary extends Component<
  { children: ReactNode; onClose(): void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="empty-state">
        <Notice>Computer could not be displayed.</Notice>
        <Button onClick={this.props.onClose}>Back to chat</Button>
      </div>
    ) : (
      this.props.children
    );
  }
}

export function ComputerView(props: Props) {
  return (
    <section
      id={!props.compact ? 'workspace' : undefined}
      tabIndex={-1}
      className={!props.compact ? 'evil-view-full' : 'evil-view-split'}
      aria-label="Computer"
      data-analytics-private
    >
      <ViewerBoundary onClose={props.onClose}>
        <Desktop {...props} />
      </ViewerBoundary>
    </section>
  );
}
function Desktop({ state, connected, taskId, compact, onClose, onExpand }: Props) {
  const tasks = state.tasks ?? [];
  const bots = state.bots ?? [];
  const [selection, setSelection] = useState({ id: taskId, automatic: true });
  const newest = state.activity?.findLast(
    (item) =>
      item.doing !== 'queued' &&
      (item.taskId
        ? tasks.some((task) => task.id === item.taskId)
        : !item.background &&
          !item.runId &&
          (!item.botId || bots.some((bot) => bot.id === item.botId))),
  );
  const liveId = newest?.taskId ?? (newest?.botId ? `bot:${newest.botId}` : undefined);
  const botChat = selection.id?.startsWith('bot:') ? selection.id.slice(4) : undefined;
  const id = botChat ? undefined : selection.id;
  const task = tasks.find((t) => t.id === id);
  const botId = task?.botId ?? botChat;
  const bot = bots.find((b) => b.id === botId);
  const name = bot?.name ?? (botId || (id && !task) ? 'Unavailable' : 'Nod');
  const holding = task && ['working', 'queued', 'needs_you'].includes(task.status);
  if (connected && selection.automatic && !holding && newest && selection.id !== liveId)
    setSelection({ ...selection, id: liveId });
  const query = new URLSearchParams({
    threadId: state.threadId,
    ...(id ? { taskId: id } : botChat ? { botId: botChat } : {}),
  }).toString();
  const path = '/api/evil/computer?' + query;
  const history = usePageData<{ events: ComputerEvent[] }>(path);
  const files = usePageData<{ artifacts: ArtifactEntry[] }>('/api/artifacts');
  const entries = files.error ? [] : (files.data?.artifacts ?? []);
  const events = history.error ? [] : (history.data?.events ?? []);
  const last = events.at(-1);
  const [active, setActive] = useState<Tool>('Overview');
  const [follow, setFollow] = useState(false);
  const [focus, setFocus] = useState(false);
  const [reset, setReset] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const select = (tool: Tool) => {
    setFollow(false);
    setActive(tool);
  };
  const work = state.activity?.find((a) =>
    id ? a.taskId === id : !a.taskId && (a.botId ?? undefined) === botChat && !a.background,
  );
  const turn = state.turns.find(
    (t) => (t.botId ?? undefined) === botChat && (t.source === 'user' || t.source === 'resume'),
  );
  const running =
    Boolean(work && work.doing !== 'queued') ||
    (task ? task.status === 'working' : !id && turn?.status === 'running');
  const handoff = task?.browserHandoff
    ? task.questionMessageId
    : !id
      ? turn?.handoffMessageId
      : null;
  const waiting = handoff || task?.status === 'needs_you' || (!id && turn?.status === 'waiting');
  const status = handoff
    ? 'Browser handoff'
    : waiting
      ? 'Needs you'
      : task
        ? taskLabels[task.status]
        : id
          ? 'Unavailable'
          : running
            ? 'Working'
            : turn?.status === 'failed'
              ? 'Failed'
              : turn?.status === 'cancelled'
                ? 'Stopped'
                : turn?.status === 'queued'
                  ? 'Starting'
                  : 'Idle';
  const latestBrowser = events.findLast((event) => event.kind === 'browser');
  const started = events.findLast((event) => event.kind === 'task' && event.status === 'started');
  const operation =
    running && last && last.kind !== 'task' ? `${kinds[last.kind][0]} · ${last.status}` : status;
  const paused = !connected
    ? 'Disconnected'
    : waiting
      ? 'Protected · Continue in chat'
      : !running || history.error || !latestBrowser || (started && latestBrowser.at < started.at)
        ? 'The browser appears here when Nod uses it.'
        : undefined;
  useEffect(() => {
    const refresh = () => pageDataCache.revalidateActive(path);
    refresh();
    window.addEventListener('nod:trace', refresh);
    return () => window.removeEventListener('nod:trace', refresh);
  }, [path, state.activity, connected]);
  useEffect(() => {
    if (!follow || !last || !connected || waiting || !running) return;
    const timer = setTimeout(() => setActive(targets[last.kind]), 250);
    return () => clearTimeout(timer);
  }, [last?.kind, last?.at, follow, connected, waiting, running]);
  const browser = (
    <Screen
      key={query + (started?.at ?? '') + (paused ?? '')}
      revision={work?.quietSince ?? latestBrowser?.at}
      query={query}
      paused={paused}
    />
  );
  const recent = (preview: boolean) =>
    files.error ? <p role="alert">{files.error}</p> : <Files entries={entries} preview={preview} />;
  function timeline(terminal: boolean, preview = false) {
    return history.error ? (
      <p role="alert">{history.error}</p>
    ) : (
      <Timeline events={events} terminal={terminal} preview={preview} />
    );
  }
  function render(tool: Tool) {
    switch (tool) {
      case 'Browser':
        return browser;
      case 'Terminal':
        return timeline(true);
      case 'Activity':
        return timeline(false);
      case 'Files':
        return recent(false);
      case 'Overview':
        return (
          <div className="ec-overview">
            <div className="ec-summary">
              <div>
                <strong>
                  {task?.title ??
                    (id ? 'Task unavailable' : botChat ? 'Conversation' : 'Main conversation')}
                </strong>
                <small>
                  {status}
                  {task?.closedAt &&
                    ` · ${duration(Date.parse(task.closedAt) - Date.parse(task.createdAt))}`}
                </small>
              </div>
              {task && running && <StopTask key={task.id} id={task.id} />}
            </div>
            <div className="ec-grid">
              {(['Browser', 'Activity', 'Terminal', 'Files'] as const).map((tool) => (
                <section key={tool}>
                  <button className="ec-label" onClick={() => select(tool)}>
                    {tool}
                    <CaretRightIcon size="sm" />
                  </button>
                  {tool === 'Browser'
                    ? browser
                    : tool === 'Files'
                      ? recent(true)
                      : timeline(tool === 'Terminal', true)}
                </section>
              ))}
            </div>
          </div>
        );
    }
  }
  return (
    <ArtifactWorkspace
      key={query}
      className={`ec-view${expanded ? ' ec-expanded' : ''}`}
      files={entries.map(({ artifact }) => ({ ...artifact, readOnly: true }))}
      fullView
    >
      <header className="ec-header">
        <label>
          <span className="ec-identity" title={name}>
            {bot ? (
              <BotAvatar name={bot.name} avatar={bot.avatar} size="sm" paused={!running} />
            ) : (
              !botId && <NodAvatar size="sm" paused={!running} />
            )}
            <strong>{name}</strong>
          </span>
          <select
            aria-label="View work"
            value={selection.automatic ? 'live' : (selection.id ?? '')}
            onChange={(e) => {
              const value = e.target.value;
              setSelection({
                automatic: value === 'live',
                id: value === 'live' ? liveId : value || undefined,
              });
            }}
          >
            <option value="live">
              Live ·{' '}
              {selection.automatic
                ? (task?.title ?? (botChat ? 'Conversation' : 'Main conversation'))
                : 'Current work'}
            </option>
            {id && !task && <option value={id}>Unavailable</option>}
            {[undefined, ...bots].map((person) => (
              <optgroup key={person?.id ?? 'main'} label={person?.name ?? 'Nod'}>
                <option value={person ? `bot:${person.id}` : ''}>
                  {person ? 'Conversation' : 'Main conversation'}
                </option>
                {tasks
                  .filter((t) => (t.botId ?? undefined) === person?.id)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title} · {taskLabels[t.status]}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <button
          className="ec-pill"
          title="Open activity"
          data-working={running && connected}
          onClick={() => select('Activity')}
        >
          <ClockIcon size="nav" />
          <span aria-live="polite">{connected ? operation : `Disconnected · ${status}`}</span>
          <CaretRightIcon size="sm" />
        </button>
        <div className="ec-controls">
          <button title="Follow Nod" aria-pressed={follow} onClick={() => setFollow(!follow)}>
            Follow
          </button>
          {!compact && (
            <>
              <button
                title={focus ? 'Desktop mode' : 'Focus mode'}
                aria-pressed={focus}
                onClick={() => setFocus(!focus)}
              >
                {focus ? <GridFourIcon size="nav" /> : <ListBulletsIcon size="nav" />}
              </button>
              <button
                title="Reset layout"
                onClick={() => {
                  setReset(reset + 1);
                  select('Overview');
                }}
              >
                <ArrowCounterClockwiseIcon size="nav" />
              </button>
            </>
          )}
          {!desktopSettingsAvailable() && selection.automatic && (
            <a
              href="/evil/computer"
              rel="noopener noreferrer"
              target="_blank"
              title="Pop out Computer"
            >
              <ArrowSquareOutIcon size="nav" />
            </a>
          )}
          <button
            title={expanded ? 'Exit full screen' : 'Expand Computer'}
            onClick={() => (onExpand ? onExpand() : setExpanded(!expanded))}
          >
            <ArrowsOutSimpleIcon size="nav" />
          </button>
          <button title="Back to chat" onClick={onClose}>
            <XIcon size="md" />
          </button>
        </div>
      </header>
      {waiting && (
        <button
          className="ec-prompt"
          onClick={() => {
            onClose();
            const message = handoff ?? task?.questionMessageId;
            if (message) focusMessage(message, botId);
          }}
        >
          {handoff ? 'Open browser handoff in chat' : 'Continue in chat'}{' '}
          <ArrowUpRightIcon size="sm" />
        </button>
      )}
      <Windows
        active={active}
        select={select}
        focus={Boolean(compact || focus)}
        render={render}
        reset={reset}
      />
    </ArtifactWorkspace>
  );
}
