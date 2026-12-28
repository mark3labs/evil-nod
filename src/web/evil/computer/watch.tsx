import { useEffect, useState } from 'react';
import type { Task } from '../../../shared/contracts';
import { MonitorIcon } from '../../ui/common-icons';
import { Button } from '../../ui/button';

export function WatchLive({ task, since, botId }: { task?: Task; since?: string; botId?: string }) {
  const start = Date.parse(task?.createdAt ?? since ?? '');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(start)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [start]);
  const minutes = Math.floor((now - start) / 60000);
  return (
    <Button
      type="button"
      className="evil-watch"
      variant="secondary"
      size="sm"
      onClick={() =>
        window.dispatchEvent(
          new CustomEvent('evil.watch', {
            detail: task?.id ?? (botId ? `bot:${botId}` : undefined),
          }),
        )
      }
    >
      <MonitorIcon size="nav" aria-hidden="true" /> Watch live
      {minutes >= 0 && <span>{minutes ? `${minutes}m` : '<1m'}</span>}
    </Button>
  );
}
