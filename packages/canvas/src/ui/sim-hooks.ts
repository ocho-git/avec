// What the local simulator panel and the shared one have in common: where the panel floats, and touches and keys
// on its screen. Each panel brings its own way of sending them.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { fitSimPlace, HeldKeys, keyFor, MoveGate, simPanelSize, touchAt, type SimMessage, type SimPlace, type Touch } from '../model/sim.ts';

/** The shortest press sent: a quicker click arrives as begin and end at once, and the simulator can miss it. */
const TAP_MIN_MS = 50;

/** The page area the panel may use: below the bar, inside the window. */
export function roomNow() {
  // The bar, and on a phone the row of filters under it.
  const bottoms = ['.bar', '.filter-row'].map((sel) => document.querySelector(sel)?.getBoundingClientRect().bottom ?? 0);
  const top = Math.max(44, ...bottoms) + 8;
  return { left: 8, top, width: window.innerWidth - 16, height: window.innerHeight - top - 8 };
}

/** Moving the panel by its head and sizing it by its corner; the place is saved when the hand lets go. */
export function useSimPlace(place: SimPlace, screen: { width: number; height: number }, onPlace: (p: SimPlace) => void) {
  const [live, setLive] = useState(place);
  const grab = useRef<{ id: number; x: number; y: number; from: SimPlace; resize: boolean } | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const { width: sw, height: sh } = screen;
  useLayoutEffect(() => {
    if (!grab.current) setLive(fitSimPlace(place, { width: sw, height: sh }, roomNow()));
  }, [place, sw, sh]);
  useEffect(() => {
    const onResize = () => setLive((p) => fitSimPlace(p, { width: sw, height: sh }, roomNow()));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [sw, sh]);

  const startGrab = (resize: boolean) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    grab.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: live, resize };
  };
  const moveGrab = (e: ReactPointerEvent<HTMLElement>) => {
    const g = grab.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    const ratio = sh / sw;
    const next = g.resize ? { ...g.from, width: g.from.width + Math.max(dx, dy / ratio) } : { ...g.from, x: g.from.x + dx, y: g.from.y + dy };
    setLive(fitSimPlace(next, { width: sw, height: sh }, roomNow()));
  };
  const endGrab = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    const g = grab.current;
    if (!g || g.id !== e.pointerId) return;
    grab.current = null;
    onPlace(liveRef.current);
  }, [onPlace]);
  return { live, size: simPanelSize(live, screen), head: { onPointerDown: startGrab(false), onPointerMove: moveGrab, onPointerUp: endGrab, onPointerCancel: endGrab }, corner: { onPointerDown: startGrab(true), onPointerMove: moveGrab, onPointerUp: endGrab, onPointerCancel: endGrab } };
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
