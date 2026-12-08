import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const MS = 280;

/**
 * The size a panel has closed, when it has not been seen closed yet (it opened with the page): its head alone, laid out
 * closed in a copy kept out of sight.
 */
function measureClosed(el: HTMLElement): { w: number; h: number } {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.dataset.open = 'false';
  delete copy.dataset.closing;
  copy.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:auto;height:auto;';
  for (const child of Array.from(copy.children)) if (!child.classList.contains('rail-head')) child.remove();
  copy.querySelectorAll('[aria-pressed]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
  copy.querySelector('.rail-head')?.removeAttribute('data-tab');
  el.parentElement?.appendChild(copy);
  const b = copy.getBoundingClientRect();
  copy.remove();
  return { w: b.width, h: b.height };
}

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

  // Every size the panel has, as it has it; its closed size is remembered for the way back. The panel may not be on the
  // page at the first render, so this looks again after each render and watches whatever is there.
  const watched = useRef<{ el: HTMLElement; watch: ResizeObserver } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === (watched.current?.el ?? null)) return;
    watched.current?.watch.disconnect();
    watched.current = null;
    if (!el) return;
    const watch = new ResizeObserver(() => {
      const b = el.getBoundingClientRect();
      last.current = { w: b.width, h: b.height };
      if (!shownNow.current) closed.current = { w: b.width, h: b.height };
    });
    watch.observe(el);
    watched.current = { el, watch };
  });
  useLayoutEffect(() => () => watched.current?.watch.disconnect(), []);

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
      const to = closed.current ?? measureClosed(el);
      const anim = el.animate([{ width: `${from.w}px`, height: `${from.h}px` }, { width: `${to.w}px`, height: `${to.h}px` }], { duration: MS, easing: EASE, fill: 'forwards' });
      run.current = anim;
      anim.finished.then(() => setClosing(false), () => {});
      // A page nobody is looking at pauses its animations; the panel is still put away.
      const late = setTimeout(() => setClosing(false), MS * 3);
      anim.finished.then(() => clearTimeout(late), () => clearTimeout(late));
    } else if (closing) {
      // No size measured yet (a page that has drawn no frame): nothing to shrink from, so it is put away at once.
      setClosing(false);
    } else {
      // Laid out closed now: the animation that held the size can go.
      run.current?.cancel();
      run.current = null;
    }
  }, [ref, open, closing]);

  return shown;
}
