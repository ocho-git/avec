import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { HuddlePerson, HuddleState } from '../huddle/huddle.ts';
import { screenPlace, type Box } from '../model/huddle.ts';
import { colourFor, initials } from '../model/presence.ts';

/** A media track on a <video> element. */
export function TrackVideo({ track, className, mirror }: { track: MediaStreamTrack; className?: string; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = new MediaStream([track]);
    void el.play().catch(() => undefined);
    return () => {
      el.srcObject = null;
    };
  }, [track]);
  return <video ref={ref} className={className} muted playsInline autoPlay data-mirror={mirror || undefined} />;
}

/** One round face: the cropped video when the camera is on, else initials in their colour; a ring when speaking. */
export function Face({ person, speaking, size = 44 }: { person: HuddlePerson; speaking: boolean; size?: number }) {
  return (
    <span className="huddle-face" data-speaking={speaking || undefined} data-muted={person.muted || undefined} style={{ '--c': colourFor(person.personId), '--s': `${size}px` } as CSSProperties} title={`${person.name}${person.self ? ' (you)' : ''}${person.muted ? ', muted' : ''}`}>
      {person.face ? <TrackVideo track={person.face} /> : <span className="huddle-initials">{initials(person.name)}</span>}
    </span>
  );
}

export interface HuddleOptions {
  facesOnCursors: boolean;
  tint: boolean;
}

/**
 * The huddle in the bar: one quiet "Join" until someone joins; then mute, camera, share, a few options, and leave.
 * Nothing is asked of the microphone or camera before Join.
 */
export function HuddleControls({ state, options, onJoin, onLeave, onMute, onCamera, onShare, onSameRoom, onOptions, onFloat, onGoToScreen, compact = false }: {
  state: HuddleState;
  options: HuddleOptions;
  onJoin(): void;
  onLeave(): void;
  onMute(muted: boolean): void;
  onCamera(on: boolean): void;
  onShare(on: boolean): void;
  onSameRoom(on: boolean): void;
  onOptions(o: HuddleOptions): void;
  /** Present where the browser can float a strip of faces outside the tab. */
  onFloat?: (() => void) | undefined;
  /** Takes the view to a shared screen on the canvas (index in the order they are shown). */
  onGoToScreen(index: number): void;
  /** A phone's bar: mute, and everything else in the menu. */
  compact?: boolean;
}) {
  const [menu, setMenu] = useState(false);
  if (state.status !== 'joined') {
    return (
      <button type="button" className="huddle-join" data-compact={compact || undefined} onClick={onJoin} disabled={state.status === 'joining'} aria-label="Join the huddle" title="Join the huddle: voice with the people on this canvas">
        <HeadphonesIcon />
        {!compact && <span>{state.status === 'joining' ? 'Joining' : 'Huddle'}</span>}
      </button>
    );
  }
  const others = state.people.filter((p) => !p.self);
  if (compact) {
    return (
      <div className="huddle-controls" role="group" aria-label="Huddle">
        <button type="button" className="icon-button" aria-pressed={state.muted} onClick={() => onMute(!state.muted)} aria-label={state.muted ? 'Unmute' : 'Mute'}>
          {state.muted ? <MicOffIcon /> : <MicIcon />}
        </button>
        <span className="huddle-more">
          <button type="button" className="icon-button" aria-expanded={menu} onClick={() => setMenu((m) => !m)} aria-label="Huddle">
            <MoreIcon />
          </button>
          {menu && (
            <div className="huddle-menu" role="menu">
              <p className="huddle-menu-who">{state.people.map((p) => (p.self ? `${p.name} (you)` : p.name)).join(', ')}</p>
              <button type="button" className="huddle-menu-row" onClick={() => onCamera(state.camera === 'off')}>{state.camera === 'off' ? 'Show my face' : 'Hide my face'}</button>
              <button type="button" className="huddle-menu-row" onClick={() => onShare(!state.sharing)}>{state.sharing ? 'Stop sharing' : 'Share a screen'}</button>
              <label>
                <input type="checkbox" checked={state.sameRoom} onChange={(e) => onSameRoom(e.target.checked)} />
                <span>Same room</span>
              </label>
              <button type="button" className="huddle-menu-row huddle-leave" onClick={() => { setMenu(false); onLeave(); }}>Leave the huddle</button>
            </div>
          )}
        </span>
      </div>
    );
  }
  return (
    <div className="huddle-controls" role="group" aria-label="Huddle">
      <span className="huddle-count" title={`In the huddle: ${state.people.map((p) => (p.self ? `${p.name} (you)` : p.name)).join(', ')}`} aria-label={`${state.people.length} in the huddle`}>
        <HeadphonesIcon />
        {others.length === 0 ? '1' : state.people.length}
      </span>
      {state.people.filter((p) => p.screen).map((p, i) => (
        <button key={p.peerId} type="button" className="icon-button huddle-go" onClick={() => onGoToScreen(i)} aria-label={p.self ? 'Go to your shared screen' : `Go to ${p.name}’s screen`} title={p.self ? 'Your shared screen, on the canvas' : `${p.name}’s screen, on the canvas`}>
          <GoScreenIcon />
        </button>
      ))}
      <button type="button" className="icon-button" aria-pressed={state.muted} onClick={() => onMute(!state.muted)} aria-label={state.muted ? 'Unmute' : 'Mute'} title={state.muted ? 'Unmute' : 'Mute'}>
        {state.muted ? <MicOffIcon /> : <MicIcon />}
      </button>
      <button type="button" className="icon-button" aria-pressed={state.camera !== 'off'} disabled={state.camera === 'starting'} onClick={() => onCamera(state.camera === 'off')} aria-label={state.camera === 'off' ? 'Show my face' : 'Hide my face'} title={state.camera === 'off' ? 'Show your face (only a small circle is sent)' : 'Hide your face'}>
        <CameraIcon />
      </button>
      <button type="button" className="icon-button" aria-pressed={state.sharing} onClick={() => onShare(!state.sharing)} aria-label={state.sharing ? 'Stop sharing' : 'Share a screen'} title={state.sharing ? 'Stop sharing' : 'Share a screen onto the canvas'}>
        <ScreenIcon />
      </button>
      <span className="huddle-more">
        <button type="button" className="icon-button" aria-expanded={menu} onClick={() => setMenu((m) => !m)} aria-label="Huddle options" title="Options">
          <MoreIcon />
        </button>
        {menu && (
          <div className="huddle-menu" role="menu" onMouseLeave={() => setMenu(false)}>
            <label>
              <input type="checkbox" checked={state.sameRoom} onChange={(e) => onSameRoom(e.target.checked)} />
              <span>
                Same room
                <small>Play no sound here, for people sitting together</small>
              </span>
            </label>
            <label>
              <input type="checkbox" checked={options.facesOnCursors} onChange={(e) => onOptions({ ...options, facesOnCursors: e.target.checked })} />
              <span>Faces on cursors</span>
            </label>
            <label>
              <input type="checkbox" checked={options.tint} onChange={(e) => onOptions({ ...options, tint: e.target.checked })} />
              <span>
                Quiet faces
                <small>Tint video so it recedes while you work</small>
              </span>
            </label>
            {onFloat && (
              <button type="button" className="huddle-menu-row" onClick={() => { setMenu(false); onFloat(); }}>
                Float faces outside the tab
              </button>
            )}
          </div>
        )}
      </span>
      <button type="button" className="text-button huddle-leave" onClick={onLeave}>
        Leave
      </button>
    </div>
  );
}

const CLUSTER_KEY = 'avec.huddle.cluster.v1';

/** Faces in a small docked cluster the person can drag anywhere; remembered per browser. */
export function FaceCluster({ state, tint }: { state: HuddleState; tint: boolean }) {
  const [at, setAt] = useState<{ x: number; y: number }>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(CLUSTER_KEY) ?? 'null') as { x: number; y: number } | null;
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) return saved;
    } catch {
      // Not kept.
    }
    return { x: 16, y: -96 };
  });
  const grab = useRef<{ id: number; dx: number; dy: number } | null>(null);
  const faces = state.people.filter((p) => p.face || !p.self);
  if (faces.length === 0) return null;
  // Negative y counts from the bottom, so the default sits above the tools whatever the window's height.
  const top = at.y < 0 ? window.innerHeight + at.y : at.y;
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const r = e.currentTarget.getBoundingClientRect();
    grab.current = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = grab.current;
    if (!g || g.id !== e.pointerId) return;
    setAt({ x: Math.max(0, Math.min(window.innerWidth - 60, e.clientX - g.dx)), y: Math.max(48, Math.min(window.innerHeight - 60, e.clientY - g.dy)) });
  };
  const up = () => {
    grab.current = null;
    try {
      localStorage.setItem(CLUSTER_KEY, JSON.stringify(at));
    } catch {
      // Not kept.
    }
  };
  return (
    <div className="face-cluster" data-tint={tint || undefined} style={{ left: at.x, top }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label="Faces in the huddle">
      {faces.map((p) => (
        <Face key={p.peerId} person={p} speaking={state.speaking.has(p.personId)} />
      ))}
    </div>
  );
}

/** Shared screens on the canvas, in its moving layer, each a frame anyone can point at and draw over. */
export function SharedScreens({ state, bounds }: { state: HuddleState; bounds: Box }) {
  const sharing = state.people.filter((p) => p.screen);
  return (
    <>
      {sharing.map((p, i) => {
        const settings = p.screen!.getSettings();
        const place = screenPlace(bounds, i, settings.width && settings.height ? settings.width / settings.height : 16 / 10);
        return (
          <div key={p.peerId} className="shared-screen" style={{ left: place.x, top: place.y, width: place.width, height: place.height, '--c': colourFor(p.personId) } as CSSProperties}>
            <div className="shared-screen-title">{p.self ? 'Your screen' : `${p.name}’s screen`}</div>
            <TrackVideo track={p.screen!} />
          </div>
        );
      })}
    </>
  );
}

/** Whether this browser can float a window of our own above other apps (Document Picture-in-Picture). */
export const canFloat = (): boolean => typeof window !== 'undefined' && 'documentPictureInPicture' in window;

/** Opens the floating window and copies the page's styles into it; resolves with its body, or null. */
export async function openFloat(): Promise<{ body: HTMLElement; window: Window } | null> {
  const api = (window as unknown as { documentPictureInPicture?: { requestWindow(o: { width: number; height: number }): Promise<Window> } }).documentPictureInPicture;
  if (!api) return null;
  const pip = await api.requestWindow({ width: 320, height: 76 });
  for (const sheet of document.querySelectorAll('link[rel="stylesheet"], style')) pip.document.head.append(sheet.cloneNode(true));
  pip.document.documentElement.dataset.float = '';
  pip.document.body.className = 'float-body';
  return { body: pip.document.body, window: pip };
}

/** The strip in the floating window: round faces and mute. Rendered into the other window's document. */
export function FloatStrip({ target, state, onMute }: { target: HTMLElement; state: HuddleState; onMute(muted: boolean): void }) {
  return createPortal(
    <div className="float-strip">
      {state.people.map((p) => (
        <Face key={p.peerId} person={p} speaking={state.speaking.has(p.personId)} size={44} />
      ))}
      <button type="button" className="icon-button" aria-pressed={state.muted} onClick={() => onMute(!state.muted)} aria-label={state.muted ? 'Unmute' : 'Mute'}>
        {state.muted ? <MicOffIcon /> : <MicIcon />}
      </button>
    </div>,
    target,
  );
}

const Svg = ({ children }: { children: React.ReactNode }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
const HeadphonesIcon = () => (
  <Svg>
    <path d="M2.75 10.5V8a5.25 5.25 0 0 1 10.5 0v2.5" />
    <rect x="2.75" y="9.5" width="2.5" height="4" rx="1" />
    <rect x="10.75" y="9.5" width="2.5" height="4" rx="1" />
  </Svg>
);
const MicIcon = () => (
  <Svg>
    <rect x="5.75" y="1.75" width="4.5" height="8" rx="2.25" />
    <path d="M3.5 7.75a4.5 4.5 0 0 0 9 0M8 12.25v2" />
  </Svg>
);
const MicOffIcon = () => (
  <Svg>
    <path d="M10.25 6.5V4a2.25 2.25 0 0 0-4.4-.66M5.75 6.75v1a2.25 2.25 0 0 0 3.6 1.8M3.5 7.75a4.5 4.5 0 0 0 7.2 3.6M12.5 7.75a4.5 4.5 0 0 1-.3 1.6M8 12.25v2M2.5 2.5l11 11" />
  </Svg>
);
const CameraIcon = () => (
  <Svg>
    <rect x="1.75" y="4.25" width="9" height="7.5" rx="1.75" />
    <path d="M10.75 7l3.5-2v6l-3.5-2" />
  </Svg>
);
const ScreenIcon = () => (
  <Svg>
    <rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.5" />
    <path d="M5.5 14h5M8 11.25V14" />
  </Svg>
);
const GoScreenIcon = () => (
  <Svg>
    <rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.5" />
    <path d="M6.5 7h3.5M8.5 5.5L10 7 8.5 8.5" />
  </Svg>
);
const MoreIcon = () => (
  <Svg>
    <path d="M4 8h.01M8 8h.01M12 8h.01" strokeWidth="2.2" />
  </Svg>
);
