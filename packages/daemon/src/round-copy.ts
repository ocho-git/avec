// A capture round's own copy of its version (docs/FAST-CAPTURE.md, "Rounds from a copy"). A round compiles from Avec's
// copy of the version's tree, never from the live folder, so a chat that keeps editing does not end it: it finishes
// under its own version, and the next round goes to the newest one. One copy per project, updated from one version's
// tree to the next by git (only what changed is written, the rest keeps its times), so builds in it stay incremental
// and hot reload compiles from its paths. Nothing is written into the project or its `.git`.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import type { Id, Lane } from '@avec/protocol';
import { avecGitAsync, gitForCopy } from './git.ts';
import { ensurePrivateDir, outputsIn, writeGit } from './tree.ts';

const safe = (id: Id) => id.replace(/[^A-Za-z0-9_-]/g, '_');

/** Where a project's round copy lives: Avec's own folder, private to this user. */
export function roundsDir(home: string): string { return join(home, 'rounds'); }

/** Whether a folder is a round copy (and not the live folder, nor a guarded project's approved copy). */
export function isRoundCopy(home: string, at: string): boolean { return at.startsWith(roundsDir(home) + '/'); }

/** Where a round builds the project's app: a folder of its own, so `avec build` (the live folder) and rounds never take turns rebuilding everything. */
export function roundDerived(home: string, laneId: Id): string { return join(home, 'derived', `${laneId}-round`); }

/**
 * Ignored folders of installed dependencies: linked from the live folder rather than copied (they are large, and a
 * build reads them). Every other file the project ignores (a local config, secrets, a generated source) is copied, so a
 * build that writes one writes the copy's, never the live project's.
 */
const LINKED = new Set(['node_modules', 'Pods', 'Carthage', 'vendor', 'bower_components', '.bundle']);

export class RoundCopies {
  readonly home: string;
  #locks = new Map<Id, Promise<unknown>>();
  constructor(home: string) { this.home = home; }

  /** The project's copy folder, whether or not it holds anything yet. */
  dir(laneId: Id): string { return join(roundsDir(this.home), safe(laneId)); }
  #index(laneId: Id): string { return join(roundsDir(this.home), `${safe(laneId)}.index`); }
  #marker(laneId: Id): string { return join(roundsDir(this.home), `${safe(laneId)}.tree`); }
  #ignored(laneId: Id): string { return join(roundsDir(this.home), `${safe(laneId)}.ignored.json`); }

  /** The tree the copy holds now, if it holds one. */
  tree(laneId: Id): string | undefined {
    try { return readFileSync(this.#marker(laneId), 'utf8').trim() || undefined; } catch { return undefined; }
  }

  /** The copy, if it holds a tree: what a round's builds and reloads compile from. */
  ready(laneId: Id): string | undefined { return this.tree(laneId) ? this.dir(laneId) : undefined; }

  /**
   * Where a round of this project compiles from: the copy, but never for a guarded project (it builds from its approved
   * copy) and never when a tree is asked for that the copy does not hold (then the live folder, checked as before).
   */
  rootFor(laneId: Id, guarded: boolean, tree?: string): string | undefined {
    if (guarded || (tree !== undefined && this.tree(laneId) !== tree)) return undefined;
    return this.ready(laneId);
  }

  /**
   * Brings the copy to `tree` (a version's tree, in Avec's git store of the project) and returns its folder. Only the
   * files that differ are written; the files the project ignores are brought up to the live folder's each time (copied,
   * or linked for dependency folders). Call only once that version may run now (the gate).
   */
  at(lane: Lane, tree: string): Promise<string> {
    return this.#lock(lane.id, async () => {
      const dir = this.dir(lane.id);
      await ensurePrivateDir(roundsDir(this.home));
      if (this.tree(lane.id) !== tree || !existsSync(dir)) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        // Mid-update the copy holds no version: the marker goes first and comes back only once it holds `tree`.
        rmSync(this.#marker(lane.id), { force: true });
        // Only Avec's git uses this index, one at a time (the lock): a lock file left by a git that was killed is stale.
        rmSync(`${this.#index(lane.id)}.lock`, { force: true });
        await avecGitAsync(lane.repoRoot, ['read-tree', '--reset', '-u', tree], { env: this.#env(lane.id), timeout: 120_000 });
        let git: ReturnType<typeof gitForCopy>;
        try { git = gitForCopy(lane.repoRoot); } catch { git = undefined; }
        await writeGit(dir, git);
      }
      // A tracked file a build changed in the copy is written back from the tree: the copy holds the version again.
      await avecGitAsync(lane.repoRoot, ['update-index', '-q', '--refresh'], { env: this.#env(lane.id), timeout: 120_000 }).catch(() => undefined);
      const clean = await avecGitAsync(lane.repoRoot, ['diff-files', '--quiet'], { env: this.#env(lane.id), timeout: 120_000 }).then(() => true, () => false);
      if (!clean) await avecGitAsync(lane.repoRoot, ['checkout-index', '-a', '-f'], { env: this.#env(lane.id), timeout: 120_000 });
      // Also when the tree is the same: a new `.env` or a fresh `pod install` is seen by the next round.
      await this.#syncIgnored(lane.repoRoot, lane.id, dir);
      writeFileSync(this.#marker(lane.id), tree, { mode: 0o600 });
      return dir;
    });
  }

  /** Runs `run` while the copy cannot change: no `at` starts until it ends. */
  hold<T>(laneId: Id, run: () => Promise<T>): Promise<T> { return this.#lock(laneId, run); }

  /**
   * Throws unless the copy still holds `tree`, every file of it as written (a build that changed a tracked file in the
   * copy is seen): the round's check, in place of the live folder's.
   */
  assert(lane: Lane, tree: string | undefined): Promise<void> {
    return this.#lock(lane.id, async () => {
      const moved = () => new Error('The round\'s copy moved on to a newer version. Waiting for the next round; the previous screens remain visible.');
      if (!tree || this.tree(lane.id) !== tree) throw moved();
      rmSync(`${this.#index(lane.id)}.lock`, { force: true });
      await avecGitAsync(lane.repoRoot, ['update-index', '-q', '--refresh'], { env: this.#env(lane.id), timeout: 120_000 }).catch(() => undefined);
      try { await avecGitAsync(lane.repoRoot, ['diff-files', '--quiet'], { env: this.#env(lane.id), timeout: 120_000 }); }
      catch { throw new Error('A file of this version changed in the round\'s copy (a build step wrote it). Its stills are not kept.'); }
    });
  }

  /** Removes a project's copy and its build folder: it retired or is gone. Links in it are removed, never followed. */
  remove(laneId: Id): void {
    for (const file of [this.#marker(laneId), this.#index(laneId), `${this.#index(laneId)}.lock`, this.#ignored(laneId)]) rmSync(file, { force: true });
    rmSync(this.dir(laneId), { recursive: true, force: true });
    rmSync(roundDerived(this.home, laneId), { recursive: true, force: true });
  }

  /** Removes the copy of every project not in `keep` (retired, gone, or never local); returns how many went. */
  tidy(keep: readonly Id[]): number {
    const kept = new Set(keep.map(safe));
    let names: string[] = [];
    try { names = readdirSync(roundsDir(this.home)); } catch { return 0; }
    // `<id>`, `<id>.index`, `<id>.index.lock`, `<id>.tree`, `<id>.ignored.json`: one project, whatever is left of it.
    const gone = new Set(names.map((n) => n.split('.')[0]!).filter((n) => n && !kept.has(n)));
    for (const name of gone) this.remove(name);
    return gone.size;
  }

  #env(laneId: Id): Record<string, string> { return { GIT_INDEX_FILE: this.#index(laneId), GIT_WORK_TREE: this.dir(laneId) }; }

  /**
   * Files the project ignores but a build may read: copied (or, for dependency folders, linked) from the live folder,
   * and removed again once the live folder no longer has them. Never through a folder of the copy that is a link.
   */
  async #syncIgnored(live: string, laneId: Id, dir: string): Promise<void> {
    let ignored: string[] = [];
    try { ignored = (await avecGitAsync(live, ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'], { work: true, maxBuffer: 64_000_000 })).split('\0').filter(Boolean); } catch { return; }
    const output = outputsIn(ignored);
    let before: string[] = [];
    try { before = JSON.parse(readFileSync(this.#ignored(laneId), 'utf8')) as string[]; } catch { /* none yet */ }
    // What the version itself holds stays as the tree wrote it: a tracked file, or a link the live folder has since made a folder.
    const tracked = new Set<string>();
    try {
      for (const path of (await avecGitAsync(live, ['ls-files', '-z'], { env: this.#env(laneId), maxBuffer: 64_000_000 })).split('\0')) {
        for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) tracked.add(path.slice(0, i));
        if (path) tracked.add(path);
      }
    } catch { return; }
    const now: string[] = [];
    for (const raw of ignored) {
      const rel = raw.replace(/\/+$/, '');
      const name = rel.split('/').at(-1)!;
      if (!rel || rel === '.git' || rel.startsWith('.git/') || rel.startsWith('.claude') || rel.startsWith('.avec/') || name === '.DS_Store' || name === 'xcuserdata' || output(rel, name)) continue;
      if (tracked.has(rel) || !insideCopy(dir, rel)) continue;
      now.push(rel);
      const from = join(live, rel), to = join(dir, rel);
      try {
        if (LINKED.has(name)) { linkTo(from, to); continue; }
        copyInto(from, to);
      } catch { /* left out: a build that needs it says so */ }
    }
    for (const rel of before) if (!now.includes(rel) && !tracked.has(rel) && insideCopy(dir, rel)) rmSync(join(dir, rel), { recursive: true, force: true });
    writeFileSync(this.#ignored(laneId), JSON.stringify(now), { mode: 0o600 });
  }

  #lock<T>(id: Id, fn: () => Promise<T>): Promise<T> {
    const run = (this.#locks.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.#locks.set(id, run.catch(() => undefined));
    return run;
  }
}

/** Whether `rel`'s folders in the copy are real folders of it (or not there yet): none is a link that leads elsewhere. Made as needed. */
function insideCopy(dir: string, rel: string): boolean {
  const parts = rel.split('/').slice(0, -1);
  let at = dir;
  for (const part of parts) {
    if (part === '..' || part === '.' || !part) return false;
    at = join(at, part);
    try {
      const s = lstatSync(at);
      if (s.isSymbolicLink() || !s.isDirectory()) return false;
    } catch {
      try { mkdirSync(at, { mode: 0o700 }); } catch { return false; }
    }
  }
  return true;
}

/** `to` as a link to `from`, unless it is that already. */
function linkTo(from: string, to: string): void {
  try { const s = lstatSync(to); if (s.isSymbolicLink() && readlinkSync(to) === from) return; rmSync(to, { recursive: true, force: true }); } catch { /* not there */ }
  symlinkSync(from, to);
}

/** A file, link or folder copied from the live folder, files whose size and time match left as they are. */
function copyInto(from: string, to: string): void {
  const s = lstatSync(from);
  let t: ReturnType<typeof lstatSync> | undefined;
  try { t = lstatSync(to); } catch { t = undefined; }
  if (s.isSymbolicLink()) {
    const target = readlinkSync(from);
    if (t?.isSymbolicLink() && readlinkSync(to) === target) return;
    if (t) rmSync(to, { recursive: true, force: true });
    symlinkSync(target, to);
    return;
  }
  if (s.isDirectory()) {
    if (t && (!t.isDirectory() || t.isSymbolicLink())) { rmSync(to, { recursive: true, force: true }); t = undefined; }
    if (!t) mkdirSync(to, { mode: s.mode & 0o777 });
    const names = new Set(readdirSync(from));
    for (const name of names) copyInto(join(from, name), join(to, name));
    for (const name of readdirSync(to)) if (!names.has(name)) rmSync(join(to, name), { recursive: true, force: true });
    return;
  }
  if (!s.isFile()) return;
  if (t?.isFile() && t.size === s.size && Math.abs(t.mtimeMs - s.mtimeMs) < 1) return;
  if (t) rmSync(to, { recursive: true, force: true });
  copyFileSync(from, to);
  utimesSync(to, s.atimeMs / 1000, s.mtimeMs / 1000);
}
