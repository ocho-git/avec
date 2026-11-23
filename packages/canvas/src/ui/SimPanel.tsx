import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { SIM_EDGE, SIM_HEAD, type SimMessage, type SimPlace } from '../model/sim.ts';
import { useSimInput, useSimPlace } from './sim-hooks.ts';
export { roomNow } from './sim-hooks.ts';
import { simInfo, streamUrl, TouchLine, type SimInfo } from '../store/sim.ts';
import { AppIcon, CloseIcon, HomeIcon, KeepIcon } from './icons.tsx';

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
  /** Keeps what is on screen now as a picture on the canvas. */
  onKeep(): void;
  onClose(): void;
}

const FALLBACK = { width: 402, height: 874 };
/** How often the panel asks whether the simulator is free, while it is open. */
const POLL_MS = 4000;
/**
 * The lane's simulator, live, in a quiet outline: the one panel that floats freely. Press, drag and release on
 * the picture drive the simulator. Closing it stops the stream.
 */
export function SimPanel({ base, place, onPlace, opening, poke, laneName, onBackToApp, onKeep, onClose }: SimPanelProps) {
  const [info, setInfo] = useState<SimInfo | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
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

  const { live, size, head, corner } = useSimPlace(place, screen, onPlace);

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
  const send = (m: SimMessage) => line.current?.send(m);
  const { focused, screen: screenInput } = useSimInput({ send, allowed: !busy, ready: frameIn });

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
      <header className="sim-head" {...head}>
        <div className="sim-title" title={status}>
          <h2>Simulator</h2>
        </div>
        {info?.kind === 'live' && (
          <>
            <button type="button" className="icon-button" onClick={onKeep} disabled={busy} aria-label="Keep as a picture" title="Keep what is on screen as a picture">
              <KeepIcon />
            </button>
            <button type="button" className="icon-button" onClick={() => send({ type: 'button', button: 'home' })} disabled={busy} aria-label="Home" title="Home">
              <HomeIcon />
            </button>
            <button type="button" className="icon-button" onClick={onBackToApp} aria-label="Open the app" title="Open the app">
              <AppIcon />
            </button>
          </>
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
            aria-label="The simulator's screen. Click to type into it; Escape to stop."
            {...screenInput}
          >
            <img ref={img} alt="The simulator, live" draggable={false} onLoad={() => setFrameIn(true)} />
            {(busy || opening || focused || other) && (
              <span className="sim-note">{opening ?? (busy ? 'Taking stills' : focused ? 'Typing to the phone · Esc' : `Lane: ${other}`)}</span>
            )}
          </div>
          <span
            className="sim-size"
            aria-hidden="true"
            {...corner}
          />
        </div>
      )}
    </section>
  );
}
