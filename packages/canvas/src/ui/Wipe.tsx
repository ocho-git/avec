import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { Rect } from '@avec/protocol';

/**
 * Before over after, split by a line the person moves. The split is a CSS variable, `--wipe` (0 to 1),
 * so moving it never re-renders. On the canvas the surface moves it; in a panel it moves itself.
 * Boxes are in points of the still, drawn on both halves.
 */
export function WipeLayers({ before, after, boxes, size, labels }: {
  before: string;
  after: string;
  boxes: readonly Rect[];
  /** The still's size in points. */
  size: { width: number; height: number };
  labels?: { before: string; after: string };
}) {
  return (
    <>
      <img className="wipe-after" src={after} alt="" draggable={false} decoding="async" />
      <div className="wipe-before">
        <img src={before} alt="" draggable={false} decoding="async" />
      </div>
      <svg className="wipe-boxes" viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" aria-hidden="true">
        {boxes.map((b, i) => (
          <rect key={i} x={b.x} y={b.y} width={b.width} height={b.height} rx={Math.min(6, b.width / 4, b.height / 4)} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <div className="wipe-line" aria-hidden="true">
        <span className="wipe-handle" />
      </div>
      {labels && (
        <div className="wipe-labels" aria-hidden="true">
          <span>{labels.before}</span>
          <span>{labels.after}</span>
        </div>
      )}
    </>
  );
}

/** A small compare that moves itself: follows the pointer on hover, and follows a drag (finger or pen). */
export function Wipe({ before, after, boxes, size, labels, onOpen }: {
  before: string;
  after: string;
  boxes: readonly Rect[];
  size: { width: number; height: number };
  labels: { before: string; after: string };
  onOpen?: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const down = useRef<{ x: number; moved: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([before, after].map((src) => {
      const i = new Image();
      i.src = src;
      return i.decode().catch(() => undefined);
    })).then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, [before, after]);

  const set = (clientX: number) => {
    const box = el.current!.getBoundingClientRect();
    el.current!.style.setProperty('--wipe', String(Math.min(1, Math.max(0, (clientX - box.left) / box.width))));
  };

  return (
    <div
      ref={el}
      className="wipe"
      data-ready={ready || undefined}
      style={{ aspectRatio: `${size.width} / ${size.height}`, '--wipe': 0.5 } as CSSProperties}
      role="slider"
      aria-label={`${labels.before} against ${labels.after}`}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      onPointerMove={(e) => {
        if (e.pointerType === 'mouse' || down.current) set(e.clientX);
        if (down.current && Math.abs(e.clientX - down.current.x) > 4) down.current.moved = true;
      }}
      onPointerDown={(e) => {
        down.current = { x: e.clientX, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
        set(e.clientX);
      }}
      onPointerUp={() => {
        const was = down.current;
        down.current = null;
        if (was && !was.moved) onOpen?.();
      }}
      onPointerCancel={() => void (down.current = null)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        e.stopPropagation();
        const now = Number(el.current!.style.getPropertyValue('--wipe')) || 0.5;
        el.current!.style.setProperty('--wipe', String(Math.min(1, Math.max(0, now + (e.key === 'ArrowLeft' ? -0.1 : 0.1)))));
      }}
    >
      <WipeLayers before={before} after={after} boxes={boxes} size={size} labels={labels} />
    </div>
  );
}
