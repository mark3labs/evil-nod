import { useContext, useEffect, useState } from 'react';
import type { Collaboration, CollaborationRule, Mode } from '../../shared/evil/collaboration';
import { api, ApiError, errorMessage } from '../lib/api';
import { ChatBots, type Bot } from '../lib/bots';
import Select from '../ui/select';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { Loading } from '../ui/loading';
import { Notice } from '../ui/notice';
import './collaboration-settings.css';

const endpoint = '/api/evil/collaboration';
const modes = [
  { value: 'ask', label: 'Ask' },
  { value: 'automatic', label: 'Automatic' },
  { value: 'disabled', label: 'Disabled' },
] as const;
const actions = { message: 'Messages', task: 'Tasks' } as const;
type Action = keyof typeof actions;
const key = (rule: CollaborationRule) => `${rule.from}:${rule.to}`;

function failure(action: string, cause: unknown) {
  const status = cause instanceof ApiError ? ` (HTTP ${cause.status})` : '';
  return `Could not ${action} permissions${status}: ${errorMessage(cause)}`;
}

export default function CollaborationDialog({ bot, onClose }: { bot: Bot; onClose(): void }) {
  const peers = useContext(ChatBots).filter((peer) => peer.id !== bot.id);
  const [data, setData] = useState<Pick<Collaboration, 'revision' | 'rules'>>();
  const [changes, setChanges] = useState(new Map<string, CollaborationRule>());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const hasPeers = peers.length > 0;
  useEffect(() => {
    if (!hasPeers) return;
    const controller = new AbortController();
    void api<Collaboration>(endpoint, { signal: controller.signal }).then(
      ({ revision, rules }) => {
        if (!controller.signal.aborted) setData({ revision, rules });
      },
      (cause) => {
        if (!controller.signal.aborted) setError(failure('load', cause));
      },
    );
    return () => controller.abort();
  }, [attempt, hasPeers]);

  const original = new Map(data?.rules.map((rule) => [key(rule), rule]));
  function pair(from: string, to: string): CollaborationRule {
    const id = `${from}:${to}`;
    return changes.get(id) ?? original.get(id) ?? { from, to, message: 'ask', task: 'ask' };
  }
  function edit(rows: CollaborationRule[], action: Action, mode: Mode) {
    const next = new Map(changes);
    for (const row of rows) {
      const id = key(row);
      const updated = { ...row, [action]: mode };
      const saved = original.get(id);
      if (updated.message === (saved?.message ?? 'ask') && updated.task === (saved?.task ?? 'ask'))
        next.delete(id);
      else next.set(id, updated);
    }
    setChanges(next);
    setError('');
  }
  async function save() {
    if (!data || saving || stale) return;
    setSaving(true);
    setError('');
    const rules = new Map(original);
    for (const [id, rule] of changes) {
      if (rule.message === 'ask' && rule.task === 'ask') rules.delete(id);
      else rules.set(id, rule);
    }
    try {
      await api<Collaboration>(endpoint, {
        method: 'PUT',
        body: JSON.stringify({ revision: data.revision, rules: [...rules.values()] }),
      });
      onClose();
    } catch (cause) {
      setError(failure('save', cause));
      setStale(cause instanceof ApiError && (cause.status === 409 || cause.status === 400));
      setSaving(false);
    }
  }
  function row(label: string, direction: string, rows: CollaborationRule[], id?: string) {
    return (
      <div className="evil-pair" key={id}>
        <span>{label}</span>
        {(['message', 'task'] as const).map((action) => (
          <Select
            key={action}
            aria-label={`${direction}: ${label}, ${actions[action]}`}
            options={modes}
            placeholder="Mixed"
            disabled={saving || stale}
            value={rows.every((item) => item[action] === rows[0][action]) ? rows[0][action] : ''}
            onValueChange={(mode) => edit(rows, action, mode)}
          />
        ))}
      </div>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (saving) details.cancel();
        else if (!open) onClose();
      }}
    >
      <DialogContent className="evil-collaboration">
        <DialogTitle>Collaboration · {bot.name}</DialogTitle>
        <DialogDescription>
          {hasPeers
            ? 'Automatic lets a bot send messages or assign tasks without asking you. Use “All bots” to update the current list, then adjust individual bots. New pairs start on Ask.'
            : 'Create another bot to set up collaboration.'}
        </DialogDescription>
        {hasPeers && !data && !error && <Loading />}
        {hasPeers &&
          data &&
          (['outgoing', 'incoming'] as const).map((direction) => {
            const outgoing = direction === 'outgoing';
            const title = `${outgoing ? 'From' : 'To'} ${bot.name}`;
            const rows = peers.map((peer) =>
              outgoing ? pair(bot.id, peer.id) : pair(peer.id, bot.id),
            );
            return (
              <section key={direction}>
                <h3>{title}</h3>
                <div className="evil-pair">
                  <span>{outgoing ? 'To' : 'From'}</span>
                  <span>Messages</span>
                  <span>Tasks</span>
                </div>
                {row('All bots', title, rows)}
                {peers.map((peer, index) => row(peer.name, title, [rows[index]], peer.id))}
              </section>
            );
          })}
        {error && <Notice kind="error">{error}</Notice>}
        <footer>
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          {error && (!data || stale) ? (
            <Button
              onClick={() => {
                setData(undefined);
                setChanges(new Map());
                setError('');
                setStale(false);
                setAttempt(attempt + 1);
              }}
            >
              {stale ? 'Discard edits and reload' : 'Retry'}
            </Button>
          ) : (
            hasPeers && (
              <Button disabled={!changes.size || saving} onClick={save}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            )
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
