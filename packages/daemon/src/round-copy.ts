// A capture round's own copy of its version (docs/FAST-CAPTURE.md, "Rounds from a copy"). A round compiles from Avec's
// copy of the version's tree, never from the live folder, so a chat that keeps editing does not end it: it finishes
// under its own version, and the next round goes to the newest one. One copy per project, updated from one version's
// tree to the next by git (only what changed is written, the rest keeps its times), so builds in it stay incremental
// and hot reload compiles from its paths. Nothing is written into the project or its `.git`.
import { constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { copyFile, lstat, mkdir, readdir, readlink, realpath, rm, symlink, utimes } from 'node:fs/promises';
import type { Id, Lane } from '@avec/protocol';
import { avecGitAsync, gitForCopy } from './git.ts';
import { ensurePrivateDir, isOutput, outputsIn, writeGit } from './tree.ts';

const safe = (id: Id) => id.replace(/[^A-Za-z0-9_-]/g, '_');

/** Where a project's round copy lives: Avec's own folder, private to this user. */
export function roundsDir(home: string): string { return join(home, 'rounds'); }

/** Whether a folder is a round copy (and not the live folder, nor a guarded project's approved copy). */
export function isRoundCopy(home: string, at: string): boolean { return at.startsWith(roundsDir(home) + '/'); }

/** Where a round builds the project's app: a folder of its own, so `avec build` (the live folder) and rounds never take turns rebuilding everything. */
export function roundDerived(home: string, laneId: Id): string { return join(home, 'derived', `${laneId}-round`); }

/**
 * Ignored folders of installed dependencies, at any depth: a real folder in the copy whose entries link to the live
 * folder's (large, and a build reads them). Being a real folder, a path through it such as `Pods/../LocalPod` (a
 * development pod) leads into the copy, not the live project. Every other file the project ignores (a local config,
 * secrets, a generated source) is copied, so a build that writes one writes the copy's.
 */
const LINKED = new Set(['node_modules', 'Pods', 'Carthage', 'vendor', 'bower_components', '.bundle']);
const linked = (name: string) => LINKED.has(name) || name.endsWith('.xcframework');
/** Ignored folders no build of the app reads, at any depth: caches, outputs, other toolchains' environments. Beside `isOutput`. */
const LEFT_OUT = new Set(['.git', 'xcuserdata', '.DS_Store', 'target', '.gradle', '.dart_tool', '__pycache__', '.venv', 'venv', '.pytest_cache', '.mypy_cache', 'SourcePackages', '.swiftpm', '.idea', 'Index.noindex']);
/** What the copy takes of ignored files at most, each round: past it nothing more is copied or linked, and the round says so once. */
export const IGNORED_MAX_ENTRIES = 20_000, IGNORED_MAX_BYTES = 512 * 1024 * 1024;
/** Volumes on a Mac compare names without case by default: `gen.swift` and a tracked `Gen.swift` are one file. */
const fold = process.platform === 'darwin' ? (p: string) => p.toLowerCase() : (p: string) => p;

export type RoundCopyOptions = {
  /** Other projects' folders (lanes): never copied into a copy, wherever they sit. */
  lanes?: () => readonly string[];
  /** The caps (IGNORED_MAX_ENTRIES, IGNORED_MAX_BYTES). */
  maxEntries?: number;
  maxBytes?: number;
};

export class RoundCopies {
  readonly home: string;
  #locks = new Map<Id, Promise<unknown>>();
  #options: RoundCopyOptions;
  #notes = new Map<Id, string>();
  #told = new Set<Id>();
  constructor(home: string, options: RoundCopyOptions = {}) { this.home = home; this.#options = options; }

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
   * or linked for dependency folders). Call only once that version may run now (the gate). Off the event loop.
   */
  at(lane: Lane, tree: string): Promise<string> {
    return this.#lock(lane.id, async () => {
      const dir = this.dir(lane.id);
      const env = this.#env(lane.id);
      await ensurePrivateDir(roundsDir(this.home));
      if (this.tree(lane.id) !== tree || !existsSync(dir)) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        // Mid-update the copy holds no version: the marker goes first and comes back only once it holds `tree`.
        rmSync(this.#marker(lane.id), { force: true });
        // Only Avec's git uses this index, one at a time (the lock): a lock file left by a git that was killed is stale.
        rmSync(`${this.#index(lane.id)}.lock`, { force: true });
        await avecGitAsync(lane.repoRoot, ['read-tree', '--reset', '-u', tree], { env, timeout: 120_000 });
        let git: ReturnType<typeof gitForCopy>;
        try { git = gitForCopy(lane.repoRoot); } catch { git = undefined; }
        await writeGit(dir, git);
        // Files a build added to the copy (a generated source in a folder Xcode compiles whole) would be compiled into
        // this version too: what is neither the version's nor copied from the live folder goes.
        await this.#clean(lane, dir);
      }
      // A tracked file a build changed in the copy is written back from the tree: the copy holds the version again.
      await avecGitAsync(lane.repoRoot, ['update-index', '-q', '--refresh'], { env, timeout: 120_000 }).catch(() => undefined);
      const clean = await avecGitAsync(lane.repoRoot, ['diff-files', '--quiet'], { env, timeout: 120_000 }).then(() => true, () => false);
      if (!clean) await avecGitAsync(lane.repoRoot, ['checkout-index', '-a', '-f'], { env, timeout: 120_000 });
      // Also when the tree is the same: a new `.env` or a fresh `pod install` is seen by the next round.
      await this.#syncIgnored(lane, dir);
      writeFileSync(this.#marker(lane.id), tree, { mode: 0o600 });
      return dir;
    });
  }

  /** What the last `at` has to say about the copy once (it reached the cap on ignored files), and then no more. */
  note(laneId: Id): string | undefined {
    const note = this.#notes.get(laneId);
    this.#notes.delete(laneId);
    return note;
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

  #manifest(laneId: Id): string[] {
    try { return JSON.parse(readFileSync(this.#ignored(laneId), 'utf8')) as string[]; } catch { return []; }
  }

  /** Removes what is in the copy that the version does not track and was not copied from the live folder. */
  async #clean(lane: Lane, dir: string): Promise<void> {
    let extra: string[] = [];
    try { extra = (await avecGitAsync(lane.repoRoot, ['ls-files', '-z', '-o'], { env: this.#env(lane.id), maxBuffer: 64_000_000, timeout: 120_000 })).split('\0').filter(Boolean); } catch { return; }
    const ours = this.#manifest(lane.id);
    const from = (rel: string) => rel === '.git' || rel.startsWith('.git/') || ours.some((o) => rel === o || rel.startsWith(`${o}/`));
    for (const rel of extra) if (!from(rel) && insideCopy(dir, rel)) await rm(join(dir, rel), { force: true });
  }

  /**
   * Files the project ignores but a build may read: copied (or, for dependency folders, linked) from the live folder,
   * and removed again once the live folder no longer has them. Never over what the version tracks, never through a
   * folder of the copy that is a link, never another repository or project inside it, and at most the caps.
   */
  async #syncIgnored(lane: Lane, dir: string): Promise<void> {
    const live = lane.repoRoot;
    let ignored: string[] = [];
    try { ignored = (await avecGitAsync(live, ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory'], { work: true, maxBuffer: 64_000_000 })).split('\0').filter(Boolean); } catch { return; }
    // What the version itself holds stays as the tree wrote it: a tracked file, or a link the live folder has since made a folder.
    // Folders the version tracks files in are entered (an ignored file may sit beside them); its files are never written.
    const tracked: Tracked = { files: new Set(), dirs: new Set() };
    try {
      for (const path of (await avecGitAsync(live, ['ls-files', '-z'], { env: this.#env(lane.id), maxBuffer: 64_000_000 })).split('\0')) {
        if (!path) continue;
        for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) tracked.dirs.add(fold(path.slice(0, i)));
        tracked.files.add(fold(path));
      }
    } catch { return; }
    const output = outputsIn(ignored);
    const roots = new Set([live, await realpath(live).catch(() => live)]);
    const lanes = new Set<string>();
    for (const root of this.#options.lanes?.() ?? []) { lanes.add(root); lanes.add(await realpath(root).catch(() => root)); }
    for (const root of roots) lanes.delete(root);
    const walk: Walk = { live, roots, dir, tracked, lanes, entries: 0, bytes: 0, maxEntries: this.#options.maxEntries ?? IGNORED_MAX_ENTRIES, maxBytes: this.#options.maxBytes ?? IGNORED_MAX_BYTES };
    const before = this.#manifest(lane.id);
    const now: string[] = [];
    for (const raw of ignored) {
      const rel = raw.replace(/\/+$/, '');
      const name = rel.split('/').at(-1)!;
      if (!rel || rel.startsWith('.claude') || rel.startsWith('.avec/') || rel.split('/').some((part) => LEFT_OUT.has(part)) || output(rel, name)) continue;
      if (tracked.files.has(fold(rel)) || !insideCopy(dir, rel)) continue;
      now.push(rel);
      await put(walk, rel);
      if (walk.capped) break;
    }
    if (walk.capped) {
      // Past the cap the copy keeps what it has: nothing more is copied or linked, and nothing is removed.
      const note = `This project ignores more files than a round copies (${walk.capped}): the round's copy has only some of them. A build that needs the rest may fail.`;
      if (!this.#told.has(lane.id)) { this.#told.add(lane.id); this.#notes.set(lane.id, note); console.log(`${new Date().toISOString()} ${lane.title}: ${note}`); }
      return;
    }
    this.#told.delete(lane.id);
    const kept = new Set(now);
    for (const rel of before) if (!kept.has(rel) && !isTracked(tracked, rel) && insideCopy(dir, rel)) await rm(join(dir, rel), { recursive: true, force: true });
    writeFileSync(this.#ignored(lane.id), JSON.stringify(now), { mode: 0o600 });
  }

  #lock<T>(id: Id, fn: () => Promise<T>): Promise<T> {
    const run = (this.#locks.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.#locks.set(id, run.catch(() => undefined));
    return run;
  }
}

type Tracked = { files: Set<string>; dirs: Set<string> };
const isTracked = (tracked: Tracked, rel: string) => tracked.files.has(fold(rel)) || tracked.dirs.has(fold(rel));
type Walk = { live: string; roots: Set<string>; dir: string; tracked: Tracked; lanes: Set<string>; entries: number; bytes: number; maxEntries: number; maxBytes: number; capped?: string };

const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
const gone = (error: unknown) => code(error) === 'ENOENT';

/** Whether `rel`'s folders in the copy are real folders of it (or not there yet): none is a link that leads elsewhere. Made as needed. */
function insideCopy(dir: string, rel: string): boolean {
  const parts = rel.split('/').slice(0, -1);
  let at = dir;
  for (const part of parts) {
    if (part === '..' || part === '.' || !part) return false;
    at = join(at, part);
    let s;
    try { s = lstatSync(at); } catch {
      try { mkdirSync(at, { mode: 0o700 }); continue; } catch { return false; }
    }
    if (s.isSymbolicLink() || !s.isDirectory()) return false;
  }
  return true;
}

/** One entry of the live folder, as `rel`, brought into the copy. Throws, in plain words, when it cannot be written. */
async function put(walk: Walk, rel: string): Promise<void> {
  if (walk.capped) return;
  const from = join(walk.live, rel), to = join(walk.dir, rel), name = rel.split('/').at(-1)!;
  let s;
  try { s = await lstat(from); } catch (error) { if (gone(error)) return; throw unwritable(rel, error); }
  if (++walk.entries > walk.maxEntries) { walk.capped = `more than ${walk.maxEntries} entries`; return; }
  try {
    if (s.isSymbolicLink()) return await putLink(walk, from, to);
    if (s.isDirectory()) {
      // Another repository (a nested worktree's `.git` leads to the live one) or another project: never copied.
      if (walk.lanes.has(from) || existsSync(join(from, '.git'))) { if (!walk.tracked.dirs.has(fold(rel))) await remove(to); return; }
      if (linked(name)) return await linkEntries(walk, from, to);
      let t = await lstat(to).catch(() => undefined);
      if (t && (t.isSymbolicLink() || !t.isDirectory())) {
        // The version's own link or file stands there (the live folder made it a folder since): it stays.
        if (walk.tracked.files.has(fold(rel))) return;
        await remove(to); t = undefined;
      }
      if (!t) await mkdir(to, { mode: s.mode & 0o777 });
      const names = await readdir(from);
      const kept = new Set<string>();
      for (const child of names) {
        const childRel = `${rel}/${child}`;
        if (LEFT_OUT.has(child) || isOutput(childRel, child) || walk.tracked.files.has(fold(childRel))) continue;
        kept.add(child);
        await put(walk, childRel);
        if (walk.capped) return;
      }
      for (const child of await readdir(to)) if (!kept.has(child) && !isTracked(walk.tracked, `${rel}/${child}`)) await remove(join(to, child));
      return;
    }
    // A FIFO, a socket or a device: nothing a build reads as a file.
    if (!s.isFile()) return;
    walk.bytes += s.size;
    if (walk.bytes > walk.maxBytes) { walk.capped = `more than ${Math.round(walk.maxBytes / 1024 / 1024)} MB`; return; }
    const t = await lstat(to).catch(() => undefined);
    if (t?.isFile() && t.size === s.size && Math.abs(t.mtimeMs - s.mtimeMs) < 1) return;
    if (t) await remove(to);
    // A clone on APFS: no bytes are copied until one side changes.
    await copyFile(from, to, constants.COPYFILE_FICLONE);
    await utimes(to, s.atimeMs / 1000, s.mtimeMs / 1000);
  } catch (error) {
    if (gone(error)) return;
    throw unwritable(rel, error);
  }
}

/**
 * An ignored link: kept when it leads somewhere in the project, made relative so it leads to the copy's own entry
 * (an absolute link into the live project would carry a build's writes there). A link that leaves the project is left out.
 */
async function putLink(walk: Walk, from: string, to: string): Promise<void> {
  const target = await readlink(from);
  const abs = isAbsolute(target) ? target : resolve(dirname(from), target);
  let inside: string | undefined;
  for (const root of walk.roots) { const r = relative(root, abs); if (r && !r.startsWith('..') && !isAbsolute(r)) inside = r; else if (r === '') inside = ''; }
  if (inside === undefined) return void await remove(to);
  const want = relative(dirname(to), join(walk.dir, inside)) || '.';
  const t = await lstat(to).catch(() => undefined);
  if (t?.isSymbolicLink() && (await readlink(to)) === want) return;
  if (t) await remove(to);
  await symlink(want, to);
}

/** A dependency folder: a real folder of the copy whose entries are links to the live folder's. */
async function linkEntries(walk: Walk, from: string, to: string): Promise<void> {
  let t = await lstat(to).catch(() => undefined);
  if (t && (t.isSymbolicLink() || !t.isDirectory())) { await remove(to); t = undefined; }
  if (!t) await mkdir(to, { mode: 0o700 });
  const names = await readdir(from);
  for (const name of names) {
    if (++walk.entries > walk.maxEntries) { walk.capped = `more than ${walk.maxEntries} entries`; return; }
    const at = join(to, name), want = join(from, name);
    const s = await lstat(at).catch(() => undefined);
    if (s?.isSymbolicLink() && (await readlink(at)) === want) continue;
    if (s) await remove(at);
    await symlink(want, at);
  }
  const live = new Set(names);
  for (const name of await readdir(to)) if (!live.has(name)) await remove(join(to, name));
}

/** Removes an entry of the copy: a link is removed, never followed. */
async function remove(path: string): Promise<void> { await rm(path, { recursive: true, force: true }); }

function unwritable(rel: string, error: unknown): Error {
  return new Error(`Avec could not copy ${rel} into the round's copy (${code(error) ?? (error instanceof Error ? error.message : String(error))}). The round did not run: free some disk space, or check that file.`);
}
