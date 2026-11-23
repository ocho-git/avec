import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const MS = 280;

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A panel opening or closing grows or shrinks between the size it had and the size it has, instead of jumping.
 * It is a size animation on the panel itself (outside the canvas layers, so Safari's layer cost does not apply).
 *
 * Opening: the panel is laid out at its final size at once and grows from the old size to it.
 * Closing: the panel keeps showing what it showed while it shrinks to the size of its closed form (measured whenever
 * it was last closed); only then is it laid out closed. Returns whether it is to be drawn open: true for the whole
 * time it is open or closing.
 */
export function useRailMotion(ref: RefObject<HTMLElement | null>, open: boolean): boolean {
  const [was, setWas] = useState(open);
  const [closing, setClosing] = useState(false);
  // Derived in the render, so the panel is never drawn closed for a frame while it should still be shrinking.
  if (was !== open) {
    setWas(open);
    setClosing(!open && !calm());
  }
  const shown = open || closing;

  const shownNow = useRef(shown);
  shownNow.current = shown;
  const last = useRef<{ w: number; h: number } | null>(null);
  const closed = useRef<{ w: number; h: number } | null>(null);
  const run = useRef<Animation | null>(null);

  // Every size the panel has, as it has it; its closed size is remembered for the way back.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watch = new ResizeObserver(() => {
      const b = el.getBoundingClientRect();
      last.current = { w: b.width, h: b.height };
      if (!shownNow.current) closed.current = { w: b.width, h: b.height };
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== 'function') return;
    const from = last.current;
    if (open) {
      // Opening (or, in the middle of closing, turning round): from the size it has now.
      run.current?.cancel();
      run.current = null;
      if (!from || calm()) return;
      const b = el.getBoundingClientRect();
      if (Math.abs(from.w - b.width) < 1 && Math.abs(from.h - b.height) < 1) return;
      run.current = el.animate([{ width: `${from.w}px`, height: `${from.h}px` }, { width: `${b.width}px`, height: `${b.height}px` }], { duration: MS, easing: EASE });
      return;
    }
    if (closing && from) {
      const head = el.querySelector<HTMLElement>('.rail-head');
      const to = closed.current ?? { w: from.w, h: (head?.offsetHeight ?? 44) + 2 };
      const anim = el.animate([{ width: `${from.w}px`, height: `${from.h}px` }, { width: `${to.w}px`, height: `${to.h}px` }], { duration: MS, easing: EASE, fill: 'forwards' });
      run.current = anim;
      anim.finished.then(() => setClosing(false), () => {});
    } else if (!closing) {
      // Laid out closed now: the animation that held the size can go.
      run.current?.cancel();
      run.current = null;
    }
  }, [ref, open, closing]);

  return shown;
}
