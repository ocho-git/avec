import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { fitSimPlace, MoveGate, SIM_EDGE, SIM_HEAD, simPanelSize, touchAt, type SimPlace, type Touch } from '../model/sim.ts';
import { simInfo, streamUrl, TouchLine, type SimInfo } from '../store/sim.ts';
import { CloseIcon, HomeIcon } from './icons.tsx';

interface SimPanelProps {
  /** The daemon's address ('' for this page's own), or null when the canvas is not talking to a daemon. */
  base: string | null;
  place: SimPlace;
  /** A new place, once a move or resize ends. */
  onPlace(place: SimPlace): void;
  /** What is being opened in it, while the daemon works on it. */
  opening: string | null;
  /** Changes when something was opened, to ask the daemon again at once. */
  poke: number;
  /** The lane the simulator belongs to, when it is not the lane on the canvas. */
  laneName(id: string): string | null;
  onBackToApp(): void;
  onClose(): void;
}

const FALLBACK = { width: 402, height: 874 };
/** How often the panel asks whether the simulator is free, while it is open. */
const POLL_MS = 4000;
/** The shortest press sent: a quicker click arrives as begin and end at once, and the simulator can miss it. */
const TAP_MIN_MS = 50;

/** The page area the panel may use: below the bar, inside the window. */
export function roomNow() {
  // The bar, and on a phone the row of filters under it.
  const bottoms = ['.bar', '.filter-row'].map((sel) => document.querySelector(sel)?.getBoundingClientRect().bottom ?? 0);
  const top = Math.max(44, ...bottoms) + 8;
  return { left: 8, top, width: window.innerWidth - 16, height: window.innerHeight - top - 8 };
}

/**
 * The lane's simulator, live, in a quiet outline: the one panel that floats freely. Press, drag and release on
 * the picture drive the simulator. Closing it stops the stream.
 */
export function SimPanel({ base, place, onPlace, opening, poke, laneName, onBackToApp, onClose }: SimPanelProps) {
  const [info, setInfo] = useState<SimInfo | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  const [live, setLive] = useState(place);
  const grab = useRef<{ id: number; x: number; y: number; from: SimPlace; resize: boolean } | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const screen = info?.kind === 'live' ? info.screen : FALLBACK;
  const busy = info?.kind === 'live' && info.busy;

  // Ask the daemon now and then whether the simulator is there and free; only while the panel is open and seen.
  useEffect(() => {
    if (base === null || !visible) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const next = await simInfo(base, abort.signal);
      if (abort.signal.aborted) return;
      setInfo((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
      timer = setTimeout(ask, POLL_MS);
    };
    void ask();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [base, visible, poke]);

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // The place follows the saved one, kept on the page as the window changes.
  const { width: sw, height: sh } = screen;
  useLayoutEffect(() => {
    if (!grab.current) setLive(fitSimPlace(place, { width: sw, height: sh }, roomNow()));
  }, [place, sw, sh]);
  useEffect(() => {
    const onResize = () => setLive((p) => fitSimPlace(p, { width: sw, height: sh }, roomNow()));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [sw, sh]);

  // The stream: an image that loads for as long as it has a source. Dropping the source stops the daemon encoding.
  const img = useRef<HTMLImageElement>(null);
  const streaming = base !== null && visible && info?.kind === 'live';
  const [frameIn, setFrameIn] = useState(false);
  useEffect(() => {
    const el = img.current;
    if (!el) return;
    if (!streaming || base === null) {
      el.removeAttribute('src');
      setFrameIn(false);
      return;
    }
    el.src = streamUrl(base);
    // A motion-JPEG stream may never fire `load`: the first frame is in once the image has a size.
    const check = setInterval(() => {
      if (el.naturalWidth > 0) {
        setFrameIn(true);
        clearInterval(check);
      }
    }, 150);
    return () => {
      clearInterval(check);
      el.removeAttribute('src');
      setFrameIn(false);
    };
  }, [streaming, base]);

  // Touches.
  const line = useRef<TouchLine | null>(null);
  useEffect(() => {
    if (base === null) return;
    const l = new TouchLine(base);
    l.connect();
    line.current = l;
    return () => {
      l.close();
      line.current = null;
    };
  }, [base]);
  const gate = useRef(new MoveGate());
  const pointer = useRef<number | null>(null);
  const pressedAt = useRef(0);
  const due = useRef(0);
  const send = (t: Touch) => line.current?.send(t);
  const flushLater = () => {
    cancelAnimationFrame(due.current);
    due.current = requestAnimationFrame(() => {
      const t = gate.current.due(performance.now());
      if (t) send(t);
      else if (pointer.current !== null) flushLater();
    });
  };
  useEffect(() => () => cancelAnimationFrame(due.current), []);

  const onScreenDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary || pointer.current !== null || busy || !frameIn) return;
    const t = touchAt('begin', { x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect());
    if (!t) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    pointer.current = e.pointerId;
    pressedAt.current = performance.now();
    for (const out of gate.current.offer(t, pressedAt.current)) send(out);
  };
  const onScreenMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pointer.current !== e.pointerId) return;
    const t = touchAt('move', { x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect());
    if (!t) return;
    const out = gate.current.offer(t, performance.now());
    for (const o of out) send(o);
    if (out.length === 0) flushLater();
  };
  const onScreenUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pointer.current !== e.pointerId) return;
    pointer.current = null;
    cancelAnimationFrame(due.current);
    const t = touchAt('end', { x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect());
    if (!t) return;
    // A press shorter than the simulator can tell from nothing is held a moment, so a quick click still taps.
    const wait = TAP_MIN_MS - (performance.now() - pressedAt.current);
    const release = () => {
      for (const out of gate.current.offer(t, performance.now())) send(out);
    };
    if (wait > 0) setTimeout(release, wait);
    else release();
  };

  // Moving the panel by its head, and sizing it by its corner. The place is saved when the hand lets go.
  const startGrab = (resize: boolean) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: live, resize };
  };
  const moveGrab = (e: ReactPointerEvent<HTMLElement>) => {
    const g = grab.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    const ratio = screen.height / screen.width;
    const next = g.resize
      ? { ...g.from, width: g.from.width + Math.max(dx, dy / ratio) }
      : { ...g.from, x: g.from.x + dx, y: g.from.y + dy };
    setLive(fitSimPlace(next, screen, roomNow()));
  };
  const endGrab = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    const g = grab.current;
    if (!g || g.id !== e.pointerId) return;
    grab.current = null;
    onPlace(liveRef.current);
  }, [onPlace]);

  const size = simPanelSize(live, screen);
  const screenHeight = size.height - SIM_HEAD - SIM_EDGE * 2;
  const other = info?.kind === 'live' ? laneName(info.lane) : null;
  const status = base === null
    ? 'Open the canvas from the daemon to see the simulator.'
    : info === null
      ? opening ?? 'Connecting'
      : info.kind === 'none'
        ? info.reason
        : info.kind === 'down'
          ? 'The daemon is not answering.'
          : opening ?? (busy ? 'Taking stills; touches wait' : other ? `Live · ${other}` : 'Live');
  const quiet = base === null || info?.kind !== 'live';

  return (
    <section
      className="sim"
      aria-label="Simulator"
      data-busy={busy || undefined}
      data-quiet={quiet || undefined}
      style={{ left: live.x, top: live.y, width: size.width, '--r': `${Math.round(live.width * 0.135)}px` } as CSSProperties}
    >
      <header className="sim-head" onPointerDown={startGrab(false)} onPointerMove={moveGrab} onPointerUp={endGrab} onPointerCancel={endGrab}>
        <div className="sim-title">
          <h2>Simulator</h2>
          <p title={status}>{status}</p>
        </div>
        {info?.kind === 'live' && (
          <button type="button" className="icon-button" onClick={onBackToApp} aria-label="Back to the app" title="Back to the app">
            <HomeIcon />
          </button>
        )}
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close the simulator" title="Close  S">
          <CloseIcon />
        </button>
      </header>
      {quiet ? (
        <p className="sim-none">
          {/* The daemon puts commands in backticks. */}
          {status.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}
        </p>
      ) : (
        <div className="sim-body">
          <div
            className="sim-screen"
            style={{ height: screenHeight }}
            data-in={frameIn || undefined}
            onPointerDown={onScreenDown}
            onPointerMove={onScreenMove}
            onPointerUp={onScreenUp}
            onPointerCancel={onScreenUp}
            onContextMenu={(e) => e.preventDefault()}
          >
            <img ref={img} alt="The simulator, live" draggable={false} onLoad={() => setFrameIn(true)} />
            {(busy || opening) && <span className="sim-note">{opening ?? 'Taking stills'}</span>}
          </div>
          <span
            className="sim-size"
            aria-hidden="true"
            onPointerDown={startGrab(true)}
            onPointerMove={moveGrab}
            onPointerUp={endGrab}
            onPointerCancel={endGrab}
          />
        </div>
      )}
    </section>
  );
}
