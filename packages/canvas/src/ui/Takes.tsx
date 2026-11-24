import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { CanvasState, Frame, Iteration, Op, ScreenMap } from '@avec/protocol';
import { imageUrl, pickDensity, pickWidth } from '../images.ts';
import { frameSize } from '../layout/types.ts';
import { isOver, iterationLine, takeRows, takeStatus, type TakeRow } from '../model/takes.ts';
import type { ProposeResult } from '../store/source.ts';
import { CloseIcon } from './icons.tsx';
import { WipeLayers } from './Wipe.tsx';

interface TakesProps {
  state: CanvasState;
  iteration: Iteration;
  map: ScreenMap | undefined;
  imageBase: string;
  propose(op: Op): Promise<ProposeResult>;
  onClose(): void;
  say(text: string, tone?: 'error'): void;
}

type Mode = 'side' | 'one';

/**
 * One screen, tried a few ways. Side by side: the lane's still as the takes started, then each take, a row per
 * screen a take changed. One at a time: one still large, cut between takes with 0 to 4, or wipe two against
 * each other. A pick brings that take's change into the lane.
 */
export function Takes({ state, iteration: it, map, imageBase, propose, onClose, say }: TakesProps) {
  // The state is changed in place as the log arrives, so this is worked out on every render (it is small).
  const rows = takeRows(state, it, map);
  const [mode, setMode] = useState<Mode>('side');
  const [row, setRow] = useState(0);
  /** 0 is the original; 1 and up are the takes. */
  const [shown, setShown] = useState(1);
  /** What the shown one is wiped against, when wiping. */
  const [against, setAgainst] = useState(0);
  const [wiping, setWiping] = useState(false);
  const columns = it.takes.length + 1;
  const current: TakeRow | undefined = rows[Math.min(row, rows.length - 1)];
  const screenTitle = map?.screens.find((s) => s.id === it.anchor.screenId)?.title ?? it.anchor.screenId;
  const open = !isOver(it);

  const show = useCallback((column: number) => {
    if (column < 0 || column >= columns) return;
    // Coming from side by side, a wipe starts against the original; after that, against the one shown before.
    if (mode === 'side') setAgainst(column === 0 ? 1 : 0);
    else if (column !== shown) setAgainst(shown);
    setShown(column);
    setMode('one');
  }, [columns, shown, mode]);

  const pick = useCallback(async (takeId: string | null) => {
    const result = await propose({ type: 'iteration.decided', iterationId: it.id, takeId });
    if (!result.ok) say(result.reason, 'error');
  }, [propose, it.id, say]);

  // The keys are this view's while it is open: nothing reaches the canvas underneath.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      e.stopPropagation();
      const digit = /^Digit([0-4])$/.exec(e.code);
      if (digit) {
        show(Number(digit[1]));
      } else if (e.code === 'ArrowRight') {
        show(mode === 'one' ? (shown + 1) % columns : 1);
      } else if (e.code === 'ArrowLeft') {
        show(mode === 'one' ? (shown - 1 + columns) % columns : 0);
      } else if (e.code === 'ArrowDown' && mode === 'one') {
        setRow((r) => Math.min(rows.length - 1, r + 1));
      } else if (e.code === 'ArrowUp' && mode === 'one') {
        setRow((r) => Math.max(0, r - 1));
      } else if (e.code === 'KeyW' && mode === 'one') {
        setWiping((w) => !w);
      } else if (e.code === 'Escape') {
        if (wiping) setWiping(false);
        else if (mode === 'one') setMode('side');
        else onClose();
      } else {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [show, mode, shown, columns, rows.length, wiping, onClose]);

  const label = (column: number) => (column === 0 ? 'Original' : it.takes[column - 1]?.letter ?? '');
  const frameAt = (r: TakeRow | undefined, column: number): Frame | undefined => (r ? (column === 0 ? r.original : r.takes[column - 1] ?? r.original) : undefined);
  const shownTake = shown > 0 ? it.takes[shown - 1] : undefined;

  return (
    <div className="takes" role="dialog" aria-label={`Takes on ${screenTitle}`}>
      <header className="takes-head">
        <div className="takes-title">
          <h2>{screenTitle}</h2>
          <p className="takes-prompt">{it.prompt}</p>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Layout">
          <button type="button" role="radio" aria-checked={mode === 'side'} onClick={() => setMode('side')}>
            Side by side
          </button>
          <button type="button" role="radio" aria-checked={mode === 'one'} onClick={() => show(shown)}>
            One at a time
          </button>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <CloseIcon />
        </button>
      </header>

      <div className="takes-status" role="status">
        <span className="dot" data-kind={it.status === 'failed' ? 'not_done' : open && it.status !== 'ready' ? 'working' : 'done'} />
        <span>{iterationLine(it)}</span>
        {it.note && it.status !== 'failed' && <span className="takes-note">{it.note}</span>}
        {open && it.status === 'ready' && it.picking === undefined && (
          <button type="button" className="text-button" onClick={() => void pick(null)}>
            None of these
          </button>
        )}
      </div>

      {mode === 'side' ? (
        <div className="takes-grid" style={{ '--columns': columns } as CSSProperties}>
          <div className="takes-col-head">
            <span className="takes-letter">Original</span>
            <span className="takes-direction">As it is in the lane</span>
          </div>
          {it.takes.map((t, i) => (
            <div key={t.id} className="takes-col-head" data-picked={it.picked === t.id || undefined}>
              <span className="takes-letter">
                {t.letter}
                {it.picked === t.id && <span className="takes-picked">Picked</span>}
              </span>
              <span className="takes-direction">{t.direction}</span>
              <span className="takes-take-status" data-status={t.status}>
                {takeStatus(t)}
              </span>
              {open && t.status === 'ready' && it.picking === undefined && (
                <button type="button" className="text-button takes-pick" data-strong onClick={() => void pick(t.id)}>
                  Pick {t.letter}
                </button>
              )}
              {it.picking === t.id && <span className="takes-take-status">Bringing it in…</span>}
              <span className="takes-key" aria-hidden="true">{i + 1}</span>
            </div>
          ))}
          {it.takes.length === 0 && (
            <div className="takes-col-head takes-planning">
              <span className="takes-direction">{iterationLine(it)}</span>
            </div>
          )}
          {rows.map((r, ri) => (
            <RowCells key={r.key} r={r} columns={columns} it={it} imageBase={imageBase} onOpen={(column) => { setRow(ri); show(column); }} />
          ))}
        </div>
      ) : current ? (
        <div className="takes-one">
          <div className="takes-one-row">
            <button type="button" className="text-button" disabled={row === 0} onClick={() => setRow((r) => Math.max(0, r - 1))} aria-label="Previous screen">
              ↑
            </button>
            <span>
              {current.title}
              <span className="faint"> · {Math.min(row, rows.length - 1) + 1} of {rows.length}</span>
            </span>
            <button type="button" className="text-button" disabled={row >= rows.length - 1} onClick={() => setRow((r) => Math.min(rows.length - 1, r + 1))} aria-label="Next screen">
              ↓
            </button>
          </div>
          <OneStill
            frame={frameAt(current, shown)}
            other={wiping ? frameAt(current, against) : undefined}
            labels={{ before: label(against), after: label(shown) }}
            imageBase={imageBase}
            building={shown > 0 && !current.takes[shown - 1] && it.takes[shown - 1]?.status !== 'ready' && it.takes[shown - 1]?.status !== 'failed'}
          />
          <div className="takes-cuts" role="radiogroup" aria-label="Show">
            {Array.from({ length: columns }, (_, column) => (
              <button key={column} type="button" role="radio" aria-checked={column === shown} onClick={() => show(column)} title={column === 0 ? 'Original (0)' : `${it.takes[column - 1]?.direction} (${column})`}>
                <span className="takes-cut-key">{column}</span>
                {label(column)}
              </button>
            ))}
            <button type="button" className="text-button" data-on={wiping || undefined} onClick={() => setWiping((w) => !w)} title={`Wipe ${label(shown)} against ${label(against)} (W)`}>
              Wipe with {label(against)}
            </button>
          </div>
          {shownTake && (
            <div className="takes-one-foot">
              <span className="takes-direction">{shownTake.direction}</span>
              <span className="takes-take-status" data-status={shownTake.status}>{takeStatus(shownTake)}</span>
              {open && shownTake.status === 'ready' && it.picking === undefined && (
                <button type="button" className="text-button" data-strong onClick={() => void pick(shownTake.id)}>
                  Pick {shownTake.letter}
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <p className="takes-empty">No stills yet.</p>
      )}
    </div>
  );
}

function RowCells({ r, columns, it, imageBase, onOpen }: { r: TakeRow; columns: number; it: Iteration; imageBase: string; onOpen(column: number): void }) {
  return (
    <>
      <div className="takes-row-title" style={{ gridColumn: `1 / span ${columns}` }}>
        {r.title}
        {!r.changed && it.takes.length > 0 && it.takes.every((t) => t.status === 'ready' || t.status === 'failed') && <span className="faint"> · the same in every take</span>}
      </div>
      {Array.from({ length: columns }, (_, column) => {
        const take = column > 0 ? it.takes[column - 1] : undefined;
        const own = column === 0 ? r.original : r.takes[column - 1];
        const frame = own ?? r.original;
        const waiting = take && !own && take.status !== 'ready' && take.status !== 'failed';
        return (
          <button key={column} type="button" className="takes-cell" onClick={() => onOpen(column)} data-same={(take && !own && !waiting) || undefined} aria-label={`${column === 0 ? 'Original' : take?.letter}: ${r.title}`}>
            {waiting ? <Placeholder frame={r.original} text={take.status === 'capturing' ? 'Taking stills…' : 'Building…'} /> : frame ? <Still frame={frame} imageBase={imageBase} width={300} /> : <Placeholder frame={undefined} text={take?.status === 'failed' ? 'No still' : '—'} />}
            {take && !own && !waiting && frame && <span className="takes-same">Same</span>}
          </button>
        );
      })}
    </>
  );
}

function Still({ frame, imageBase, width }: { frame: Frame; imageBase: string; width: number }) {
  // A tall still (a whole scrolling screen) shows its first screenful, as on the canvas.
  const size = frameSize(frame);
  const want = pickWidth(width * pickDensity(window.devicePixelRatio), frame.image);
  return (
    <span className="takes-still" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
      <img src={imageUrl(imageBase, frame.image.hash, want)} alt="" draggable={false} decoding="async" />
    </span>
  );
}

function Placeholder({ frame, text }: { frame: Frame | undefined; text: string }) {
  const size = frame ? frameSize(frame) : { width: 402, height: 874 };
  return (
    <span className="takes-still takes-placeholder" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
      <span>{text}</span>
    </span>
  );
}

/** One still, large; or two, wiped against each other by dragging across. */
function OneStill({ frame, other, labels, imageBase, building }: { frame: Frame | undefined; other: Frame | undefined; labels: { before: string; after: string }; imageBase: string; building: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  if (building || !frame) return <div className="takes-one-still"><Placeholder frame={frame} text={building ? 'Building…' : 'No still'} /></div>;
  const size = frameSize(frame);
  const url = (f: Frame) => imageUrl(imageBase, f.image.hash, pickWidth(900 * pickDensity(window.devicePixelRatio), f.image));
  const move = (e: React.PointerEvent) => {
    const el = box.current;
    if (!el || (e.pointerType !== 'mouse' && e.buttons === 0)) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--wipe', String(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))));
  };
  return (
    <div className="takes-one-still">
      {other ? (
        <div ref={box} className="wipe takes-wipe" style={{ aspectRatio: `${size.width} / ${size.height}` }} onPointerMove={move} onPointerDown={move}>
          <WipeLayers before={url(other)} after={url(frame)} boxes={[]} size={size} labels={labels} />
        </div>
      ) : (
        <span className="takes-still" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
          <img src={url(frame)} alt="" draggable={false} decoding="async" />
        </span>
      )}
    </div>
  );
}
