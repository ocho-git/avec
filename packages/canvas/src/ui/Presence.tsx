import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { ViewMode } from '@avec/protocol';
import { FaceFill, useDirectory } from './People.tsx';
import { colourFor, parseSelectionName, PresenceSender, viewportFrom, viewportOf, type Selected } from '../model/presence.ts';
import type { Peer, PresenceHub } from '../store/presence.ts';
import type { CanvasStore } from '../store/store.ts';
import type { ViewportController } from '../viewport/controller.ts';
import { toWorld, type Point } from '../viewport/math.ts';
import type { PeerMark } from './Surface.tsx';

/**
 * Sends where we are on a shared canvas: the cursor, what we look at, what we selected, a chat line. Only when one
 * of them changes, at most every 40 ms, and nothing while the page is hidden.
 */
/** `view` null: somewhere with no shared place (an open stack on the overview), so no cursor or viewport is said. */
export function usePresenceSend({ store, controller, on, view, selection, inHuddle }: { store: CanvasStore; controller: ViewportController; on: boolean; view: ViewMode | null; selection: Selected | null; inHuddle: boolean }) {
  const sender = useMemo(() => new PresenceSender((p) => store.sendPresence(p)), [store]);
  const page = useRef<Point | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  const cursorNow = useCallback(() => {
    if (!page.current || !viewRef.current) return undefined;
    const w = toWorld(controller.viewport, page.current);
    return { view: viewRef.current, x: Math.round(w.x * 10) / 10, y: Math.round(w.y * 10) / 10 };
  }, [controller]);

  // Where we look, and the cursor's place in the layout, both change when the canvas moves under a still mouse.
  useEffect(() => {
    if (!on) return;
    const stop = controller.subscribe((v, size) => {
      if (size.width <= 0) return;
      sender.set({ viewport: viewRef.current ? viewportOf(v, size, viewRef.current) : undefined, cursor: cursorNow() });
    });
    return () => {
      stop();
      sender.stop();
    };
  }, [on, controller, sender, cursorNow]);

  useEffect(() => {
    if (!on) return;
    sender.set({ selection: selection ? `${selection.kind}:${selection.id}` : undefined });
  }, [on, sender, selection]);

  // In the huddle: said with our presence, so people not in it see who is.
  useEffect(() => {
    if (!on) return;
    sender.set({ huddle: inHuddle || undefined });
  }, [on, sender, inHuddle]);

  // Another view: the cursor and the viewport are in its layout now.
  useEffect(() => {
    if (!on) return;
    const size = controller.viewSize;
    sender.set({ cursor: cursorNow(), ...(!view ? { viewport: undefined } : size.width > 0 ? { viewport: viewportOf(controller.viewport, size, view) } : {}) });
  }, [on, view, sender, controller, cursorNow]);

  useEffect(() => {
    if (!on) return;
    const onVisibility = () => (document.visibilityState === 'hidden' ? sender.hide() : sender.show());
    document.addEventListener('visibilitychange', onVisibility);
    // After a reconnect the room knows nothing of us, and someone who just arrived has not heard from us: say it
    // once more (not when someone left). Never on a timer.
    const stop = store.presence.subscribe((change, conn) => {
      if (change !== 'people' || !store.presence.you) return;
      if (conn !== undefined && !store.presence.peers.has(conn)) return;
      sender.forget();
      sender.set({});
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stop();
    };
  }, [on, sender, store]);

  const onCursor = useCallback(
    (at: Point | null) => {
      page.current = at;
      if (on) sender.set({ cursor: cursorNow() });
    },
    [on, sender, cursorNow],
  );
  const setChat = useCallback((chat: string | undefined) => on && sender.set({ chat: chat || undefined }), [on, sender]);
  return { onCursor, setChat, cursorPage: page };
}

/** Re-renders when someone comes or goes; one entry per person. */
export function usePeople(hub: PresenceHub): Peer[] {
  const [people, setPeople] = useState<Peer[]>(() => hub.people());
  useEffect(() => {
    let key = '';
    const refresh = () => {
      const next = hub.people();
      const nextKey = next.map((p) => `${p.person.id}:${p.person.name}:${p.conn}`).join('|');
      if (nextKey === key) return;
      key = nextKey;
      setPeople(next);
    };
    refresh();
    return hub.subscribe(refresh);
  }, [hub]);
  return people;
}

/** Who on the canvas is in the huddle (any of their tabs says so), by person; re-renders when that changes. */
export function useHuddlePeople(hub: PresenceHub): { id: string; name: string }[] {
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    let key = '';
    const refresh = () => {
      const byId = new Map<string, string>();
      for (const p of hub.peers.values()) if (p.presence.huddle) byId.set(p.person.id, p.person.name);
      const next = [...byId].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
      const nextKey = next.map((p) => p.id).join('|');
      if (nextKey === key) return;
      key = nextKey;
      setPeople(next);
    };
    refresh();
    return hub.subscribe(refresh);
  }, [hub]);
  return people;
}

/** What each other connection has selected; re-renders only when that changes. */
export function usePeerMarks(hub: PresenceHub): PeerMark[] {
  const [marks, setMarks] = useState<PeerMark[]>([]);
  useEffect(() => {
    let key = '';
    const refresh = () => {
      const next: PeerMark[] = [];
      for (const p of hub.peers.values()) {
        const selected = parseSelectionName(p.presence.selection);
        if (selected) next.push({ conn: p.conn, colour: colourFor(p.person.id), name: p.person.name, selected });
      }
      const nextKey = JSON.stringify(next);
      if (nextKey === key) return;
      key = nextKey;
      setMarks(next);
    };
    refresh();
    return hub.subscribe(refresh);
  }, [hub]);
  return marks;
}

/** Following someone: our view goes where theirs goes, until we move it ourselves or press Escape. */
export function useFollow({ hub, controller, view, onView }: { hub: PresenceHub; controller: ViewportController; view: ViewMode | null; onView(view: ViewMode): void }) {
  const [following, setFollowing] = useState<{ personId: string; name: string } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  // Their view arrives 20 to 25 times a second; ours eases toward the latest every frame (middle and zoom, no
  // overshoot), so following glides instead of stepping. The loop runs only while we are not there yet.
  useEffect(() => {
    if (!following) return;
    let target: { x: number; y: number; zoom: number } | null = null;
    let frame = 0;
    let last = 0;
    const step = (now: number) => {
      frame = 0;
      if (!target || !viewRef.current) return;
      const dt = last ? Math.min(64, now - last) : 16;
      last = now;
      const size = controller.viewSize;
      const v = controller.viewport;
      const cx = (size.width / 2 - v.x) / v.k, cy = (size.height / 2 - v.y) / v.k;
      const k = 1 - Math.exp(-dt / 110);
      const nz = Math.abs(target.zoom - v.k) < 0.0005 ? target.zoom : v.k * Math.pow(target.zoom / v.k, k);
      const nx = Math.abs(target.x - cx) * nz < 0.3 ? target.x : cx + (target.x - cx) * k;
      const ny = Math.abs(target.y - cy) * nz < 0.3 ? target.y : cy + (target.y - cy) * k;
      controller.set(viewportFrom({ view: viewRef.current, x: nx, y: ny, zoom: nz }, size));
      if (nx !== target.x || ny !== target.y || nz !== target.zoom) frame = requestAnimationFrame(step);
      else last = 0;
    };
    const go = () => {
      // Their most recently heard connection stands for them.
      const peer = hub.people().find((p) => p.person.id === following.personId);
      if (!peer) {
        setFollowing(null);
        return;
      }
      const v = peer.presence.viewport;
      if (!v) return;
      if (v.view !== viewRef.current) {
        onView(v.view);
        return;
      }
      target = { x: v.x, y: v.y, zoom: v.zoom };
      if (!frame) frame = requestAnimationFrame(step);
    };
    go();
    const stop = hub.subscribe(go);
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [following, hub, controller, onView]);

  // Our own panning, zooming or Escape lets go.
  useEffect(() => {
    if (!following) return;
    const surface = document.querySelector('.surface');
    const stop = () => setFollowing(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Escape lets go of following, and does nothing else this time.
      e.stopImmediatePropagation();
      stop();
    };
    surface?.addEventListener('wheel', stop, { passive: true });
    surface?.addEventListener('pointerdown', stop);
    surface?.addEventListener('gesturestart', stop);
    window.addEventListener('keydown', onKey, true);
    return () => {
      surface?.removeEventListener('wheel', stop);
      surface?.removeEventListener('pointerdown', stop);
      surface?.removeEventListener('gesturestart', stop);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [following]);

  return { following, follow: setFollowing };
}

/** Who is here: a face per person in the bar; a click follows them. */
export function Faces({ people, following, onFollow, speaking, inHuddle, max = 4 }: { people: readonly Peer[]; following: string | null; onFollow(peer: Peer | null): void; speaking?: ReadonlySet<string>; inHuddle?: ReadonlySet<string>; /** How many faces before "+n". */ max?: number }) {
  const dir = useDirectory();
  if (people.length === 0) return null;
  const shown = people.slice(0, max);
  const more = people.length - shown.length;
  return (
    <div className="faces" role="group" aria-label="Who is here">
      {shown.map((p) => (
        <button
          key={p.person.id}
          type="button"
          className="face"
          data-speaking={speaking?.has(p.person.id) || undefined}
          data-huddle={inHuddle?.has(p.person.id) || undefined}
          style={{ '--c': colourFor(p.person.id) } as CSSProperties}
          aria-pressed={following === p.person.id}
          onClick={() => onFollow(following === p.person.id ? null : p)}
          title={`${dir.get(p.person.id)?.name || p.person.name}${inHuddle?.has(p.person.id) ? ', in the huddle' : ''}. ${following === p.person.id ? 'Following; click to stop.' : 'Click to follow.'}`}
        >
          <FaceFill id={p.person.id} name={p.person.name} />
        </button>
      ))}
      {more > 0 && <span className="face face-more" title={people.slice(max).map((p) => dir.get(p.person.id)?.name || p.person.name).join(', ')}>+{more}</span>}
    </div>
  );
}
