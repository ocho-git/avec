// A variant against its row's base, large and over the canvas (docs/PLAN.md "Two people, one project", slice 5):
// side by side, or one wiped over the other. The same stills, labels and boxes as the wipe on the canvas.
import { useRef } from 'react';
import type { Frame, Rect } from '@avec/protocol';
import { imageUrl, pickDensity, pickWidth } from '../images.ts';
import { frameSize } from '../layout/types.ts';
import type { BaseCompare } from '../model/together.ts';
import { Avatar } from './People.tsx';
import { CloseIcon } from './icons.tsx';
import { WipeLayers } from './Wipe.tsx';

export type CompareMode = 'side' | 'wipe';

interface CompareSheetProps {
  frame: Frame;
  compare: BaseCompare;
  /** The screen and state, as the canvas names them. */
  title: string;
  /** Whose each side is, for their faces. */
  people: { base: { id: string; name: string }; variant: { id: string; name: string } };
  /** The variant's branch and how far it is from the base. */
  distance: string;
  imageBase: string;
  mode: CompareMode;
  onMode(mode: CompareMode): void;
  onClose(): void;
}

export function CompareSheet({ frame, compare, title, people, distance, imageBase, mode, onMode, onClose }: CompareSheetProps) {
  const box = useRef<HTMLDivElement>(null);
  const size = frameSize(frame);
  const url = (f: Frame) => imageUrl(imageBase, f.image.hash, pickWidth(900 * pickDensity(window.devicePixelRatio), f.image));
  const note = compare.unknown ? 'Not compared yet' : compare.marks.most ? 'Most of the screen moved' : undefined;
  const move = (e: React.PointerEvent) => {
    const el = box.current;
    if (!el || (e.pointerType !== 'mouse' && e.buttons === 0)) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--wipe', String(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))));
  };
  return (
    <div className="takes compare-sheet" role="dialog" aria-label={`${title} against the base`}>
      <header className="takes-head">
        <div className="takes-title">
          <h2>{title}</h2>
          <p className="takes-prompt">{distance}</p>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Compare">
          <button type="button" role="radio" aria-checked={mode === 'side'} onClick={() => onMode('side')}>
            Side by side
          </button>
          <button type="button" role="radio" aria-checked={mode === 'wipe'} onClick={() => onMode('wipe')}>
            Wipe
          </button>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <CloseIcon />
        </button>
      </header>
      {mode === 'side' ? (
        <div className="compare-sides">
          <Side who={people.base} label={compare.label} size={frameSize(compare.before)} still={<Picture src={url(compare.before)} size={frameSize(compare.before)} />} />
          <Side who={people.variant} label={compare.after} note={note} size={size} still={<Picture src={url(frame)} size={size} boxes={compare.marks.boxes} />} />
        </div>
      ) : (
        <div className="takes-one-still compare-wipe">
          <div ref={box} className="wipe takes-wipe" style={{ aspectRatio: `${size.width} / ${size.height}` }} onPointerMove={move} onPointerDown={move}>
            <WipeLayers before={url(compare.before)} after={url(frame)} boxes={compare.marks.boxes} size={size} labels={{ before: compare.label, after: compare.after }} note={note} />
          </div>
        </div>
      )}
    </div>
  );
}

function Side({ who, label, note, size, still }: { who: { id: string; name: string }; label: string; note?: string | undefined; size: { width: number; height: number }; still: React.ReactNode }) {
  return (
    <figure className="compare-side" style={{ '--ratio': size.width / size.height } as React.CSSProperties}>
      <figcaption>
        <Avatar id={who.id} name={who.name} size={16} />
        <span>{label}</span>
        {note && <span className="faint">{note}</span>}
      </figcaption>
      <div className="compare-still">{still}</div>
    </figure>
  );
}

/** A still fitted to its column, with where it differs drawn over it in points of the still. */
function Picture({ src, size, boxes = [] }: { src: string; size: { width: number; height: number }; boxes?: readonly Rect[] }) {
  return (
    <span className="takes-still" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
      <img src={src} alt="" draggable={false} decoding="async" />
      {boxes.length > 0 && (
        <svg className="compare-boxes" viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" aria-hidden="true">
          {boxes.map((b, i) => (
            <rect key={i} x={b.x} y={b.y} width={b.width} height={b.height} rx={Math.min(8, b.width / 4, b.height / 4)} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
      )}
    </span>
  );
}
