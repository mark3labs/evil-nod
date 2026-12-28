import { useEffect, useState } from 'react';
import type { Task } from '../../shared/contracts';
import type { CollaborationEvent } from '../../shared/evil/collaboration';
import { errorMessage, post } from '../lib/api';
import { formatDateTime, useDateFormat } from '../lib/date-format';
import { TaskCard } from '../pages/tasks';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { Notice } from '../ui/notice';
import { Participants } from './participants';
import '../components/work-dialog.css';

function Steer({ task }: { task: Task }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const [id, setId] = useState(() => crypto.randomUUID());
  if (!task.botId || !task.messageId || !['working', 'queued', 'waiting'].includes(task.status))
    return null;
  return (
    <form
      className="evil-steer"
      onSubmit={async (e) => {
        e.preventDefault();
        if (sending || !text.trim()) return;
        setSending(true);
        try {
          await post('/api/messages', {
            clientMessageId: id,
            text,
            botId: task.botId,
            replyToMessageId: task.messageId,
          });
          setText('');
          setId(crypto.randomUUID());
          setNotice('Update sent.');
        } catch (cause) {
          setNotice('Could not send this update: ' + errorMessage(cause));
        } finally {
          setSending(false);
        }
      }}
    >
      <Input
        aria-label={'Instructions for ' + task.title}
        placeholder="Add instructions…"
        disabled={sending}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setNotice('');
          setId(crypto.randomUUID());
        }}
      />
      <Button size="sm" type="submit" disabled={sending || !text.trim()}>
        Send
      </Button>
      {notice && <span role="status">{notice}</span>}
    </form>
  );
}

export default function Thread({
  events,
  tasks,
  error,
  close,
}: {
  events: CollaborationEvent[];
  tasks: Map<string, Task>;
  error: string;
  close(): void;
}) {
  const format = useDateFormat();
  const [stopping, setStopping] = useState(false);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    window.addEventListener('nod:focus-message', close);
    return () => window.removeEventListener('nod:focus-message', close);
  }, [close]);
  const starts = new Set(events.filter((e) => e.taskId).map((e) => e.sentId));
  const combined = Array.from(tasks.values()).filter((t) => t.messageId && starts.has(t.messageId));
  const open = new Set<Task>(
    combined.filter((t) => t.status !== 'done' && t.status !== 'cancelled'),
  );
  for (const event of events) {
    const task = event.taskId && tasks.get(event.taskId);
    if (task && task.status !== 'done' && task.status !== 'cancelled') open.add(task);
  }
  async function stopAll() {
    setStopping(true);
    setFailure('');
    const failures = await Promise.all(
      Array.from(open, async (task) => {
        try {
          await post(`/api/tasks/${task.id}/stop`);
        } catch (cause) {
          return `Could not stop ${task.title}: ${errorMessage(cause)}`;
        }
      }),
    );
    setFailure(failures.filter(Boolean).join(' '));
    setStopping(false);
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent bare className="work-dialog evil-thread" initialFocus={false}>
        <header className="work-dialog-head">
          <div className="work-dialog-title">
            <DialogTitle>Shared thread</DialogTitle>
            <DialogDescription>Choose a bot to open its chat.</DialogDescription>
          </div>
          {open.size > 0 && (
            <Button variant="secondary" size="sm" disabled={stopping} onClick={stopAll}>
              {stopping ? 'Stopping…' : `Stop all (${open.size})`}
            </Button>
          )}
        </header>
        <div className="work-dialog-body">
          {error && <Notice kind="error">{error}</Notice>}
          {failure && <Notice kind="error">{failure}</Notice>}
          {events.map((event) => {
            const task = event.taskId && tasks.get(event.taskId);
            return (
              <section key={event.id} className="evil-exchange">
                <header>
                  <Participants event={event} navigate />
                  <time dateTime={event.createdAt}>{formatDateTime(event.createdAt, format)}</time>
                </header>
                <div className="evil-body" dir="auto">
                  {event.body}
                </div>
                {task ? (
                  <>
                    <TaskCard
                      task={task}
                      open={task.status === 'needs_you' || task.status === 'failed'}
                    />
                    <Steer task={task} />
                  </>
                ) : (
                  event.taskId && <span>Task details unavailable</span>
                )}
              </section>
            );
          })}
          {combined.map((task) => (
            <section className="evil-exchange" key={task.id}>
              <strong>Combined task</strong>
              <TaskCard task={task} />
              <Steer task={task} />
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
