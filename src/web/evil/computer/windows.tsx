import { useLayoutEffect, useRef, useState } from 'react';
import {
  ClockIcon,
  CodeIcon,
  FolderIcon,
  GlobeIcon,
  GridFourIcon,
  ArrowsOutSimpleIcon,
  ArrowsInSimpleIcon,
  MinusIcon,
  XIcon,
} from '../../ui/icons';
import './windows.css';

export type Tool = 'Overview' | 'Browser' | 'Terminal' | 'Files' | 'Activity';
const icons = {
  Overview: GridFourIcon,
  Browser: GlobeIcon,
  Terminal: CodeIcon,
  Files: FolderIcon,
  Activity: ClockIcon,
};
const tools = Object.keys(icons) as Tool[];
const storageKey = 'evil.computer.layout.v1';
type Size = { width: number; height: number };
type Box = Size & { left: number; top: number };
type Snap = 'left' | 'right' | 'full';
type Placement = { box?: Box; snap?: Snap };
type Layout = Partial<Record<Tool, Placement>>;
const edges = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

function load(): Layout {
  const layout: Layout = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    for (const tool of tools) {
      const { box, snap } = saved?.[tool] ?? {};
      const entry: Placement = {};
      if (box) {
        const { left, top, width, height } = box;
        if ([left, top, width, height].every(Number.isFinite))
          entry.box = { left, top, width, height };
      }
      if (snap === 'left' || snap === 'right' || snap === 'full') entry.snap = snap;
      if (entry.box || entry.snap) layout[tool] = entry;
    }
  } catch {
    return {};
  }
  return layout;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function fit(box: Box, size: Size): Box {
  const width = clamp(box.width, 320, size.width);
  const height = clamp(box.height, 220, size.height);
  return {
    width,
    height,
    left: clamp(box.left, 0, size.width - width),
    top: clamp(box.top, 0, size.height - height),
  };
}

function initial(tool: Tool, { width, height }: Size): Box {
  const w = Math.min(960, width * 0.88);
  const h = Math.min(740, height * 0.92);
  switch (tool) {
    case 'Overview':
      return { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h };
    case 'Browser':
      return { left: 0, top: 0, width: width * 0.67 - 6, height: height * 0.78 };
    case 'Activity':
      return { left: width * 0.67 + 6, top: 0, width: width * 0.33 - 6, height };
    case 'Terminal':
      return { left: width * 0.05, top: height * 0.48, width: width * 0.6, height: height * 0.52 };
    case 'Files':
      return { left: width * 0.16, top: height * 0.1, width: width * 0.64, height: height * 0.8 };
  }
}

function snapped(snap: Snap, size: Size): Box {
  const width = snap === 'full' ? size.width : size.width / 2 - 5;
  return { left: snap === 'right' ? size.width - width : 0, top: 0, width, height: size.height };
}

function adjust(box: Box, edge: string, dx: number, dy: number, size: Size): Box {
  if (!edge) return fit({ ...box, left: box.left + dx, top: box.top + dy }, size);
  const right = box.left + box.width;
  const bottom = box.top + box.height;
  const left = edge.includes('w') ? clamp(box.left + dx, 0, right - 320) : box.left;
  const top = edge.includes('n') ? clamp(box.top + dy, 0, bottom - 220) : box.top;
  const width = edge.includes('e') ? clamp(box.width + dx, 320, size.width - left) : right - left;
  const height = edge.includes('s') ? clamp(box.height + dy, 220, size.height - top) : bottom - top;
  return { left, top, width, height };
}

function front(stack: Tool[], tool: Tool) {
  return [...stack.filter((item) => item !== tool), tool];
}

export function Windows({
  active,
  select,
  focus,
  render,
  reset,
}: {
  active: Tool;
  select: (tool: Tool) => void;
  focus: boolean;
  render: (tool: Tool) => React.ReactNode;
  reset: number;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [layout, setLayout] = useState(load);
  const [stack, setStack] = useState<Tool[]>([active]);
  const [minimized, setMinimized] = useState<Tool[]>([]);
  const [previous, setPrevious] = useState({ active, reset });
  const [drag, setDrag] = useState<{ tool: Tool; box: Box; snap?: Snap } | null>(null);
  const start = useRef<{ id: number; x: number; y: number; edge: string; box: Box } | null>(null);
  const compact = size.width < 700 || size.height < 360;
  const single = focus || compact;
  const rail = focus && size.width >= 960 && active !== 'Activity' && active !== 'Overview';

  if (previous.reset !== reset || previous.active !== active) {
    setPrevious({ active, reset });
    setDrag(null);
    if (previous.reset !== reset) {
      setLayout({});
      setStack([active]);
      setMinimized([]);
    } else {
      setStack(front(stack, active));
      setMinimized(minimized.filter((tool) => tool !== active));
    }
  }

  useLayoutEffect(() => {
    const node = stage.current!;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    start.current = null;
    setDrag(null);
  }, [reset, single, size]);

  function save(next: Layout) {
    setLayout(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      return;
    }
  }

  const lastReset = useRef(reset);
  useLayoutEffect(() => {
    if (lastReset.current !== reset) {
      lastReset.current = reset;
      try {
        localStorage.removeItem(storageKey);
      } catch {
        return;
      }
    }
  }, [reset]);

  function open(tool: Tool) {
    setStack(front(stack, tool));
    setMinimized(minimized.filter((item) => item !== tool));
    select(tool);
  }

  function hide(tool: Tool, minimize: boolean) {
    const remaining = stack.filter((item) => item !== tool);
    setStack(remaining);
    if (minimize) setMinimized(front(minimized, tool));
    const next = remaining.at(-1);
    if (next) select(next);
  }

  const visible: Tool[] = single
    ? !stack.includes(active)
      ? []
      : rail
        ? [active, 'Activity']
        : [active]
    : stack.filter((tool) => (tool === 'Overview') === (active === 'Overview'));
  const maximized = layout[active]?.snap === 'full' && visible.includes(active);

  return (
    <div className="evil-wm" data-single={single}>
      <div className="evil-wm-stage" ref={stage}>
        {tools.map((tool) => {
          if (!visible.includes(tool) || (!single && maximized && tool !== active)) return null;
          const Icon = icons[tool];
          const placement = layout[tool] ?? {};
          const normal = fit(placement.box ?? initial(tool, size), size);
          const box = placement.snap ? snapped(placement.snap, size) : normal;
          const moving = drag?.tool === tool;
          const current = tool === active;
          const full = placement.snap === 'full';
          const Zoom = full ? ArrowsInSimpleIcon : ArrowsOutSimpleIcon;
          const zoom = () =>
            save({ ...layout, [tool]: { ...placement, snap: full ? undefined : 'full' } });
          function begin(event: React.PointerEvent<HTMLElement>, edge = '') {
            if (event.button !== 0 || !event.isPrimary || single) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const bounds = event.currentTarget.getBoundingClientRect();
            const restored =
              !edge && placement.snap
                ? {
                    ...normal,
                    left:
                      box.left + (event.clientX - bounds.left) * (1 - normal.width / bounds.width),
                    top: box.top,
                  }
                : box;
            start.current = {
              id: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              edge,
              box: restored,
            };
          }
          function move(event: React.PointerEvent) {
            const origin = start.current;
            if (!origin || origin.id !== event.pointerId) return;
            const dx = event.clientX - origin.x;
            const dy = event.clientY - origin.y;
            if (!drag && Math.hypot(dx, dy) < 4) return;
            const bounds = stage.current!.getBoundingClientRect();
            const snap = origin.edge
              ? undefined
              : event.clientX <= bounds.left + 14
                ? 'left'
                : event.clientX >= bounds.right - 14
                  ? 'right'
                  : event.clientY <= bounds.top + 14
                    ? 'full'
                    : undefined;
            setDrag({ tool, box: adjust(origin.box, origin.edge, dx, dy, size), snap });
          }
          function finish(event: React.PointerEvent) {
            if (start.current?.id !== event.pointerId) return;
            start.current = null;
            if (moving && event.type === 'pointerup')
              save({
                ...layout,
                [tool]: drag.snap ? { ...placement, snap: drag.snap } : { box: drag.box },
              });
            setDrag(null);
          }
          function keyboard(event: React.KeyboardEvent) {
            const dx = event.key === 'ArrowLeft' ? -24 : event.key === 'ArrowRight' ? 24 : 0;
            const dy = event.key === 'ArrowUp' ? -24 : event.key === 'ArrowDown' ? 24 : 0;
            if (!dx && !dy) return;
            event.preventDefault();
            const snap = dx < 0 ? 'left' : dx > 0 ? 'right' : dy < 0 ? 'full' : undefined;
            save({
              ...layout,
              [tool]: event.altKey
                ? { ...placement, snap }
                : { box: adjust(normal, event.shiftKey ? 'se' : '', dx, dy, size) },
            });
          }
          return (
            <section
              key={tool}
              aria-label={tool}
              className="evil-wm-window"
              data-active={current}
              data-rail={single && !current}
              style={
                single
                  ? undefined
                  : { ...(moving ? drag.box : box), zIndex: stack.indexOf(tool) + 1 }
              }
              onPointerDownCapture={() => {
                if (!single && !current) open(tool);
              }}
              onFocusCapture={() => {
                if (!single && !current) open(tool);
              }}
              onPointerMove={move}
              onPointerUp={finish}
              onPointerCancel={finish}
              onLostPointerCapture={finish}
            >
              {!compact && (
                <div className="evil-wm-bar">
                  {single ? (
                    <span className="evil-wm-title">
                      <Icon size="nav" />
                      {tool}
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="evil-wm-title"
                        title="Drag or use arrows to move · Shift + arrows to resize · Alt + arrows to snap · Double-click to maximize or restore"
                        onPointerDown={(event) => begin(event)}
                        onDoubleClick={zoom}
                        onKeyDown={keyboard}
                        onClick={(event) => {
                          if (event.detail === 0) zoom();
                        }}
                      >
                        <Icon size="nav" />
                        {tool}
                      </button>
                      <button
                        type="button"
                        title={`Minimize ${tool}`}
                        onClick={() => hide(tool, true)}
                      >
                        <MinusIcon size="nav" />
                      </button>
                      <button
                        type="button"
                        title={`${full ? 'Restore' : 'Maximize'} ${tool}`}
                        onClick={zoom}
                      >
                        <Zoom size="sm" />
                      </button>
                      <button
                        type="button"
                        title={`Close ${tool}`}
                        onClick={() => hide(tool, false)}
                      >
                        <XIcon size="nav" />
                      </button>
                    </>
                  )}
                </div>
              )}
              <div className="evil-wm-body">{render(tool)}</div>
              {!single &&
                !full &&
                edges.map((edge) => (
                  <div
                    key={edge}
                    className="evil-wm-edge"
                    data-edge={edge}
                    style={{ cursor: `${edge}-resize` }}
                    onPointerDown={(event) => begin(event, edge)}
                  />
                ))}
            </section>
          );
        })}
        {drag?.snap && <div className="evil-wm-preview" style={snapped(drag.snap, size)} />}
      </div>
      <nav className="evil-wm-dock" aria-label="Computer tools">
        {tools.map((tool) => {
          const Icon = icons[tool];
          const selected = active === tool && visible.includes(tool);
          return (
            <button
              type="button"
              key={tool}
              aria-pressed={selected}
              data-open={visible.includes(tool) || stack.includes(tool) || minimized.includes(tool)}
              onClick={() => open(tool)}
            >
              <Icon size="md" />
              {tool}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
