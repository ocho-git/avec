// A repository with several checkouts on the canvas, by screen (docs/PLAN.md "Two people, one project", slice 3):
// each screen's base still, from the default branch's checkout, with a variant beside it from each checkout whose still
// differs. The lane filter picks this, every checkout's stills, or one checkout as it was before.
import { sameStills } from '@avec/protocol';
import { askedAnchor, baseFrameOf, baseHeadOf, baseLane, checkoutsOf, onDefaultBranch, commentsOf, differsFromBase, mayAskInstead, subjectKey, withoutInvisible, type Anchor, type CanvasState, type Frame, type Lane, type Thread, type VersionBase } from '@avec/protocol';
import { framesAsOf, framesOfVersion, mergeBoxes, type ChangeMarks } from './versions.ts';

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
    // Merged (slice 7): its variants leave the rows; the base shows its work, or will once it has captured it.
    if (filter === 'screens' && foldOf(state, other)) continue;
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
 * `from`: not measured against the commit the row's base is at now, so the line says so: against its Mac's own main
 * (`own`), or against the base before it moved on (`older`, until its Mac measures it again).
 */
export function distanceLine(lane: Lane, base: VersionBase | undefined, from: 'own' | 'older' | undefined = undefined): string {
  if (!base) return lane.branch;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const commits = [base.ahead ? `${base.ahead} ahead` : '', base.behind ? `${base.behind} behind` : ''].filter(Boolean).join(', ');
  const parts = [commits, base.files ? plural(base.files, 'file') : ''].filter(Boolean);
  const line = [lane.branch, parts.length ? parts.join(' · ') : lane.branch === base.branch ? 'up to date' : `same as ${base.branch}`];
  return [...line, ...(from === 'own' ? [`from own ${base.branch}`] : from === 'older' ? [`from an older ${base.branch}`] : [])].join(' · ');
}


/** Who a still in a repository's rows is from: undefined for the base's own, whose row it is. */
export interface Who { id: string; name: string; line: string }

/** For the rows' stills: whose each variant is, with its branch and distance; nothing for the base. */
export function whoOf(state: CanvasState, frame: Frame, ownerName: (id: string) => string): Who | undefined {
  const lane = state.lanes[frame.laneId];
  if (!lane?.repo || baseLane(state, lane.repo)?.id === lane.id) return undefined;
  const base = distanceOf(state, lane.id);
  // Not measured against where the base is now: its own main, which may be stale, or the base before it moved on.
  const head = baseHeadOf(state, lane.repo);
  const from = base && head && head !== base.commit ? (base.against === 'room' ? 'older' : 'own') : undefined;
  return { id: lane.owner, name: ownerName(lane.owner), line: distanceLine(lane, base, from) };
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

/**
 * Ask mine instead (slice 6): the viewer's own checkout to repeat a thread on someone else's checkout of the same
 * project, the opened one first when it is theirs. Null when the thread is on one of theirs already, is a note in empty
 * space (no screen to repeat it on), or they have no other checkout of that project. Never another person's lane: the
 * new thread is the asker's own, on their own lane, and only their own agent can be tagged in it.
 */
export function askMineLane(state: CanvasState, thread: Thread, owns: (lane: Lane) => boolean, openedLaneId?: string): Lane | null {
  const theirs = state.lanes[thread.anchor.laneId];
  if (!theirs?.repo || owns(theirs) || !thread.anchor.screenId) return null;
  const mine = Object.values(state.lanes)
    .filter((lane) => mayAskInstead(state, thread.id, lane.id, owns))
    .sort((a, b) => Number(b.id === openedLaneId) - Number(a.id === openedLaneId) || a.createdAt - b.createdAt);
  return mine[0] ?? null;
}

/**
 * Where the repeated thread points on the asker's checkout: rebuilt from that checkout's own map and stills, as the room
 * and the Mac rebuild it (protocol `askedAnchor`), so nothing the other thread's author typed into its anchor carries over.
 */
export function askMineAnchor(state: CanvasState, anchor: Anchor, laneId: string): Anchor {
  return askedAnchor(state, { ...anchor, laneId });
}

/**
 * The text a repeated thread starts with: the original's first comment, for the asker to read and change before
 * sending, without invisible formatting characters (`removed` says how many were taken out).
 */
export function askMineText(state: CanvasState, thread: Thread): { text: string; removed: number } {
  return withoutInvisible(commentsOf(state, thread.id)[0]?.text ?? '');
}

/** Threads repeated from this one on other checkouts, oldest first. */
export function askedInstead(state: CanvasState, threadId: string): Thread[] {
  return Object.values(state.threads).filter((t) => t.askedFrom === threadId).sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Fold on merge (slice 7): a checkout off the default branch whose work is all in a default branch, after it once had
 * work of its own (`workedOn`): measured 0 ahead with nothing uncommitted, or with every file it changed reading the
 * same there (`landed`: a squash or rebase merge). Only while the base checkout is itself clean at its default
 * branch's head (its own newest measure 0 ahead, 0 files): a base switched to someone's branch folds nothing.
 * `in-base`: the base was at the commit it was measured against, and has stills from that version or a later one.
 * `base-updating`: merged, but the base has no stills since that commit yet, or was never at it (merged on its Mac's
 * own main, which the base checkout has not pulled). Null keeps its variants.
 */
export type Fold = 'in-base' | 'base-updating';
export function foldOf(state: CanvasState, lane: Lane): Fold | null {
  if (!lane.repo || lane.retiredAt || onDefaultBranch(lane) || !state.workedOn?.[lane.id]) return null;
  const base = baseLane(state, lane.repo);
  if (!base || base.id === lane.id) return null;
  const own = distanceOf(state, base.id);
  if (!own || own.ahead !== 0 || own.files !== 0) return null;
  const d = distanceOf(state, lane.id);
  if (!d || !((d.ahead === 0 && d.files === 0) || d.landed)) return null;
  // The base's versions from the one at that commit on: a still in any of them shows the merged work.
  const ids = state.laneVersions[base.id] ?? [];
  let at = ids.findIndex((id) => state.versions[id]?.base?.head === d.commit);
  if (at < 0) return 'base-updating';
  // A commit of work already shown has no stills of its own: the version it shows the stills of counts from there.
  const shows = sameStills(state, ids[at]);
  at = Math.min(at, ...shows.map((id) => ids.indexOf(id)).filter((i) => i >= 0));
  return ids.slice(at).some((id) => framesOfVersion(state, id).length > 0) ? 'in-base' : 'base-updating';
}

/** For the rows of a repository: the screens where a merged checkout had a variant the base has not caught up with. */
export function foldNotes(state: CanvasState, lane: Lane | undefined): Map<string, string> {
  const notes = new Map<string, string>();
  if (!lane?.repo) return notes;
  for (const other of checkoutsOf(state, lane.repo)) {
    if (foldOf(state, other) !== 'base-updating') continue;
    for (const frame of framesAsOf(state, other.id)) if (differsFromBase(state, frame)) notes.set(frame.subject.screenId, 'Merged · base updating');
  }
  return notes;
}
