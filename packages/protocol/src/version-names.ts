// What a version is called: vX.y. X counts the lane's commits as Avec saw its HEAD move, y the changes since that
// commit; vX.0 is the commit itself. Worked out here from the log alone, so every Mac and the room give a version the
// same name, and no Mac can claim one: a version only says which commit its checkout was at when it was made.
import type { CanvasState } from './state.ts';
import type { Id, Version } from './records.ts';

export interface VersionName {
  /** The commit count, from 1. */
  major: number;
  /** Changes since that commit: 0 for the commit itself. */
  minor: number;
  /** `v12.3`. */
  text: string;
  /** A commit of work an earlier version already showed (same tree, nothing changed): that version, whose pictures it reuses. */
  sameAs?: Id;
}

/**
 * The commit a version was made at. `head` is said when it is made and never changes. Versions from before it (Avec
 * 0.5.2 and older) fall back to `commit`, then to the HEAD their measurement read (`base.head`), which is near it but
 * read a moment later, and for the newest version may be read again: their names are a close guess.
 */
const headOf = (v: Version): string | undefined => v.head ?? v.commit ?? v.base?.head;

const cache = new WeakMap<CanvasState, Map<Id, { seq: number; names: Map<Id, VersionName> }>>();

/** Every version of a lane, by id, with its name. */
export function versionNames(state: CanvasState, laneId: Id): Map<Id, VersionName> {
  let lanes = cache.get(state);
  if (!lanes) cache.set(state, (lanes = new Map()));
  const kept = lanes.get(laneId);
  if (kept && kept.seq === state.seq) return kept.names;
  const names = new Map<Id, VersionName>();
  const ordered = (state.laneVersions[laneId] ?? []).map((id) => state.versions[id]).filter((v): v is Version => v !== undefined)
    // By n, then id: a Mac that sent one n twice gets the same names everywhere, whatever order they arrived in.
    .sort((a, b) => a.n - b.n || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let major = 0, minor = 0, at: string | undefined, before: Version | undefined;
  for (const v of ordered) {
    const head = headOf(v);
    if (major === 0) { major = 1; minor = 0; }
    // HEAD moved since the version before: one step up, however many commits it moved by (a pull, a rebase).
    else if (head !== undefined && at !== undefined && head !== at) { major++; minor = 0; }
    else minor++;
    if (head !== undefined) at = head;
    const sameAs = before && minor === 0 && !v.files.length && v.tree === before.tree ? before.id : undefined;
    names.set(v.id, { major, minor, text: `v${major}.${minor}`, ...(sameAs ? { sameAs } : {}) });
    before = v;
  }
  lanes.set(laneId, { seq: state.seq, names });
  return names;
}

/**
 * The versions whose stills a version shows as its own: itself, then back through commits of work already shown
 * (`sameAs`), which never get stills of their own. "Has this version stills" asks of all of them.
 */
export function sameStills(state: CanvasState, versionId: Id | undefined): Id[] {
  const v = versionId ? state.versions[versionId] : undefined;
  if (!v) return versionId ? [versionId] : [];
  const names = versionNames(state, v.laneId);
  const ids = [v.id];
  for (let at = names.get(v.id)?.sameAs; at && !ids.includes(at); at = names.get(at)?.sameAs) ids.push(at);
  return ids;
}

/** A version's name, `v12.3`; '' for a version the canvas does not know. */
export function versionName(state: CanvasState, version: Version | Id | undefined): string {
  const v = typeof version === 'string' ? state.versions[version] : version;
  return v ? versionNames(state, v.laneId).get(v.id)?.text ?? '' : '';
}
