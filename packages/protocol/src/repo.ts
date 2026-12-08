// Which repository a project is, so a canvas holds one repository's projects only. A Mac says it as a claim: the
// hashed ids of its repository's root commits, which every clone, fork and worktree of that repository shares and an
// unrelated repository cannot have by accident. A claim can only ever restrict (a link refused, a share stopped);
// it never grants anything a person with the right to share did not have already.

/** At most this many roots are kept or sent: a history that merged more unrelated ones is still told apart by these. */
export const MAX_REPO_ROOTS = 16;
/** At most this many roots in a claim of every local branch and tag (`x-avec-repo-all`): a project, not one checkout. */
export const MAX_ALL_ROOTS = 64;

export interface RepoClaim {
  /**
   * sha256 hex of each root commit id, sorted; always the root its HEAD's first-parent line starts from, when it has
   * more than the cap. Empty: no commit yet, a shallow clone, or a history that could not be read.
   */
  roots: string[];
  /** A shallow clone: its earliest commits are not its roots, so it cannot prove which repository it is. */
  shallow?: true;
  /** The Mac could not read its history (git too slow, HEAD unreadable): it says so, rather than sending nothing. */
  unknown?: true;
}

/** What the room makes of a project's claim against a canvas's repository. */
export type RepoVerdict =
  /** The canvas has no repository yet. */
  | 'open'
  /** Same repository: a root in common (clones, forks, worktrees, merged histories). */
  | 'same'
  /** Another repository: no root in common. */
  | 'other'
  /** This project cannot say: no commit yet, a shallow clone, a history it could not read, or a Mac too old to tell. */
  | 'unproven';

const HASH = /^[0-9a-f]{64}$/;

/** A claim from anywhere outside: well formed, or undefined. */
export function parseRepoClaim(value: unknown, max = MAX_REPO_ROOTS): RepoClaim | undefined {
  const v = value as { roots?: unknown; shallow?: unknown; unknown?: unknown } | null;
  if (!v || typeof v !== 'object' || !Array.isArray(v.roots) || v.roots.length > max) return undefined;
  if (!v.roots.every((r) => typeof r === 'string' && HASH.test(r))) return undefined;
  if (v.shallow !== undefined && v.shallow !== true) return undefined;
  if (v.unknown !== undefined && v.unknown !== true) return undefined;
  if (v.unknown) return { roots: [], unknown: true };
  return { roots: [...new Set(v.roots as string[])].sort(), ...(v.shallow ? { shallow: true as const } : {}) };
}

/** A claim as one header value: `shallow`, `unknown`, or the roots joined by commas; `none` for no commit yet. */
export function repoHeader(claim: RepoClaim): string {
  return claim.unknown ? 'unknown' : claim.shallow ? 'shallow' : claim.roots.length ? claim.roots.join(',') : 'none';
}
export function parseRepoHeader(value: string | null | undefined, max = MAX_REPO_ROOTS): RepoClaim | undefined {
  if (!value) return undefined;
  if (value === 'shallow') return { roots: [], shallow: true };
  if (value === 'unknown') return { roots: [], unknown: true };
  if (value === 'none') return { roots: [] };
  return parseRepoClaim({ roots: value.split(',') }, max);
}

/** A canvas's kept roots, as stored: valid hashes, in the order kept (its first roots first). */
export function parseRoots(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_REPO_ROOTS || !value.every((r) => typeof r === 'string' && HASH.test(r))) return undefined;
  return [...new Set(value as string[])];
}

/** Whether a claim proves anything: roots read from a full history. */
export function provable(claim: RepoClaim | undefined): claim is RepoClaim {
  return !!claim && !claim.shallow && !claim.unknown && claim.roots.length > 0;
}

/** A project's claim (undefined: a Mac too old to send one) against a canvas's roots (undefined: none kept yet). */
export function repoVerdict(canvasRoots: readonly string[] | undefined, claim: RepoClaim | undefined): RepoVerdict {
  if (!canvasRoots?.length) return 'open';
  if (!provable(claim)) return 'unproven';
  return claim.roots.some((r) => canvasRoots.includes(r)) ? 'same' : 'other';
}

/**
 * Whether a project whose checkout is another history (a gh-pages branch) is still this canvas's: a root in common
 * between the canvas and any of the project's local branches and tags. Only ever holds a share, never lets one in.
 */
export function related(canvasRoots: readonly string[] | undefined, all: RepoClaim | undefined): boolean {
  return !!canvasRoots?.length && provable(all) && all.roots.some((r) => canvasRoots.includes(r));
}

/**
 * A canvas's roots after its owner links a project of the same repository: the union, so merged histories keep
 * matching. The canvas's own roots always stay, first and in their order; new ones join only while there is room, so
 * a history with more roots than the cap can never push out the one the canvas was made from.
 */
export function joinRoots(canvasRoots: readonly string[] | undefined, claim: RepoClaim): string[] {
  const out = [...new Set(canvasRoots ?? [])].slice(0, MAX_REPO_ROOTS);
  for (const root of claim.roots) if (out.length < MAX_REPO_ROOTS && !out.includes(root)) out.push(root);
  return out;
}
