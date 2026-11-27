// Pointer, wheel, pinch and the space bar, turned into moves of the viewport.
// Everything is handled on the surface element itself; the layers under it take no pointer events.
import type { ViewportController } from './controller.ts';
import { clampK, type Point } from './math.ts';

export interface InputHandlers {
  /** A click or a tap that was not a drag. */
  onTap(at: Point, pointerType: string): void;
  onDoubleTap(at: Point): void;
  /** The mouse is over this page point, or null when it left or a drag began. */
  onHover(at: Point | null): void;
  /**
   * A press that something on the surface wants for itself: the wipe of a compare, a pen stroke, the eraser.
   * Return what takes the pointer as it moves, and the press goes there instead of panning. Return null to pan.
   * A second finger landing ends the press as cancelled and becomes a pinch.
   */
  onPress?(at: Point, pointerType: string, pressure: number): PressHandler | null;
  /**
   * A two-finger scroll (or a mouse wheel) over the surface, in page pixels. Return true when it was used (a
   * selected tall still scrolled its content); false lets it pan the canvas.
   */
  onWheelScroll?(at: Point, dx: number, dy: number): boolean;
}

export interface PressHandler {
  move(at: Point, pressure: number): void;
  end(cancelled: boolean): void;
  /** A press that never moved is still a tap (a drag that scrolls a still, but a click that selects). */
  tap?: boolean;
}

const DRAG_START = { mouse: 3, pen: 4, touch: 8 } as const;
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 28;

interface Safari extends Event {
  scale: number;
  clientX: number;
  clientY: number;
}

export function attachInput(el: HTMLElement, c: ViewportController, handlers: InputHandlers): () => void {
  const off = new AbortController();
  const on = { signal: off.signal };
  const active = { signal: off.signal, passive: false };

  let origin = el.getBoundingClientRect();
  const refresh = () => void (origin = el.getBoundingClientRect());
  const at = (e: { clientX: number; clientY: number }): Point => ({ x: e.clientX - origin.left, y: e.clientY - origin.top });

  const pointers = new Map<number, Point>();
  let down: { id: number; start: Point; type: string; time: number; button: number } | null = null;
  let dragging = false;
  let pinch: { distance: number; centre: Point } | null = null;
  let space = false;
  let lastMouse: Point | null = null;
  let lastTap: { at: Point; time: number } | null = null;
  // Recent moves of a touch pan, for carrying it on after the finger lifts.
  let trail: { x: number; y: number; t: number }[] = [];
  // A press claimed by something on the surface, and where it goes.
  let claimed: PressHandler | null = null;
  let claimedMoved = false;

  const setMode = () => {
    el.dataset.pan = dragging ? 'active' : space ? 'ready' : 'off';
    el.dataset.space = String(space);
  };
  setMode();

  const pinchState = (): { distance: number; centre: Point } | null => {
    if (pointers.size < 2) return null;
    const [a, b] = [...pointers.values()] as [Point, Point];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), centre: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  el.addEventListener('pointerdown', (e) => {
    // These controls live on the canvas. Let them receive pointerup/click instead of
    // capturing their pointer for a pan before React's handlers can run.
    if (!space && e.target instanceof Element && e.target.closest('.group-play, .group-example')) return;
    if (!space && e.target instanceof Element && e.target.closest('[data-live-web], .web-frame-bar, .web-frame-preview-action, .web-frame-preview:not([data-full-page]), .web-frame-preview[data-commenting]')) return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    if (space) { e.preventDefault(); e.stopPropagation(); }
    refresh();
    c.stop();
    const p = at(e);
    pointers.set(e.pointerId, p);
    el.setPointerCapture(e.pointerId);
    if (pointers.size === 1) {
      down = { id: e.pointerId, start: p, type: e.pointerType, time: e.timeStamp, button: e.button };
      // The middle button and space-drag pan at once. A plain drag pans after a few pixels, so a click stays a click.
      dragging = e.button === 1 || space;
      trail = [];
      claimed = !dragging && e.button === 0 ? (handlers.onPress?.(p, e.pointerType, e.pressure) ?? null) : null;
      claimedMoved = false;
      // A claimed press (the wipe, the pen) keeps what it shows; it is not a pan, so hover is left alone.
      if (claimed) dragging = true;
      else if (dragging) handlers.onHover(null);
      if (e.button === 1) e.preventDefault();
    } else {
      // A second finger: this is a pinch, not a tap, and not a claimed drag.
      down = null;
      claimed?.end(true);
      claimed = null;
      dragging = true;
      pinch = pinchState();
      handlers.onHover(null);
    }
    setMode();
  }, { ...on, capture: true });

  el.addEventListener('pointermove', (e) => {
    const p = at(e);
    const before = pointers.get(e.pointerId);
    if (!before) {
      if (e.pointerType === 'mouse') {
        lastMouse = p;
        handlers.onHover(p);
      }
      return;
    }
    pointers.set(e.pointerId, p);

    if (pointers.size >= 2) {
      const next = pinchState();
      if (pinch && next && pinch.distance > 0) {
        // Two fingers move the page and scale it around the point between them.
        const v = c.viewport;
        const ratio = next.distance / pinch.distance;
        const k = clampK(v.k * ratio);
        const applied = k / v.k;
        c.set({
          k,
          x: next.centre.x - (pinch.centre.x - v.x) * applied,
          y: next.centre.y - (pinch.centre.y - v.y) * applied,
        });
      }
      pinch = next;
      return;
    }

    if (!dragging && down) {
      const limit = DRAG_START[down.type as keyof typeof DRAG_START] ?? 4;
      if (Math.hypot(p.x - down.start.x, p.y - down.start.y) < limit) return;
      dragging = true;
      handlers.onHover(null);
      setMode();
    }
    if (claimed) {
      if (!claimedMoved && down) {
        const limit = DRAG_START[down.type as keyof typeof DRAG_START] ?? 4;
        if (Math.hypot(p.x - down.start.x, p.y - down.start.y) < limit && claimed.tap) return;
        claimedMoved = true;
      }
      // Every sample the pointer took since the last frame, for a stroke that follows the hand.
      const samples = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const s of samples.length ? samples : [e]) claimed.move(at(s), s.pressure);
      return;
    }
    if (dragging) {
      c.panBy(p.x - before.x, p.y - before.y);
      if (e.pointerType === 'touch') {
        trail.push({ x: p.x, y: p.y, t: e.timeStamp });
        if (trail.length > 6) trail.shift();
      }
    }
  }, on);

  const lift = (e: PointerEvent, cancelled: boolean) => {
    if (!pointers.has(e.pointerId)) return;
    const p = at(e);
    pointers.delete(e.pointerId);
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);

    if (pointers.size >= 1) {
      // One finger of a pinch lifted: carry on panning with the other, without a jump.
      pinch = pinchState();
      return;
    }
    pinch = null;
    const wasClaimed = claimed !== null;
    const tapThrough = claimed?.tap === true && !claimedMoved;
    claimed?.end(cancelled);
    claimed = null;
    const wasDrag = dragging && !wasClaimed;
    dragging = false;
    setMode();

    if (wasDrag && e.pointerType === 'touch' && !cancelled && trail.length >= 2) {
      const first = trail[0]!;
      const last = trail[trail.length - 1]!;
      const dt = last.t - first.t;
      // Only when the finger was still moving as it lifted.
      if (dt > 0 && e.timeStamp - last.t < 60) c.fling((last.x - first.x) / dt, (last.y - first.y) / dt);
    }
    if (!wasDrag && (!wasClaimed || tapThrough) && down && !cancelled && down.button === 0) {
      handlers.onTap(p, down.type);
      if (down.type !== 'mouse') {
        // Mice get the browser's own double-click. Fingers get this.
        if (lastTap && e.timeStamp - lastTap.time < DOUBLE_TAP_MS && Math.hypot(p.x - lastTap.at.x, p.y - lastTap.at.y) < DOUBLE_TAP_PX) {
          handlers.onDoubleTap(p);
          lastTap = null;
        } else lastTap = { at: p, time: e.timeStamp };
      }
    }
    down = null;
    if (e.pointerType === 'mouse') handlers.onHover(p);
  };
  el.addEventListener('pointerup', (e) => lift(e, false), on);
  el.addEventListener('pointercancel', (e) => lift(e, true), on);
  el.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse' && pointers.size === 0) {
      lastMouse = null;
      handlers.onHover(null);
    }
  }, on);
  el.addEventListener('dblclick', (e) => {
    if (space || e.target instanceof Element && e.target.closest('.web-frame')) return;
    refresh();
    handlers.onDoubleTap(at(e));
  }, on);
  // The middle button would otherwise start the browser's own scrolling.
  el.addEventListener('auxclick', (e) => e.preventDefault(), on);
  el.addEventListener('contextmenu', (e) => {
    if (dragging) e.preventDefault();
  }, on);

  // Two fingers on a trackpad scroll; a pinch arrives as a wheel with ctrl held. Cmd or ctrl with a mouse wheel zooms too.
  let hoverQueued = false;
  el.addEventListener('wheel', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const preview = target?.closest('.web-frame-preview');
    // Saved full pages are canvas content, not child scroll views. Contained previews
    // retain vertical scrolling; horizontal swipes belong to the canvas, even at an edge.
    if (!space && !e.ctrlKey && !e.metaKey && (
      target?.closest('[data-live-web]') ||
      !horizontal && (target?.closest('.web-frame-bar, .web-frame-preview-action') || preview && !preview.hasAttribute('data-full-page'))
    )) return;
    e.preventDefault();
    e.stopPropagation();
    refresh();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? c.viewSize.height : 1;
    const dx = e.deltaX * unit;
    const dy = e.deltaY * unit;
    if (space) {
      c.panBy(e.shiftKey && dx === 0 ? -dy : -dx, e.shiftKey && dx === 0 ? 0 : -dy);
    } else if (e.ctrlKey || e.metaKey) {
      // A pinch sends small steps; a mouse wheel sends large ones. Cap them so one notch is a modest step.
      const step = Math.max(-24, Math.min(24, dy));
      c.zoomBy(at(e), Math.exp(-step * 0.01));
    } else if (e.shiftKey && dx === 0) {
      c.panBy(-dy, 0);
    } else if (!handlers.onWheelScroll?.(at(e), dx, dy)) {
      c.panBy(-dx, -dy);
    }
    // What is under the mouse changed without the mouse moving.
    if (lastMouse && !hoverQueued) {
      hoverQueued = true;
      requestAnimationFrame(() => {
        hoverQueued = false;
        if (lastMouse && pointers.size === 0) handlers.onHover(lastMouse);
      });
    }
  }, { ...active, capture: true });

  // Safari reports a trackpad pinch as gesture events instead of a wheel.
  let gestureK = 1;
  el.addEventListener('gesturestart', (e) => {
    e.preventDefault();
    refresh();
    gestureK = c.viewport.k;
  }, active);
  el.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    const g = e as Safari;
    if (pointers.size > 0) return; // Touch pinches are already handled as pointers.
    c.zoomBy(at(g), (gestureK * g.scale) / c.viewport.k);
  }, active);
  el.addEventListener('gestureend', (e) => e.preventDefault(), active);

  // Over a panel the same pinch zooms the canvas, never the page: the panels themselves do not zoom.
  const onPanel = (e: Event) => !el.contains(e.target as Node);
  window.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey) || !onPanel(e)) return;
    e.preventDefault();
    refresh();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? c.viewSize.height : 1;
    c.zoomBy(at(e), Math.exp(-Math.max(-24, Math.min(24, e.deltaY * unit)) * 0.01));
  }, active);
  let panelGestureK = 1;
  window.addEventListener('gesturestart', (e) => {
    if (!onPanel(e)) return;
    e.preventDefault();
    refresh();
    panelGestureK = c.viewport.k;
  }, active);
  window.addEventListener('gesturechange', (e) => {
    if (!onPanel(e)) return;
    e.preventDefault();
    const g = e as Safari;
    c.zoomBy(at(g), (panelGestureK * g.scale) / c.viewport.k);
  }, active);
  window.addEventListener('gestureend', (e) => {
    if (onPanel(e)) e.preventDefault();
  }, active);

  const typing = (target: EventTarget | null) =>
    target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

  const holdSpace = (held: boolean) => {
    space = held;
    if (held) {
      // Switching to pan during a claimed still drag must release the child too.
      claimed?.end(true);
      claimed = null;
      if (pointers.size) dragging = true;
      handlers.onHover(null);
    }
    setMode();
  };
  // Live frames forward Space only after their origin/source/channel are checked by WebFrame.
  el.addEventListener('avec:pan-key', (e) => {
    const held = (e as CustomEvent).detail;
    if (typeof held !== 'boolean') return;
    holdSpace(held);
    if (held) el.focus({ preventScroll: true });
  }, on);

  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || typing(e.target)) return;
    // Space on a focused button presses it. Anywhere else it readies a pan.
    if (e.target instanceof HTMLElement && /^(BUTTON|A)$/.test(e.target.tagName)) return;
    e.preventDefault();
    if (!space) holdSpace(true);
  }, on);
  window.addEventListener('keyup', (e) => {
    if (e.code !== 'Space') return;
    holdSpace(false);
  }, on);
  window.addEventListener('blur', () => {
    holdSpace(false);
  }, on);
  window.addEventListener('resize', refresh, on);

  return () => off.abort();
}
