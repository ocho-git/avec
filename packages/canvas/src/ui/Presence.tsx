import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { ViewMode } from '@avec/protocol';
import { colourFor, initials, parseSelectionName, PresenceSender, viewportFrom, viewportOf, type Selected } from '../model/presence.ts';
import type { Peer, PresenceHub } from '../store/presence.ts';
import type { CanvasStore } from '../store/store.ts';
import type { ViewportController } from '../viewport/controller.ts';
import { toWorld, type Point } from '../viewport/math.ts';
import type { PeerMark } from './Surface.tsx';

/**
 * Sends where we are on a shared canvas: the cursor, what we look at, what we selected, a chat line. Only when one
 * of them changes, at most every 40 ms, and nothing while the page is hidden.
 */
export function usePresenceSend({ store, controller, on, view, selection }: { store: CanvasStore; controller: ViewportController; on: boolean; view: ViewMode; selection: Selected | null }) {
  const sender = useMemo(() => new PresenceSender((p) => store.sendPresence(p)), [store]);
  const page = useRef<Point | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  const cursorNow = useCallback(() => {
    if (!page.current) return undefined;
    const w = toWorld(controller.viewport, page.current);
    return { view: viewRef.current, x: Math.round(w.x * 10) / 10, y: Math.round(w.y * 10) / 10 };
  }, [controller]);

  // Where we look, and the cursor's place in the layout, both change when the canvas moves under a still mouse.
  useEffect(() => {
    if (!on) return;
    const stop = controller.subscribe((v, size) => {
      if (size.width <= 0) return;
      sender.set({ viewport: viewportOf(v, size, viewRef.current), cursor: cursorNow() });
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

  // Another view: the cursor and the viewport are in its layout now.
  useEffect(() => {
    if (!on) return;
    const size = controller.viewSize;
    sender.set({ cursor: cursorNow(), ...(size.width > 0 ? { viewport: viewportOf(controller.viewport, size, view) } : {}) });
  }, [on, view, sender, controller, cursorNow]);

  useEffect(() => {
    if (!on) return;
    const onVisibility = () => (document.visibilityState === 'hidden' ? sender.hide() : sender.show());
    document.addEventListener('visibilitychange', onVisibility);
    // After a reconnect the room knows nothing of us: say it once more.
    const stop = store.presence.subscribe((change) => {
      if (change === 'people' && store.presence.you) {
        sender.forget();
        sender.set({});
      }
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
export function useFollow({ hub, controller, view, onView }: { hub: PresenceHub; controller: ViewportController; view: ViewMode; onView(view: ViewMode): void }) {
  const [following, setFollowing] = useState<{ personId: string; name: string } | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    if (!following) return;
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
      controller.animateTo(viewportFrom(v, controller.viewSize), 120);
    };
    go();
    return hub.subscribe(go);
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
export function Faces({ people, following, onFollow, speaking }: { people: readonly Peer[]; following: string | null; onFollow(peer: Peer | null): void; speaking?: ReadonlySet<string> }) {
  if (people.length === 0) return null;
  const shown = people.slice(0, 4);
  const more = people.length - shown.length;
  return (
    <div className="faces" role="group" aria-label="Who is here">
      {shown.map((p) => (
        <button
          key={p.person.id}
          type="button"
          className="face"
          data-speaking={speaking?.has(p.person.id) || undefined}
          style={{ '--c': colourFor(p.person.id) } as CSSProperties}
          aria-pressed={following === p.person.id}
          onClick={() => onFollow(following === p.person.id ? null : p)}
          title={following === p.person.id ? `Following ${p.person.name}. Click to stop.` : `${p.person.name}. Click to follow.`}
        >
          {initials(p.person.name)}
        </button>
      ))}
      {more > 0 && <span className="face face-more">+{more}</span>}
    </div>
  );
}
