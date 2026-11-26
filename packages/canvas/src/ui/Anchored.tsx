import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ViewportController } from '../viewport/controller.ts';
import { panelPlace, type PanelTarget } from './anchor-place.ts';

export type { PanelTarget } from './anchor-place.ts';

/** Page pixels kept clear at the page's edges. */
const EDGE = 16;

/**
 * A panel that floats beside what it belongs to, to the right of it and never over it, and moves with it
 * when the canvas pans and zooms. It is moved on the same path as the canvas (the controller's frame tick),
 * not through React. When there is no room to its right, the canvas eases over once to make room.
 * On a phone it is a bottom sheet instead, and the canvas moves so the thing it is about stays above it.
 */
export function Anchored({ controller, target, narrow, top, reserve, children }: {
  controller: ViewportController;
  target: PanelTarget | null;
  narrow: boolean;
  /** Page pixels from the top that the panel stays below (the bar). */
  top: number;
  /** Page pixels docked panels take on the right and along the bottom: the panel stays clear of them. */
  reserve: { right: number; bottom: number };
  children: ReactNode;
}) {
  const room = () => ({ width: controller.viewSize.width - reserve.right, height: controller.viewSize.height - reserve.bottom });
  const wrap = useRef<HTMLDivElement>(null);
  const latest = useRef(target);
  latest.current = target;

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el || narrow || !target) return;
    const place = () => {
      const t = latest.current;
      if (!t) return;
      const p = panelPlace(t, controller.viewport, room(), { width: el.offsetWidth, height: el.offsetHeight }, top);
      el.style.transform = `translate3d(${Math.round(p.left)}px, ${Math.round(p.top)}px, 0)`;
      // The panel is never taller than the room below where it sits.
      const space = `${Math.max(160, Math.round(room().height - p.top - 16))}px`;
      if (el.style.getPropertyValue('--room') !== space) el.style.setProperty('--room', space);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    const stop = controller.subscribe(place);
    return () => {
      stop();
      observer.disconnect();
    };
  }, [controller, narrow, top, reserve.right, reserve.bottom, target?.rect.x, target?.rect.y, target?.rect.width, target?.rect.height, target?.focus.y]);

  // Make room once when opened for something new: to the right on a wide page, above the sheet on a phone.
  const key = target?.key;
  useEffect(() => {
    const el = wrap.current;
    const t = latest.current;
    if (!el || !t) return;
    const v = controller.destination;
    const view = room();
    if (narrow) {
      const sheet = view.height * 0.62;
      const f = { top: t.focus.y * v.k + v.y, bottom: (t.focus.y + t.focus.height) * v.k + v.y, left: t.focus.x * v.k + v.x, right: (t.focus.x + t.focus.width) * v.k + v.x };
      const room = { top: top + 8, bottom: view.height - sheet - 12 };
      let dy = 0;
      if (f.bottom > room.bottom || f.top < room.top) dy = (room.top + room.bottom) / 2 - (f.top + f.bottom) / 2;
      let dx = 0;
      if (f.left < EDGE) dx = EDGE - f.left;
      else if (f.right > view.width - EDGE) dx = view.width - EDGE - f.right;
      if (dx || dy) controller.animateTo({ k: v.k, x: v.x + dx, y: v.y + dy });
      return;
    }
    const p = panelPlace(t, v, view, { width: el.offsetWidth || 336, height: el.offsetHeight || 200 }, top);
    if (p.overflow > 0) {
      // Never past the still's own left edge: if both do not fit, the still keeps its place on the left.
      const stillLeft = t.rect.x * v.k + v.x;
      const shift = Math.min(p.overflow, Math.max(0, stillLeft - EDGE));
      if (shift > 0) controller.animateTo({ k: v.k, x: v.x - shift, y: v.y });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, narrow, controller, reserve.right]);

  if (narrow || !target) return <>{children}</>;
  return (
    <div className="anchor" ref={wrap}>
      {children}
    </div>
  );
}
