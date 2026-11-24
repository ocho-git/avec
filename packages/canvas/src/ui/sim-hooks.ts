// What the local simulator panel and the shared one have in common: where the panel floats, and touches and keys
// on its screen. Each panel brings its own way of sending them.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { HeldKeys, keyFor, MoveGate, touchAt, type SimMessage, type Touch } from '../model/sim.ts';

/** The shortest press sent: a quicker click arrives as begin and end at once, and the simulator can miss it. */
const TAP_MIN_MS = 50;

/** The page area the panel may use: inside the window. (Only the saved place of the old floating panel still asks.) */
export function roomNow() {
  return { left: 8, top: 52, width: window.innerWidth - 16, height: window.innerHeight - 60 };
}

/**
 * The phone's size in the right panel: as wide as the panel allows (with room at the sides), as tall as the room
 * under the head allows, in the device's own proportions. `ref` goes on the element that holds it, padded by
 * `DOCK_PAD_X` at the sides and `DOCK_PAD_Y` above and below. `reserve` is the foot under the stage. The frame is in proportion to the screen, so it grows and shrinks with it: a metal rim and a black bezel, each a fixed share of the width. The numbers returned are for the screen.
 */
export const DOCK_PAD_X = 32;
export const DOCK_PAD_Y = 12;
/**
 * The metal rim and the black glass bezel, as shares of the screen's width. From Apple's dimensional drawing of the
 * iPhone 16 Pro (the 17 and 18 Pro share its screen: 2622 by 1206 pixels): the screen is 66.57 mm wide in a body
 * 71.45 mm wide, so each side holds 2.44 mm, 3.67% of the screen's width: about 1.1% of metal and 2.6% of glass.
 */
export const RIM_K = 0.011;
export const BEZEL_K = 0.0257;
/** The screen's corner radius as a share of its width: 62 pt on a 402 pt screen (as designers measure it). */
export const CORNER_K = 0.154;
/** The height under the phone: its buttons and hint, and on the shared simulator the line about who controls it. */
export const FOOT_H = 82;
/** The same, when the line under the phone stays (the shared simulator says who controls it). */
export const FOOT_LINE_H = 100;
export function useDockFit(screen: { width: number; height: number }, reserve = 0) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setBox((b) => (b.width === el.clientWidth && b.height === el.clientHeight ? b : { width: el.clientWidth, height: el.clientHeight }));
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const ratio = screen.height / screen.width;
  const k = RIM_K + BEZEL_K;
  // The device is the screen plus a frame of `k` of its width on every side: widths and heights both grow with it.
  const width = Math.max(0, Math.min((box.width - DOCK_PAD_X * 2) / (1 + 2 * k), (box.height - DOCK_PAD_Y * 2 - reserve) / (ratio + 2 * k)));
  const w = Math.floor(width);
  return { ref, width: w, height: Math.floor(w * ratio), // Whole pixels, so the frame's edges are crisp and not smeared across two.
    rim: Math.max(2, Math.round(w * RIM_K)), bezel: Math.max(4, Math.round(w * BEZEL_K)) };
}

/**
 * Touches and keys on the simulator's screen. Keys go only while the screen has focus (a click gives it; Escape or a
 * click elsewhere lets go, and every key still held comes up). `allowed` false: nothing is sent (busy, not driving).
 * `onTouch` sees each touch as it happens, for drawing it under the finger at once.
 */
export function useSimInput({ send, allowed, ready, onTouch }: { send: (m: SimMessage) => void; allowed: boolean; ready: boolean; onTouch?: (t: Touch | null) => void }) {
  const gate = useRef(new MoveGate());
  const pointer = useRef<number | null>(null);
  const pressedAt = useRef(0);
  const due = useRef(0);
  const sendRef = useRef(send);
  sendRef.current = send;
  const flushLater = () => {
    cancelAnimationFrame(due.current);
    due.current = requestAnimationFrame(() => {
      const t = gate.current.due(performance.now());
      if (t) sendRef.current(t);
      else if (pointer.current !== null) flushLater();
    });
  };
  useEffect(() => () => cancelAnimationFrame(due.current), []);

  const [focused, setFocused] = useState(false);
  const held = useRef(new HeldKeys());
  const letGo = () => {
    for (const up of held.current.release()) sendRef.current(up);
  };
  useEffect(() => () => {
    for (const up of held.current.release()) sendRef.current(up);
  }, []);

  const screen = {
    tabIndex: 0,
    onFocus: () => setFocused(true),
    onBlur: () => {
      setFocused(false);
      letGo();
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.blur();
        return;
      }
      const key = keyFor(e, 'down');
      // Cmd and Ctrl stay the page's (copy, undo); everything else is the phone's, not the canvas's shortcuts.
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      if (!allowed) return;
      held.current.down(key.code);
      sendRef.current(key);
    },
    onKeyUp: (e: ReactKeyboardEvent<HTMLDivElement>) => {
      e.stopPropagation();
      if (!held.current.up(e.code)) return;
      e.preventDefault();
      const key = keyFor(e, 'up');
      if (key) sendRef.current(key);
    },
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      e.currentTarget.focus({ preventScroll: true });
      if (e.button !== 0 || !e.isPrimary || pointer.current !== null || !allowed || !ready) return;
      const t = touchAt('begin', { x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect());
      if (!t) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      pointer.current = e.pointerId;
      pressedAt.current = performance.now();
      onTouch?.(t);
      for (const out of gate.current.offer(t, pressedAt.current)) sendRef.current(out);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (pointer.current !== e.pointerId) return;
      const t = touchAt('move', { x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect());
      if (!t) return;
      onTouch?.(t);
      const out = gate.current.offer(t, performance.now());
      for (const o of out) sendRef.current(o);
      if (out.length === 0) flushLater();
    },
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (pointer.current !== e.pointerId) return;
      pointer.current = null;
      cancelAnimationFrame(due.current);
      onTouch?.(null);
      const t = touchAt('end', { x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect());
      if (!t) return;
      // A press shorter than the simulator can tell from nothing is held a moment, so a quick click still taps.
      const wait = TAP_MIN_MS - (performance.now() - pressedAt.current);
      const release = () => {
        for (const out of gate.current.offer(t, performance.now())) sendRef.current(out);
      };
      if (wait > 0) setTimeout(release, wait);
      else release();
    },
  };
  return { focused, screen: { ...screen, onPointerCancel: screen.onPointerUp, onContextMenu: (e: { preventDefault(): void }) => e.preventDefault() } };
}
