// A project's whole folder as one hash, and a private copy of it that only Avec writes.
//
// While a project is guarded (runs.ts), what builds and serves is a copy of it in Avec's own folder, never the live
// folder a chat keeps writing. The copy is kept per lane at one path, so Xcode's and the dev server's caches keyed on
// that path stay warm, and brought up to date in place: changed files are cloned again (APFS clones: no bytes copied),
// removed ones deleted. Its hash covers every file in it, ignored ones and installed packages included, and is
// compared with the approved hashes right before a process starts there.
//
// What a hash covers: every folder, file and link under the root, by path, kind, permission bits and content (a
// link: the text it points to), except `.git` (a checkout's own git folder, at any depth) and folders that are lanes
// of their own (worktrees inside the project). The copy's own `.git` is written by Avec (`writeGit`) and hashed.
// The per-file cache keys each file by device, inode, size, mtime and ctime (nanoseconds): a hint only. Any of them
// different and the file is read again; ctime is not something a process can set back.
import type { Change } from '@avec/protocol';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, type BigIntStats } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, posix, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { lowered } from './priority.ts';

export type Kind = 'dir' | 'file' | 'link';
export interface Entry { kind: Kind; perm: number; key: string }
/** One file's identity on disk: device, inode, size, mtime, ctime. Equal keys: the same bytes, as far as a hint goes. */
const keyOf = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
const kindOf = (s: BigIntStats): Kind | undefined => (s.isDirectory() ? 'dir' : s.isFile() ? 'file' : s.isSymbolicLink() ? 'link' : undefined);

/**
 * Paths left out. `git`: which `.git` entries (a checkout's own git folder) are skipped: all of them (the live
 * folder), only the copy's own at its root (bringing the copy up to date: one planted deeper is removed), or none (the
 * copy's hash). `folders`: lanes of their own inside the project, relative to its root.
 */
export interface Skip {
  git?: 'all' | 'root' | 'none'; folders?: readonly string[]; /** Only this entry at the root. */ only?: string;
  /**
   * Leave out what builds and servers write (`outputsIn`): never copied from the live folder, never hashed, never
   * removed from the copy by a sync. `found`: each such folder met, relative to the root.
   */
  outputs?: (rel: string, name: string) => boolean;
  found?: string[];
}

/**
 * Folders builds and dev servers write into: caches and output. A guarded build starts from clean ones of its own in
 * the copy, never from the live folder's (which a chat could have poisoned), and what it writes there is never part of
 * the tree the owner approves, so a running server does not change what it is checked against.
 */
const OUTPUT_ANYWHERE = new Set(['.next', '.turbo', '.svelte-kit', '.nuxt', '.output', '.parcel-cache', '.angular', '.expo', '.vercel', '.netlify', '.wrangler', '.astro', '.cache', 'DerivedData', '.build']);
const OUTPUT_OUTSIDE_PACKAGES = new Set(['dist', 'build', 'out', 'coverage']);
export function isOutput(rel: string, name: string): boolean {
  if (OUTPUT_ANYWHERE.has(name)) return true;
  if (/(?:^|\/)node_modules\/\.(?:vite|vite-temp|cache|vitest)$/.test(rel)) return true;
  if (!OUTPUT_OUTSIDE_PACKAGES.has(name)) return false;
  const parts = rel.split('/');
  return !parts.includes('node_modules') && !parts.includes('Pods');
}
/**
 * Which folders are output in a project: a known output name that git ignores there (`ignored`: the project's ignored
 * paths, as `git ls-files -o -i --directory` lists them). A tracked folder, or one git would add, is never output: a
 * `build/` of source is the project's own.
 */
export function outputsIn(ignored: readonly string[]): (rel: string, name: string) => boolean {
  const set = new Set(ignored.map((p) => p.replace(/\/+$/, '')));
  return (rel, name) => {
    if (!isOutput(rel, name)) return false;
    for (let p = rel; p; p = parentOf(p)) if (set.has(p)) return true;
    return false;
  };
}
function skipped(rel: string, name: string, skip: Skip): boolean {
  if (skip.only !== undefined && !rel.includes('/') && rel !== skip.only) return true;
  if (skip.outputs?.(rel, name)) { skip.found?.push(rel); return true; }
  if (name === '.git' && (skip.git ?? 'all') !== 'none' && (skip.git !== 'root' || rel === '.git')) return true;
  return !!skip.folders?.includes(rel);
}

/** At most `n` of these at once. */
function limiter(n: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (fn) => {
    if (active >= n) await new Promise<void>((r) => waiting.push(r));
    active++;
    try { return await fn(); } finally { active--; waiting.shift()?.(); }
  };
}

/**
 * Every entry under `root`, links never followed. A folder or file that cannot be read fails the walk: what Avec
 * cannot read it cannot vouch for.
 */
export async function walk(root: string, skip: Skip = {}): Promise<Map<string, Entry>> {
  const out = new Map<string, Entry>();
  const limit = limiter(64);
  const visit = async (dir: string): Promise<void> => {
    const names = await limit(() => readdir(dir ? join(root, dir) : root));
    const folders: string[] = [];
    await Promise.all(names.map(async (name) => {
      const rel = dir ? `${dir}/${name}` : name;
      if (skipped(rel, name, skip)) return;
      const s = await limit(() => lstat(join(root, rel), { bigint: true }));
      const kind = kindOf(s);
      if (!kind) return; // A socket or a pipe: nothing a build reads as a file, and never copied.
      out.set(rel, { kind, perm: Number(s.mode & 0o777n), key: keyOf(s) });
      if (kind === 'dir') folders.push(rel);
    }));
    await Promise.all(folders.map(visit));
  };
  await visit('');
  return out;
}

async function digestOf(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Runs `fn` over `items`, `n` at a time. */
async function pool<T>(items: readonly T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]!); }));
}

/** What a hash read: every path with its digest (a file's content, a link's text, `dir` for a folder). */
export interface Hashed { hash: string; files: Map<string, string>; read: number; bytes: number }

interface Cache { v: 1; files: Record<string, [string, string]> }
async function readCache(path: string | undefined): Promise<Map<string, [string, string]>> {
  if (!path) return new Map();
  try {
    const kept = JSON.parse(await readFile(path, 'utf8')) as Cache;
    return kept.v === 1 && kept.files && typeof kept.files === 'object' ? new Map(Object.entries(kept.files)) : new Map();
  } catch { return new Map(); }
}

/**
 * The hash of everything under `root`. `cachePath`: a file in Avec's folder remembering each file's digest by its key;
 * any difference reads the file again, and an unreadable cache is an empty one. A file changed within the last second
 * is not remembered (its next change could keep the same times).
 */
export async function hashTree(root: string, cachePath?: string, skip: Skip = {}, known?: Map<string, Entry>): Promise<Hashed> {
  const wallNs = BigInt(Date.now()) * 1_000_000n;
  const entries = known ?? await walk(root, skip);
  const cache = await readCache(cachePath);
  const files = new Map<string, string>();
  const keep: Record<string, [string, string]> = {};
  let read = 0, bytes = 0;
  const paths = [...entries.keys()].sort();
  await pool(paths, 32, async (rel) => {
    const e = entries.get(rel)!;
    // A mode other than the usual rides along, so a file made executable shows on the card as changed.
    const mode = e.perm === (e.kind === 'dir' ? 0o755 : 0o644) ? '' : ` mode ${e.perm.toString(8)}`;
    if (e.kind === 'dir') return void files.set(rel, `dir${mode}`);
    if (e.kind === 'link') return void files.set(rel, `link:${await readlink(join(root, rel))}`);
    const hit = cache.get(rel);
    let digest: string;
    if (hit && hit[0] === e.key) digest = hit[1];
    else {
      digest = await digestOf(join(root, rel));
      // Read again after hashing: a file that changed while it was read is read once more, never half-remembered.
      const after = keyOf(await lstat(join(root, rel), { bigint: true }));
      if (after !== e.key) throw new Error(`${rel} changed while Avec read it.`);
      read++;
      bytes += Number(e.key.split(':')[2]);
    }
    files.set(rel, `${digest}${mode}`);
    const ctime = BigInt(e.key.split(':')[4]!);
    if (wallNs - ctime > 1_000_000_000n) keep[rel] = [e.key, digest];
  });
  const hash = createHash('sha256');
  for (const rel of paths) hash.update(`${entries.get(rel)!.kind}\0${entries.get(rel)!.perm.toString(8)}\0${rel}\0${files.get(rel)}\n`);
  if (cachePath) {
    await mkdir(dirname(cachePath), { recursive: true, mode: 0o700 });
    const tmp = `${cachePath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ v: 1, files: keep } satisfies Cache), { mode: 0o600 });
    await rename(tmp, cachePath);
  }
  return { hash: hash.digest('hex'), files, read, bytes };
}

/** Paths that differ between two hashes' files: added, changed or removed, in path order. */
export function changedPaths(from: ReadonlyMap<string, string> | Record<string, string>, to: ReadonlyMap<string, string>): Change[] {
  const a = from instanceof Map ? from : new Map(Object.entries(from));
  const out: Change[] = [];
  const bare = (d: string) => d.replace(/ mode \d+$/, '');
  for (const [p, d] of to) {
    const was = a.get(p);
    if (was === undefined) out.push({ path: p, how: 'added' });
    else if (was !== d) out.push({ path: p, how: bare(was) === bare(d) ? 'mode' : 'changed' });
  }
  for (const p of a.keys()) if (!to.has(p)) out.push({ path: p, how: 'removed' });
  // A folder added or removed whole is one change, not one for it and one for everything in it.
  const whole = new Set(out.filter((c) => c.how !== 'changed' && c.how !== 'mode' && (to.get(c.path) ?? a.get(c.path))?.startsWith('dir')).map((c) => `${c.how}\0${c.path}`));
  const inside = (c: Change) => { for (let p = c.path; p.includes('/');) { p = p.slice(0, p.lastIndexOf('/')); if (whole.has(`${c.how}\0${p}`)) return true; } return false; };
  return out.filter((c) => !inside(c)).sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

/** Why a copy cannot be used: said on the card in plain words. */
export class CopyRefused extends Error {}

/**
 * Files that tell a build or a server where to read: project files, package and tool configuration, Avec's own map.
 * One that names a place outside the copy would have a build from the copy read (or run) it.
 */
export const NAMES_PATHS = /(?:\.pbxproj|\.xcworkspacedata|\.xcscheme|\.xcconfig|\.xcfilelist|(?:^|\/)Package\.swift|(?:^|\/)Podfile|(?:^|\/)package\.json|(?:^|\/)project\.yml|(?:^|\/)\.avec\/map\.json|(?:^|\/)tsconfig[^/]*\.json|(?:^|\/)jsconfig\.json|(?:^|\/)(?:vite|vitest|next|nuxt|svelte|astro|webpack|rollup|babel|postcss|tailwind|metro|esbuild|tsup|remix)\.config\.[cm]?[jt]s|(?:^|\/)\.npmrc|(?:^|\/)\.yarnrc(?:\.yml)?|(?:^|\/)Makefile|(?:^|\/)\.env[^/]*|(?:^|\/)\.babelrc(?:\.[cm]?[jt]s|\.json)?|(?:^|\/)\.swcrc|(?:^|\/)bunfig\.toml|(?:^|\/)WorkspaceSettings\.xcsettings|(?:^|\/)\.xcode\.env[^/]*|(?:^|\/)\.?mise(?:\.[^/]+)?\.toml|(?:^|\/)\.mise\/config\.toml|(?:^|\/)\.tool-versions)$/;

/** Places a build from a copy must never be pointed at, beside the climbs and home-relative paths found in the text. */
export interface Forbidden {
  live: string; /** Avec's own folder (the copies among it). */ avec: string; /** Other projects on this Mac. */ others: readonly string[];
  /** The home folder, refused as a whole. */ home?: string;
}

/** A path as macOS resolves it for comparing: `//` and `..` folded, `/var`, `/tmp` and `/etc` under `/private`, lower case. */
function canonical(path: string): string {
  let p = posix.normalize(path.replace(/\/{2,}/g, '/')).replace(/\/+$/, '') || '/';
  p = p.replace(/^\/(var|tmp|etc)(?=\/|$)/, '/private/$1');
  return p.toLowerCase();
}
const TEMP = ['/private/tmp', '/private/var/folders', '/private/var/tmp'];

/**
 * Whether text a build reads (a project file, a command's arguments) points outside the copy: the live folder,
 * Avec's own, another project's by full path (compared on real paths, case-folded, `..` and `//` folded), a temporary
 * folder or anywhere in the home folder, a path built from the home folder, or a relative path that climbs above the
 * copy (`from`: the file's folder in the copy, relative to its root). Says which, in plain words. A backstop: a build
 * can still find a way out (an environment variable, a script that builds a path), so the guarantee is that nothing
 * unapproved runs, not this.
 */
export function pointsOutside(text: string, from: string, forbid: Forbidden): string | undefined {
  const pair = (p: string, n: string): [string, string] => [canonical(p), n];
  // The project's own, Avec's and other projects' folders, by name; then temporary folders and the home folder as a whole.
  const named: [string, string][] = [pair(forbid.live, 'the project’s own folder'), pair(forbid.avec, 'Avec’s folder'), ...forbid.others.map((o) => pair(o, 'another project’s folder'))].filter(([p]) => p !== '/' && p !== '.');
  const broad: [string, string][] = [...TEMP.map((t) => pair(t, 'a temporary folder')), ...(forbid.home ? [pair(forbid.home, 'a place in the home folder')] : [])];
  const paths = [...text.matchAll(/(?:^|[\s"'=:(,`[{<>])((?:file:\/\/)?\/[^\s"'`;,)\]}<>]*)/g)].map((m) => canonical(m[1]!.replace(/^file:\/\//, '')));
  for (const [place, name] of [...named, ...broad]) {
    for (const p of paths) if (p === place || p.startsWith(`${place}/`)) return `names ${name} by its full path`;
  }
  // Inside a longer string (a path joined to something else): the plain text, case-folded.
  const low = text.toLowerCase();
  for (const [place, name] of named) if (low.includes(place) || low.includes(place.replace(/^\/private(?=\/)/, ''))) return `names ${name} by its full path`;
  if (/\$\{?HOME\b|(?:^|[\s"'=:(,])~\/|\bhomedir\s*\(|process\.env\.HOME\b|\$\(HOME\)|\bos\.homedir\b/.test(text)) return 'builds a path from the home folder';
  for (const m of text.matchAll(/(?:^|[\s"'=:(,`])((?:\.\.\/)+[^\s"',)`;]*)/g)) {
    const to = normalize(join(from || '.', m[1]!));
    if (to === '..' || to.startsWith(`..${sep}`)) return `climbs out of the project (${m[1]!.slice(0, 80)})`;
  }
  return undefined;
}

interface CopyState { v: 1; files: Record<string, { live: string; copy: string }>; abs?: string[] }

/**
 * Brings the copy at `copy` up to the live folder at `live`: folders made, files cloned again where the live one or
 * the copy's own changed since it was cloned, links made again, and everything else in the copy removed. `before`
 * runs once before the first change (to stop what serves the copy). Says how many entries changed.
 *
 * Refuses, with a plain line: a link that leads out of the copy (an absolute one, or one that climbs above it), and a
 * project file that names the live folder by its full path.
 */
export async function syncCopy(live: string, copy: string, statePath: string, skip: Skip, before?: () => Promise<void> | void, forbid?: Omit<Forbidden, 'live'>, busy = false): Promise<{ changed: number; removed: number; entries: Map<string, Entry>; untouched?: true }> {
  await ensurePrivateDir(dirname(copy));
  await ensurePrivateDir(copy);
  let state: CopyState;
  try { state = JSON.parse(await readFile(statePath, 'utf8')) as CopyState; if (state.v !== 1 || !state.files) throw new Error(); } catch { state = { v: 1, files: {} }; }
  const [want, have] = await Promise.all([walk(live, skip), walk(copy, { git: 'root', outputs: skip.outputs })]);
  // A link that leads out of the project is refused before anything changes.
  for (const [rel, w] of want) {
    if (w.kind !== 'link') continue;
    const target = await readlink(join(live, rel));
    if (isAbsolute(target) || normalize(join(dirname(rel), target)).split(sep)[0] === '..') throw new CopyRefused(`${rel} links outside the project (${target.slice(0, 120)}), so a build from Avec’s copy would read live files.`);
  }
  const remove = new Set<string>();
  const make = new Set<string>();
  for (const [rel, e] of have) {
    const w = want.get(rel);
    if (!w || w.kind !== e.kind) remove.add(rel);
  }
  for (const [rel, w] of want) {
    const e = have.get(rel);
    const kept = state.files[rel];
    if (!e || e.kind !== w.kind) { make.add(rel); continue; }
    if (w.kind === 'dir') { if (e.perm !== (w.perm | 0o700)) make.add(rel); continue; }
    if (!kept || kept.live !== w.key || kept.copy !== e.key || (w.kind === 'file' && e.perm !== w.perm)) make.add(rel);
  }
  if (!remove.size && !make.size) return { changed: 0, removed: 0, entries: have };
  // While something started from the copy runs (`busy`), what it wrote there is its own: only a change on the live
  // side (against what was cloned) stops it. Its writes are put back before anything starts again (`restoreCopy`).
  if (busy && !liveChanged(want, state)) return { changed: 0, removed: 0, entries: have, untouched: true };
  await before?.();
  // Deepest first, so a folder goes after what was in it.
  for (const rel of [...remove].sort((a, b) => b.length - a.length)) {
    await rm(join(copy, rel), { recursive: true, force: true });
    delete state.files[rel];
  }
  // A folder the copy does not have yet is cloned whole, in one go; what it holds that is left out goes after.
  const fresh = [...make].filter((rel) => want.get(rel)!.kind === 'dir' && !have.has(rel) && !make.has(parentOf(rel))).sort();
  const inFresh = (rel: string) => { for (let p = parentOf(rel); p; p = parentOf(p)) if (make.has(p) && !have.has(p)) return true; return false; };
  await poolRun(fresh.map((rel) => () => clone(['-R', join(live, rel), join(copy, rel)])));
  // Everything else, file by file: changed files cloned again, by folder, a few hundred at a time.
  const byDir = new Map<string, string[]>();
  for (const rel of [...make].sort()) {
    if (inFresh(rel) || fresh.includes(rel)) continue;
    const w = want.get(rel)!;
    const to = join(copy, rel);
    if (w.kind === 'dir') { await mkdir(to, { recursive: true }); await chmod(to, w.perm | 0o700); continue; }
    await rm(to, { recursive: true, force: true });
    await mkdir(dirname(to), { recursive: true });
    if (w.kind === 'link') { await symlink(await readlink(join(live, rel)), to); continue; }
    const dir = parentOf(rel);
    byDir.set(dir, [...(byDir.get(dir) ?? []), rel]);
  }
  const batches: (() => Promise<void>)[] = [];
  for (const [dir, rels] of byDir) for (let i = 0; i < rels.length; i += 200) batches.push(() => clone([...rels.slice(i, i + 200).map((r) => join(live, r)), dir ? join(copy, dir) : copy]));
  await poolRun(batches);
  // The copy as it is now: what was there, less what went, with what was made read again. What a whole-folder clone
  // brought that is left out (a nested `.git`, a lane inside) goes, and every folder is one Avec can write into.
  const now = new Map([...have].filter(([rel]) => !remove.has(rel)));
  for (const top of fresh) {
    for (const [rel, e] of await walk(join(copy, top), { git: 'none' })) now.set(`${top}/${rel}`, e);
  }
  for (const rel of make) {
    if (inFresh(rel)) continue;
    try { const st = await lstat(join(copy, rel), { bigint: true }); now.set(rel, { kind: kindOf(st)!, perm: Number(st.mode & 0o777n), key: keyOf(st) }); } catch { now.delete(rel); }
  }
  for (const rel of [...now.keys()].filter((r) => !want.has(r) || want.get(r)!.kind !== now.get(r)!.kind).sort((a, b) => b.length - a.length)) {
    if (now.has(rel)) await rm(join(copy, rel), { recursive: true, force: true });
    for (const k of now.keys()) if (k === rel || k.startsWith(`${rel}/`)) now.delete(k);
  }
  for (const [rel, e] of now) {
    if (e.kind !== 'dir' || e.perm === (want.get(rel)!.perm | 0o700)) continue;
    await chmod(join(copy, rel), want.get(rel)!.perm | 0o700);
    const st = await lstat(join(copy, rel), { bigint: true });
    now.set(rel, { kind: 'dir', perm: Number(st.mode & 0o777n), key: keyOf(st) });
  }
  const realLive = await realpath(live);
  const abs = new Set(state.abs ?? []);
  for (const rel of make) {
    const w = want.get(rel)!, e = now.get(rel);
    if (w.kind === 'dir' || !e) continue;
    // The live file as it was walked: one that changed while it was cloned differs next time, and is cloned again.
    state.files[rel] = { live: w.key, copy: e.key };
    if (w.kind === 'file' && NAMES_PATHS.test(rel)) {
      const text = await readFile(join(copy, rel), 'utf8').catch(() => '');
      // Inside installed packages only the full path counts: their own files climb about among themselves.
      const why = rel.split('/').includes('node_modules') || rel.startsWith('Pods/')
        ? (text.includes(realLive) || text.includes(live) ? 'names the project’s own folder by its full path' : undefined)
        : pointsOutside(text, readFrom(rel), { live: realLive, avec: forbid?.avec ?? '', others: forbid?.others ?? [], ...(forbid?.home ? { home: forbid.home } : {}) }) ?? (text.includes(live) ? 'names the project’s own folder by its full path' : undefined);
      for (const a of [...abs]) if (a.split('\0')[0] === rel) abs.delete(a);
      if (why) abs.add(`${rel}\0${why}`);
    }
  }
  for (const rel of Object.keys(state.files)) if (!want.has(rel)) delete state.files[rel];
  for (const a of [...abs]) if (!want.has(a.split('\0')[0]!) || !a.includes('\0')) abs.delete(a);
  state.abs = [...abs];
  await writeState(statePath, state);
  if (abs.size) {
    const [rel, why] = [...abs].sort()[0]!.split('\0');
    throw new CopyRefused(`${rel} ${why}, so a build from Avec’s copy would read files outside it. Make the path relative to the project.`);
  }
  await checkLinks(copy, [...want].filter(([, w]) => w.kind === 'link').map(([rel]) => rel));
  return { changed: make.size, removed: remove.size, entries: now };
}

/** The folder a file's relative paths start from: an Xcode project's or workspace's are the folder holding it. */
function readFrom(rel: string): string {
  const parts = rel.split('/');
  const at = parts.findIndex((p) => /\.(?:xcodeproj|xcworkspace)$/.test(p));
  return at >= 0 ? parts.slice(0, at).join('/') : parentOf(rel);
}
/** Whether the live folder differs from what was last cloned from it: a file added, removed, or changed there. */
function liveChanged(want: Map<string, Entry>, state: CopyState): boolean {
  for (const [rel, w] of want) {
    if (w.kind === 'dir') continue;
    const kept = state.files[rel];
    if (!kept || kept.live !== w.key) return true;
  }
  for (const rel of Object.keys(state.files)) if (!want.has(rel)) return true;
  return false;
}

/**
 * Puts the copy back as it was cloned, before anything starts from it again: a file a process changed there is cloned
 * again from the live folder if the live one is still the one cloned, and whatever it added is removed. Output folders
 * (`skip.outputs`) are left as they are. What cannot be put back (the live file changed too) is left, and the hash
 * right after says so. Says how many entries it changed.
 */
export async function restoreCopy(live: string, copy: string, statePath: string, skip: Skip, keep: ReadonlySet<string>): Promise<number> {
  let state: CopyState;
  try { state = JSON.parse(await readFile(statePath, 'utf8')) as CopyState; if (state.v !== 1 || !state.files) return 0; } catch { return 0; }
  const have = await walk(copy, { git: 'root', ...(skip.outputs ? { outputs: skip.outputs } : {}) });
  let n = 0;
  // Added: anything not in the tree that last started (`keep`), outermost first.
  const gone: string[] = [];
  for (const rel of [...have.keys()].sort()) {
    if (keep.has(rel) || gone.some((g) => rel.startsWith(`${g}/`))) continue;
    await rm(join(copy, rel), { recursive: true, force: true });
    gone.push(rel);
    n++;
  }
  // Changed or gone: cloned again where the live file is still the one cloned.
  for (const [rel, kept] of Object.entries(state.files)) {
    const e = have.get(rel);
    if (e && e.key === kept.copy) continue;
    let liveKey: string | undefined;
    try { liveKey = keyOf(await lstat(join(live, rel), { bigint: true })); } catch { continue; }
    if (liveKey !== kept.live) continue;
    await rm(join(copy, rel), { recursive: true, force: true });
    await mkdir(dirname(join(copy, rel)), { recursive: true });
    const st = await lstat(join(live, rel));
    if (st.isSymbolicLink()) await symlink(await readlink(join(live, rel)), join(copy, rel));
    else await clone([join(live, rel), dirname(join(copy, rel))]);
    kept.copy = keyOf(await lstat(join(copy, rel), { bigint: true }));
    n++;
  }
  if (n) await writeState(statePath, state);
  return n;
}

/** Every output folder in `root` (`outputs`), and the hash of what is in them: what a process left there. */
export async function outputsHash(root: string, outputs: (rel: string, name: string) => boolean): Promise<{ roots: string[]; hash: string }> {
  const found: string[] = [];
  await walk(root, { git: 'root', outputs, found });
  const hash = createHash('sha256');
  for (const rel of found.sort()) {
    hash.update(`${rel}\0`);
    try { hash.update((await hashTree(join(root, rel))).hash); } catch { hash.update('unreadable'); }
  }
  return { roots: found, hash: hash.digest('hex') };
}

/** Removes every output folder in `root` (`outputs`): a build there starts from clean caches. */
export async function wipeOutputs(root: string, outputs: (rel: string, name: string) => boolean): Promise<void> {
  const found: string[] = [];
  await walk(root, { git: 'root', outputs, found }).catch(() => undefined);
  for (const rel of found) await rm(join(root, rel), { recursive: true, force: true });
}

const parentOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

/**
 * APFS clones, through `cp -c` (clonefile: no bytes copied; a plain copy where the disk cannot): Node's own
 * COPYFILE_FICLONE copies every byte on macOS (measured). `-p` keeps modes and times, so incremental builds see no
 * change; links are copied as links, never followed.
 */
async function clone(args: string[]): Promise<void> {
  const [src, dst] = [args.slice(0, -1), args.at(-1)!];
  const flags = src[0] === '-R' ? ['-c', '-R', '-p', '-P'] : ['-c', '-p', '-P'];
  await run(...lowered('/bin/cp', [...flags, '--', ...src.filter((a) => a !== '-R'), dst]), { maxBuffer: 10_000_000 });
}
const run = promisify(execFile);
async function poolRun(tasks: (() => Promise<void>)[], n = 8): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, async () => { while (i < tasks.length) await tasks[i++]!(); }));
}

/** Every link in the copy, followed on disk, stays in it. */
async function checkLinks(copy: string, links: string[]): Promise<void> {
  const root = await realpath(copy);
  for (const rel of links) {
    let to: string;
    try { to = await realpath(join(copy, rel)); }
    catch { to = normalize(join(await realpath(dirname(join(copy, rel))), await readlink(join(copy, rel)))); }
    if (to !== root && !to.startsWith(root + sep)) throw new CopyRefused(`${rel} links outside the project, so a build from Avec’s copy would read live files.`);
  }
}

async function writeState(path: string, state: CopyState): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
  await rename(tmp, path);
}

/** A folder only this user may enter, that is a real folder and not a link to one. */
export async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const s = await lstat(dir);
  if (!s.isDirectory()) throw new CopyRefused(`${dir} is not a folder Avec made.`);
  if ((s.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
}

/**
 * The copy's own `.git`, written by Avec: HEAD as the project has it, its branch's commit and its tags as refs, its
 * objects read through `alternates` (as plain data: nothing in them runs), and a config Avec wrote (no hooks, no
 * filters, nothing of the project's). git in a build step sees the commit and branch it expects; the index is not
 * copied, so git sees every file as new (docs/OPEN.md).
 */
export async function writeGit(copy: string, git: { head: string; refs: Record<string, string>; objects: string; sha256: boolean } | undefined): Promise<void> {
  const dir = join(copy, '.git');
  if (!git) return void await rm(dir, { recursive: true, force: true });
  const files: Record<string, string> = {
    HEAD: `${git.head}\n`,
    config: `[core]\n\trepositoryformatversion = ${git.sha256 ? 1 : 0}\n\tfilemode = true\n\tbare = false\n${git.sha256 ? '[extensions]\n\tobjectformat = sha256\n' : ''}`,
    'packed-refs': `# pack-refs with: peeled fully-peeled sorted \n${Object.entries(git.refs).sort(([a], [b]) => (a < b ? -1 : 1)).map(([ref, oid]) => `${oid} ${ref}`).join('\n')}\n`,
  };
  const have = await walk(dir, { git: 'none' }).catch(() => new Map<string, Entry>());
  const wanted = new Set(['objects', 'objects/info', 'refs', 'refs/heads', 'refs/tags', ...Object.keys(files)]);
  for (const rel of [...have.keys()].sort((a, b) => b.length - a.length)) if (!wanted.has(rel)) await rm(join(dir, rel), { recursive: true, force: true });
  for (const sub of ['objects/info', 'refs/heads', 'refs/tags']) await mkdir(join(dir, sub), { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    const now = await readFile(join(dir, rel), 'utf8').catch(() => undefined);
    if (now !== text || have.get(rel)?.kind !== 'file') { await rm(join(dir, rel), { force: true }); await writeFile(join(dir, rel), text, { mode: 0o644 }); }
  }
}

/** The relative path of `path` under `root`, or undefined when it is not under it. */
export function under(root: string, path: string): string | undefined {
  const rel = relative(root, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : undefined;
}
