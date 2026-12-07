// A repository with several checkouts on the canvas, by screen (docs/PLAN.md "Two people, one project", slice 3):
// each screen's base still, from the default branch's checkout, with a variant beside it from each checkout whose still
// differs. The lane filter picks this, every checkout's stills, or one checkout as it was before.
import { baseFrameOf, baseLane, checkoutsOf, differsFromBase, subjectKey, type CanvasState, type Frame, type Lane, type VersionBase } from '@avec/protocol';
import { framesAsOf, mergeBoxes, type ChangeMarks } from './versions.ts';

/** `screens`: the base and what differs from it; `all`: every checkout's stills; `one`: the opened checkout alone. */
export type CheckoutFilter = 'screens' | 'all' | 'one';

export const CHECKOUT_FILTERS: readonly { value: CheckoutFilter; label: string }[] = [
  { value: 'screens', label: 'By screen' },
  { value: 'all', label: 'All checkouts' },
  { value: 'one', label: 'This checkout' },
];

/** The other checkouts of the opened one's repository, when there are any: the filter shows only then. */
export function sharedCheckouts(state: CanvasState, lane: Lane | undefined): Lane[] {
  return lane?.repo ? checkoutsOf(state, lane.repo) : [];
}

/**
 * The stills of a repository's rows, base first: the base checkout's newest of each subject, then each other
 * checkout's that differ (`screens`) or all of them (`all`); whose each is shows as a face and a line (`whoOf`), not in
 * its title. Undefined for `one`, or when the
 * opened checkout has no other on the canvas: today's view of the one checkout.
 */
export function checkoutFrames(state: CanvasState, lane: Lane | undefined, filter: CheckoutFilter): Frame[] | undefined {
  if (filter === 'one' || !lane?.repo) return undefined;
  const all = checkoutsOf(state, lane.repo);
  if (all.length < 2) return undefined;
  const base = baseLane(state, lane.repo);
  const out: Frame[] = base ? framesAsOf(state, base.id) : [];
  for (const other of all) {
    if (other.id === base?.id) continue;
    for (const frame of framesAsOf(state, other.id)) {
      if (filter === 'screens' && !differsFromBase(state, frame)) continue;
      out.push(frame);
    }
  }
  return out;
}

/**
 * A repository's rows with this checkout's live pages: each of its stills swapped in place for its live page, and a
 * page of a screen no row has yet at the end. Other checkouts' stills are left as they are, and a screen this
 * checkout matches the base on stays the base's alone.
 */
export function liveAmong(rows: Frame[], laneId: string, live: Frame[]): Frame[] {
  const key = (f: Frame) => subjectKey(f.subject);
  const byKey = new Map(live.map((f) => [key(f), f]));
  const out = rows.map((f) => (f.laneId === laneId ? byKey.get(key(f)) ?? f : f));
  const placed = new Set(rows.map(key));
  return [...out, ...live.filter((f) => !placed.has(key(f)))];
}

/** How far a checkout's newest version is from its Mac's default branch, as its Mac said (`Version.base`). */
export function distanceOf(state: CanvasState, laneId: string): VersionBase | undefined {
  const ids = state.laneVersions[laneId] ?? [];
  for (let i = ids.length - 1; i >= 0; i--) {
    const base = state.versions[ids[i]!]?.base;
    if (base) return base;
  }
  return undefined;
}

/**
 * A variant's line under its picture: its branch and how far it is from the base, in the fewest words.
 * "send-redesign · 3 ahead, 1 behind · 4 files"; "main · up to date"; just the branch when its Mac did not say.
 * `ownMain`: measured against its Mac's own main, which is not the commit the row's base is at, so the line says so.
 */
export function distanceLine(lane: Lane, base: VersionBase | undefined, ownMain = false): string {
  if (!base) return lane.branch;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const commits = [base.ahead ? `${base.ahead} ahead` : '', base.behind ? `${base.behind} behind` : ''].filter(Boolean).join(', ');
  const parts = [commits, base.files ? plural(base.files, 'file') : ''].filter(Boolean);
  const line = [lane.branch, parts.length ? parts.join(' · ') : lane.branch === base.branch ? 'up to date' : `same as ${base.branch}`];
  return [...line, ...(ownMain ? [`from own ${base.branch}`] : [])].join(' · ');
}

/** The commit the room's base checkout is at, as its own newest measured version says. */
export function baseHead(state: CanvasState, repo: string): string | undefined {
  const base = baseLane(state, repo);
  return base ? distanceOf(state, base.id)?.head : undefined;
}

/** Who a still in a repository's rows is from: undefined for the base's own, whose row it is. */
export interface Who { id: string; name: string; line: string }

/** For the rows' stills: whose each variant is, with its branch and distance; nothing for the base. */
export function whoOf(state: CanvasState, frame: Frame, ownerName: (id: string) => string): Who | undefined {
  const lane = state.lanes[frame.laneId];
  if (!lane?.repo || baseLane(state, lane.repo)?.id === lane.id) return undefined;
  const base = distanceOf(state, lane.id);
  // Not measured against the room's base, and the base is somewhere else: its own main may be stale, so said.
  const head = baseHead(state, lane.repo);
  const ownMain = !!base && base.against !== 'room' && !!head && head !== base.commit;
  return { id: lane.owner, name: ownerName(lane.owner), line: distanceLine(lane, base, ownMain) };
}

/** The faces of a row: each person with a variant in it, once, in the order their variants come. */
export function rowFaces(who: (Who | undefined)[]): Who[] {
  const seen = new Set<string>();
  return who.filter((w): w is Who => !!w && !seen.has(w.id) && !!seen.add(w.id));
}

/** A variant against its row's base (slice 5): the base's still, who each side is, and where they differ. */
export interface BaseCompare {
  before: Frame;
  /** The base side: "Jip · main". */
  label: string;
  /** The variant side: "Anna · anna/port". */
  after: string;
  /** Where its Mac found them different, merged as a version's before and after are; none until it has compared. */
  marks: ChangeMarks;
  /** Its Mac has not compared it with this base still yet: no boxes, said instead. */
  unknown: boolean;
}

/** A variant in a repository's rows against the base still of its screen; null for the base's own stills or a match. */
export function compareWithBase(state: CanvasState, frame: Frame, ownerName: (id: string) => string): BaseCompare | null {
  const lane = state.lanes[frame.laneId];
  const base = lane?.repo ? baseLane(state, lane.repo) : undefined;
  const before = baseFrameOf(state, frame);
  if (!lane || !base || !before || !differsFromBase(state, frame)) return null;
  const said = state.compared?.[frame.id];
  const known = said?.baseFrameId === before.id;
  const size = { width: frame.image.width / (frame.image.scale || 1), height: frame.image.height / (frame.image.scale || 1) };
  return {
    before,
    label: `${ownerName(base.owner)} · ${base.branch}`,
    after: `${ownerName(lane.owner)} · ${lane.branch}`,
    marks: known ? mergeBoxes(said.boxes, size) : { boxes: [], most: false },
    unknown: !known,
  };
}
