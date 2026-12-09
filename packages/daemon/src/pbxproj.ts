// Whether an Xcode project changed only by gaining or losing source files: the one change to `project.pbxproj` that
// is not a new build input (build-inputs.ts). Fails closed: anything doubted counts as a change and waits for the
// owner's yes.
//
// What the project says is decided by what CoreFoundation itself reads (`plutil -convert json`, the reader Xcode's own
// property lists go through), and, independently, by a strict parser here. Both must read each version to the very same
// graph; a difference, a plutil failure or time-out, a `//` comment other than Xcode's first-line header, a key or an
// object twice, or a character outside plain text (controls, invisible or line-separator characters, a byte-order mark,
// a no-break space) is a doubt. A hand-written reader alone cannot be trusted to agree with Apple's byte for byte (a
// `//` comment ends at a carriage return for CoreFoundation, for one); two readers that must agree can.
//
// Let through, and only this:
// - a PBXFileReference added or removed whose keys are only `isa`, `fileEncoding`, `includeInIndex`,
//   `lastKnownFileType`, `name` (the same file name, if there), `path` (relative, plain characters, no `.` or `..`
//   parts) and `sourceTree` = `<group>`, whose extension is one of SOURCE_EXTENSIONS with its own file type;
// - a PBXBuildFile added or removed with only `isa` and `fileRef`, pointing at such a reference;
// - their ids added to or removed from the `children` of a PBXGroup, or the `files` of a PBXSourcesBuildPhase, that
//   both versions have and that differ in nothing else;
// - and none of it in a project with a build rule (PBXBuildRule): a rule can run a script for any file type, Swift too;
// - nor in one whose build runs code it builds: every target must be a native target whose product the build never
//   runs (PRODUCTS_NEVER_RUN: apps, extensions, watch and clip apps, frameworks, libraries, test bundles), no target with
//   a script phase may depend on another target (the script could run what that target built), and no Swift package
//   plugin may be used. A command-line tool, an aggregate or external-build target, a plain bundle, a macro or a
//   plugin anywhere in the project: always asked. (A file added to a tool that a script phase runs would run its
//   code during the build, which an edit to an app's file never does.)
// - An id added or removed appears nowhere else, in either version: not in an object both have (a dangling id an
//   unchanged phase lists, adopted by a new object, would change what that phase does), not at the top level, only
//   in the group and Sources lists above and as its own object (and a new build file's `fileRef`).
// Resource phases are not: a resource added is copied into the app as it is, and what processes it (asset catalogs,
// storyboards, plists, scripts named by type) is wider than compiling code; an agent adding Swift files is the case
// that matters, and it needs no more.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type Plist = string | Plist[] | { [key: string]: Plist };

/** Thrown for anything the parser will not read: the caller counts it as a change. */
export class PlistDoubt extends Error {}

/** The characters an unquoted OpenStep string may hold. */
const BARE = /[A-Za-z0-9_$+/:.\-]/;

/**
 * Parses an OpenStep property list strictly: dictionaries, arrays, quoted and unquoted strings, comments. A key twice
 * in one dictionary (the reader would keep the last), binary data, or anything after the root is a doubt.
 */
export function parsePlist(text: string): Plist {
  let i = 0;
  const fail = (why: string): never => { throw new PlistDoubt(`${why} at ${i}`); };
  const skip = () => {
    for (;;) {
      // Only these four are whitespace here: anything CoreFoundation might also skip is refused before parsing.
      while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i++;
      // Where a `//` comment ends differs between readers (a carriage return ends it for CoreFoundation): none is read.
      if (text.startsWith('//', i)) fail('a // comment');
      if (text.startsWith('/*', i)) { const end = text.indexOf('*/', i + 2); if (end < 0) fail('an unclosed comment'); i = end + 2; continue; }
      return;
    }
  };
  const string = (): string => {
    if (text[i] === '"') {
      let out = '';
      i++;
      for (;;) {
        if (i >= text.length) fail('an unclosed string');
        const c = text[i]!;
        if (c === '"') { i++; return out; }
        if (c === '\\') {
          const n = text[i + 1];
          if (n === undefined) fail('an unclosed string');
          const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', "'": "'" };
          if (n! in escapes) { out += escapes[n!]; i += 2; continue; }
          // Octal or unicode escapes are rare in projects and easy to hide things in: not read.
          fail('an escape');
        }
        out += c;
        i++;
      }
    }
    const start = i;
    while (i < text.length && BARE.test(text[i]!)) i++;
    if (i === start) fail('a value');
    return text.slice(start, i);
  };
  const value = (depth: number): Plist => {
    if (depth > 64) fail('nesting');
    skip();
    const c = text[i];
    if (c === '{') {
      i++;
      const dict: { [key: string]: Plist } = Object.create(null);
      for (;;) {
        skip();
        if (text[i] === '}') { i++; return dict; }
        const key = string();
        if (Object.hasOwn(dict, key)) fail(`the key ${key} twice`);
        skip();
        if (text[i] !== '=') fail('=');
        i++;
        dict[key] = value(depth + 1);
        skip();
        if (text[i] !== ';') fail(';');
        i++;
      }
    }
    if (c === '(') {
      i++;
      const list: Plist[] = [];
      for (;;) {
        skip();
        if (text[i] === ')') { i++; return list; }
        list.push(value(depth + 1));
        skip();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ')') { i++; return list; }
        fail(', or )');
      }
    }
    if (c === '<') fail('binary data');
    return string();
  };
  const root = value(0);
  skip();
  if (i !== text.length) fail('something after the end');
  return root;
}

/**
 * The files an agent may add without a card: plain source the target's compiler reads itself, by extension, each with
 * the one file type Xcode gives it. Nothing a build rule commonly turns into generated code or settings (`.proto`,
 * `.metal`, `.intentdefinition`, `.xcdatamodeld`, `.mlmodel`, `.sh`, `.xcconfig`, `.modulemap`, `.xcfilelist`,
 * `.plist`, `.entitlements`), and no C++ header (`.hpp`) or Objective-C++ header: rare enough to ask about.
 */
export const SOURCE_EXTENSIONS: Readonly<Record<string, string>> = {
  swift: 'sourcecode.swift',
  m: 'sourcecode.c.objc',
  mm: 'sourcecode.cpp.objcpp',
  c: 'sourcecode.c.c',
  cpp: 'sourcecode.cpp.cpp',
  h: 'sourcecode.c.h',
};

/** What a native target may make for files to come or go without a card: products the build itself never runs. */
export const PRODUCTS_NEVER_RUN = new Set([
  'com.apple.product-type.application',
  'com.apple.product-type.application.on-demand-install-capable',
  'com.apple.product-type.application.watchapp2',
  'com.apple.product-type.application.watchapp2-container',
  'com.apple.product-type.app-extension',
  'com.apple.product-type.app-extension.messages',
  'com.apple.product-type.app-extension.messages-sticker-pack',
  'com.apple.product-type.extensionkit-extension',
  'com.apple.product-type.watchkit2-extension',
  'com.apple.product-type.tv-app-extension',
  'com.apple.product-type.framework',
  'com.apple.product-type.library.static',
  'com.apple.product-type.library.dynamic',
  'com.apple.product-type.bundle.unit-test',
  'com.apple.product-type.bundle.ui-testing',
]);

type Dict = { [key: string]: Plist };
const isDict = (v: Plist | undefined): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

function plainReference(o: Dict): boolean {
  const allowed = new Set(['isa', 'fileEncoding', 'includeInIndex', 'lastKnownFileType', 'name', 'path', 'sourceTree']);
  if (o.isa !== 'PBXFileReference' || Object.keys(o).some((k) => !allowed.has(k))) return false;
  if (o.sourceTree !== '<group>' || typeof o.lastKnownFileType !== 'string') return false;
  // A file's own name and folders, in plain characters: no quotes, variables or escapes to read twice.
  if (typeof o.path !== 'string' || !/^[\p{L}\p{N} _.+@()&,-]+(?:\/[\p{L}\p{N} _.+@()&,-]+)*$/u.test(o.path) || o.path.split('/').some((part) => part === '..' || part === '.')) return false;
  const file = o.path.slice(o.path.lastIndexOf('/') + 1), dot = file.lastIndexOf('.');
  if (dot <= 0 || !Object.hasOwn(SOURCE_EXTENSIONS, file.slice(dot + 1)) || SOURCE_EXTENSIONS[file.slice(dot + 1)] !== o.lastKnownFileType) return false;
  if (o.name !== undefined && o.name !== file) return false;
  if (o.fileEncoding !== undefined && typeof o.fileEncoding !== 'string') return false;
  if (o.includeInIndex !== undefined && typeof o.includeInIndex !== 'string') return false;
  return true;
}

/** Whether an object one version has and the other does not may come or go (within its own version's objects). */
function mayComeOrGo(o: Plist | undefined, objects: Dict): boolean {
  if (!isDict(o)) return false;
  if (o.isa === 'PBXFileReference') return plainReference(o);
  if (o.isa === 'PBXBuildFile') return Object.keys(o).every((k) => k === 'isa' || k === 'fileRef') && typeof o.fileRef === 'string' && plainReference(objects[o.fileRef] as Dict);
  return false;
}

const same = (a: Plist | undefined, b: Plist | undefined): boolean => JSON.stringify(canon(a ?? null)) === JSON.stringify(canon(b ?? null));
/** A value with its kind written out: a list and a dictionary never read alike, nor a string and anything else. */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return ['list', v.map(canon)];
  if (typeof v === 'string') return ['string', v];
  if (typeof v === 'object' && v !== null) return ['dict', Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])];
  return ['other', String(v)];
}

/** Xcode's first line, the one `//` comment allowed, ending in a line feed (after a carriage return, at most). */
const HEADER = /^\/\/ !\$\*UTF8\*\$!\r?\n/;
/**
 * Characters no plain project file holds, refused anywhere in it: controls but tab, line feed and carriage return;
 * C1 controls; no-break and other odd spaces; zero-width, joiner, direction and line or paragraph separator
 * characters; byte-order marks and noncharacters.
 */
const UNEXPECTED = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u00A0\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFF]/u;
/** The largest project file read at all. */
const MAX_BYTES = 32_000_000;

/** CoreFoundation's reading of a property list, as JSON, through `/usr/bin/plutil`. Throws when it cannot. */
export function plutilJson(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'avec-plist-'));
  try {
    const file = join(dir, 'project.pbxproj');
    writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
    return execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', file], { encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * MAX_BYTES, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** One version, read by both readers; throws a PlistDoubt unless they read the very same graph. */
export function readProject(text: string, plutil: (text: string) => string = plutilJson): Plist {
  if (Buffer.byteLength(text) > MAX_BYTES) throw new PlistDoubt('too large');
  if (UNEXPECTED.test(text)) throw new PlistDoubt('a character outside plain text');
  const ours = parsePlist(text.replace(HEADER, ''));
  let theirs: unknown;
  try { theirs = JSON.parse(plutil(text)); } catch (error) { throw new PlistDoubt(`plutil could not read it: ${error instanceof Error ? error.message.slice(0, 200) : error}`); }
  if (JSON.stringify(canon(ours)) !== JSON.stringify(canon(theirs))) throw new PlistDoubt('the two readers differ');
  return ours;
}

/**
 * Whether two versions of a `project.pbxproj` build the same way: the same project but for source files added or
 * removed, as the header says. A version missing, or one the parser doubts, counts as a change.
 */
export function sameBuildGraph(before: string | undefined, after: string | undefined, plutil: (text: string) => string = plutilJson): boolean {
  if (before === undefined || after === undefined) return false;
  let a: Plist, b: Plist;
  try { a = readProject(before, plutil); b = readProject(after, plutil); } catch { return false; }
  if (!isDict(a) || !isDict(b) || !isDict(a.objects) || !isDict(b.objects)) return false;
  if (before === after) return true;
  // A build rule can run a script for any file type, and a build that runs what it builds would run a file added to
  // it: in such a project no file comes or goes unasked.
  if (!neverRunsWhatItBuilds(a.objects as Dict) || !neverRunsWhatItBuilds(b.objects as Dict)) return false;
  // Everything outside `objects` is the same.
  const { objects: was, ...aRest } = a, { objects: now, ...bRest } = b;
  if (!same(aRest, bRest)) return false;
  const wasO = was as Dict, nowO = now as Dict;
  const gone = Object.keys(wasO).filter((id) => !Object.hasOwn(nowO, id));
  const added = Object.keys(nowO).filter((id) => !Object.hasOwn(wasO, id));
  if (gone.some((id) => !mayComeOrGo(wasO[id], wasO)) || added.some((id) => !mayComeOrGo(nowO[id], nowO))) return false;
  const moved = new Set([...gone, ...added]);
  // An id that comes or goes is nowhere else in either version (see the header).
  if (added.some((id) => !onlyWhereAllowed(id, b, wasO) || mentioned(a, id).length) || gone.some((id) => !onlyWhereAllowed(id, a, nowO) || mentioned(b, id).length)) return false;
  // Every object both have is the same, but for the moved ids in a group's children or a Sources phase's files.
  for (const id of Object.keys(wasO)) {
    if (!Object.hasOwn(nowO, id)) continue;
    const x = wasO[id], y = nowO[id];
    if (same(x, y)) continue;
    if (!isDict(x) || !isDict(y) || x.isa !== y.isa) return false;
    const list = x.isa === 'PBXGroup' ? 'children' : x.isa === 'PBXSourcesBuildPhase' ? 'files' : undefined;
    if (!list) return false;
    const { [list]: xl, ...xr } = x, { [list]: yl, ...yr } = y;
    if (!same(xr, yr) || !Array.isArray(xl) || !Array.isArray(yl)) return false;
    const keep = (l: Plist[]) => l.filter((e) => !(typeof e === 'string' && moved.has(e)));
    if (!same(keep(xl), keep(yl))) return false;
    // A group holds file references; a Sources phase holds build files.
    const kind = list === 'children' ? 'PBXFileReference' : 'PBXBuildFile';
    const isa = (e: Plist) => (isDict(wasO[e as string]) ? (wasO[e as string] as Dict).isa : isDict(nowO[e as string]) ? (nowO[e as string] as Dict).isa : undefined);
    if ([...xl, ...yl].some((e) => typeof e === 'string' && moved.has(e) && isa(e) !== kind)) return false;
  }
  // A moved id may sit only in those lists: anywhere else it would be a new reference from an object both have, which
  // the check above already refuses; and a moved object never names another moved one but a build file its reference.
  return true;
}

/** Whether a project's build never runs code it builds itself, nor a build rule or a package plugin (see the header). */
function neverRunsWhatItBuilds(objects: Dict): boolean {
  for (const o of Object.values(objects)) {
    if (!isDict(o)) continue;
    if (o.isa === 'PBXBuildRule' || o.isa === 'PBXAggregateTarget' || o.isa === 'PBXLegacyTarget') return false;
    if (o.isa === 'XCSwiftPackageProductDependency' && typeof o.productName === 'string' && o.productName.startsWith('plugin:')) return false;
    if (o.isa === 'PBXNativeTarget') {
      if (typeof o.productType !== 'string' || !PRODUCTS_NEVER_RUN.has(o.productType)) return false;
      if (o.buildRules !== undefined && (!Array.isArray(o.buildRules) || o.buildRules.length)) return false;
      const phases = Array.isArray(o.buildPhases) ? o.buildPhases : [];
      const scripted = phases.some((id) => typeof id === 'string' && isDict(objects[id]) && (objects[id] as Dict).isa === 'PBXShellScriptBuildPhase');
      if (scripted && Array.isArray(o.dependencies) && o.dependencies.length) return false;
    }
  }
  return true;
}

/** Every place an id is named in a graph, as a key or a value: the path to it. */
function mentioned(graph: Plist, id: string): string[][] {
  const out: string[][] = [];
  const walk = (v: Plist, path: string[]) => {
    if (typeof v === 'string') { if (v === id) out.push(path); return; }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, [...path, String(i)])); return; }
    for (const [k, x] of Object.entries(v)) { if (k === id) out.push([...path, k, '(key)']); walk(x, [...path, k]); }
  };
  walk(graph, []);
  return out;
}

/**
 * Whether an id that came (or went) is named in its version only where that is allowed: its own object's key, a
 * group's `children` (a file reference), a Sources phase's `files` (a build file), and a build file's `fileRef` when
 * that build file came (or went) too. `other` is the version without it.
 */
function onlyWhereAllowed(id: string, graph: Dict, other: Dict): boolean {
  const objects = graph.objects as Dict;
  return mentioned(graph, id).every((path) => {
    if (path[0] !== 'objects') return false;
    if (path.length === 3 && path[1] === id && path[2] === '(key)') return true;
    const holder = objects[path[1]!];
    if (!isDict(holder) || path.length < 3) return false;
    const isa = holder.isa, key = path[2];
    if (path.length === 4 && isa === 'PBXGroup' && key === 'children') return true;
    if (path.length === 4 && isa === 'PBXSourcesBuildPhase' && key === 'files') return true;
    if (path.length === 3 && isa === 'PBXBuildFile' && key === 'fileRef' && !Object.hasOwn(other, path[1]!)) return true;
    return false;
  });
}

/** What a project builds and then runs during its own build, as paths from the repository's root. */
export interface BuildTimeSources {
  /** Files compiled into such targets. */
  files: string[];
  /** Folders all of whose files count: synchronized folders of such targets, local packages' `Plugins`. */
  dirs: string[];
  /** Local packages' macro sources: a Sources folder whose name has Macros in it. */
  patterns: RegExp[];
}

/**
 * The sources of what a project's build runs: targets whose product is not in PRODUCTS_NEVER_RUN (tools, aggregates,
 * external builds, plain bundles), targets a script phase's target depends on, and its local Swift packages' plugins
 * and macros. `dir` is the folder holding the `.xcodeproj`, from the repository's root. Undefined when it cannot be
 * told (the project is doubted, or such a target names a file by an absolute or unknown path): the caller asks.
 */
export function buildTimeSources(text: string, dir: string): BuildTimeSources | undefined {
  let graph: Plist;
  try { graph = readProject(text); } catch { return undefined; }
  if (!isDict(graph) || !isDict(graph.objects)) return undefined;
  const objects = graph.objects as Dict;
  const at = (id: Plist | undefined) => (typeof id === 'string' && isDict(objects[id]) ? (objects[id] as Dict) : undefined);
  const join = (...parts: string[]) => parts.filter(Boolean).join('/').replace(/\/\.\//g, '/').replace(/^\.\//, '');
  // Where each group sits: from the main group down, by `path` relative to its parent.
  const where = new Map<string, string>();
  const project = Object.values(objects).find((o) => isDict(o) && o.isa === 'PBXProject') as Dict | undefined;
  let unknown = false;
  const place = (id: string, parent: string, depth: number) => {
    const o = at(id);
    if (!o || depth > 64 || where.has(id)) return;
    const path = typeof o.path === 'string' ? o.path : '';
    const tree = o.sourceTree;
    const here = tree === '<group>' ? join(parent, path) : tree === 'SOURCE_ROOT' ? join(dir, path) : undefined;
    if (here === undefined || here.split('/').includes('..')) { if (o.isa !== 'PBXFileReference' || tree === '<absolute>') where.set(id, '\0'); return; }
    where.set(id, here);
    if (Array.isArray(o.children)) for (const kid of o.children) if (typeof kid === 'string') place(kid, here, depth + 1);
  };
  if (project && typeof project.mainGroup === 'string') place(project.mainGroup, join(dir, typeof project.projectDirPath === 'string' ? project.projectDirPath : ''), 0);
  const out: BuildTimeSources = { files: [], dirs: [], patterns: [] };
  const targets = Object.entries(objects).filter(([, o]) => isDict(o) && /^(PBXNativeTarget|PBXAggregateTarget|PBXLegacyTarget)$/.test(String(o.isa))) as [string, Dict][];
  const run = new Set<string>();
  for (const [id, t] of targets) if (t.isa !== 'PBXNativeTarget' || typeof t.productType !== 'string' || !PRODUCTS_NEVER_RUN.has(t.productType)) run.add(id);
  for (const [, t] of targets) {
    const scripted = Array.isArray(t.buildPhases) && t.buildPhases.some((p) => at(p)?.isa === 'PBXShellScriptBuildPhase');
    if (scripted && Array.isArray(t.dependencies)) for (const d of t.dependencies) { const target = at(d)?.target; if (typeof target === 'string') run.add(target); }
  }
  for (const id of run) {
    const t = at(id)!;
    for (const phase of Array.isArray(t.buildPhases) ? t.buildPhases : []) {
      const p = at(phase);
      if (!p || !Array.isArray(p.files)) continue;
      for (const b of p.files) {
        const ref = at(b)?.fileRef;
        if (typeof ref !== 'string') continue;
        const path = where.get(ref);
        if (path === undefined || path === '\0') { unknown = true; continue; }
        out.files.push(path);
      }
    }
    for (const g of Array.isArray(t.fileSystemSynchronizedGroups) ? t.fileSystemSynchronizedGroups : []) {
      const path = typeof g === 'string' ? where.get(g) : undefined;
      if (path === undefined || path === '\0') { unknown = true; continue; }
      out.dirs.push(`${path}/`);
    }
  }
  for (const o of Object.values(objects)) {
    if (!isDict(o) || o.isa !== 'XCLocalSwiftPackageReference' || typeof o.relativePath !== 'string') continue;
    const pkg = join(dir, o.relativePath);
    if (pkg.split('/').includes('..')) { unknown = true; continue; }
    out.dirs.push(`${pkg}/Plugins/`);
    out.patterns.push(new RegExp(`^${pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/Sources/[^/]*Macros[^/]*/`, 'i'));
  }
  return unknown ? undefined : out;
}
