// One repository, several checkouts on one canvas (docs/PLAN.md "Two people, one project"): which checkout is the
// base, which stills are its, and which of another checkout's stills differ from it. The Mac that compares and the
// page that shows the rows read the same rules.
import { subjectKey, type Anchor, type Frame, type Id, type Lane } from './records.ts';
import type { CanvasState } from './state.ts';

/** The branches a repository's base is taken from. */
export const DEFAULT_BRANCHES = ['main', 'master', 'trunk'];

/**
 * The checkouts of one repository on the canvas (`Lane.repo`), without retired ones: first those the room has seen, in
 * the order it first saw them (`lane.seen`, the room's own time), then any it has not yet, by when they were made.
 * A lane's own `createdAt` is its Mac's word, so it orders only lanes the room has not dated.
 */
export function checkoutsOf(state: CanvasState, repo: string): Lane[] {
  // A date counts only on a default branch: a lane held off it by the room keeps one, but is listed by its own.
  const seen = (l: Lane) => (onDefaultBranch(l) ? state.seenAt?.[l.id] : undefined);
  return Object.values(state.lanes).filter((l) => l.repo === repo && !l.retiredAt).sort((a, b) => {
    const [x, y] = [seen(a), seen(b)];
    if (x !== undefined || y !== undefined) return x === undefined ? 1 : y === undefined ? -1 : x - y || (a.id < b.id ? -1 : 1);
    return a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
  });
}

/**
 * The repository's base checkout: the first on the default branch, whoever's Mac it is. It stays the base while it is
 * there, so rows do not jump between two checkouts of the same branch.
 */
export function baseLane(state: CanvasState, repo: string): Lane | undefined {
  // Where the room dates checkouts, only a dated one can be the base: an undated one is newer than any dated one.
  if (Object.keys(state.seenAt ?? {}).length) return checkoutsOf(state, repo).find((l) => onDefaultBranch(l) && state.seenAt?.[l.id] !== undefined);
  return checkoutsOf(state, repo).find((l) => DEFAULT_BRANCHES.includes(l.branch));
}

/** The commit the repository's base checkout is at, as its newest measured version says (`VersionBase.head`). */
export function baseHeadOf(state: CanvasState, repo: string): string | undefined {
  const base = baseLane(state, repo);
  const ids = base ? state.laneVersions[base.id] ?? [] : [];
  for (let i = ids.length - 1; i >= 0; i--) {
    const head = state.versions[ids[i]!]?.base?.head;
    if (head) return head;
  }
  return undefined;
}

/**
 * Whether a thread on `laneId` may say it was asked instead of `from` (Ask mine instead, slice 6): `from` is a thread
 * on another checkout of the same repository, and `laneId` is a checkout of it that `owns` says is the asker's own.
 * The link never points another person's agent at anything: the new thread is on the asker's lane alone.
 */
export function mayAskInstead(state: CanvasState, from: Id, laneId: Id, owns: (lane: Lane) => boolean): boolean {
  const original = state.threads[from];
  const theirs = state.lanes[original?.anchor.laneId ?? ''];
  const mine = state.lanes[laneId];
  if (!original || !theirs?.repo || !mine || mine.retiredAt || mine.id === theirs.id || mine.repo !== theirs.repo || !owns(mine)) return false;
  let asked = 0;
  for (const t of Object.values(state.threads)) if (t.askedFrom === from && ++asked >= MAX_ASKED_INSTEAD) return false;
  return true;
}

/** At most this many threads are asked instead of any one thread: the original's list stays a list. */
export const MAX_ASKED_INSTEAD = 20;

/**
 * Where an asked-instead thread points, rebuilt from the asker's own checkout: a screen and state only as its own map
 * names them, an element and a size only as its own stills of that screen have them, a web page only as a live page of
 * its own map's recipe and path, with no label. Nothing the other thread's author typed into its anchor carries over: those
 * words would reach the asker's agent as if the asker had chosen them.
 */
export function askedAnchor(state: CanvasState, anchor: Anchor): Anchor {
  const laneId = anchor.laneId;
  const out: Anchor = { laneId };
  if (anchor.appearance === 'light' || anchor.appearance === 'dark') out.appearance = anchor.appearance;
  const screen = state.maps[laneId]?.screens.find((s) => s.id === anchor.screenId);
  if (!screen) return out;
  out.screenId = screen.id;
  const st = screen.states.find((s) => s.id === anchor.stateId);
  if (st) out.stateId = st.id;
  const stills = Object.values(state.frames).filter((f) => f.laneId === laneId && f.subject.screenId === screen.id);
  if (anchor.element !== undefined && stills.some((f) => f.regions.some((r) => r.identifier === anchor.element))) out.element = anchor.element;
  if (anchor.size !== undefined && stills.some((f) => f.subject.size === anchor.size)) out.size = anchor.size;
  if (anchor.web && st?.web) {
    // The page as its own map says it, not the path the other thread's author sent: numbers only carry over.
    const { viewport, scroll, rect } = anchor.web;
    out.web = { path: st.web.path, viewport, scroll, rect, mode: 'live' };
  }
  return out;
}

/** The base's newest still of each subject. */
export function baseFrames(state: CanvasState, repo: string): Map<string, Frame> {
  const base = baseLane(state, repo);
  const out = new Map<string, Frame>();
  for (const [key, id] of Object.entries(base ? state.current[base.id] ?? {} : {})) {
    const frame = state.frames[id];
    if (frame) out.set(key, frame);
  }
  return out;
}

/** A checkout that may be a repository's base: of a repository, on a default branch, not retired. */
export function onDefaultBranch(lane: Lane): boolean {
  return !!lane.repo && !lane.retiredAt && DEFAULT_BRANCHES.includes(lane.branch);
}

/** The base still a checkout's still is compared with: the base's newest of the same subject. */
export function baseFrameOf(state: CanvasState, frame: Frame): Frame | undefined {
  const lane = state.lanes[frame.laneId];
  if (!lane?.repo) return undefined;
  const base = baseLane(state, lane.repo);
  if (!base || base.id === lane.id) return undefined;
  return state.frames[state.current[base.id]?.[subjectKey(frame.subject)] ?? ''];
}

/**
 * Whether a checkout's still adds a variant to its row: it is not the base's, and it differs from the base still of its
 * subject, or there is none, or its Mac has not compared it with the base it has now (an older Mac never does).
 */
export function differsFromBase(state: CanvasState, frame: Frame): boolean {
  const lane = state.lanes[frame.laneId];
  if (!lane?.repo || baseLane(state, lane.repo)?.id === lane.id) return false;
  const base = baseFrameOf(state, frame);
  if (!base) return true;
  if (base.image.hash === frame.image.hash) return false;
  const said = state.compared?.[frame.id];
  if (!said || said.baseFrameId !== base.id) return true;
  // Unknown regions (`null`): the pixels alone say.
  return said.ratio > SAME_RATIO || (said.moved?.length ?? 0) > 0;
}

/**
 * Up to this share of pixels may differ and the screen still counts as the same: one in ten thousand, a few stray
 * pixels of anti-aliasing or a blinking caret, never a changed word (a short word on a phone still is about 1 in 1000).
 */
export const SAME_RATIO = 0.0001;

/** The element regions in one still and not the other, or in both at different places (more than a point apart). */
export function movedRegions(a: Frame['regions'], b: Frame['regions']): string[] {
  const at = (list: Frame['regions']) => new Map(list.flatMap((r) => (r.identifier ? [[r.identifier, r.frame] as const] : [])));
  const [x, y] = [at(a), at(b)];
  const moved = new Set<string>();
  for (const [id, r] of x) {
    const s = y.get(id);
    if (!s || Math.abs(r.x - s.x) > 1 || Math.abs(r.y - s.y) > 1 || Math.abs(r.width - s.width) > 1 || Math.abs(r.height - s.height) > 1) moved.add(id);
  }
  for (const id of y.keys()) if (!x.has(id)) moved.add(id);
  return [...moved].sort();
}

/** The ids of every still in a repository whose row comparison may change when this one comes: the base's own. */
export function isBaseFrame(state: CanvasState, frame: Frame): boolean {
  const lane = state.lanes[frame.laneId];
  return !!lane?.repo && baseLane(state, lane.repo)?.id === lane.id;
}
