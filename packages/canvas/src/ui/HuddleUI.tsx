import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { HuddlePerson, HuddleState } from '../huddle/huddle.ts';
import { clusterFaceSize, keepInside } from '../model/huddle.ts';
import { colourFor } from '../model/presence.ts';
import { FaceFill, useDirectory } from './People.tsx';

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
  return <video ref={ref} className={className} muted playsInline autoPlay data-mirror={mirror || undefined} style={mirror ? { transform: 'scaleX(-1)' } : undefined} />;
}

/** One round face: the cropped video when the camera is on, else initials in their colour; a ring when speaking. */
export function Face({ person, speaking, size = 44, origin, onReframe }: { person: HuddlePerson; speaking: boolean; size?: number; origin?: string; onReframe?: () => void }) {
  const name = useDirectory().get(person.personId)?.name || person.name;
  return (
    <span className="huddle-face" data-speaking={speaking || undefined} data-muted={person.muted || undefined} style={{ '--c': colourFor(person.personId), '--s': `${size}px`, ...(origin ? { transformOrigin: origin } : {}) } as CSSProperties} title={`${name}${person.self ? ' (you)' : ''}${person.muted ? ', muted' : ''}`}>
      {person.face ? <TrackVideo track={person.face} mirror={person.self} /> : <FaceFill id={person.personId} name={person.name} initialsClass="huddle-initials" />}
      {onReframe && person.face && size >= 44 && (
        <button type="button" className="huddle-reframe" onClick={onReframe} aria-label="Reframe" title="Reframe: centre your face now">
          <ReframeIcon />
        </button>
      )}
    </span>
  );
}

/** What you can do from your own face: the microphone, the camera, a screen, the options and leaving. They show while the pointer is on it. */
export interface SelfControls {
  muted: boolean;
  camera: HuddleState['camera'];
  sharing: boolean;
  onMute(muted: boolean): void;
  onCamera(on: boolean): void;
  onShare(on: boolean): void;
  onLeave(): void;
  state: HuddleState;
  options: HuddleOptions;
  onSameRoom(on: boolean): void;
  onOptions(o: HuddleOptions): void;
  onFloat?: (() => void) | undefined;
}

function SelfFaceControls({ size, controls: c }: { size: number; controls: SelfControls }) {
  const [menu, setMenu] = useState(false);
  const b = Math.max(24, Math.min(34, Math.round(size * 0.3)));
  return (
    <span className="face-controls" style={{ '--b': `${b}px` } as CSSProperties}>
      <button type="button" aria-pressed={c.muted} onClick={() => c.onMute(!c.muted)} aria-label={c.muted ? 'Unmute' : 'Mute'} title={c.muted ? 'Unmute' : 'Mute'}>
        {c.muted ? <MicOffIcon /> : <MicIcon />}
      </button>
      <button type="button" aria-pressed={c.camera !== 'off'} disabled={c.camera === 'starting'} onClick={() => c.onCamera(c.camera === 'off')} aria-label={c.camera === 'off' ? 'Show my face' : 'Hide my face'} title={c.camera === 'off' ? 'Show your face' : 'Hide your face'}>
        <CameraIcon />
      </button>
      <button type="button" aria-pressed={c.sharing} onClick={() => c.onShare(!c.sharing)} aria-label={c.sharing ? 'Stop sharing' : 'Share a screen'} title={c.sharing ? 'Stop sharing' : 'Share a screen onto the canvas'}>
        <ScreenIcon />
      </button>
      <span className="huddle-more">
        <button type="button" aria-expanded={menu} onClick={() => setMenu((m) => !m)} aria-label="Huddle options" title="Options">
          <MoreIcon />
        </button>
        {menu && <HuddleMenu state={c.state} options={c.options} onSameRoom={c.onSameRoom} onOptions={c.onOptions} onFloat={c.onFloat} onClose={() => setMenu(false)} />}
      </span>
      <button type="button" className="face-leave" onClick={c.onLeave}>
        Leave
      </button>
    </span>
  );
}

/** What you can do from someone else's face: not hear them (only here, only you). */
function OtherFaceControls({ size, name, hushed, onHush }: { size: number; name: string; hushed: boolean; onHush(on: boolean): void }) {
  const b = Math.max(24, Math.min(34, Math.round(size * 0.3)));
  const who = name.split(' ')[0] ?? name;
  return (
    <span className="face-controls" style={{ '--b': `${b}px` } as CSSProperties}>
      <button type="button" aria-pressed={hushed} onClick={() => onHush(!hushed)} aria-label={hushed ? `Unmute ${who}` : `Mute ${who} for you`} title={hushed ? `Unmute ${who}` : `Mute ${who}, for you only`}>
        {hushed ? <SpeakerOffIcon /> : <SpeakerIcon />}
      </button>
    </span>
  );
}

/**
 * Someone sharing their screen takes the place of their face in the cluster: the screen, with their face as a small
 * round bubble in its corner. Your own has a Stop button. Under the pointer it grows, away from the window's edges
 * like a face, to a size that can be read.
 */
function ScreenTile({ person, speaking, size, origin: _edge, onStop }: { person: HuddlePerson; speaking: boolean; size: number; origin: string; onStop?: (() => void) | undefined }) {
  const name = useDirectory().get(person.personId)?.name || person.name;
  const settings = person.screen!.getSettings();
  const aspect = settings.width && settings.height ? settings.width / settings.height : 16 / 10;
  const width = Math.round(size * aspect);
  const box = useRef<HTMLSpanElement>(null);
  const [hot, setHot] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [grow, setGrow] = useState({ k: 1, origin: 'center' });
  const big = hot || pinned;
  // Opened from where it sits, toward the middle of the window: from the corner nearest an edge, as large as the room
  // between that corner and the far side allows (and never past a readable size).
  const measure = () => {
    const r = box.current?.getBoundingClientRect();
    if (!r || big) return;
    const left = r.left + r.width / 2 < window.innerWidth / 2;
    const top = r.top + r.height / 2 < window.innerHeight / 2;
    const roomW = (left ? window.innerWidth - r.left : r.right) - 16;
    const roomH = (top ? window.innerHeight - r.top : r.bottom) - 16;
    setGrow({ k: Math.max(1, Math.min(roomW / r.width, roomH / r.height, 10)), origin: `${left ? 'left' : 'right'} ${top ? 'top' : 'bottom'}` });
  };
  return (
    <span
      ref={box}
      className="screen-tile"
      data-big={big || undefined}
      data-pinned={pinned || undefined}
      style={{ '--c': colourFor(person.personId), '--k': grow.k, width, height: size, transformOrigin: grow.origin } as CSSProperties}
      title={`${person.self ? 'Your screen' : `${name}’s screen`}`}
      onPointerEnter={(e) => {
        if (e.pointerType === 'touch') return;
        measure();
        setHot(true);
      }}
      onPointerLeave={(e) => e.pointerType !== 'touch' && setHot(false)}
      onClick={(e) => {
        // On touch a tap opens it and a second tap closes it.
        if ((e.target as HTMLElement).closest('button')) return;
        if ((e.nativeEvent as PointerEvent).pointerType === 'touch' || !matchMedia('(hover: hover)').matches) {
          measure();
          setPinned((v) => !v);
        }
      }}
    >
      <span className="screen-tile-video">
        <TrackVideo track={person.screen!} />
      </span>
      <span className="screen-tile-face">
        <Face person={person} speaking={speaking} size={Math.max(24, Math.round(size * 0.42))} />
      </span>
      <button
        type="button"
        className="screen-tile-pin"
        aria-pressed={pinned}
        onClick={() => {
          if (!pinned) measure();
          setPinned((v) => !v);
        }}
        aria-label={pinned ? 'Let it close' : 'Keep it open'}
        title={pinned ? 'Let it close' : 'Keep it open'}
      >
        <PinIcon />
      </button>
      {onStop && (
        <button type="button" className="screen-tile-stop" onClick={onStop}>
          Stop sharing
        </button>
      )}
    </span>
  );
}

export interface HuddleOptions {
  facesOnCursors: boolean;
  tint: boolean;
  /** My picture stays where it is until I Reframe, instead of moving once when I leave the middle. */
  keepStill?: boolean;
}

/** The huddle's options: sound, where faces are shown, and the floating strip. */
function HuddleMenu({ state, options, onSameRoom, onOptions, onFloat, onClose }: {
  state: HuddleState;
  options: HuddleOptions;
  onSameRoom(on: boolean): void;
  onOptions(o: HuddleOptions): void;
  onFloat?: (() => void) | undefined;
  onClose(): void;
}) {
  return (
  <div className="huddle-menu" role="menu" onMouseLeave={onClose}>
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
      <input type="checkbox" checked={options.keepStill === true} onChange={(e) => onOptions({ ...options, keepStill: e.target.checked })} />
      <span>
        Keep my picture still
        <small>It recentres only when you choose Reframe on your face</small>
      </span>
    </label>
    <label>
      <input type="checkbox" checked={options.tint} onChange={(e) => onOptions({ ...options, tint: e.target.checked })} />
      <span>
        Quiet faces
        <small>Tint video so it recedes while you work</small>
      </span>
    </label>
    {onFloat && (
      <button type="button" className="huddle-menu-row" onClick={() => { onClose(); onFloat(); }}>
        Float faces outside the tab
      </button>
    )}
  </div>
  );
}

/**
 * The huddle in the bar: one quiet "Join" until someone joins; then mute, camera, share, a few options, and leave.
 * Nothing is asked of the microphone or camera before Join; joining turns on both.
 */
export function HuddleControls({ state, options, onJoin, onLeave, onMute, onCamera, onShare, onSameRoom, onOptions, onFloat, compact = false, others: inside = [] }: {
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
  /** A phone's bar: mute, and everything else in the menu. */
  compact?: boolean;
  /** Who else on the canvas is in the huddle now, for the Join button. */
  others?: readonly string[];
}) {
  const [menu, setMenu] = useState(false);
  if (state.status !== 'joined') {
    return (
      <button
        type="button"
        className="huddle-join"
        data-compact={compact || undefined}
        data-active={inside.length > 0 || undefined}
        onClick={onJoin}
        disabled={state.status === 'joining'}
        aria-label={inside.length ? `Join the huddle with ${inside.join(', ')}` : 'Join the huddle'}
        title={inside.length ? `In the huddle: ${inside.join(', ')}. Join them.` : 'Join the huddle: voice and your face, with the people on this canvas'}
      >
        <HeadphonesIcon />
        {!compact && <span className="huddle-label"><span><span>{state.status === 'joining' ? 'Joining' : inside.length ? `Huddle · ${inside.length}` : 'Huddle'}</span></span></span>}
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
          <HuddleMenu state={state} options={options} onSameRoom={onSameRoom} onOptions={onOptions} onFloat={onFloat} onClose={() => setMenu(false)} />
        )}
      </span>
      <button type="button" className="text-button huddle-leave" onClick={onLeave}>
        Leave
      </button>
    </div>
  );
}

const CLUSTER_KEY = 'avec.huddle.cluster.v3';
/** The space between faces: it grows with the face, so large faces do not crowd. */
export const faceGap = (size: number): number => Math.max(8, Math.min(28, Math.round(size * 0.08)));

/** The face size that fits the room with that gap (the model's own fit counts a gap of 8). */
function fitFaceSize(want: number, count: number, column: boolean, room: { left: number; top: number; right: number; bottom: number }): number {
  let size = clusterFaceSize(want, count, column, room, FACE_MIN);
  const along = column ? room.bottom - room.top : room.right - room.left;
  while (size > FACE_MIN && 12 + count * size + (count - 1) * faceGap(size) > along) size -= 1;
  return size;
}

/** Faces in the cluster, in page pixels: the smallest that still reads as a face, and the largest (smaller when it does not fit). */
export const FACE_MIN = 32;
export const FACE_MAX = 224;
const FACE_DEFAULT = 48;

interface ClusterPlace {
  /** Top left, in page pixels; null until someone drags it (then it sits top centre, under the bar). */
  at: { x: number; y: number } | null;
  size: number;
  /** A column of faces instead of a row. */
  column: boolean;
}

function loadCluster(): ClusterPlace {
  try {
    const saved = JSON.parse(localStorage.getItem(CLUSTER_KEY) ?? 'null') as Partial<ClusterPlace> | null;
    const size = typeof saved?.size === 'number' && Number.isFinite(saved.size) ? Math.min(FACE_MAX, Math.max(FACE_MIN, saved.size)) : FACE_DEFAULT;
    const at = saved?.at && Number.isFinite(saved.at.x) && Number.isFinite(saved.at.y) ? saved.at : null;
    return { at, size, column: saved?.column === true };
  } catch {
    return { at: null, size: FACE_DEFAULT, column: false };
  }
}

/** The part of the window the floating things may use: below the panels' heads, clear of docked panels, a little in from the edges. */
export function floatRoom(): { left: number; top: number; right: number; bottom: number } {
  const app = document.querySelector('.app');
  const dock = (name: string) => (app ? parseFloat(getComputedStyle(app).getPropertyValue(name)) || 0 : 0);
  return { left: 8 + dock('--dock-left'), top: 8, right: window.innerWidth - 8 - dock('--dock-right'), bottom: window.innerHeight - 8 - dock('--dock-bottom') };
}

/** Never over the zoom and drawing tools in the bottom-right corner: a cluster that would cover them sits just above. */
function clearOfTools(at: { x: number; y: number }, width: number, height: number, room: { top: number }): { x: number; y: number } {
  const tools = document.querySelector('.tools')?.getBoundingClientRect();
  if (!tools) return at;
  const overlaps = at.x < tools.right && at.x + width > tools.left && at.y < tools.bottom && at.y + height > tools.top;
  return overlaps ? { x: at.x, y: Math.max(room.top, tools.top - height - 8) } : at;
}

/**
 * Faces in a small cluster: a row or a column, top centre under the bar until someone drags it, resized by its
 * corner. Always fully in view: kept inside while dragged or resized, and eased back inside when the window, the
 * panels or the number of faces change. Place, size and direction are remembered per person in this browser.
 */
export function FaceCluster({ state, tint, onReframe, onStopSharing, controls, onMutePerson }: { state: HuddleState; tint: boolean; onReframe?: () => void; onStopSharing?: () => void; controls?: SelfControls; onMutePerson?: (personId: string, muted: boolean) => void }) {
  const [place, setPlace] = useState<ClusterPlace>(loadCluster);
  const box = useRef<HTMLDivElement>(null);
  const grab = useRef<{ id: number; dx: number; dy: number; resize: boolean; from: number; startX: number; startY: number } | null>(null);
  const [measured, setMeasured] = useState({ width: 0, height: 0 });
  const [dragging, setDragging] = useState(false);
  const [, relayout] = useState(0);
  // Its own size, whenever it changes (a face joins, a size, a direction), and the window's.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setMeasured({ width: el.offsetWidth, height: el.offsetHeight }));
    observer.observe(el);
    const onResize = () => relayout((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', onResize);
    };
  });
  // You are always among them when the controls are on your face, with initials if the camera is off.
  const faces = state.people.filter((p) => p.face || !p.self || p.screen || !!controls);
  if (faces.length === 0) return null;
  const room = floatRoom();
  // As large as asked, but never larger than fits: a smaller window or more people shrink the faces, not push the
  // cluster out of view. The size asked for is kept, so it comes back when there is room again.
  const size = fitFaceSize(place.size, faces.length, place.column, room);
  const gap = faceGap(size);
  const width = measured.width || (place.column ? size + 12 : faces.length * (size + gap) + 4);
  const height = measured.height || (place.column ? faces.length * (size + gap) + 4 : size + 12);
  const wanted = place.at ?? { x: (room.left + room.right - width) / 2, y: room.top + 4 };
  const { x: left, y: top } = clearOfTools(keepInside({ x: wanted.x, y: wanted.y, width, height }, room), width, height, room);
  // A face under the pointer grows a little over its neighbours (styles.css). It grows away from the window's
  // edges: the faces at the ends of the cluster grow inward, and all grow away from an edge the cluster touches.
  const reach = size * 0.1 + 4;
  const acrossStart = place.column ? left <= room.left + reach : top <= room.top + reach;
  const acrossEnd = place.column ? left + width >= room.right - reach : top + height >= room.bottom - reach;
  const across = acrossStart ? 'start' : acrossEnd ? 'end' : 'center';
  const growFrom = (i: number) => {
    const along = faces.length === 1 ? 'center' : i === 0 ? 'start' : i === faces.length - 1 ? 'end' : 'center';
    const word = (at: string, axis: 'x' | 'y') => (at === 'center' ? 'center' : axis === 'x' ? (at === 'start' ? 'left' : 'right') : at === 'start' ? 'top' : 'bottom');
    return place.column ? `${word(across, 'x')} ${word(along, 'y')}` : `${word(along, 'x')} ${word(across, 'y')}`;
  };
  const save = (next: ClusterPlace) => {
    try {
      localStorage.setItem(CLUSTER_KEY, JSON.stringify(next));
    } catch {
      // Not kept.
    }
  };
  const down = (resize: boolean) => (e: ReactPointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = { id: e.pointerId, dx: e.clientX - left, dy: e.clientY - top, resize, from: size, startX: e.clientX, startY: e.clientY };
    setDragging(true);
  };
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const g = grab.current;
    if (!g || g.id !== e.pointerId) return;
    if (g.resize) {
      const along = place.column ? e.clientY - g.startY : e.clientX - g.startX;
      const across = place.column ? e.clientX - g.startX : e.clientY - g.startY;
      const grow = Math.max(along / Math.max(1, faces.length), across);
      // No larger than fits in the room.
      const fits = fitFaceSize(FACE_MAX, faces.length, place.column, room);
      setPlace((p) => ({ ...p, at: { x: left, y: top }, size: Math.round(Math.min(FACE_MAX, fits, Math.max(FACE_MIN, g.from + grow))) }));
    } else {
      // Kept inside while dragged: it never goes past an edge, nor over the tools.
      setPlace((p) => ({ ...p, at: clearOfTools(keepInside({ x: e.clientX - g.dx, y: e.clientY - g.dy, width, height }, room), width, height, room) }));
    }
  };
  const up = (e: ReactPointerEvent<HTMLElement>) => {
    const g = grab.current;
    if (!g || g.id !== e.pointerId) return;
    grab.current = null;
    setDragging(false);
    setPlace((p) => {
      save(p);
      return p;
    });
  };
  const turn = () =>
    setPlace((p) => {
      const next = { ...p, column: !p.column };
      save(next);
      return next;
    });
  return (
    <div
      ref={box}
      className="face-cluster"
      data-tint={tint || undefined}
      data-column={place.column || undefined}
      data-dragging={dragging || undefined}
      style={{ left, top, gap }}
      onPointerDown={down(false)}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      aria-label="Faces in the huddle"
    >
      {faces.map((p, i) =>
        p.screen ? (
          <ScreenTile key={p.peerId} person={p} speaking={state.speaking.has(p.personId)} size={size} origin={growFrom(i)} onStop={p.self ? onStopSharing : undefined} />
        ) : (
          <span key={p.peerId} className="face-slot" style={{ transformOrigin: growFrom(i) }} data-hushed={(!p.self && state.mutedByMe.has(p.personId)) || undefined}>
            <Face person={p} speaking={state.speaking.has(p.personId)} size={size} onReframe={p.self ? onReframe : undefined} />
            {p.self && controls && <SelfFaceControls size={size} controls={controls} />}
            {!p.self && onMutePerson && <OtherFaceControls size={size} name={p.name} hushed={state.mutedByMe.has(p.personId)} onHush={(on) => onMutePerson(p.personId, on)} />}
            {!p.self && state.mutedByMe.has(p.personId) && (
              <span className="face-hushed" title="You have muted them" aria-hidden="true">
                <SpeakerOffIcon />
              </span>
            )}
          </span>
        ),
      )}
      <button type="button" className="face-cluster-turn" onClick={turn} aria-label={place.column ? 'Faces in a row' : 'Faces in a column'} title={place.column ? 'Faces in a row' : 'Faces in a column'}>
        <TurnIcon />
      </button>
      <span className="face-cluster-size" onPointerDown={down(true)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} title="Drag to resize the faces" aria-hidden="true" />
    </div>
  );
}

/** A shared screen in the corner: this wide while small; when open, as large as reads well and fits. */
const PIP_SMALL = 200;
const PIP_LARGE = 960;

/**
 * Shared screens as small pictures in the bottom-left corner of the window, fixed to the interface (they do not pan
 * or zoom with the canvas), stacked when there are several. The one under the pointer grows to a readable size,
 * anchored to its corner, and shrinks back when the pointer leaves; a tap toggles it on touch; a pin keeps it open.
 * Always fully in view, small or open. Your own share is among them, as "Your screen" with a Stop sharing button, so you
 * see what the others see and can end it from there.
 */
export function ScreenPips({ state, onStop }: { state: HuddleState; onStop(): void }) {
  const sharing = state.people.filter((p) => p.screen);
  const [open, setOpen] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const [, relayout] = useState(0);
  useEffect(() => {
    const onResize = () => relayout((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  if (sharing.length === 0) return null;
  const room = floatRoom();
  const shown = open ?? pinned;
  const GAP = 8;
  return (
    <div className="screen-pips" style={{ left: room.left, bottom: window.innerHeight - room.bottom }}>
      {sharing.map((p, i) => {
        const s = p.screen!.getSettings();
        const aspect = s.width && s.height ? s.width / s.height : 16 / 10;
        const smallH = PIP_SMALL / aspect;
        // The slots stack upward from the corner; one that opens grows up and to the right from its own slot.
        const below = sharing.slice(0, i).reduce((sum, q) => {
          const t = q.screen!.getSettings();
          return sum + PIP_SMALL / (t.width && t.height ? t.width / t.height : 16 / 10) + GAP;
        }, 0);
        const roomW = room.right - room.left;
        const roomH = room.bottom - room.top - below;
        const largeW = Math.max(PIP_SMALL, Math.min(PIP_LARGE, roomW, roomH * aspect));
        const isOpen = shown === p.peerId;
        const w = isOpen ? largeW : PIP_SMALL;
        return (
          <div
            key={p.peerId}
            className="screen-pip"
            data-open={isOpen || undefined}
            style={{ bottom: below, width: w, height: w / aspect, '--c': colourFor(p.personId) } as CSSProperties}
            onPointerEnter={(e) => e.pointerType !== 'touch' && setOpen(p.peerId)}
            onPointerLeave={(e) => e.pointerType !== 'touch' && setOpen(null)}
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              // On touch a tap opens and closes it.
              if ((e.nativeEvent as PointerEvent).pointerType === 'touch' || !matchMedia('(hover: hover)').matches) setOpen((o) => (o === p.peerId ? null : p.peerId));
            }}
          >
            <TrackVideo track={p.screen!} />
            <span className="screen-pip-name">{p.self ? 'Your screen' : `${p.name.split(' ')[0]}’s screen`}</span>
            {p.self && (
              <button type="button" className="screen-pip-stop" onClick={onStop}>
                Stop sharing
              </button>
            )}
            {isOpen && (
              <button
                type="button"
                className="screen-pip-pin"
                aria-pressed={pinned === p.peerId}
                onClick={() => setPinned((x) => (x === p.peerId ? null : p.peerId))}
                aria-label={pinned === p.peerId ? 'Let it close' : 'Keep it open'}
                title={pinned === p.peerId ? 'Let it close' : 'Keep it open'}
              >
                <PinIcon />
              </button>
            )}
          </div>
        );
      })}
    </div>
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
const SpeakerIcon = () => (
  <Svg>
    <path d="M2.5 6.25h2.5l3.5-3v9.5l-3.5-3H2.5zM11 5.5a3.5 3.5 0 0 1 0 5" />
  </Svg>
);
const SpeakerOffIcon = () => (
  <Svg>
    <path d="M2.5 6.25h2.5l3.5-3v9.5l-3.5-3H2.5zM11.25 6l3 4M14.25 6l-3 4" />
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
const TurnIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M2 8.5V3.25A1.25 1.25 0 0 1 3.25 2h5.25M6.75 0.5L8.5 2 6.75 3.5M10 3.5v5.25A1.25 1.25 0 0 1 8.75 10H3.5" />
  </svg>
);
const PinIcon = () => (
  <Svg>
    <path d="M6 2.75h4l-.75 4 2 2H4.75l2-2zM8 8.75v4.5" />
  </Svg>
);
const MoreIcon = () => (
  <Svg>
    <path d="M4 8h.01M8 8h.01M12 8h.01" strokeWidth="2.2" />
  </Svg>
);

/** Four corners of a frame around a dot: recentre the picture. */
function ReframeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M1.5 4.5v-3h3M9.5 1.5h3v3M12.5 9.5v3h-3M4.5 12.5h-3v-3" />
      <circle cx="7" cy="7" r="1.25" fill="currentColor" stroke="none" />
    </svg>
  );
}
