// Which repository a project is, so a canvas holds one repository's projects only. A Mac says it as a claim: the
// hashed ids of its repository's root commits, which every clone, fork and worktree of that repository shares and an
// unrelated repository cannot have by accident. A claim can only ever restrict (a link refused, a share stopped);
// it never grants anything a person with the right to share did not have already.

/** At most this many roots are kept or sent: a history that merged more unrelated ones is still told apart by these. */
export const MAX_REPO_ROOTS = 16;

export interface RepoClaim {
  /** sha256 hex of each root commit id, sorted. Empty: no commit yet, or a shallow clone whose roots are not known. */
  roots: string[];
  /** A shallow clone: its earliest commits are not its roots, so it cannot prove which repository it is. */
  shallow?: true;
}

/** What the room makes of a project's claim against a canvas's repository. */
export type RepoVerdict =
  /** The canvas has no repository yet. */
  | 'open'
  /** Same repository: a root in common (clones, forks, worktrees, merged histories). */
  | 'same'
  /** Another repository: no root in common. */
  | 'other'
  /** This project cannot say: no commit yet, a shallow clone, or a Mac too old to tell. */
  | 'unproven';

const HASH = /^[0-9a-f]{64}$/;

/** A claim from anywhere outside: well formed, or undefined. */
export function parseRepoClaim(value: unknown): RepoClaim | undefined {
  const v = value as { roots?: unknown; shallow?: unknown } | null;
  if (!v || typeof v !== 'object' || !Array.isArray(v.roots) || v.roots.length > MAX_REPO_ROOTS) return undefined;
  if (!v.roots.every((r) => typeof r === 'string' && HASH.test(r))) return undefined;
  if (v.shallow !== undefined && v.shallow !== true) return undefined;
  return { roots: [...new Set(v.roots as string[])].sort(), ...(v.shallow ? { shallow: true as const } : {}) };
}

/** A claim as one header value: `shallow` or the roots joined by commas; `none` for no commit yet. */
export function repoHeader(claim: RepoClaim): string {
  return claim.shallow ? 'shallow' : claim.roots.length ? claim.roots.join(',') : 'none';
}
export function parseRepoHeader(value: string | null | undefined): RepoClaim | undefined {
  if (!value) return undefined;
  if (value === 'shallow') return { roots: [], shallow: true };
  if (value === 'none') return { roots: [] };
  return parseRepoClaim({ roots: value.split(',') });
}

/** Whether a claim proves anything: roots read from a full history. */
export function provable(claim: RepoClaim | undefined): claim is RepoClaim {
  return !!claim && !claim.shallow && claim.roots.length > 0;
}

/** A project's claim (undefined: a Mac too old to send one) against a canvas's roots (undefined: none kept yet). */
export function repoVerdict(canvasRoots: readonly string[] | undefined, claim: RepoClaim | undefined): RepoVerdict {
  if (!canvasRoots?.length) return 'open';
  if (!provable(claim)) return 'unproven';
  return claim.roots.some((r) => canvasRoots.includes(r)) ? 'same' : 'other';
}

/** A canvas's roots after a link of the same repository: the union, so merged histories keep matching, bounded. */
export function joinRoots(canvasRoots: readonly string[] | undefined, claim: RepoClaim): string[] {
  return [...new Set([...(canvasRoots ?? []), ...claim.roots])].sort().slice(0, MAX_REPO_ROOTS);
}
