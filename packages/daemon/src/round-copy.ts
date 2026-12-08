// A capture round's own copy of its version (docs/FAST-CAPTURE.md, "Rounds from a copy"). A round compiles from Avec's
// copy of the version's tree, never from the live folder, so a chat that keeps editing does not end it: it finishes
// under its own version, and the next round goes to the newest one. One copy per project, updated from one version's
// tree to the next by git (only what changed is written, the rest keeps its times), so builds in it stay incremental
// and hot reload compiles from its paths. Nothing is written into the project or its `.git`.
import { constants, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { chmod, copyFile, lstat, mkdir, readdir, readlink, realpath, rm, symlink, utimes } from 'node:fs/promises';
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
/**
 * What the copy takes of ignored files at most, each round. Small files go first, so a cap only ever leaves out the bulk
 * (an old archive, a cache), never a config; what is left out is named on the round, once per change.
 */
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
  /** What the copy left out of the live folder's ignored files, as said on the round; and what was said last. */
  #leftOut = new Map<Id, string>();
  #notes = new Map<Id, string>();
  #said = new Map<Id, string>();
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
        try { await avecGitAsync(lane.repoRoot, ['read-tree', '--reset', '-u', tree], { env, timeout: 120_000 }); }
        catch (error) { throw plain('Avec could not bring the round\'s copy to this version', error); }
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
      if (!clean) {
        try { await avecGitAsync(lane.repoRoot, ['checkout-index', '-a', '-f'], { env, timeout: 120_000 }); }
        catch (error) { throw plain('Avec could not write this version\'s files into the round\'s copy again', error); }
      }
      // Also when the tree is the same: a new `.env` or a fresh `pod install` is seen by the next round.
      await this.#syncIgnored(lane, dir);
      // Removed meanwhile (the project retired): no marker for a folder that is gone.
      if (!existsSync(dir)) throw new Error('The round\'s copy was removed while it was made: the project retired.');
      writeFileSync(this.#marker(lane.id), tree, { mode: 0o600 });
      return dir;
    });
  }

  /** What the last `at` has to say about the copy, once each time it changes (ignored files left out), and then no more. */
  note(laneId: Id): string | undefined {
    const note = this.#notes.get(laneId);
    this.#notes.delete(laneId);
    return note;
  }

  /** Which ignored files the copy left out now, in a sentence: said again with a build that failed. */
  leftOut(laneId: Id): string | undefined { return this.#leftOut.get(laneId); }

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

  /**
   * Removes a project's copy and its build folder: it retired or is gone. Waits for a copy being made. Links in it are
   * removed, never followed; a folder made read-only is made writable first. Never throws.
   */
  remove(laneId: Id): Promise<void> {
    return this.#lock(laneId, async () => {
      for (const file of [this.#marker(laneId), this.#index(laneId), `${this.#index(laneId)}.lock`, this.#ignored(laneId)]) rmSync(file, { force: true });
      await removeTree(this.dir(laneId));
      await removeTree(roundDerived(this.home, laneId));
      this.#leftOut.delete(laneId); this.#notes.delete(laneId); this.#said.delete(laneId);
    }).catch((error) => { console.error(`${new Date().toISOString()} could not remove the round copy of ${laneId}: ${error instanceof Error ? error.message : error}`); });
  }

  /** Removes the copy of every project not in `keep` (retired, gone, or never local); returns how many went. Never throws. */
  async tidy(keep: readonly Id[]): Promise<number> {
    const kept = new Set(keep.map(safe));
    let names: string[] = [];
    try { names = readdirSync(roundsDir(this.home)); } catch { return 0; }
    // `<id>`, `<id>.index`, `<id>.index.lock`, `<id>.tree`, `<id>.ignored.json`: one project, whatever is left of it.
    const gone = new Set(names.map((n) => n.split('.')[0]!).filter((n) => n && !kept.has(n)));
    for (const name of gone) await this.remove(name);
    return gone.size;
  }

  #env(laneId: Id): Record<string, string> { return { GIT_INDEX_FILE: this.#index(laneId), GIT_WORK_TREE: this.dir(laneId) }; }

  #manifest(laneId: Id): string[] {
    try { return JSON.parse(readFileSync(this.#ignored(laneId), 'utf8')) as string[]; } catch { return []; }
  }

  /** Removes what is in the copy that the version does not track and was not copied from the live folder. */
  async #clean(lane: Lane, dir: string): Promise<void> {
    let extra: string[] = [];
    try { extra = (await avecGitAsync(lane.repoRoot, ['ls-files', '-z', '-o', '--directory'], { env: this.#env(lane.id), maxBuffer: 64_000_000, timeout: 120_000 })).split('\0').filter(Boolean); } catch { return; }
    const ours = new Set(this.#manifest(lane.id).map(fold));
    const copied = (rel: string) => { for (let p = rel; p; p = parentOf(p)) if (ours.has(fold(p))) return true; return false; };
    // Folders that hold something copied are entered: only what in them is not ours goes.
    const holds = new Set<string>();
    for (const rel of ours) for (let p = parentOf(rel); p; p = parentOf(p)) holds.add(p);
    const sweep = async (rel: string): Promise<void> => {
      if (rel === '.git' || rel.startsWith('.git/') || copied(rel) || !insideCopy(dir, rel)) return;
      if (holds.has(fold(rel))) {
        for (const child of await readdir(join(dir, rel)).catch(() => [] as string[])) await sweep(`${rel}/${child}`);
        return;
      }
      // A nested repository a build made (a package checkout) is listed as its folder: removed whole, links unlinked.
      try { await removeTree(join(dir, rel)); } catch (error) { throw plain(`Avec could not remove ${rel} from the round's copy`, error); }
    };
    for (const raw of extra) await sweep(raw.replace(/\/+$/, ''));
  }

  /**
   * Files the project ignores but a build may read: copied (or, for dependency folders, linked) from the live folder,
   * and removed again once the live folder no longer has them. Never over what the version tracks, never through a
   * folder of the copy that is a link, never another repository or project inside it, and within the caps: small
   * files first. Files it cannot read are left out and named; only a copy that cannot be written fails the round.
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
    const maxEntries = this.#options.maxEntries ?? IGNORED_MAX_ENTRIES, maxBytes = this.#options.maxBytes ?? IGNORED_MAX_BYTES;
    const scan: Scan = { live, tracked, lanes, items: [], unreadable: [], seen: 0, most: maxEntries * 5 };
    for (const raw of ignored) {
      const rel = raw.replace(/\/+$/, '');
      const name = rel.split('/').at(-1)!;
      if (!rel || rel.startsWith('.claude') || rel.startsWith('.avec/') || rel.split('/').some((part) => LEFT_OUT.has(part)) || output(rel, name)) continue;
      if (tracked.files.has(fold(rel))) continue;
      await look(scan, rel);
    }
    // Smallest first: a cap leaves out the bulk, never a config.
    scan.items.sort((a, b) => a.bytes - b.bytes || a.entries - b.entries || (a.rel < b.rel ? -1 : 1));
    let entries = 0, bytes = 0;
    const taken: Item[] = [], left: Item[] = [];
    for (const item of scan.items) {
      if (entries + item.entries <= maxEntries && bytes + item.bytes <= maxBytes) { taken.push(item); entries += item.entries; bytes += item.bytes; }
      else left.push(item);
    }
    const parents = new Set<string>();
    const now: string[] = [];
    for (const item of taken.sort((a, b) => (a.rel < b.rel ? -1 : 1))) {
      if (!(await insideCopyAsync(dir, item.rel, parents))) continue;
      const done = await place(scan, dir, item);
      if (done) now.push(item.rel);
    }
    const kept = new Set(now.map(fold));
    for (const rel of this.#manifest(lane.id)) {
      if (kept.has(fold(rel)) || isTracked(tracked, rel) || !insideCopy(dir, rel)) continue;
      try { await removeTree(join(dir, rel)); } catch (error) { throw plain(`Avec could not remove ${rel} from the round's copy`, error); }
    }
    // What was put, capped or not: the next version's clean keeps it, and the next sync starts from it.
    writeFileSync(this.#ignored(lane.id), JSON.stringify(now), { mode: 0o600 });
    const sentences: string[] = [];
    if (left.length || scan.seen > scan.most) {
      const names = [...new Set(left.sort((a, b) => b.bytes - a.bytes).map((i) => (i.kind === 'file' && parentOf(i.rel) ? `${parentOf(i.rel)}/` : i.rel)))];
      sentences.push(`This project ignores more files than a round copies (${maxEntries.toLocaleString('en')} entries, ${Math.round(maxBytes / 1024 / 1024)} MB): left out of the round's copy, largest first: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}${scan.seen > scan.most ? ', and more not looked at' : ''}.`);
    }
    if (scan.unreadable.length) sentences.push(`Avec could not read ${scan.unreadable.length === 1 ? 'an ignored file' : `${scan.unreadable.length} ignored files`}, left out of the round's copy: ${scan.unreadable.slice(0, 5).join(', ')}${scan.unreadable.length > 5 ? ` and ${scan.unreadable.length - 5} more` : ''}.`);
    const note = sentences.join(' ') || undefined;
    if (note) this.#leftOut.set(lane.id, note); else this.#leftOut.delete(lane.id);
    // Said once each time it changes.
    if (note && this.#said.get(lane.id) !== note) { this.#notes.set(lane.id, note); console.log(`${new Date().toISOString()} ${lane.title}: ${note}`); }
    if (note) this.#said.set(lane.id, note); else this.#said.delete(lane.id);
  }

  #lock<T>(id: Id, fn: () => Promise<T>): Promise<T> {
    const run = (this.#locks.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
    this.#locks.set(id, run.catch(() => undefined));
    return run;
  }
}

type Tracked = { files: Set<string>; dirs: Set<string> };
const isTracked = (tracked: Tracked, rel: string) => tracked.files.has(fold(rel)) || tracked.dirs.has(fold(rel));
/** One thing to bring into the copy: a file, an ignored link, or a dependency folder (its entries linked). */
type Item = { rel: string; kind: 'file' | 'link' | 'deps'; bytes: number; entries: number };
type Scan = { live: string; tracked: Tracked; lanes: Set<string>; items: Item[]; unreadable: string[]; seen: number; most: number };

const parentOf = (rel: string) => { const i = rel.lastIndexOf('/'); return i < 0 ? '' : rel.slice(0, i); };
const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
const gone = (error: unknown) => code(error) === 'ENOENT';
/** Errors that mean the copy itself cannot be written: these fail the round. Anything else leaves one file out. */
const broken = (error: unknown) => ['ENOSPC', 'EIO', 'EROFS', 'EDQUOT'].includes(code(error) ?? '');

/** What under `rel` in the live folder the copy would take: looked at only (lstat, readdir), nothing written. */
async function look(scan: Scan, rel: string): Promise<void> {
  if (++scan.seen > scan.most) return;
  const from = join(scan.live, rel), name = rel.split('/').at(-1)!;
  let s;
  try { s = await lstat(from); } catch (error) { if (!gone(error)) scan.unreadable.push(rel); return; }
  if (s.isSymbolicLink()) return void scan.items.push({ rel, kind: 'link', bytes: 0, entries: 1 });
  if (s.isFile()) return void scan.items.push({ rel, kind: 'file', bytes: s.size, entries: 1 });
  // A FIFO, a socket or a device: nothing a build reads as a file.
  if (!s.isDirectory()) return;
  // Another repository (a nested worktree's `.git` leads to the live one) or another project: never copied.
  if (scan.lanes.has(from) || existsSync(join(from, '.git'))) return;
  let names: string[];
  try { names = await readdir(from); } catch (error) { if (!gone(error)) scan.unreadable.push(`${rel}/`); return; }
  // A dependency folder the version tracks nothing in: its entries are linked, not copied.
  if (linked(name) && !scan.tracked.dirs.has(fold(rel))) return void scan.items.push({ rel, kind: 'deps', bytes: 0, entries: names.length + 1 });
  for (const child of names) {
    const childRel = `${rel}/${child}`;
    if (LEFT_OUT.has(child) || isOutput(childRel, child) || scan.tracked.files.has(fold(childRel))) continue;
    await look(scan, childRel);
  }
}

/** Puts one item into the copy. False when it was left out (it could not be read); throws only when the copy cannot be written. */
async function place(scan: Scan, dir: string, item: Item): Promise<boolean> {
  const from = join(scan.live, item.rel), to = join(dir, item.rel);
  try {
    if (item.kind === 'link') { await putLink(scan.live, dir, from, to); return true; }
    if (item.kind === 'deps') { await linkEntries(scan, item.rel, from, to); return true; }
    const s = await lstat(from);
    const t = await lstat(to).catch(() => undefined);
    if (t?.isFile() && t.size === s.size && Math.abs(t.mtimeMs - s.mtimeMs) < 1) return true;
    if (t) await removeTree(to);
    // A clone on APFS: no bytes are copied until one side changes.
    await copyFile(from, to, constants.COPYFILE_FICLONE);
    await utimes(to, s.atimeMs / 1000, s.mtimeMs / 1000);
    return true;
  } catch (error) {
    if (gone(error)) return false;
    if (broken(error)) throw unwritable(item.rel, error);
    scan.unreadable.push(item.rel);
    return false;
  }
}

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

/** `insideCopy` off the event loop, remembering the folders already found good. Folders are made 0700, whatever the live one's mode. */
async function insideCopyAsync(dir: string, rel: string, good: Set<string>): Promise<boolean> {
  const parts = rel.split('/').slice(0, -1);
  let at = dir, sub = '';
  for (const part of parts) {
    if (part === '..' || part === '.' || !part) return false;
    at = join(at, part); sub = sub ? `${sub}/${part}` : part;
    if (good.has(sub)) continue;
    const s = await lstat(at).catch(() => undefined);
    if (!s) { try { await mkdir(at, { mode: 0o700 }); } catch (error) { if (broken(error)) throw unwritable(rel, error); return false; } }
    else if (s.isSymbolicLink() || !s.isDirectory()) return false;
    good.add(sub);
  }
  return true;
}

/**
 * An ignored link: kept when it leads somewhere in the project, made relative so it leads to the copy's own entry
 * (an absolute link into the live project would carry a build's writes there). A link that leaves the project is left out.
 */
async function putLink(live: string, dir: string, from: string, to: string): Promise<void> {
  const target = await readlink(from);
  const abs = isAbsolute(target) ? target : resolve(dirname(from), target);
  let inside: string | undefined;
  for (const root of new Set([live, await realpath(live).catch(() => live)])) {
    const r = relative(root, abs);
    if (r === '' || (r !== '..' && !r.startsWith('../') && !isAbsolute(r))) inside = r;
  }
  if (inside === undefined) return void await removeTree(to);
  const want = relative(dirname(to), join(dir, inside)) || '.';
  const t = await lstat(to).catch(() => undefined);
  if (t?.isSymbolicLink() && (await readlink(to)) === want) return;
  if (t) await removeTree(to);
  await symlink(want, to);
}

/** A dependency folder: a real folder of the copy whose entries are links to the live folder's; never over what the version tracks. */
async function linkEntries(scan: Scan, rel: string, from: string, to: string): Promise<void> {
  let t = await lstat(to).catch(() => undefined);
  if (t && (t.isSymbolicLink() || !t.isDirectory())) { await removeTree(to); t = undefined; }
  if (!t) await mkdir(to, { mode: 0o700 });
  const names = await readdir(from);
  const live = new Set<string>();
  for (const name of names) {
    if (isTracked(scan.tracked, `${rel}/${name}`)) continue;
    live.add(name);
    const at = join(to, name), want = join(from, name);
    const s = await lstat(at).catch(() => undefined);
    if (s?.isSymbolicLink() && (await readlink(at)) === want) continue;
    if (s) await removeTree(at);
    await symlink(want, at);
  }
  for (const name of await readdir(to)) if (!live.has(name) && !isTracked(scan.tracked, `${rel}/${name}`)) await removeTree(join(to, name));
}

/** Removes an entry of the copy: a link is removed, never followed; a folder made read-only is made writable first. */
async function removeTree(path: string): Promise<void> {
  try { await rm(path, { recursive: true, force: true }); return; } catch (error) { if (code(error) !== 'EACCES' && code(error) !== 'EPERM' && code(error) !== 'ENOTEMPTY') throw error; }
  await writable(path);
  await rm(path, { recursive: true, force: true });
}
async function writable(path: string): Promise<void> {
  const s = await lstat(path).catch(() => undefined);
  if (!s?.isDirectory()) return;
  await chmod(path, 0o700).catch(() => undefined);
  for (const name of await readdir(path).catch(() => [] as string[])) await writable(join(path, name));
}

function unwritable(rel: string, error: unknown): Error {
  return plain(`Avec could not copy ${rel} into the round's copy`, error, 'free some disk space');
}
function plain(what: string, error: unknown, then = 'look at the daemon log'): Error {
  const why = code(error) ?? (error instanceof Error ? error.message.split('\n')[0] : String(error));
  return new Error(`${what} (${why}). The round did not run: ${then}.`);
}
