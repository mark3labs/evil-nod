import { lazy, Suspense, useEffect, useState } from 'react';
import type { AppState } from '../../../shared/contracts';
import { navigate } from '../../lib/navigation';
import { Loading } from '../../ui/loading';
import { Notice } from '../../ui/notice';

const ComputerView = lazy(() =>
  import('./view').then(({ ComputerView }) => ({ default: ComputerView })),
);
const route = '/evil/computer';
const wide = '(min-width: 1150px)';

type Selection = { request: number; taskId?: string; chat: string; thread: string; full: boolean };

export function useComputer(
  path: string,
  state: AppState | null,
  connected: boolean,
  error: string,
) {
  const thread = state?.threadId;
  const [selection, select] = useState<Selection>();
  const full = path === route;
  const current =
    selection &&
    selection.thread === thread &&
    (full || (!selection.full && selection.chat === path))
      ? selection
      : undefined;
  useEffect(() => {
    if (!current) select(undefined);
  }, [current]);
  useEffect(() => {
    if (!thread || full) return;
    const watch = (event: Event) => {
      const taskId = (event as CustomEvent<string | undefined>).detail ?? undefined;
      const split = window.matchMedia(wide).matches;
      const open = () =>
        select((previous) => ({
          request: (previous?.request ?? 0) + 1,
          taskId,
          chat: path,
          thread,
          full: !split,
        }));
      if (split) open();
      else navigate(route, open);
    };
    window.addEventListener('evil.watch', watch);
    return () => window.removeEventListener('evil.watch', watch);
  }, [path, thread, full]);
  const close = () => {
    if (full) navigate(current?.chat ?? '/');
    select(undefined);
  };
  const expand = () => {
    if (current) navigate(route, () => select({ ...current, full: true }));
  };
  const panel = (full || current) && (
    <Suspense fallback={<Loading label="Opening Computer…" />}>
      {state ? (
        <ComputerView
          key={`${thread}:${current?.request ?? 0}`}
          {...{ state, connected }}
          taskId={current?.taskId}
          compact={!full}
          onClose={close}
          onExpand={full ? undefined : expand}
        />
      ) : error ? (
        <Notice kind="error">{error}</Notice>
      ) : (
        <Loading label="Connecting…" />
      )}
    </Suspense>
  );
  return { full, panel, clear: () => select(undefined) };
}
