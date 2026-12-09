// A tooltip of our own, for the panels: a small dark label that appears a moment after the pointer rests on something
// (at once on keyboard focus), above it if there is room, else below, and never off the window. It lives on the
// page, outside the panel, so a panel's edge never cuts it off. Not for things on the canvas itself.
import { cloneElement, useCallback, useEffect, useId, useRef, useState, type FocusEvent, type PointerEvent, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const DELAY_MS = 350;
const GAP = 6;
const EDGE = 8;

type Child = ReactElement<{
  onPointerEnter?: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave?: (e: PointerEvent<HTMLElement>) => void;
  onPointerDown?: (e: PointerEvent<HTMLElement>) => void;
  onFocus?: (e: FocusEvent<HTMLElement>) => void;
  onBlur?: (e: FocusEvent<HTMLElement>) => void;
  'aria-describedby'?: string;
}>;

/** Wraps one element. `tip` is what the label says: a few words, or a short sentence. `off`: shown never, for now. */
export function Tooltip({ tip, children, wide = false, off = false }: { tip: ReactNode; children: Child; wide?: boolean; off?: boolean }) {
  const id = useId();
  const [at, setAt] = useState<{ x: number; y: number; below: boolean } | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const label = useRef<HTMLDivElement | null>(null);

  const place = useCallback(() => {
    const el = anchor.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = r.top < 48;
    setAt({ x: r.left + r.width / 2, y: below ? r.bottom + GAP : r.top - GAP, below });
  }, []);
  const show = useCallback((el: HTMLElement, now: boolean) => {
    if (off) return;
    anchor.current = el;
    clearTimeout(timer.current);
    if (now) place();
    else timer.current = setTimeout(place, DELAY_MS);
  }, [place, off]);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setAt(null);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Turned off while shown (a smaller tooltip inside it took over): it goes.
  useEffect(() => { if (off) hide(); }, [off, hide]);

  // Kept inside the window once its width is known.
  const [shift, setShift] = useState(0);
  useEffect(() => {
    const el = label.current;
    if (!el || !at) return setShift(0);
    const w = el.offsetWidth;
    const left = at.x - w / 2, right = at.x + w / 2;
    setShift(left < EDGE ? EDGE - left : right > innerWidth - EDGE ? innerWidth - EDGE - right : 0);
  }, [at]);

  const p = children.props;
  const child = cloneElement(children, {
    onPointerEnter: (e) => {
      p.onPointerEnter?.(e);
      if (e.pointerType === 'mouse') show(e.currentTarget, false);
    },
    onPointerLeave: (e) => {
      p.onPointerLeave?.(e);
      hide();
    },
    onPointerDown: (e) => {
      p.onPointerDown?.(e);
      hide();
    },
    onFocus: (e) => {
      p.onFocus?.(e);
      if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget, true);
    },
    onBlur: (e) => {
      p.onBlur?.(e);
      hide();
    },
    'aria-describedby': at ? id : p['aria-describedby'],
  });
  return (
    <>
      {child}
      {at &&
        createPortal(
          <div ref={label} id={id} role="tooltip" className="tip" data-wide={wide || undefined} data-below={at.below || undefined} style={{ left: at.x + shift, top: at.y }}>
            {tip}
          </div>,
          document.body,
        )}
    </>
  );
}
