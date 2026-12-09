import { WebFrame, type WebControls } from './WebFrame.tsx';
import { WebRowHead } from './WebRow.tsx';
import { CommentsIcon, PlayIcon } from './icons.tsx';
import { activateWebFrame } from '../model/web.ts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type CSSProperties } from 'react';
import { versionName, type CanvasState, type Frame, type Id, type Lane, type Media, type Rect } from '@avec/protocol';
import { CHROME_HEIGHT, detailFor, frameLines, type Detail } from '../chrome.ts';
import { imageUrl, pickDensity, pickWidth, pictureBudget, withinBudget } from '../images.ts';
import type { Layout, PlacedFrame } from '../layout/index.ts';
import { firstLook, latestChange } from '../layout/view.ts';
import { GRID } from '../layout/grid.ts';
import { distanceToStroke, INK_WIDTH, polygonPath, smoothStroke, STEADY, strokeBox, strokeOutline, type InkPoint, type PlacedStroke } from '../model/ink.ts';
import { bandOf as tallBand, bandOfRect, clampScroll, pictureBox, scrollToShow, shiftOf, tallOf, toFrame, toPicture, type Tall } from '../model/tall.ts';
import { regionAt, visibleRegions, type VisibleRegion } from '../regions.ts';
import type { PinView, Selection } from '../selection.ts';
import type { ViewportController } from '../viewport/controller.ts';
import { attachInput, type PressHandler } from '../viewport/input.ts';
import { contains, fitRect, intersects, sameViewport, toPage, toWorld, visibleRect, type Insets, type Point, type Size, type Viewport } from '../viewport/math.ts';
import { FrameView } from './FrameView.tsx';
import { Avatar } from './People.tsx';
import { rowFaces, type Who } from '../model/together.ts';
import type { ChangeMarks } from '../model/versions.ts';
import { AgentCursors } from './AgentCursors.tsx';
import { Cursors } from './Cursors.tsx';
import type { PresenceHub } from '../store/presence.ts';
import type { Selected } from '../model/presence.ts';

export interface Compare {
  frameId: Id;
  before: Frame;
  label: string;
  /** Against the row's base (slice 5): the variant side's label, and where the two differ. */
  after?: string | undefined;
  marks?: ChangeMarks | undefined;
  /** Said instead of boxes. */
  note?: string | undefined;
}

/** What a click does: select, show what changed on every still (diff), leave a note, or draw. One is always on. */
export type Tool = 'select' | 'inspect' | 'diff' | 'note' | 'pen';

interface SurfaceProps {
  localImages?: boolean;
  /** A repository's rows: whose each variant is (none for the base's own stills), shown on it and as faces on its row. */
  who?: ((frame: Frame) => Who | undefined) | undefined;
  /** A repository's rows: a word on a row whose merged variant the base has not caught up with yet, by screen. */
  foldNotes?: ReadonlyMap<string, string> | undefined;
  web?: WebControls | undefined;
  layout: Layout;
  /** Which layout and lane this is: the first look, and a saved place, are per view. */
  viewKey: string;
  /** Where this view was left, to come back to. */
  savedViewport: Viewport | undefined;
  onRest(v: Viewport): void;
  state: CanvasState;
  lane: Lane | undefined;
  imageBase: string;
  controller: ViewportController;
  insets: Insets;
  selection: Selection | null;
  onSelect(selection: Selection | null): void;
  /** The overview: open threads inside each collapsed stack, and the stack the keyboard is on, by place key. */
  stackOpen?: ReadonlyMap<string, number>;
  stackFocus?: string | null;
  /** A stack took the keyboard's focus (a screen reader, or the Tab key), or was activated, by its place key. */
  onStackFocus?(key: string): void;
  onStackOpen?(key: string): void;
  /** Which panels are docked beside the canvas, and phone or wide: when it changes, the overview is fitted again (see `fitted`). */
  dockKey?: string;
  /**
   * The overview's move: a stack opening fans its stills out from where it was (a rect in page pixels), and closing
   * settles back into it. A new `seq` cancels the one before; none under reduced motion.
   */
  motion?: { kind: 'open' | 'close'; key: string; rect?: Rect | undefined; /** The stack's sheets on the page, front to back. */ sheets?: Rect[] | undefined; seq: number } | null;
  /** The frames on the page now (and a margin round it), each time that changes. */
  onVisible?(frames: readonly Frame[]): void;
  pins: readonly PinView[];
  strokes: readonly PlacedStroke[];
  media: readonly Media[];
  /** Stills shown as before and after, by frame id. */
  compares: ReadonlyMap<Id, Compare>;
  /** Pictures of an older version shown until this version's are drawn, by frame id. */
  behind?: ReadonlySet<Id>;
  /** The mark in a changed still's header was pressed. */
  /** Frames this viewer has not looked at. */
  tool: Tool;
  inkColor: string;
  /** A finished stroke, in world units. */
  onStroke(points: InkPoint[]): void;
  /** Strokes of the open thread, drawn as selected; strokes of the drawing being made. */
  selectedStrokes: ReadonlySet<Id>;
  draftStrokes: ReadonlySet<Id>;
  /** Pictures dropped at a world point. */
  onDropFiles(files: File[], at: Point): void;
  /** Frames that were on the page, large enough to read, for a moment. */
  onLooked(frameIds: Id[]): void;
  /** Other people on a shared canvas: their cursors are drawn here, in this view. */
  presence?: PresenceHub | undefined;
  /** Where the mouse is on the surface, in page pixels; null when it left. For sending our cursor. */
  onCursor?: ((at: Point | null) => void) | undefined;
  /** What other people have selected, outlined in their colour. */
  peerMarks?: readonly PeerMark[] | undefined;
  /**
   * Person ids speaking in the huddle now: a ring on their cursor. A source, not a value: it changes many times a
   * second, and only the cursors are redrawn for it.
   */
  speaking?: { subscribe(listener: () => void): () => void; get(): ReadonlySet<string> | undefined } | undefined;
  /** Faces to show on cursors, by person id, when someone chose that. */
  cursorFaces?: ReadonlyMap<string, MediaStreamTrack> | undefined;
}

export interface PeerMark {
  conn: string;
  colour: string;
  name: string;
  selected: Selected;
}

/** Page pixels above a frame that its lines and its screen's name can take. Counts as part of the frame when culling. */
const CHROME_ROOM = 72;
/** Page pixels around a pin's centre that count as on it. */
const PIN_HIT = 13;
/**
 * The zoom a screen's card and lines start to show at. They fade in over the zoom from there (see `.frame-card`), so
 * they are on the page from here up, and not decided by the room between rows (which would make them pop).
 */
export const CARD_FROM = 0.32;
/** How much a screen's lines say, by its width on the page; none while the card is not yet on the page. */
function frameDetail(pagePixels: number, k: number): Detail {
  return k < CARD_FROM ? 'none' : detailFor(pagePixels, Infinity);
}

/** Page pixels between pins stacked on one spot. */
export const PIN_GAP = 20;
/** A frame drawn at least this wide on the page, for this long, counts as looked at. */
const LOOK_WIDTH = 200;
const LOOK_MS = 900;
/** Zoom steps at which the chrome is reconsidered: four per doubling. */
const bandOf = (k: number) => Math.round(Math.log2(k) * 4);

const regionCache = new WeakMap<Frame, VisibleRegion[]>();
const tallCache = new WeakMap<Frame, Tall | null>();
const tallFor = (placed: PlacedFrame): Tall | null => {
  if (placed.fullPage) return null;
  const frame = placed.frame;
  let t = tallCache.get(frame);
  if (t === undefined) tallCache.set(frame, (t = tallOf(frame)));
  return t;
};
/** The placement a pin or a stroke on a still belongs to: the part of its key after the first `@`. */
const placedKeyOf = (key: string) => (key.includes('@') ? key.slice(key.indexOf('@') + 1) : null);
const isPicture = (f: File) => f.type === 'image/png' || f.type === 'image/jpeg';

export function Surface(props: SurfaceProps) {
  const { layout, viewKey, savedViewport, state, lane, imageBase, controller, insets, selection, pins, strokes, media, compares, tool, inkColor } = props;
  const root = useRef<HTMLDivElement>(null);
  const framesLayer = useRef<HTMLDivElement>(null);
  const dotsRef = useRef<HTMLDivElement>(null);
  const overlayLayer = useRef<HTMLDivElement>(null);
  const hoverBox = useRef<HTMLDivElement>(null);
  const livePath = useRef<SVGPathElement>(null);

  const [liveWebKeys, setLiveWebKeys] = useState<string[]>([]);
  useEffect(() => { setLiveWebKeys([]); }, [lane?.id]);
  const [visible, setVisible] = useState<PlacedFrame[]>([]);
  const onVisible = props.onVisible;
  useEffect(() => { onVisible?.(visible.map((p) => p.frame)); }, [visible, onVisible]);
  const interestView = visibleRect(controller.viewport, controller.viewSize);
  const visibleWeb = visible.filter(p=>p.frame.web && intersects(interestView,p)).sort((a,b)=>Number(!!a.frame.image.hash)-Number(!!b.frame.image.hash)).slice(0,12).flatMap(p=>p.frame.subject.stateId ? [{screenId:p.frame.subject.screenId,stateId:p.frame.subject.stateId,appearance:p.frame.subject.appearance}] : []);
  const interestKey = JSON.stringify(visibleWeb);
  const interest = props.web?.interest;
  useEffect(()=>{
    if(!interest) return;
    // Said again each minute while in view: the daemon closes pages kept open for hot reload once nobody says it.
    const timer=setTimeout(()=>interest(JSON.parse(interestKey)),250);
    const again=setInterval(()=>{if(!document.hidden)interest(JSON.parse(interestKey));},60_000);
    return ()=>{clearTimeout(timer);clearInterval(again);};
  },[interest,interestKey]);
  const [band, setBand] = useState(() => bandOf(controller.viewport.k));
  // The zoom that image sizes follow. It trails the real zoom until zooming rests, so a pinch does not fetch every size on the way.
  const [restK, setRestK] = useState(() => controller.viewport.k);
  const [sized, setSized] = useState(false);
  const [hoverPin, setHoverPin] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);

  const platform = lane?.platform ?? 'ios';
  const regionsOf = useCallback(
    (placed: PlacedFrame): VisibleRegion[] => {
      let regions = regionCache.get(placed.frame);
      if (!regions) {
        regions = visibleRegions(placed.frame.regions, pictureBox(placed), platform);
        regionCache.set(placed.frame, regions);
      }
      return regions;
    },
    [platform],
  );

  const byKey = useMemo(() => new Map(layout.frames.map((p) => [p.key, p])), [layout]);

  // How far each tall still is scrolled, by placement, in points. Written at once to the still's `--scroll`, and to
  // React once a frame, for the pins, drawings and boxes that follow it.
  const scrolls = useRef(new Map<string, number>());
  const [scrollRev, setScrollRev] = useState(0);
  const scrollFlush = useRef(0);
  const scrollAnim = useRef(0);
  const writeScroll = useCallback((key: string, s: number) => {
    scrolls.current.set(key, s);
    framesLayer.current?.querySelector<HTMLElement>(`.frame[data-key="${CSS.escape(key)}"]`)?.style.setProperty('--scroll', String(s));
    if (!scrollFlush.current)
      scrollFlush.current = requestAnimationFrame(() => {
        scrollFlush.current = 0;
        setScrollRev((r) => r + 1);
      });
  }, []);
  const setScroll = useCallback((key: string, s: number) => {
    cancelAnimationFrame(scrollAnim.current);
    writeScroll(key, s);
  }, [writeScroll]);
  /** Eases a tall still to a scroll: for bringing an element into view, not for following a finger. */
  const easeScroll = useCallback((key: string, to: number) => {
    cancelAnimationFrame(scrollAnim.current);
    const from = scrolls.current.get(key) ?? 0;
    const start = performance.now();
    const step = (now: number) => {
      const u = Math.min(1, (now - start) / 280);
      writeScroll(key, from + (to - from) * (1 - (1 - u) ** 3));
      if (u < 1) scrollAnim.current = requestAnimationFrame(step);
    };
    scrollAnim.current = requestAnimationFrame(step);
  }, [writeScroll]);
  useEffect(() => () => {
    cancelAnimationFrame(scrollFlush.current);
    cancelAnimationFrame(scrollAnim.current);
  }, []);
  /** The scroll a placement shows at a zoom: none while it is only a thumbnail (its first screen). */
  const webSelection = (placed: PlacedFrame, region: VisibleRegion | null): VisibleRegion | null => {
    if (!placed.frame.web) return region;
    const el = document.querySelector<HTMLElement>(`.web-frame[data-frame-id="${placed.frame.id}"]`);
    let web;
    try { web = el?.dataset.webContext ? JSON.parse(el.dataset.webContext) : undefined; } catch {}
    if (!web && placed.frame.image.hash) {
      const viewport = placed.frame.web.viewport;
      const y = placed.fullPage ? 0 : scrolls.current.get(placed.key) ?? 0;
      web = { path:placed.frame.web.path,viewport,scroll:{x:0,y},rect:region ? {...region.frame,y:region.frame.y-y} : placed.fullPage ? {x:0,y:0,width:placed.width,height:placed.height} : {x:0,y:0,...viewport},mode:'saved',referenceFrameId:placed.frame.referenceFrameId ?? placed.frame.id,versionId:placed.frame.versionId };
    }
    if (placed.fullPage && web && region) {
      const sy = Math.max(0, Math.min(placed.height - web.viewport.height, region.frame.y - web.viewport.height / 2));
      web = { ...web, scroll: { x: 0, y: sy }, rect: { ...region.frame, y: region.frame.y - sy } };
    }
    return web ? { index:-1,kind:'page',rect:web.rect,frame:web.rect,...region,web } : region;
  };
  const scrollFor = useCallback(
    (placed: PlacedFrame, atK: number): number => {
      const t = tallFor(placed);
      if (!t) return 0;
      if (detailFor(placed.width * atK, latest.current.layout.headroom * atK) === 'none') return 0;
      return clampScroll(t, scrolls.current.get(placed.key) ?? 0);
    },
    [],
  );

  // Which frames are worth having in the page: those on it, and a margin around it so a pan has them ready.
  const visibleKey = useRef('');
  const cull = useCallback(
    (v: Viewport, size: Size) => {
      if (size.width <= 0) return;
      const view = visibleRect(v, size, Math.max(size.width, size.height) / 2);
      const room = CHROME_ROOM / v.k;
      const next = layout.frames.filter((p) => intersects(view, { x: p.x, y: p.y - room, width: p.width, height: p.height + room }));
      const key = next.map((p) => p.key).join('|');
      if (key === visibleKey.current) return;
      visibleKey.current = key;
      setVisible(next);
    },
    [layout],
  );

  useLayoutEffect(() => {
    const el = root.current!;
    controller.attach(el, [framesLayer.current!, overlayLayer.current!], dotsRef.current);
    const measure = () => {
      controller.resize({ width: el.clientWidth, height: el.clientHeight });
      // A page can load before it has a size (a tab opened in the background). The first look waits for one.
      setSized(el.clientWidth > 0 && el.clientHeight > 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => {
      observer.disconnect();
      controller.detach();
    };
  }, [controller]);

  // Frames that rest on the page at a readable size are looked at. The resting place is kept, to come back to.
  const latest = useRef(props);
  latest.current = props;
  const lookTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleLook = useCallback(() => {
    clearTimeout(lookTimer.current);
    lookTimer.current = setTimeout(() => {
      const v = controller.viewport;
      const size = controller.viewSize;
      if (size.width <= 0 || document.hidden) return;
      latest.current.onRest(v);
      const view = visibleRect(v, size);
      const looked = latest.current.layout.frames
        .filter((p) => p.width * v.k >= LOOK_WIDTH && intersects(view, p))
        .map((p) => p.frame.id);
      if (looked.length) latest.current.onLooked(looked);
    }, LOOK_MS);
  }, [controller]);

  // Before paint, so a new layout never shows the frames of the old one.
  useLayoutEffect(() => {
    let rest: ReturnType<typeof setTimeout> | undefined;
    let lastK = controller.viewport.k;
    const onMove = (v: Viewport, size: Size) => {
      cull(v, size);
      setBand(bandOf(v.k));
      scheduleLook();
      if (v.k !== lastK) {
        lastK = v.k;
        clearTimeout(rest);
        rest = setTimeout(() => setRestK(v.k), 140);
      }
    };
    const stop = controller.subscribe(onMove);
    visibleKey.current = '\u0000';
    cull(controller.viewport, controller.viewSize);
    return () => {
      stop();
      clearTimeout(rest);
      clearTimeout(lookTimer.current);
    };
  }, [controller, cull, scheduleLook]);

  // Open each view where it was left, or on a first look at it. Later changes to the layout leave the view alone.
  const lookedAt = useRef<string | null>(null);
  // The keyboard's stack has the focus too, without the page scrolling under it.
  useEffect(() => {
    if (!props.stackFocus || !layout.stacks) return;
    const el = root.current?.querySelector<HTMLButtonElement>(`.ov-focus[data-ov-key="${CSS.escape(props.stackFocus)}"]`);
    if (el && document.activeElement !== el) el.focus({ preventScroll: true });
  }, [props.stackFocus, layout]);
  /**
   * The overview fits the page: when a panel opens or closes, it is fitted again if it was as fitted, or wholly in
   * sight, before. Moved closer in by hand, it is left alone.
   */
  const fitted = useRef<Viewport | null>(null);
  const insetsBefore = useRef(insets);
  const dockBefore = useRef(props.dockKey);
  useEffect(() => {
    const before = insetsBefore.current;
    insetsBefore.current = insets;
    const docked = dockBefore.current !== props.dockKey;
    dockBefore.current = props.dockKey;
    // Only the docked panels, or the page crossing the phone width: a thread opening beside a still leaves the view where
    // it is, and so does any other resize.
    if (!layout.lens || !docked) return;
    // Judged on the page as it was: a resize reaches the controller only after this, and it moves the view when it does.
    const v = controller.viewport, size = controller.viewSize, b = layout.bounds;
    const left = b.x * v.k + v.x, top = b.y * v.k + v.y, right = left + b.width * v.k, bottom = top + b.height * v.k;
    const inSight = left >= before.left - 1 && top >= before.top - 1 && right <= size.width - before.right + 1 && bottom <= size.height - before.bottom + 1;
    if (!inSight && !(fitted.current && sameViewport(v, fitted.current))) return;
    const el = root.current;
    if (el && el.clientWidth > 0 && el.clientHeight > 0) controller.resize({ width: el.clientWidth, height: el.clientHeight });
    const next = fitRect(b, controller.viewSize, insets, 1);
    fitted.current = next;
    controller.animateTo(next);
  }, [insets, props.dockKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const moving = useRef<Animation[]>([]);
  const moved = useRef(0);
  const moveFrame = useRef(0);
  const moveSafety = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /**
   * A stack opening: its stills come out of where it was, the first state on top; closing, the stack settles back.
   * The stills are hidden from the commit that places them until the frame they start moving in, two frames on
   * (culling may add stills in between). Only the next move, or leaving, cancels it: a render in between (a cursor,
   * the zoom band) does not touch it.
   */
  const startMove = useCallback((motion: NonNullable<SurfaceProps['motion']>) => {
    cancelAnimationFrame(moveFrame.current);
    clearTimeout(moveSafety.current);
    const layer = framesLayer.current;
    if (!layer) return;
    layer.style.opacity = '0';
    // A page that draws no frames (in the background) still shows its stills, without the move.
    moveSafety.current = setTimeout(() => {
      cancelAnimationFrame(moveFrame.current);
      layer.style.opacity = '';
    }, 300);
    moveFrame.current = requestAnimationFrame(() => {
      moveFrame.current = requestAnimationFrame(() => {
        moveFrame.current = 0;
        clearTimeout(moveSafety.current);
        const host = root.current;
        layer.style.opacity = '';
        if (!host) return;
        const ease = 'cubic-bezier(0.2, 0, 0, 1)';
        const k = controller.viewport.k;
        const box = host.getBoundingClientRect();
        const frames = [...layer.querySelectorAll<HTMLElement>('.frame[data-key]')];
        if (motion.kind === 'open' && motion.rect) {
          frames.forEach((el, i) => {
            const r = el.getBoundingClientRect();
            if (!r.width) return;
            // The first still from the card, the next ones from the sheets behind it, the rest from the last sheet.
            const sheets = motion.sheets ?? [];
            const from = i === 0 || sheets.length === 0 ? motion.rect! : sheets[Math.min(i, sheets.length) - 1]!;
            const s = from.width / r.width;
            const dx = (from.x - (r.left - box.left)) / k, dy = (from.y - (r.top - box.top)) / k;
            moving.current.push(el.animate(
              [{ transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: i === 0 ? 1 : 0 }, { transformOrigin: '0 0', transform: 'none', opacity: 1 }],
              { duration: 280, delay: Math.min(i, 8) * 12, easing: ease, fill: 'backwards' },
            ));
          });
        } else {
          for (const el of frames) {
            const own = el.dataset.key === motion.key;
            moving.current.push(el.animate(
              own ? [{ transform: 'scale(1.06)', transformOrigin: '50% 50%' }, { transform: 'none', transformOrigin: '50% 50%' }] : [{ opacity: 0 }, { opacity: 1 }],
              { duration: own ? 240 : 200, easing: ease },
            ));
          }
        }
      });
    });
  }, [controller]);
  useEffect(() => () => {
    cancelAnimationFrame(moveFrame.current);
    clearTimeout(moveSafety.current);
  }, []);
  useLayoutEffect(() => {
    if (layout.frames.length === 0 && layout.missing.length === 0) return;
    if (lookedAt.current === viewKey || !sized) return;
    const was = lookedAt.current;
    lookedAt.current = viewKey;
    // The overview, and a stack opened from it, are fitted to the page (no closer than 100%), unless coming back.
    const v = savedViewport ?? (layout.lens ? fitRect(layout.bounds, controller.viewSize, insets, 1) : firstLook(layout, controller.viewSize, insets, latestChange(layout, lane ? state.laneVersions[lane.id] : undefined)));
    controller.set(v);
    fitted.current = layout.lens && !savedViewport ? v : null;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const motion = props.motion;
    for (const a of moving.current) a.cancel();
    moving.current = [];
    cancelAnimationFrame(moveFrame.current);
    clearTimeout(moveSafety.current);
    if (framesLayer.current) framesLayer.current.style.opacity = '';
    if (!still && motion && motion.seq !== moved.current) {
      moved.current = motion.seq;
      startMove(motion);
    } else if (!still && was !== null && (was.includes(':overview') || viewKey.includes(':overview'))) {
      // Into the overview and out: a short fade in place of a cut.
      const a = framesLayer.current?.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
      if (a) moving.current.push(a);
    }
    setBand(bandOf(v.k));
    setRestK(v.k);
    cull(v, controller.viewSize);
  }, [layout, viewKey, savedViewport, controller, insets, cull, sized, startMove]);

  // The still a drawing is being made on, if any.
  const draftKey = useRef<string | null>(null);
  draftKey.current = useMemo(() => {
    const s = strokes.find((p) => props.draftStrokes.has(p.stroke.id) && p.key.includes('@'));
    return s ? placedKeyOf(s.key) : null;
  }, [strokes, props.draftStrokes]);

  // The pins as drawn (moved with a tall still's scroll), for hitting them.
  const shownRef = useRef<readonly PinView[]>(pins);

  // Pins in page pixels, for hitting them with a finger at any zoom.
  const pinAt = useCallback(
    (at: Point): PinView | null => {
      const v = controller.viewport;
      let best: PinView | null = null;
      let bestD = PIN_HIT;
      for (const pin of shownRef.current) {
        const p = toPage(v, pin);
        // The pin is drawn up and to the right of its spot, 16 px square; more on the same spot stack downward.
        const d = Math.hypot(at.x - (p.x + 8), at.y - (p.y - 8 + pin.stack * PIN_GAP));
        if (d <= bestD) {
          best = pin;
          bestD = d;
        }
      }
      return best;
    },
    [controller],
  );

  // A drawing is part of its comment: a press on its line is a press on that comment.
  const drawingAt = useCallback(
    (at: Point): { threadId: string; key: string } | null => {
      const { strokes: list, state: st } = latest.current;
      const k = controller.viewport.k;
      const w = toWorld(controller.viewport, at);
      let best: { id: string; key: string; d: number } | null = null;
      for (const s of list) {
        const owner = Object.values(st.threads).find((t) => t.strokes?.includes(s.stroke.id));
        if (!owner) continue;
        // The line, and a few pixels either side of it, at any zoom.
        const tol = (s.stroke.width / 2 + 8) / k;
        const d = distanceToStroke(s.stroke.points, s.dx, s.dy, w);
        if (d <= tol && (!best || d < best.d)) best = { id: owner.id, key: s.key, d };
      }
      return best ? { threadId: best.id, key: best.key } : null;
    },
    [controller],
  );

  const mediaAt = useCallback(
    (at: Point): Media | null => {
      const w = toWorld(controller.viewport, at);
      const list = latest.current.media;
      for (let i = list.length - 1; i >= 0; i--) {
        const m = list[i]!;
        const h = (m.place.width * m.image.height) / m.image.width;
        if (contains({ x: m.place.x, y: m.place.y, width: m.place.width, height: h }, w)) return m;
      }
      return null;
    },
    [controller],
  );

  // What is under a page point: a frame, and the most specific element on it.
  const hit = useCallback(
    (at: Point): { placed: PlacedFrame; region: VisibleRegion | null } | null => {
      const world = toWorld(controller.viewport, at);
      const placed = latest.current.layout.frames.find((p) => contains(p, world));
      if (!placed) return null;
      if (latest.current.compares.has(placed.frame.id)) return { placed, region: null };
      const t = tallFor(placed);
      const y = world.y - placed.y;
      return { placed, region: regionAt(regionsOf(placed), { x: world.x - placed.x, y: t ? toPicture(t, y, scrollFor(placed, controller.viewport.k)) : y }) };
    },
    [controller, regionsOf, scrollFor],
  );


  /**
   * A screen's card (the lines above it and the room round it) and a group's title, as targets for selecting the
   * screen. The whole card counts, not only the letters. A group's title stands for its first still.
   */
  const headerAt = useCallback((at: Point, pointerType = 'mouse'): { placed: PlacedFrame; el: HTMLElement } | null => {
    const box = root.current?.getBoundingClientRect();
    if (!box) return null;
    const room = pointerType === 'touch' ? 6 : 1;
    const x = at.x + box.left, y = at.y + box.top;
    const inside = (r: DOMRect) => x >= r.left - room && x <= r.right + room && y >= r.top - room && y <= r.bottom + room;
    // A screen's card: its lines, and the room round the picture. The picture itself is not here: its elements answer.
    const world = toWorld(controller.viewport, at);
    for (const el of framesLayer.current?.querySelectorAll<HTMLElement>('.frame-card') ?? []) {
      if (!inside(el.getBoundingClientRect())) continue;
      const placed = latest.current.layout.frames.find((p) => p.key === (el.parentElement as HTMLElement | null)?.dataset.key);
      if (placed && !contains(placed, world) && controller.viewport.k >= CARD_FROM) return { placed, el };
    }
    for (const el of framesLayer.current?.querySelectorAll<HTMLElement>('.group-title') ?? []) {
      // Only its pill: the rest of its box is room it keeps for the stills' lines below it.
      const r = (el.firstElementChild ?? el).getBoundingClientRect();
      if (!inside(r) || controller.viewport.k < CARD_FROM) continue;
      const group = (el.parentElement as HTMLElement | null)?.dataset.group;
      const placed = latest.current.layout.frames.find((p) => p.groupId === group);
      if (placed) return { placed, el };
    }
    return null;
  }, [controller]);

  /** Whether a placement is the still that is selected now (the screen, or one of its elements). */
  const isSelected = useCallback((placed: PlacedFrame): boolean => {
    const s = latest.current.selection;
    if (s?.kind !== 'frame') return false;
    return s.key ? s.key === placed.key : s.frameId === placed.frame.id;
  }, []);
  /** The selected tall still under a page point, when it can scroll there: only it takes a scroll, so panning never gets stuck. */
  const tallUnder = useCallback(
    (at: Point): { placed: PlacedFrame; t: Tall } | null => {
      const world = toWorld(controller.viewport, at);
      const placed = latest.current.layout.frames.find((p) => contains(p, world));
      // The selected still, or the one a drawing is being made on (drawing clears the selection).
      if (!placed || !(isSelected(placed) || placed.key === draftKey.current)) return null;
      const t = tallFor(placed);
      if (!t || t.max <= 0) return null;
      const k = controller.viewport.k;
      if (detailFor(placed.width * k, latest.current.layout.headroom * k) === 'none') return null;
      return { placed, t };
    },
    [controller, isSelected],
  );
  const hoveredStill = useRef<HTMLElement | null>(null);
  const markStill = useCallback((key: string | null) => {
    const el = key ? framesLayer.current?.querySelector<HTMLElement>(`.frame[data-key="${CSS.escape(key)}"]`) ?? null : null;
    if (hoveredStill.current === el) return;
    if (hoveredStill.current) delete hoveredStill.current.dataset.hover;
    if (el) el.dataset.hover = '';
    hoveredStill.current = el;
  }, []);

  /** Moves the wipe of the compared still under the page point to that point. */
  const wipeTo = useCallback(
    (at: Point, key?: string): string | null => {
      const compared = latest.current.compares;
      if (compared.size === 0) return null;
      const world = toWorld(controller.viewport, at);
      const placed = key
        ? latest.current.layout.frames.find((p) => p.key === key)
        : latest.current.layout.frames.find((p) => compared.has(p.frame.id) && contains(p, world));
      if (!placed) return null;
      const t = Math.min(1, Math.max(0, (world.x - placed.x) / placed.width));
      const el = framesLayer.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(placed.key)}"] .wipe`);
      el?.style.setProperty('--wipe', String(t));
      return placed.key;
    },
    [controller],
  );

  /**
   * A still in compare shows the new version whole, and the wipe only while the pointer is on it (or a finger
   * presses on it). `data-wiping` on the still's element says which one; it is set here, not through React.
   */
  const wiping = useRef<HTMLElement | null>(null);
  const showWipe = useCallback((key: string | null) => {
    const el = key ? framesLayer.current?.querySelector<HTMLElement>(`.frame[data-key="${CSS.escape(key)}"]`) ?? null : null;
    if (wiping.current === el) return;
    if (wiping.current) delete wiping.current.dataset.wiping;
    if (el) el.dataset.wiping = '';
    wiping.current = el;
  }, []);

  /** A stroke being drawn: shown at once, handed over when the pen lifts. */
  const drawing = useCallback(
    (start: Point, pointerType: string, pressure: number): PressHandler => {
      const world: InkPoint[] = [];
      const add = (p: Point, pr: number) => {
        const w = toWorld(controller.viewport, p);
        world.push([w.x, w.y, pointerType === 'pen' && pr > 0 ? pr : STEADY]);
        const k = controller.viewport.k;
        livePath.current?.setAttribute('d', polygonPath(strokeOutline(smoothStroke(world, 0.75 / k), INK_WIDTH / k)));
      };
      livePath.current?.setAttribute('fill', latest.current.inkColor);
      add(start, pressure);
      return {
        move: add,
        end(cancelled) {
          livePath.current?.setAttribute('d', '');
          if (cancelled || world.length === 0) return;
          // On a tall still, a stroke is kept in the picture's points: where it was drawn at this scroll.
          const k = controller.viewport.k;
          const frames = latest.current.layout.frames;
          const placed = frames.find((p) => tallFor(p) && contains(p, { x: world[0]![0], y: world[0]![1] }));
          const t = placed ? tallFor(placed) : null;
          const points = placed && t ? world.map(([x, y, pr]): InkPoint => [x, placed.y + toPicture(t, y - placed.y, scrollFor(placed, k)), pr]) : world;
          latest.current.onStroke(smoothStroke(points, 0.75 / k));
        },
      };
    },
    [controller, scrollFor],
  );

  useEffect(() => {
    const el = root.current!;
    const box = hoverBox.current!;
    return attachInput(el, controller, {
      onHover(at) {
        latest.current.onCursor?.(at);
        const t = latest.current.tool;
        const browsing = t === 'select' || t === 'inspect' || t === 'diff';
        const pin = at && browsing ? pinAt(at) : null;
        setHoverPin(pin?.key ?? null);
        const header = at && !pin && browsing ? headerAt(at) : null;
        el.dataset.over = pin ? 'pin' : header ? 'header' : '';
        const wipe = at && !pin && !header && t !== 'pen' ? wipeTo(at) : null;
        showWipe(wipe);
        if (!at || pin || t === 'pen' || wipe) {
          markStill(null);
          box.hidden = true;
          return;
        }
        const found = header ? null : hit(at);
        // The cursor picks out the element under it when there is one (and the whole screen when there is not, or on its
        // card): a ring round the screen says a click selects it as a whole.
        const still = header?.placed ?? found?.placed ?? null;
        markStill(still && !found?.region && !isSelected(still) ? still.key : null);
        if (!found?.region) {
          box.hidden = true;
          return;
        }
        const tl = tallFor(found.placed);
        const r = tl ? toFrame(tl, found.region.rect, scrollFor(found.placed, controller.viewport.k)) : found.region.rect;
        if (!r) {
          box.hidden = true;
          return;
        }
        box.hidden = false;
        box.style.left = `${found.placed.x + r.x}px`;
        box.style.top = `${found.placed.y + r.y}px`;
        box.style.width = `${r.width}px`;
        box.style.height = `${r.height}px`;
      },
      onPress(at, pointerType, pressure) {
        const t = latest.current.tool;
        if (t === 'pen') return drawing(at, pointerType, pressure);
        if (pinAt(at)) return null;
        const scroller = tallUnder(at);
        if (scroller && (pointerType === 'mouse' || !latest.current.compares.has(scroller.placed.frame.id))) {
          // A drag on the selected tall still scrolls it; what is left over at either end, and sideways, pans.
          const { placed, t } = scroller;
          let last = at;
          return {
            tap: true,
            move(p) {
              const k = controller.viewport.k;
              const dx = p.x - last.x, dy = p.y - last.y;
              last = p;
              const s = scrollFor(placed, k);
              const next = clampScroll(t, s - dy / k);
              if (next !== s) setScroll(placed.key, next);
              box.hidden = true;
              controller.panBy(dx, dy - (s - next) * k);
            },
            end() {},
          };
        }
        const key = wipeTo(at);
        if (!key) return null;
        showWipe(key);
        // A finger shows the wipe while it presses; lifting it returns to the new version. A mouse stays on hover.
        // A press that does not move is still a click: it selects.
        return { tap: true, move: (p) => void wipeTo(p, key), end: () => (pointerType === 'mouse' ? undefined : showWipe(null)) };
      },
      onTap(at, pointerType) {
        const { onSelect, tool: t } = latest.current;
        if (t === 'pen') return;
        const pin = pinAt(at);
        if (pin) {
          onSelect({ kind: 'thread', threadId: pin.threadId, key: pin.key });
          return;
        }
        // The lines above a still, or a group's title: the screen.
        const header = headerAt(at, pointerType);
        if (header) {
          onSelect({ kind: 'frame', frameId: header.placed.frame.id, key: header.placed.key, region: webSelection(header.placed, null) });
          return;
        }
        const drawing = drawingAt(at);
        if (drawing) {
          onSelect({ kind: 'thread', threadId: drawing.threadId });
          return;
        }
        const picture = mediaAt(at);
        if (picture) {
          onSelect({ kind: 'media', mediaId: picture.id });
          return;
        }
        const found = hit(at);
        // First the screen; once it is selected, an element on it. A click on its empty parts keeps the screen.
        if (found) onSelect({ kind: 'frame', frameId: found.placed.frame.id, key: found.placed.key, region: webSelection(found.placed, found.region) });
        else if (t === 'note') {
          const w = toWorld(controller.viewport, at);
          onSelect({ kind: 'place', x: w.x, y: w.y });
        } else onSelect(null);
      },
      onWheelScroll(at, dx, dy) {
        if (Math.abs(dy) <= Math.abs(dx)) return false;
        const scroller = tallUnder(at);
        if (!scroller) return false;
        const k = controller.viewport.k;
        const s = scrollFor(scroller.placed, k);
        const next = clampScroll(scroller.t, s + dy / k);
        if (Math.abs(next - s) < 0.01) return false;
        setScroll(scroller.placed.key, next);
        box.hidden = true;
        return true;
      },
      onDoubleTap(at) {
        if (latest.current.tool === 'pen' || pinAt(at)) return;
        const found = hit(at);
        const { insets: i, layout: l } = latest.current;
        if (!found) {
          if (!headerAt(at) && !drawingAt(at) && !mediaAt(at)) controller.toggleActual(() => controller.fit(l.bounds, i));
          return;
        }
        const target = fitRect(found.placed, controller.viewSize, i);
        // A second double-click on the same frame steps back out to everything.
        if (sameViewport(controller.viewport, target)) controller.fit(l.bounds, i);
        else controller.animateTo(target);
      },
    });
  }, [controller, hit, pinAt, drawingAt, headerAt, isSelected, markStill, mediaAt, wipeTo, showWipe, drawing, tallUnder, scrollFor, setScroll]);

  const k = 2 ** (band / 4);
  const headroom = layout.headroom * k;
  const dpr = pickDensity(typeof window === 'undefined' ? 1 : window.devicePixelRatio);
  // The zoom pictures are sized for: the resting zoom, but never more than the zoom now. Zooming in waits for the
  // rest (no fetching every size on the way); zooming out shrinks at once, so stills that come into view mid-gesture
  // never ask for the large copies of the zoom just left.
  const sizeK = Math.min(restK, k * 2 ** 0.25);
  // Within a budget of decoded bytes for all stills in the page, the farthest from the middle stepping down first.
  const pictureWidths = useMemo(() => {
    const v = controller.viewport;
    const size = controller.viewSize;
    const cx = (size.width / 2 - v.x) / v.k;
    const cy = (size.height / 2 - v.y) / v.k;
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const wanted = visible.flatMap((stale) => {
      const placed = byKey.get(stale.key);
      if (!placed) return [];
      return [{ key: placed.key, image: placed.frame.image, devicePixels: placed.width * sizeK * dpr, distance: Math.hypot(placed.x + placed.width / 2 - cx, placed.y + placed.height / 2 - cy) }];
    });
    const widths = withinBudget(wanted, pictureBudget(coarse));
    return new Map(wanted.map((w) => [w.key, widths.get(w.key) ?? w.devicePixels]));
  }, [visible, byKey, sizeK, dpr, controller]);
  const map = lane ? state.maps[lane.id] : undefined;
  // A web page's viewports (desktop, tablet, mobile) are one row: one card holds them, and when a viewport goes live
  // it takes the row's place on its own, with the others put away.
  const webOn = !!props.web;
  const webRows = useMemo(() => {
    const by = new Map<string, { key: string; x: number; y: number; width: number; height: number; cells: PlacedFrame[] }>();
    if (!webOn) return [];
    for (const p of layout.frames) {
      const r = p.frame.web;
      if (!r) continue;
      const key = `${p.groupId}|${r.path}|${JSON.stringify(r.ready ?? null)}|${JSON.stringify(r.steps ?? null)}`;
      const row = by.get(key);
      if (!row) by.set(key, { key, x: p.x, y: p.y, width: p.width, height: p.height, cells: [p] });
      else {
        const right = Math.max(row.x + row.width, p.x + p.width), bottom = Math.max(row.y + row.height, p.y + p.height);
        row.x = Math.min(row.x, p.x);
        row.y = Math.min(row.y, p.y);
        row.width = right - row.x;
        row.height = bottom - row.y;
        row.cells.push(p);
      }
    }
    return [...by.values()];
  }, [layout, webOn]);
  const rowKeyOf = useMemo(() => new Map(webRows.flatMap((r) => r.cells.map((p) => [p.key, r.key] as const))), [webRows]);
  const rowByKey = useMemo(() => new Map(webRows.map((r) => [r.key, r])), [webRows]);
  /** Opens a web row live: the preview starts if it is not running, and the row's widest viewport takes its place. */
  const openRowLive = (row: { cells: PlacedFrame[] }) => {
    const web = props.web;
    if (!web) return;
    if (!web.runtime?.running) web.start();
    web.enableLive?.();
    const widest = row.cells.reduce((a, b) => (b.width > a.width ? b : a));
    setLiveWebKeys((keys) => activateWebFrame(keys, widest.key));
  };
  const shownGroups = useMemo(() => new Set(visible.map((p) => p.groupId)), [visible]);
  const stacks = useMemo(() => new Map((layout.stacks ?? []).map((s) => [s.key, s])), [layout]);
  const stackOfGroup = useMemo(() => new Map((layout.stacks ?? []).map((s) => [s.familyId, s])), [layout]);
  // The state object is changed in place; the layout is rebuilt whenever it changes, so it stands in for it here.
  const lines = useMemo(() => {
    const groupTitles = new Map(layout.groups.map((g) => [g.id, g.title]));
    const screenTitle = (p: PlacedFrame) => map?.screens.find((s) => s.id === p.frame.subject.screenId)?.title ?? groupTitles.get(p.groupId) ?? '';
    const inFlow = layout.view === 'flows';
    const whoOf = props.who;
    return new Map(layout.frames.map((p) => { const who = whoOf?.(p.frame); return [p.key, { ...frameLines(p.frame, map, versionName(state, p.frame.versionId), screenTitle(p), inFlow), ...(who ? { who } : {}) }]; }));
  }, [layout, map, state, props.who]);

  const visibleKeys = useMemo(() => new Set(visible.map((p) => p.key)), [visible]);
  const selectedPlaced = selection?.kind === 'frame' ? (selection.key ? byKey.get(selection.key) : undefined) ?? layout.frames.find((p) => p.frame.id === selection.frameId) : undefined;
  const selectedRegion = selection?.kind === 'frame' ? selection.region : null;
  const openThread = selection?.kind === 'thread' ? selection.threadId : null;
  const selectedTall = selectedPlaced ? tallFor(selectedPlaced) : null;
  const selectedBox = selectedPlaced && selectedRegion ? (selectedTall ? toFrame(selectedTall, selectedRegion.rect, scrollFor(selectedPlaced, k)) : selectedRegion.rect) : null;
  // A clip for each tall still on the page, to keep drawings in its content under its bands.
  const clips = useMemo(() => {
    const out: { id: string; placed: PlacedFrame; t: Tall }[] = [];
    visible.forEach((stale, i) => {
      const placed = byKey.get(stale.key);
      const t = placed ? tallFor(placed) : null;
      if (placed && t) out.push({ id: `tall-clip-${i}`, placed, t });
    });
    return out;
  }, [visible, byKey]);
  const clipIds = useMemo(() => new Map(clips.map((c) => [c.placed.key, c.id])), [clips]);

  // Pins on a tall still follow its scroll: in a band they stay put, in the content they move with it, and an
  // element scrolled out of the window leaves its pin waiting at the window's edge. Pins beside the still stay.
  const shownPins = useMemo(() => {
    return pins.filter(pin => { const key = placedKeyOf(pin.key); return !(props.web && key && byKey.get(key)?.frame.web && state.threads[pin.threadId]?.anchor.web); }).map((pin): PinView => {
      const pk = placedKeyOf(pin.key);
      const placed = pk ? byKey.get(pk) : undefined;
      const t = placed ? tallFor(placed) : null;
      if (!placed || !t || pin.x > placed.x + placed.width + 1) return pin;
      const s = scrollFor(placed, k);
      const local = pin.y - placed.y;
      const band = tallBand(t, local);
      let y = local - shiftOf(t, band, s);
      const lb = pin.box && toFrame(t, { x: pin.box.x - placed.x, y: pin.box.y - placed.y, width: pin.box.width, height: pin.box.height }, s);
      let offscreen: 'above' | 'below' | undefined;
      if (band === 'content') {
        const lo = t.top, hi = t.height - t.bottom;
        if (y < lo || y > hi) {
          if (!lb) offscreen = y < lo ? 'above' : 'below';
          // The pin is drawn above its spot: at the top edge it is moved down by its own height, to stay in the window.
          y = y < lo ? lo + 18 / k : hi;
        }
      }
      return { ...pin, y: placed.y + y, box: lb ? { x: placed.x + lb.x, y: placed.y + lb.y, width: lb.width, height: lb.height } : undefined, offscreen };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pins, byKey, scrollFor, k, scrollRev, props.web, state]);
  shownRef.current = shownPins;
  const outlined = shownPins.filter((p) => p.box && (p.key === hoverPin || p.threadId === openThread));

  // Opening a thread brings its element into view on a tall still: once per opening, not again with every op that
  // arrives while it is open, so scrolling away while an agent works stays where it was put.
  const threadKey = selection?.kind === 'thread' ? selection.key ?? selection.beside ?? '' : '';
  const broughtIntoView = useRef('');
  useEffect(() => {
    if (!openThread) { broughtIntoView.current = ''; return; }
    const opening = `${openThread}|${threadKey}`;
    if (broughtIntoView.current === opening) return;
    const mine = latest.current.pins.filter((p) => p.threadId === openThread);
    const pin = mine.find((p) => p.key === threadKey || placedKeyOf(p.key) === threadKey) ?? mine[0];
    const pk = pin && placedKeyOf(pin.key);
    const placed = pk ? byKey.get(pk) : undefined;
    const t = placed ? tallFor(placed) : null;
    if (!pin || !placed || !t || pin.x > placed.x + placed.width + 1) return;
    const r = pin.box
      ? { x: pin.box.x - placed.x, y: pin.box.y - placed.y, width: pin.box.width, height: pin.box.height }
      : { x: pin.x - placed.x, y: pin.y - placed.y, width: 1, height: 24 };
    const s = scrolls.current.get(placed.key) ?? 0;
    const web = state.threads[openThread]?.anchor.web;
    const to = web ? clampScroll(t, web.scroll.y) : scrollToShow(t, r, s);
    broughtIntoView.current = opening;
    if (Math.abs(to - s) > 0.5) easeScroll(placed.key, to);
  }, [openThread, threadKey, byKey, easeScroll]);

  // Strokes on frames that are on the page, and strokes in this view's empty space. Outlines follow the zoom band,
  // so a stroke keeps one weight on the page.
  const inkPaths = useMemo(() => {
    const widthWorld = (s: PlacedStroke) => s.stroke.width / k;
    const cache = new Map<string, string>();
    return strokes
      .filter((s) => !s.key.includes('@') || visibleKeys.has(s.key.slice(s.key.indexOf('@') + 1)))
      .map((s) => {
        const id = s.stroke.id;
        let d = cache.get(id);
        if (d === undefined) {
          d = polygonPath(strokeOutline(s.stroke.points as InkPoint[], widthWorld(s)));
          cache.set(id, d);
        }
        const placedKey = placedKeyOf(s.key);
        const placed = placedKey ? byKey.get(placedKey) : undefined;
        const box = placed && tallFor(placed) ? strokeBox([s.stroke]) : null;
        return { key: s.key, id, d, color: s.stroke.color, dx: s.dx, dy: s.dy, placed, box };
      });
  }, [strokes, visibleKeys, k, byKey]);

  return (
    <div
      className="surface"
      tabIndex={-1}
      data-lens={layout.lens ? (layout.stacks ? 'stacks' : 'open') : undefined}
      ref={root}
      data-tool={tool === 'select' ? undefined : tool}
      data-dropping={dropping || undefined}
      onDragOver={(e) => {
        if (![...e.dataTransfer.items].some((i) => i.kind === 'file')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(e) => {
        setDropping(false);
        const files = [...e.dataTransfer.files].filter(isPicture);
        if (!files.length) return;
        e.preventDefault();
        const box = root.current!.getBoundingClientRect();
        latest.current.onDropFiles(files, toWorld(controller.viewport, { x: e.clientX - box.left, y: e.clientY - box.top }));
      }}
    >
      <div className="dots" ref={dotsRef} aria-hidden="true" />
      <div className="layer" ref={framesLayer}>
        {layout.sections?.map((section) => {
          // Where its first row of groups starts, whatever the layout (the grid leaves a band above it, the full-page strip none).
          const inside = layout.groups.filter((g) => g.x >= section.x && g.x <= section.x + section.width && g.y >= section.y && g.y <= section.y + section.height);
          const y0 = inside.length ? Math.min(...inside.map((g) => g.y)) : section.y + GRID.sectionHead;
          return (
          // A main flow: its groups in a dashed outline with no fill. The anchor is where its first row of groups
          // starts; the outline and the name above it are drawn from there (see `.section-box`).
          <div
            key={section.id}
            className="section-box"
            data-section={section.id}
            style={{ left: section.x, top: y0, '--fg': `${GRID.frameGap}px`, '--sw': section.width, '--sh': section.y + section.height - y0 } as CSSProperties}
          >
            <div className="section-frame" />
            <div className="section-label">{section.title}</div>
          </div>
          );
        })}
        {layout.groups.map((group) => {
          if (!shownGroups.has(group.id) || group.width * k < 44 || headroom < CHROME_HEIGHT.none) return null;
          const first = layout.frames.find((p) => p.groupId === group.id);
          // A web page's group: beside its name, a play button to open the page live (and its example picker).
          const webRow = first?.frame.web && props.web ? webRows.find((r) => r.cells.some((p) => p.groupId === group.id)) : undefined;
          const webLive = !!webRow && webRow.cells.some((p) => liveWebKeys.includes(p.key));
          const family = webRow && first ? props.web!.examples.find(([, screens]) => screens.some((s) => s.id === first.frame.subject.screenId)) : undefined;
          return (
            <div
              key={group.id}
              className="group"
              data-group={group.id}
              data-live={webLive || undefined}
              data-web={(first?.frame.web && props.web) || undefined}
              data-detail={detailFor((first?.width ?? 0) * k, headroom)}
              style={{ left: group.x, top: group.y, '--w': group.width, '--gw': group.width, '--gh': group.height, '--fg': `${GRID.frameGap}px` } as CSSProperties}
            >
              {!(first?.frame.web && props.web) && <div className="group-box" aria-hidden="true" />}
              <div className="group-title">
                <span className="group-pill">{group.title}</span>
                {stackOfGroup.has(group.id) && <StackCount words={stackOfGroup.get(group.id)!.words} open={props.stackOpen?.get(stackOfGroup.get(group.id)!.key) ?? 0} />}
                {props.who && <RowFaces faces={rowFaces(stackOfGroup.has(group.id) ? stackOfGroup.get(group.id)!.frames.map((f) => props.who!(f)) : layout.frames.filter((p) => p.groupId === group.id).map((p) => lines.get(p.key)?.who))} />}
                {first && props.foldNotes?.get(first.frame.subject.screenId) && <span className="group-fold">{props.foldNotes.get(first.frame.subject.screenId)}</span>}
                {webRow && k >= 0.35 && (
                  <>
                    {!webLive && (
                      <button type="button" className="group-play" aria-label={`Open ${group.title} live`} title="Open live" onPointerDown={(e) => e.stopPropagation()} onClick={() => openRowLive(webRow)}>
                        <PlayIcon />
                        <span>Live</span>
                      </button>
                    )}
                    {family && family[1].length > 1 && (
                      <select className="group-example" aria-label={`${family[0]} example`} value={first!.frame.subject.screenId} onPointerDown={(e) => e.stopPropagation()} onChange={(e) => props.web!.chooseExample(family[0], e.target.value)}>
                        {family[1].map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.title}
                          </option>
                        ))}
                      </select>
                    )}
                    <span className="group-slot" data-group-slot={group.id} />
                  </>
                )}
              </div>
            </div>
          );
        })}
        {layout.connectors.map((c) => (
          <div key={c.key} className="connector" data-detail={detailFor(c.width * k * 2, headroom)} style={{ left: c.x, top: c.y, '--w': c.width } as CSSProperties}>
            <span className="connector-line" />
            {(c.tap || c.type) && c.width * k >= 56 && (
              <span className="connector-label">
                {c.tap && (
                  <span className="connector-tap">
                    {/* An identifier may break after each dot, so it fits the gap between two steps. */}
                    {c.tap.split('.').map((part, i, all) => (
                      <span key={i}>
                        {part}
                        {i < all.length - 1 && (
                          <>
                            .<wbr />
                          </>
                        )}
                      </span>
                    ))}
                  </span>
                )}
                {c.type && <span className="connector-type">“{c.type}”</span>}
              </span>
            )}
          </div>
        ))}
        {layout.missing.map((m) => (
          <div key={m.key} className="missing" style={{ left: m.x, top: m.y, width: m.width, height: m.height, '--w': m.width } as CSSProperties}>
            {m.width * k >= 60 && (
              <div className="missing-text">
                <span>{m.title}</span>
                {m.state && <span className="missing-state">{m.state}</span>}
                <span className="missing-note">Not reached</span>
              </div>
            )}
          </div>
        ))}
        {props.web && webRows.map((row) => {
          const live = row.cells.find((p) => liveWebKeys.includes(p.key));
          if (!live && !row.cells.some((p) => visibleKeys.has(p.key))) return null;
          const vp = live ? live.frame.viewport ?? live.frame.web!.viewport : undefined;
          const rect = vp ? { x: row.x, y: row.y, width: vp.width, height: vp.height } : { x: row.x, y: row.y, width: row.width, height: row.height };
          if (frameDetail(rect.width * k, k) === 'none') return null;
          return (
            <WebRowHead key={row.key} rect={rect} live={!!live} />
          );
        })}
        {[...visible, ...liveWebKeys.filter(key => !visibleKeys.has(key)).flatMap(key => { const p = byKey.get(key); return p ? [p] : []; })].map((stale) => {
          // Culling may lag a new layout by one render: draw the frame where the new layout puts it, or not at all.
          const placed = byKey.get(stale.key);
          if (!placed) return null;
          if (placed.frame.web && props.web) {
            // While one viewport of the row is live, the others are put away.
            const rk = rowKeyOf.get(placed.key);
            const row = rk ? rowByKey.get(rk) : undefined;
            if (row && row.cells.some((p) => p.key !== placed.key && liveWebKeys.includes(p.key)) && !liveWebKeys.includes(placed.key)) return null;
          }
          if (placed.frame.web && props.web) return <WebFrame at={(() => { const row = rowByKey.get(rowKeyOf.get(placed.key) ?? ''); return row ? { x: row.x, y: row.y } : undefined; })()} label controller={controller} key={placed.key} placed={placed} reference={state.frames[state.threads[openThread ?? '']?.anchor.web?.referenceFrameId ?? '']} controls={props.web} zoom={k} imageBase={imageBase} devicePixels={pictureWidths.get(placed.key) ?? placed.width * sizeK * dpr} active={!props.web.savedOnly && liveWebKeys.includes(placed.key)} activate={() => { props.web?.enableLive?.(); setLiveWebKeys(keys => activateWebFrame(keys, placed.key)); }} pause={() => setLiveWebKeys(keys => keys.filter(key => key !== placed.key))} open={openThread} onThread={threadId => props.onSelect({ kind: 'thread', threadId, beside: placed.key })} pins={pins.filter(p => { const a = state.threads[p.threadId]?.anchor; return a?.web && a.screenId === placed.frame.subject.screenId && a.stateId === placed.frame.subject.stateId && (a.appearance ?? 'light') === (placed.frame.subject.appearance ?? 'light'); }).map(p => { const a = state.threads[p.threadId]!.anchor; return { ...a.web!, id: p.threadId, ...(a.element ? { selector: a.element } : {}), ...(a.web!.label ? { label: a.web!.label } : {}) }; })} />;
          const copy = placed.frame.id.split('~')[1];
          const comparing = compares.get(placed.frame.id);
          return (
            <FrameView
              tileController={props.localImages ? controller : undefined}
              key={placed.key}
              placed={placed}
              lines={lines.get(placed.key)!}
              // The overview shows the still itself, its name above it and its stack behind it, and nothing else.
              detail={stacks.size ? 'none' : frameDetail(placed.width * k, k)}
              stack={stacks.get(placed.key) ? { depth: stacks.get(placed.key)!.depth, focus: props.stackFocus === placed.key } : undefined}
              devicePixels={pictureWidths.get(placed.key) ?? placed.width * sizeK * dpr}
              imageBase={imageBase}
              rounded={platform === 'ios' && placed.frame.source !== 'web'}
              selected={selectedPlaced?.key === placed.key}
              compareWith={comparing ? { frame: comparing.before, label: comparing.label, after: comparing.after, marks: comparing.marks, note: comparing.note } : undefined}
              scroll={tallFor(placed) ? scrolls.current.get(placed.key) ?? 0 : 0}
              bust={copy}
              behind={props.behind?.has(placed.frame.id)}
            />
          );
        })}
        {/* The overview's stacks as things the keyboard and a screen reader can be on: each one's name, what it holds and
            its open threads. The ring is drawn on the still itself (see `.frame[data-focus]`); these take no pointer. */}
        {layout.stacks?.map((stack) => {
          const placed = byKey.get(stack.key);
          if (!placed) return null;
          const open = props.stackOpen?.get(stack.key) ?? 0;
          const label = [stack.title, stack.words, open ? `${open} open ${open === 1 ? 'thread' : 'threads'}` : ''].filter(Boolean).join(', ');
          return (
            <button
              key={`focus:${stack.key}`}
              type="button"
              className="ov-focus"
              data-ov-key={stack.key}
              aria-label={label}
              aria-expanded={false}
              tabIndex={(props.stackFocus ?? layout.stacks![0]!.key) === stack.key ? 0 : -1}
              style={{ left: placed.x, top: placed.y, width: placed.width, height: placed.height }}
              onFocus={() => props.stackFocus !== stack.key && props.onStackFocus?.(stack.key)}
              onClick={() => props.onStackOpen?.(stack.key)}
            />
          );
        })}
        {media.map((m) => {
          const height = (m.place.width * m.image.height) / m.image.width;
          const width = pickWidth(m.place.width * sizeK * dpr, m.image);
          return (
            <div
              key={m.id}
              className="media"
              data-selected={(selection?.kind === 'media' && selection.mediaId === m.id) || undefined}
              style={{ left: m.place.x, top: m.place.y, width: m.place.width, height }}
            >
              <img src={imageUrl(imageBase, m.image.hash, width)} alt="" draggable={false} decoding="async" />
            </div>
          );
        })}
      </div>
      <div className="layer" ref={overlayLayer}>
        {props.peerMarks?.map((m) => {
          const style = (r: { x: number; y: number; width: number; height: number }) => ({ left: r.x, top: r.y, width: r.width, height: r.height, '--c': m.colour }) as CSSProperties;
          if (m.selected.kind === 'frame') {
            return layout.frames
              .filter((p) => p.frame.id === m.selected.id)
              .map((p) => <div key={`${m.conn}-${p.key}`} className="peer-outline" style={style(p)} title={m.name} />);
          }
          if (m.selected.kind === 'media') {
            const media = props.media.find((x) => x.id === m.selected.id);
            if (!media) return null;
            return <div key={m.conn} className="peer-outline" style={style({ x: media.place.x, y: media.place.y, width: media.place.width, height: (media.place.width * media.image.height) / media.image.width })} />;
          }
          return shownPins
            .filter((p) => p.threadId === m.selected.id)
            .map((p) => <div key={`${m.conn}-${p.key}`} className="peer-pin-ring" style={{ left: p.x, top: p.y, '--stack': p.stack, '--c': m.colour } as CSSProperties} />);
        })}
        <svg className="ink" width="1" height="1" aria-hidden="true">
          <defs>
            {clips.map(({ id, placed, t }) => (
              <clipPath key={id} id={id} clipPathUnits="userSpaceOnUse">
                <rect x={placed.x - placed.width} y={placed.y + t.top} width={placed.width * 3} height={t.window} />
              </clipPath>
            ))}
          </defs>
          {inkPaths.map((p) => {
            // On a tall still a stroke moves with its band; one in the content is clipped under the bands.
            const t = p.placed && p.box ? tallFor(p.placed) : null;
            const band = t && p.box ? bandOfRect(t, p.box) : null;
            const shift = t && band && p.placed ? shiftOf(t, band, scrollFor(p.placed, k)) : 0;
            const dy = p.dy - shift;
            const path = (
              <path
                key={p.key}
                d={p.d}
                fill={p.color}
                data-selected={props.selectedStrokes.has(p.id) || undefined}
                data-draft={props.draftStrokes.has(p.id) || undefined}
                transform={p.dx || dy ? `translate(${p.dx} ${dy})` : undefined}
              />
            );
            const clip = band === 'content' && p.placed ? clipIds.get(p.placed.key) : undefined;
            return clip ? (
              <g key={p.key} clipPath={`url(#${clip})`}>
                {path}
              </g>
            ) : (
              path
            );
          })}
          <path ref={livePath} className="ink-live" />
        </svg>
        <div className="region" data-kind="hover" ref={hoverBox} hidden />
        {selectedPlaced && selectedBox && (
          <div
            className="region"
            data-kind="selected"
            style={{
              left: selectedPlaced.x + selectedBox.x,
              top: selectedPlaced.y + selectedBox.y,
              width: selectedBox.width,
              height: selectedBox.height,
            }}
          />
        )}
        {outlined.map((p) => (
          <div key={`box-${p.key}`} className="region" data-kind="pinned" style={{ left: p.box!.x, top: p.box!.y, width: p.box!.width, height: p.box!.height }} />
        ))}
        {shownPins.map((pin) => (
          <div
            key={pin.key}
            className="pin"
            data-offscreen={pin.offscreen}
            data-look={pin.look}
            data-resolved={pin.resolved || undefined}
            data-detached={pin.detached || undefined}
            data-active={pin.threadId === openThread || pin.key === hoverPin || undefined}
            data-open={pin.threadId === openThread || undefined}
            style={{ left: pin.x, top: pin.y, '--stack': pin.stack } as CSSProperties}
          />
        ))}
        {selection?.kind === 'place' && <div className="pin" data-look="draft" style={{ left: selection.x, top: selection.y, '--stack': 0 } as CSSProperties} />}
        <AgentCursors state={state} laneId={lane?.id} layout={layout} pins={pins} />
        {/* Inside an open stack nobody's place is said (see presenceView): no cursors there. */}
        {props.presence && !(layout.lens && !layout.stacks) && <SpeakingCursors hub={props.presence} view={layout.lens ? 'map' : layout.view} speaking={props.speaking} faces={props.cursorFaces} />}
      </div>
    </div>
  );
}

/** The cursors, redrawn when who is speaking changes, without the canvas around them. */
function SpeakingCursors({ speaking, ...props }: Omit<ComponentProps<typeof Cursors>, 'speaking'> & { speaking: SurfaceProps['speaking'] }) {
  const now = useSyncExternalStore(speaking?.subscribe ?? noSubscribe, speaking?.get ?? noSpeaking);
  return <Cursors {...props} speaking={now} />;
}
const noSubscribe = () => () => {};
const noSpeaking = () => undefined;

/** Who has a variant on a row: their faces in one strip beside its name, so a glance says who is on that screen. */
/** A collapsed stack's quiet count beside its name, and the open threads inside it. */
function StackCount({ words, open }: { words: string; open: number }) {
  if (!words && !open) return null;
  return (
    <span className="ov-meta">
      {words && <span className="ov-count">{words}</span>}
      {open > 0 && (
        <span className="ov-open" title={`${open} open ${open === 1 ? 'thread' : 'threads'} inside`}>
          <span className="ov-glyph" aria-hidden="true"><CommentsIcon /></span>
          {open}
          <span className="ov-hidden"> open {open === 1 ? 'thread' : 'threads'} inside</span>
        </span>
      )}
    </span>
  );
}

function RowFaces({ faces }: { faces: Who[] }) {
  if (!faces.length) return null;
  const names = faces.map((f) => f.name).join(', ');
  return (
    <span className="group-faces" title={names} aria-label={`Variants by ${names}`}>
      {faces.slice(0, 5).map((f) => <Avatar key={f.id} id={f.id} name={f.name} size={18} />)}
      {faces.length > 5 && <span className="group-faces-more">+{faces.length - 5}</span>}
    </span>
  );
}
