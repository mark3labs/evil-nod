import { useCallback, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Task } from '../../shared/contracts';
import type { Collaboration, CollaborationEvent } from '../../shared/evil/collaboration';
import { taskHeadline, taskLabels } from '../../shared/task-status';
import { Participants } from './participants';
import { api, errorMessage } from '../lib/api';
import { Button } from '../ui/button';
import { ArrowBendUpLeftIcon, CaretRightIcon } from '../ui/common-icons';
import { CommunicationCard } from './communication-card';
import './collaboration.css';

const Thread = lazy(() => import('./collaboration-thread'));

export function useCollaboration(botId: string) {
  const [events, setEvents] = useState<CollaborationEvent[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let loading = false;
    async function poll() {
      if (loading || document.hidden) return;
      loading = true;
      window.clearTimeout(timer);
      try {
        const next = await api<Collaboration>(
          '/api/evil/collaboration?botId=' + encodeURIComponent(botId),
          { signal },
        );
        if (signal.aborted) return;
        setEvents((previous) =>
          previous.length === next.events.length &&
          previous.every((event, index) => event.id === next.events[index]?.id)
            ? previous
            : next.events,
        );
        setError('');
      } catch (cause) {
        if (!signal.aborted)
          setError(`Could not refresh the shared thread: ${errorMessage(cause)}`);
      } finally {
        loading = false;
        if (!signal.aborted) timer = window.setTimeout(poll, 5000);
      }
    }
    void poll();
    document.addEventListener('visibilitychange', poll);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [botId]);
  const index = useMemo(() => {
    const messages = new Map<string, CollaborationEvent>();
    const groups = new Map<string, CollaborationEvent[]>();
    for (const event of events) {
      if (event.from === botId) messages.set(event.sentId, event);
      if (event.to === botId) messages.set(event.receivedId, event);
      const group = groups.get(event.group) ?? [];
      group.push(event);
      groups.set(event.group, group);
    }
    return { messages, groups };
  }, [botId, events]);
  return useMemo(() => ({ ...index, error }), [index, error]);
}

type ThreadData = ReturnType<typeof useCollaboration> & {
  tasks: Map<string, Task>;
  open(group: string): void;
};

export function CollaborationProvider({
  data,
  tasks,
  children,
}: {
  data: ReturnType<typeof useCollaboration>;
  tasks?: Task[];
  children: ReactNode;
}) {
  const [group, setGroup] = useState('');
  const linked = useMemo(
    () =>
      new Map(
        tasks?.filter((task) => task.botId && !task.delegation).map((task) => [task.id, task]),
      ),
    [tasks],
  );
  const events = data.groups.get(group);
  const value = useCallback(
    (id: string, reply?: () => void) =>
      communicationCard({ ...data, tasks: linked, open: setGroup }, id, reply),
    [data, linked],
  );
  return (
    <CommunicationCard.Provider value={value}>
      {children}
      {events && (
        <Suspense fallback={null}>
          <Thread events={events} tasks={linked} error={data.error} close={() => setGroup('')} />
        </Suspense>
      )}
    </CommunicationCard.Provider>
  );
}

function communicationCard(data: ThreadData, messageId: string, reply?: () => void) {
  const event = data.messages.get(messageId);
  if (!event) return null;
  const task = event.taskId ? data.tasks.get(event.taskId) : undefined;
  const count = data.groups.get(event.group)?.length;
  return (
    <article
      className="message message-assistant evil-card-row"
      data-message-id={messageId}
      tabIndex={-1}
    >
      <button
        className="evil-communication"
        type="button"
        aria-haspopup="dialog"
        onClick={() => data.open(event.group)}
      >
        <Participants event={event} />
        <span className="evil-body" dir="auto">
          {event.body}
        </span>
        {task && (
          <span className="evil-progress" data-status={task.status}>
            <strong>{taskLabels[task.status]}</strong> {taskHeadline(task)}
          </span>
        )}
        <span className="evil-thread-link">
          {event.taskId ? 'Task' : 'Message'} · View thread ({count}){' '}
          <CaretRightIcon size="sm" aria-hidden="true" />
        </span>
      </button>
      {reply && (
        <Button variant="ghost" size="sm" onClick={reply}>
          <ArrowBendUpLeftIcon size="sm" aria-hidden="true" /> Reply
        </Button>
      )}
    </article>
  );
}
