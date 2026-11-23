import type { ReactNode } from 'react';
import type { Rect } from '@avec/protocol';

/**
 * Before over after on the still itself, split by a line the person moves. The split is a CSS variable,
 * `--wipe` (0 to 1), set by the surface, so moving it never re-renders. Boxes are in points of the still and
 * show on the after side only, so they never sit over the picture being compared against.
 */
export function WipeLayers({ before, after, boxes, size, labels, note }: {
  /** A picture's address, or layers already laid out (a tall still's bands and window). */
  before: string | ReactNode;
  after: string | ReactNode;
  boxes: readonly Rect[];
  /** The still's size in points. */
  size: { width: number; height: number };
  labels?: { before: string; after: string };
  /** Said instead of boxes, when most of the still moved. */
  note?: string | undefined;
}) {
  return (
    <>
      {typeof after === 'string' ? <img className="wipe-after" src={after} alt="" draggable={false} decoding="async" /> : <div className="wipe-after">{after}</div>}
      <div className="wipe-before">{typeof before === 'string' ? <img src={before} alt="" draggable={false} decoding="async" /> : before}</div>
      {boxes.length > 0 && (
        <svg className="wipe-boxes" viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" aria-hidden="true">
          {boxes.map((b, i) => (
            <rect key={i} x={b.x} y={b.y} width={b.width} height={b.height} rx={Math.min(8, b.width / 4, b.height / 4)} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
      )}
      <div className="wipe-line" aria-hidden="true">
        <span className="wipe-handle" />
      </div>
      {labels && (
        <div className="wipe-labels" aria-hidden="true">
          <span>{labels.before}</span>
          <span>{labels.after}</span>
        </div>
      )}
      {note && (
        <div className="wipe-note" aria-hidden="true">
          <span>{note}</span>
        </div>
      )}
    </>
  );
}
