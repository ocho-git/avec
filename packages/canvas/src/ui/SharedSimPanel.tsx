import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { isRung, rungFor, RUNGS, type Rung } from '@avec/protocol';
import type { Ladder } from '../model/ladder.ts';
import type { SimMessage, Touch } from '../model/sim.ts';
import { driving, emptyStream, type StreamState } from '../model/stream.ts';
import { canDecode, RoomStream, type StreamStats } from '../store/stream.ts';
import { ControlIcon, HomeIcon } from './icons.tsx';
import { SimFoot } from './SimFoot.tsx';
import { BEZEL, DOCK_PAD_X, DOCK_PAD_Y, FOOT_H, SEAT_H, useDockFit, useSimInput } from './sim-hooks.ts';

interface SharedSimPanelProps {
  canvasId: string;
  /** The Mac whose simulator this is. */
  host: string;
  /** Who owns that Mac, by name. */
  owner: string;
  /** The Mac is connected to the room; offline, the panel says so and does not connect. */
  online: boolean;
  /** Whether I may drive (I may prompt its agents); otherwise the panel says whom to ask. */
  mayDrive: boolean;
}

const FALLBACK = { width: 402, height: 874 };
/** Hidden this long, the socket closes (the Mac sends only while someone watches); it opens again on return. */
const HIDDEN_MS = 4000;
/** No picture for this long while live: say so. */
const QUIET_MS = 3000;
/** A size chosen by hand, kept in this browser; absent is Automatic. */
const PIN_KEY = 'avec.sim.rung';
function loadPin(): Rung | null {
  try {
    const v = localStorage.getItem(PIN_KEY);
    return isRung(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * A Mac's simulator on the shared canvas, through the room: everyone watches, one person drives. The same tab of
 * the right panel as on the Mac's own page; pictures are decoded in the browser and drawn to a canvas.
 */
export function SharedSimPanel({ canvasId, host, owner, online, mayDrive }: SharedSimPanelProps) {
  const [state, setState] = useState<StreamState>(emptyStream);
  const [connected, setConnected] = useState(false);
  const [pictured, setPictured] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [watching, setWatching] = useState(() => document.visibilityState === 'visible');
  const canvas = useRef<HTMLCanvasElement>(null);
  const stream = useRef<RoomStream | null>(null);
  const decodes = canDecode();
  const [ladder, setLadder] = useState<Ladder | null>(null);
  const [pinned, setPinned] = useState<Rung | null>(loadPin);
  const [sizes, setSizes] = useState(false);
  const [readout, setReadout] = useState(() => new URLSearchParams(location.search).has('stats'));
  const screenWidth = useRef(FALLBACK.width);
  // The sharpest size the panel can show: its picture's width in CSS pixels times the screen's density.
  const capNow = () => rungFor(canvas.current?.clientWidth || 300, window.devicePixelRatio || 1, screenWidth.current);

  // Watch only while the panel is open and the tab is seen (a short hide keeps the socket).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onVisibility = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') setWatching(true);
      else timer = setTimeout(() => setWatching(false), HIDDEN_MS);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    if (!watching || !online || !decodes || !canvas.current) return;
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/c/${encodeURIComponent(canvasId)}/stream/view?host=${encodeURIComponent(host)}`;
    let first = true;
    const s = new RoomStream(
      url,
      canvas.current,
      (next) => {
        setConnected(true);
        setState(next);
      },
      () => {
        if (first) {
          first = false;
          setPictured(true);
        }
        setQuiet(false);
      },
      { cap: capNow(), pinned: loadPin(), onRung: setLadder },
    );
    setLadder(s.ladder);
    s.open();
    stream.current = s;
    (window as unknown as { __avecStream?: RoomStream }).__avecStream = s;
    // "No picture right now": checked only while live and connected, once a second.
    const check = setInterval(() => setQuiet(s.lastPicture > 0 && performance.now() - s.lastPicture > QUIET_MS), 1000);
    return () => {
      clearInterval(check);
      s.close();
      stream.current = null;
      setConnected(false);
      setPictured(false);
      setState(emptyStream);
    };
  }, [watching, online, decodes, canvasId, host]);

  // The screen's width in points, for picking a size, once the room has said it.
  useEffect(() => {
    if (state.screen) {
      screenWidth.current = state.screen.width;
      stream.current?.setCap(capNow());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.screen?.width]);
  // Resized, or moved to a screen of another density: pick again once it has been still for a second.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stream.current?.setCap(capNow()), 1000);
    };
    const observer = new ResizeObserver(again);
    observer.observe(el);
    const dpr = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    dpr.addEventListener('change', again);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      dpr.removeEventListener('change', again);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decodes]);
  const choose = (rung: Rung | null) => {
    setPinned(rung);
    setSizes(false);
    try {
      if (rung) localStorage.setItem(PIN_KEY, rung);
      else localStorage.removeItem(PIN_KEY);
    } catch {
      // Not kept.
    }
    stream.current?.pin(rung);
  };
  // A long press on the size mark shows the numbers (for testing on a phone); so does ?stats in the address.
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pressed = useRef(false);

  const me = driving(state);
  const send = (m: SimMessage) => {
    if (me) stream.current?.send(m);
  };
  // Your own touch, drawn under your finger at once, so driving never waits on the picture coming back.
  const [touch, setTouch] = useState<Touch | null>(null);
  const { focused, screen: screenInput } = useSimInput({ send, allowed: me, ready: pictured, onTouch: setTouch });
  const screen = state.screen ?? FALLBACK;
  const fit = useDockFit(screen, decodes ? FOOT_H + SEAT_H : 0);

  const note = !decodes
    ? null
    : !online
      ? `${owner}’s Mac is offline`
      : !connected
      ? 'Connecting'
      : !state.live
        ? `${owner}’s Mac is not sending`
        : !pictured
          ? 'Waiting for the first picture'
          : quiet
            ? 'No picture right now'
            : focused && me
              ? 'Typing to the phone · Esc'
              : null;

  const seat = state.driver
    ? me
      ? { text: 'You are in control', action: { label: 'Release', run: () => stream.current?.send({ t: 'release' }) } }
      : { text: `${state.driver.person.name} is in control`, action: mayDrive ? { label: 'Control', run: () => stream.current?.send({ t: 'drive' }) } : null }
    : mayDrive
      ? { text: 'Simulator is idle', action: { label: 'Control', run: () => stream.current?.send({ t: 'drive' }) } }
      : { text: `Ask ${owner} to let you control it`, action: null };

  return (
    <div className="dock-pane sim-pane" ref={fit.ref} aria-label="Simulator" data-quiet={!decodes || undefined}>
      <div className="sim-stage" style={{ padding: `${DOCK_PAD_Y}px ${DOCK_PAD_X}px 0` }}>
        {!decodes ? (
          <p className="sim-none">This browser cannot show the shared simulator: it has no video decoding (WebCodecs). A recent Chrome, Edge or Safari can.</p>
        ) : (
          <div className="sim-device" style={{ width: fit.width + BEZEL * 2, height: fit.height + BEZEL * 2, '--r': `${Math.round(fit.width * 0.135)}px`, '--bezel': `${BEZEL}px` } as CSSProperties}>
            <div
              className="sim-screen"
              style={{ width: fit.width, height: fit.height, '--r': `${Math.round(fit.width * 0.135)}px` } as CSSProperties}
              data-in={pictured || undefined}
              data-driving={me || undefined}
              aria-label={me ? 'The simulator’s screen. Click to type into it; Escape to stop.' : 'The simulator’s screen'}
              {...screenInput}
            >
              <canvas ref={canvas} className="sim-picture" />
              {touch && touch.type !== 'end' && <span className="sim-touch" style={{ left: `${touch.x * 100}%`, top: `${touch.y * 100}%` }} aria-hidden="true" />}
              {readout && <Readout stream={stream} />}
            </div>
          </div>
        )}
      </div>
      {decodes && (
        <SimFoot hint={note}>
          <div className="tool-group">
          <button
            type="button"
            className="icon-button"
            aria-pressed={me}
            disabled={!seat.action || !state.live}
            onClick={seat.action?.run}
            aria-label={me ? 'Release control' : 'Take control'}
            title={me ? 'You are in control. Press to release.' : seat.action ? 'Take control of the simulator' : seat.text}
          >
            <ControlIcon />
          </button>
          {decodes && ladder && (
            <div className="sim-rung-wrap">
              <button
                type="button"
                className="sim-rung"
                data-pinned={pinned !== null || undefined}
                aria-haspopup="menu"
                aria-expanded={sizes}
                title={pinned ? `Showing ${ladder.rung}, chosen by you` : `Showing ${ladder.rung}, chosen automatically`}
                onPointerDown={() => {
                  pressed.current = false;
                  clearTimeout(press.current);
                  press.current = setTimeout(() => {
                    pressed.current = true;
                    setReadout((r) => !r);
                  }, 550);
                }}
                onPointerUp={() => clearTimeout(press.current)}
                onPointerLeave={() => clearTimeout(press.current)}
                onContextMenu={(e) => e.preventDefault()}
                onClick={() => {
                  if (pressed.current) return;
                  setSizes((v) => !v);
                }}
              >
                {ladder.rung}
              </button>
              {sizes && (
                <div className="sim-rung-menu" role="menu" onMouseLeave={() => setSizes(false)}>
                  {([null, ...RUNGS] as (Rung | null)[]).map((r) => (
                    <button key={r ?? 'auto'} type="button" role="menuitemradio" aria-checked={pinned === r} className="sim-rung-row" onClick={() => choose(r)}>
                      <span>{r ?? 'Automatic'}</span>
                      <small>{r === null ? 'Sharp as the panel allows, smaller when it lags' : r === '1x' ? 'Lightest' : r === '2x' ? 'Sharp on most screens' : 'Full size, 60 a second'}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {me && (
            <button type="button" className="icon-button" onClick={() => send({ type: 'button', button: 'home' })} aria-label="Home" title="Home">
              <HomeIcon />
            </button>
          )}
          </div>
        </SimFoot>
      )}
      {decodes && (
        <div className="sim-seat" data-me={me || undefined}>
          <span className="sim-seat-text">{state.refused && !me ? state.refused : seat.text}</span>
        </div>
      )}
    </div>
  );
}

/** The numbers, once a second, as plain text: for testing on a phone or a second laptop. */
function Readout({ stream }: { stream: { current: RoomStream | null } }) {
  const [stats, setStats] = useState<StreamStats | null>(null);
  useEffect(() => {
    const tick = () => setStats(stream.current?.stats() ?? null);
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [stream]);
  if (!stats) return null;
  // Short lines: it has to fit a narrow panel on a phone.
  const lines = [
    `${stats.rung}${stats.sending && stats.sending !== stats.rung ? ` (sent ${stats.sending})` : ''} · ${stats.pinned ? 'chosen' : stats.why}`,
    `in ${stats.arriving}/s · drawn ${stats.fps}/s`,
    `queue ${stats.queue} · ${Math.round(stats.delayMs)} ms (worst ${Math.round(stats.worstMs)})`,
    `skips ${stats.skips} · ping ${stats.pingMs ?? '–'} ms`,
    `${stats.codec ?? '–'} · hw ${stats.hardware === null ? '–' : stats.hardware ? 'yes' : 'no'}`,
  ];
  return <pre className="sim-readout">{lines.join('\n')}</pre>;
}
