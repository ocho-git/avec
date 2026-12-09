import { FullPagePicture } from './FullPagePicture.tsx';
import type { ViewportController } from '../viewport/controller.ts';
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { subjectKey, type Frame } from '@avec/protocol';
import type { Detail, FrameLines } from '../chrome.ts';
import { Avatar } from './People.tsx';
import { imageUrl, pickWidth } from '../images.ts';
import type { PlacedFrame } from '../layout/index.ts';
import { frameSize } from '../layout/types.ts';
import { cornerRadius } from '../model/corner.ts';
import { tallOf, type Tall } from '../model/tall.ts';
import { changeMarks, type ChangeMarks } from '../model/versions.ts';
import { WipeLayers } from './Wipe.tsx';

interface FrameViewProps {
  tileController?: ViewportController;
  placed: PlacedFrame;
  lines: FrameLines;
  detail: Detail;
  /** How wide the still is drawn, in device pixels, once zooming has settled. */
  devicePixels: number;
  imageBase: string;
  rounded: boolean;
  selected: boolean;
  /**
   * Shown as a wipe against this frame: the same subject in the version before, or the row's base still. A compare
   * against the base brings its own labels and boxes (the still's own `change` is against its version before).
   */
  compareWith?: { frame: Frame; label: string; after?: string | undefined; marks?: ChangeMarks | undefined; note?: string | undefined } | undefined;
  /** How far a tall still's content is scrolled, in points. */
  scroll?: number;
  /** Makes each copy its own download, so the speed check does not share one decoded image. */
  bust?: string | undefined;
  /** A picture of an older version, shown dimmed until this version's is drawn. */
  behind?: boolean;
  /** The overview: one or two sheets behind the still for the screen's other stills, and the keyboard's ring. */
  stack?: { depth: 0 | 1 | 2; focus: boolean } | undefined;
}

function srcFor(frame: Frame, base: string, devicePixels: number, bust?: string): string {
  const width = pickWidth(devicePixels, frame.image);
  let src = imageUrl(base, frame.image.hash, width);
  if (bust) src += `${width === undefined ? '?' : '&'}n=${bust}`;
  return src;
}

/**
 * An image's address is taken away when it leaves the page, so the browser can let its decoded pixels go at once
 * instead of whenever it gets round to it (Safari, above all, holds on).
 */
const release = (el: HTMLImageElement | null) => () => {
  // Strict Mode and hot reload can detach and reattach refs without removing the
  // element. Release only genuinely unmounted images, after that cycle settles.
  queueMicrotask(() => { if (el && !el.isConnected) el.removeAttribute('src'); });
};

/** One still on the surface, with its lines above it. Positions are in world units; the layer does the zoom. */
export const FrameView = memo(function FrameView({ tileController, placed, lines, detail, devicePixels, imageBase, rounded, selected, compareWith, scroll = 0, bust, behind, stack }: FrameViewProps) {
  const frame = useSettled(placed.frame, srcFor(placed.frame, imageBase, devicePixels, bust));
  const host = useRef<HTMLDivElement>(null);
  const src = srcFor(frame, imageBase, devicePixels, bust);
  const ownMarks = useMemo(() => changeMarks(frame), [frame]);
  const marks = compareWith?.marks ?? ownMarks;
  const comparing = compareWith !== undefined;
  // The screen's own corners: the device's radius, in points, so they scale with the still.
  const corner = useMemo(() => {
    const { width, height } = frameSize(frame);
    return cornerRadius(width, height);
  }, [frame]);
  const tall = useMemo(() => placed.fullPage ? null : tallOf(frame), [frame, placed.fullPage]);
  const beforeTall = useMemo(() => (compareWith && !placed.fullPage ? tallOf(compareWith.frame) : null), [compareWith, placed.fullPage]);
  // An older still of one screen, against a tall one: laid out with the tall one's bands, so it scrolls along, and
  // below its end there is nothing to compare.
  const beforeAs = useMemo((): Tall | null => {
    if (beforeTall || !tall || !compareWith) return beforeTall;
    const img = compareWith.frame.image;
    const imageHeight = (img.height / (img.scale > 0 ? img.scale : 1)) * (tall.width / (img.width / (img.scale > 0 ? img.scale : 1)));
    return { ...tall, imageHeight, content: Math.max(0, imageHeight - tall.top - tall.bottom), max: Math.max(0, imageHeight - tall.height) };
  }, [beforeTall, tall, compareWith]);

  return (
    <div
      ref={host}
      className="frame"
      data-frame-id={frame.id}
      data-key={placed.key}
      data-subject={subjectKey(frame.subject)}
      data-detail={detail}
      data-selected={selected || undefined}
      data-behind={behind || undefined}
      data-card={detail !== 'none' || undefined}
      // A web state's card is wide (its viewports sit side by side): the rings hug the page inside it instead.
      data-ring={frame.web ? 'still' : undefined}
      data-rounded={rounded || undefined}
      data-comparing={comparing || undefined}
      data-tall={tall ? true : undefined}
      data-stack={stack?.depth}
      data-focus={stack?.focus || undefined}
      style={{ left: placed.x, top: placed.y, width: placed.width, height: placed.height, '--w': placed.width, '--corner': `${corner}px`, '--cr': placed.width > 0 ? corner / placed.width : 0, ...(tall ? { '--scroll': scroll, '--max': tall.max || 1, '--h': placed.height, '--th': Math.max(24, (placed.height * tall.window) / tall.content) } : {}) } as CSSProperties}
    >
      {/* The card the screen sits in: the panel's colour behind its lines and itself (see `.frame-card`). */}
      {detail !== 'none' && <div className="frame-card" aria-hidden="true" />}
      {stack && stack.depth > 1 && <span className="ov-sheet" data-n="2" aria-hidden="true" />}
      {stack && stack.depth > 0 && <span className="ov-sheet" data-n="1" aria-hidden="true" />}
      {compareWith ? (
        <div className="frame-still wipe" data-ready>
          <WipeLayers
            before={beforeAs ? <TallLayers src={srcFor(compareWith.frame, imageBase, devicePixels, bust)} tall={beforeAs} short={!beforeTall} /> : srcFor(compareWith.frame, imageBase, devicePixels, bust)}
            after={tall ? <TallLayers src={src} tall={tall} boxes={marks.boxes} /> : src}
            boxes={tall ? [] : marks.boxes}
            size={placed}
            labels={{ before: compareWith.label, after: compareWith.after ?? (lines.version || 'Now') }}
            note={tall && !beforeTall ? `${compareWith.label} was one screen` : marks.most ? 'Most of the screen moved' : compareWith.note}
          />
        </div>
      ) : placed.fullPage && tileController ? (
        <div className="frame-still" data-loaded><FullPagePicture frame={frame} host={host} controller={tileController} imageBase={imageBase} devicePixels={devicePixels} detail={devicePixels >= placed.width * 0.7} /></div>
      ) : tall ? (
        <div className="frame-still" data-loaded>
          <TallLayers src={src} tall={tall} />
        </div>
      ) : (
        <Still src={src} alt={`${lines.title}${lines.state ? `, ${lines.state}` : ''}`} />
      )}
      {tall && detail !== 'none' && <ScrollBar tall={tall} boxes={marks.most ? [] : marks.boxes} />}
      {detail !== 'none' && (
        <div className="frame-chrome">
          <div className="frame-line">
            {/* A variant in a repository's rows: whose it is, then its branch and how far it is from the base. */}
            {lines.who && <span className="frame-who" role="img" aria-label={lines.who.name} title={lines.who.name}><Avatar id={lines.who.id} name={lines.who.name} size={14} /></span>}
            <span className="frame-title">{lines.title}</span>
            {detail === 'full' && lines.state && <span className="frame-state">{lines.state}</span>}
            {detail === 'full' && lines.who && <span className="frame-distance" title={lines.who.line}>{lines.who.line}</span>}
            {detail === 'full' && lines.source && (
              <span className="frame-source" title={lines.sourcePath || undefined}>
                {lines.source}
              </span>
            )}
            {/* Drawn off screen: it says so until the exact still of the same screen replaces it. */}
            {frame.sizePreview && <span className="frame-mark">Preview</span>}
            {detail === 'full' && lines.version && <span className="frame-version">{lines.version}</span>}
          </div>

        </div>
      )}
    </div>
  );
});

/**
 * The still to draw: a newer picture of the same place (an exact still after its preview, the next version) takes over
 * only once it is decoded, so the place never blanks, and a one-screen picture turning into a tall one does not blink.
 */
function useSettled(frame: Frame, src: string): Frame {
  const [settled, setSettled] = useState(frame);
  useEffect(() => {
    if (settled.id === frame.id) {
      if (settled !== frame) setSettled(frame);
      return;
    }
    let live = true;
    const next = new Image();
    next.decoding = 'async';
    next.src = src;
    const swap = () => { if (live) setSettled(frame); };
    next.decode().then(swap, swap);
    return () => {
      live = false;
      next.removeAttribute('src');
    };
  }, [frame, src, settled]);
  return settled.id === frame.id ? frame : settled;
}

/**
 * The image itself. An image is loaded and decoded off to the side first and only then put in the
 * page, so panning never waits for a decode. When a different size is wanted, the new one is laid
 * over the old, which stays a moment longer, so a still never blanks.
 */
function Still({ src, alt }: { src: string; alt: string }) {
  const [shown, setShown] = useState<string | null>(null);
  const [under, setUnder] = useState<string | null>(null);
  const first = useRef<string | null>(null);

  useEffect(() => {
    if (src === shown) return;
    let live = true;
    const next = new Image();
    next.decoding = 'async';
    next.src = src;
    const swap = () => {
      if (!live) return;
      first.current ??= src;
      setUnder(shown);
      setShown(src);
    };
    // Show it even if decoding fails; the <img> will then report the error itself.
    next.decode().then(swap, swap);
    return () => {
      live = false;
      // A size that was never shown (zoom moved on): stop it and let its pixels go.
      next.removeAttribute('src');
    };
  }, [src, shown]);

  useEffect(() => {
    if (under === null) return;
    // A larger picture replacing a smaller one: the small one stays under it a moment, so nothing blinks. A smaller
    // one replacing a larger (zooming out): the large one goes at once, since that is when memory runs short.
    const width = (u: string | null) => Number(/[?&]w=(\d+)/.exec(u ?? '')?.[1] ?? Infinity);
    const timer = setTimeout(() => setUnder(null), width(shown) < width(under) ? 0 : 240);
    return () => clearTimeout(timer);
  }, [under, shown]);

  return (
    <div className="frame-still" data-loaded={shown !== null || undefined}>
      {under !== null && under !== shown && <img key={under} ref={release} src={under} alt="" decoding="async" draggable={false} />}
      {shown !== null && <img key={shown} ref={release} src={shown} alt={alt} decoding="async" draggable={false} data-first={first.current === shown || undefined} />}
    </div>
  );
}

/**
 * A tall still in its frame: the top band and the bottom band where the screen has them, and the content between,
 * moved up by `--scroll` (points), which the surface sets. Boxes around changes scroll with the content.
 */
function TallLayers({ src, tall, boxes = [], short }: { src: string; tall: Tall; boxes?: readonly { x: number; y: number; width: number; height: number }[]; short?: boolean }) {
  const img = (offset: number) => (
    <img ref={release} src={src} alt="" draggable={false} decoding="async" style={{ top: -offset, height: tall.imageHeight }} />
  );
  return (
    <>
      {tall.window > 0 && (
        <div className="tall-window" data-short={short || undefined} style={{ top: tall.top, height: tall.window }}>
          <div className="tall-scroll">
            {img(tall.top)}
            {boxes.length > 0 && (
              <svg className="wipe-boxes" style={{ top: -tall.top, height: tall.imageHeight }} viewBox={`0 0 ${tall.width} ${tall.imageHeight}`} preserveAspectRatio="none" aria-hidden="true">
                {boxes.map((b, i) => (
                  <rect key={i} x={b.x} y={b.y} width={b.width} height={b.height} rx={Math.min(8, b.width / 4, b.height / 4)} vectorEffect="non-scaling-stroke" />
                ))}
              </svg>
            )}
          </div>
        </div>
      )}
      {tall.top > 0 && <div className="tall-band" style={{ top: 0, height: tall.top }}>{img(0)}</div>}
      {tall.bottom > 0 && <div className="tall-band" style={{ top: tall.height - tall.bottom, height: tall.bottom }}>{img(tall.imageHeight - tall.bottom)}</div>}
    </>
  );
}

/**
 * Beside a tall still, outside it so it is not taken for part of the app: how much more there is and how far
 * along, with a tick wherever something changed.
 */
function ScrollBar({ tall, boxes }: { tall: Tall; boxes: readonly { y: number; height: number }[] }) {
  return (
    <div className="tall-bar" aria-hidden="true">
      <span className="tall-thumb" />
      {boxes.map((b, i) => (
        <span key={i} className="tall-tick" style={{ top: `${(b.y / tall.imageHeight) * 100}%`, height: `${Math.max(0.5, (b.height / tall.imageHeight) * 100)}%` }} />
      ))}
    </div>
  );
}
