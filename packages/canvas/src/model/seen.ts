// What this viewer has looked at. It is theirs alone: kept in this browser, never sent anywhere.
// When storage is not there (a private window, blocked site data) it lasts for the page's life.
import type { CanvasState, Frame, Id } from '@avec/protocol';
import { subjectKey } from '@avec/protocol';

/** Ids of frames this viewer has seen, oldest first. */
export interface SeenStore {
  has(frameId: Id): boolean;
  add(frameIds: Iterable<Id>): boolean;
  subscribe(listener: () => void): () => void;
  /** Goes up whenever something was added. */
  version(): number;
  /** What had been seen when the page opened: "since my last look" means since then. */
  readonly atOpen: Pick<SeenStore, 'has'>;
}

const KEY = 'avec.seen.v1';
const LIMIT = 5000;

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function createSeenStore(storage: StorageLike | null = safeStorage()): SeenStore {
  const ids = new Set<Id>();
  try {
    const raw = storage?.getItem(KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list)) for (const id of list) if (typeof id === 'string') ids.add(id);
  } catch {
    // Unreadable: start empty.
  }
  const atOpen = new Set(ids);
  const listeners = new Set<() => void>();
  let version = 0;
  let writeTimer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    try {
      storage?.setItem(KEY, JSON.stringify([...ids].slice(-LIMIT)));
    } catch {
      // Full or blocked: what was seen still holds for this page.
    }
  };
  return {
    has: (id) => ids.has(id),
    add(frameIds) {
      let added = false;
      for (const id of frameIds) {
        if (ids.has(id)) continue;
        ids.add(id);
        added = true;
      }
      if (!added) return false;
      // Drop the oldest beyond the limit. A Set keeps insertion order.
      if (ids.size > LIMIT) for (const id of [...ids].slice(0, ids.size - LIMIT)) ids.delete(id);
      version++;
      clearTimeout(writeTimer);
      writeTimer = setTimeout(write, 300);
      for (const l of listeners) l();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
    atOpen: { has: (id) => atOpen.has(id) },
  };
}

function safeStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Frames that are new to this viewer since they last looked: a still that changed, or a screen that
 * appeared after the lane's first version, which they have not seen yet. Re-captured flow stills count
 * only when they changed visibly (above the noise of a live app).
 */
export function changedSinceLook(state: CanvasState, frames: readonly Frame[], seen: Pick<SeenStore, 'has'>, noise = 0.02): Frame[] {
  const earlier = new Map<string, number>();
  for (const f of Object.values(state.frames)) {
    const n = state.versions[f.versionId]?.n ?? 0;
    const key = `${f.laneId}|${subjectKey(f.subject)}`;
    earlier.set(key, Math.min(earlier.get(key) ?? Infinity, n));
  }
  return frames.filter((f) => {
    if (seen.has(f.id)) return false;
    if (f.change) return f.source !== 'flow' || f.change.ratio >= noise;
    const n = state.versions[f.versionId]?.n ?? 0;
    // A subject that first appeared in a later version is new.
    return n > 1 && (earlier.get(`${f.laneId}|${subjectKey(f.subject)}`) ?? 0) === n;
  });
}
