// Where this viewer was: which view, and where in each. Kept in this browser; the page works without it.
import type { Viewport } from '../viewport/math.ts';
import { parseSimPlace, type SimPlace } from './sim.ts';

export interface Panels {
  navigator: boolean;
  comments: boolean;
  versions: boolean;
}

export interface SavedPlace {
  view: string;
  /** Per `${laneId}:${view}`. */
  viewports: Record<string, Viewport>;
  ink?: string;
  /** Which panels this viewer keeps open. All closed on a first visit. */
  panels?: Panels;
  /** The simulator panel: whether it is open, where it floats and how large. */
  sim?: SimPlace;
}

const KEY = 'avec.place.v1';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function storage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Reads what was saved, keeping only what still makes sense. */
export function parsePlace(raw: string | null, views: readonly string[]): SavedPlace {
  const place: SavedPlace = { view: views[0] ?? 'grid', viewports: {} };
  if (!raw) return place;
  try {
    const data = JSON.parse(raw) as Partial<SavedPlace>;
    if (typeof data.view === 'string' && views.includes(data.view)) place.view = data.view;
    if (data.viewports && typeof data.viewports === 'object') {
      for (const [key, v] of Object.entries(data.viewports)) {
        if (v && finite(v.x) && finite(v.y) && finite(v.k) && v.k > 0) place.viewports[key] = { x: v.x, y: v.y, k: v.k };
      }
    }
    if (typeof data.ink === 'string' && /^#[0-9a-f]{6}$/i.test(data.ink)) place.ink = data.ink;
    if (data.panels && typeof data.panels === 'object') {
      const p = data.panels as Partial<Panels>;
      place.panels = { navigator: p.navigator === true, comments: p.comments === true, versions: p.versions === true };
    }
    const sim = parseSimPlace(data.sim);
    if (sim) place.sim = sim;
  } catch {
    // Unreadable: start fresh.
  }
  return place;
}

export function loadPlace(views: readonly string[], from: StorageLike | null = storage()): SavedPlace {
  try {
    return parsePlace(from?.getItem(KEY) ?? null, views);
  } catch {
    return parsePlace(null, views);
  }
}

const timers = new WeakMap<StorageLike, ReturnType<typeof setTimeout>>();

/** Saves a moment later, so a pan does not write on every frame. */
export function savePlace(place: SavedPlace, to: StorageLike | null = storage()): void {
  if (!to) return;
  clearTimeout(timers.get(to));
  timers.set(to, setTimeout(() => {
    try {
      to?.setItem(KEY, JSON.stringify(place));
    } catch {
      // Full or blocked: the place holds for this page.
    }
  }, 250));
}
