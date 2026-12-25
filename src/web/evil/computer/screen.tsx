import { useEffect, useState } from 'react';
import { apiResponse, errorMessage } from '../../lib/api';
import { GlobeIcon, ShieldCheckIcon } from '../../ui/icons';
import { browserErrorMessage } from '../../../shared/browser-errors';

type Frame = { image: string; at: number };

export function Screen({
  query,
  paused,
  revision,
}: {
  query: string;
  paused?: string;
  revision?: string;
}) {
  const [frame, setFrame] = useState<Frame>();
  const [notice, setNotice] = useState('Waiting for a browser snapshot…');
  const [blocked, setBlocked] = useState<string>();
  useEffect(() => {
    if (paused || (blocked && blocked === revision)) return;
    let timer: ReturnType<typeof setTimeout>;
    let url = '';
    let current: AbortController | undefined;
    function clear() {
      clearTimeout(timer);
      current?.abort();
      if (url) URL.revokeObjectURL(url);
      url = '';
      setFrame(undefined);
    }
    async function capture() {
      const controller = new AbortController();
      current = controller;
      const { signal } = controller;
      try {
        const requestedAt = performance.now();
        const response = await apiResponse('/api/evil/computer/screen?' + query, {
          cache: 'no-store',
          signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
        });
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          if (signal.aborted) return;
          clear();
          if (response.status === 423 || response.status === 409) setBlocked(revision);
          else if (response.status === 404 || response.status >= 500)
            timer = setTimeout(() => void capture(), 3000);
          setNotice(
            browserErrorMessage(body?.code) ??
              body?.error ??
              `Snapshot failed (HTTP ${response.status}).`,
          );
          return;
        }
        const captured = Date.parse(response.headers.get('X-Screen-Captured-At') ?? '');
        const serverTime = Date.parse(response.headers.get('Date') ?? '');
        const at = requestedAt - Math.max(0, serverTime - captured);
        const blob = await response.blob();
        if (signal.aborted) return;
        if (!Number.isFinite(at) || performance.now() - at > 10000 || blob.type !== 'image/png')
          throw new Error('No recent browser snapshot.');
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(blob);
        setFrame({ image: url, at });
      } catch (error) {
        if (signal.aborted) return;
        if (url) URL.revokeObjectURL(url);
        url = '';
        setFrame(undefined);
        setNotice(`Snapshot failed: ${errorMessage(error)}`);
      }
      if (!signal.aborted) timer = setTimeout(() => void capture(), 1000);
    }
    function resume() {
      clear();
      if (!document.hidden && navigator.onLine) void capture();
    }
    if (blocked) {
      setBlocked(undefined);
      return;
    }
    resume();
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', clear);
    window.addEventListener('pagehide', clear);
    return () => {
      clear();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', clear);
      window.removeEventListener('pagehide', clear);
    };
  }, [paused, query, blocked, blocked ? revision : undefined]);
  return (
    <div className="ec-screen">
      {!paused && frame ? (
        <>
          <img draggable={false} src={frame.image} alt="Nod’s browser, read only" />
          <span>
            Read only · Captured {Math.max(0, Math.floor((performance.now() - frame.at) / 1000))}s
            ago
          </span>
        </>
      ) : (
        <>
          {paused?.includes('Protected') ? <ShieldCheckIcon size="lg" /> : <GlobeIcon size="lg" />}
          <p>{paused ?? notice}</p>
        </>
      )}
    </div>
  );
}
