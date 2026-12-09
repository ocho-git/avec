// Whether an Xcode project changed only by gaining or losing source files: the one change to `project.pbxproj` that
// is not a new build input (build-inputs.ts). Both versions are parsed as the OpenStep property list Xcode reads, into
// objects, and compared as object graphs. Anything the parser doubts, and any difference outside the narrow list
// below, counts as a change and waits for the owner's yes.
//
// Let through, and only this:
// - a PBXFileReference added or removed whose keys are only `isa`, `fileEncoding`, `includeInIndex`,
//   `lastKnownFileType` (a source kind in SOURCE_KINDS), `name`, `path` (relative, plain characters, no `.` or `..` parts)
//   and `sourceTree` = `<group>`;
// - a PBXBuildFile added or removed with only `isa` and `fileRef`, pointing at such a reference;
// - their ids added to or removed from the `children` of a PBXGroup, or the `files` of a PBXSourcesBuildPhase, that
//   both versions have and that differ in nothing else.
// Resource phases are not: a resource added is copied into the app as it is, and what processes it (asset catalogs,
// storyboards, plists, scripts named by type) is wider than compiling code; an agent adding Swift files is the case
// that matters, and it needs no more.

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
      while (i < text.length && /\s/.test(text[i]!)) i++;
      if (text.startsWith('//', i)) { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end + 1; continue; }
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

/** The source kinds a file added may be: compiled as code, with nothing else run for it. */
export const SOURCE_KINDS = new Set(['sourcecode.swift', 'sourcecode.c.objc', 'sourcecode.c.c', 'sourcecode.c.h', 'sourcecode.cpp.cpp', 'sourcecode.cpp.objcpp', 'sourcecode.cpp.h']);

type Dict = { [key: string]: Plist };
const isDict = (v: Plist | undefined): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

function plainReference(o: Dict): boolean {
  const allowed = new Set(['isa', 'fileEncoding', 'includeInIndex', 'lastKnownFileType', 'name', 'path', 'sourceTree']);
  if (o.isa !== 'PBXFileReference' || Object.keys(o).some((k) => !allowed.has(k))) return false;
  if (o.sourceTree !== '<group>' || typeof o.lastKnownFileType !== 'string' || !SOURCE_KINDS.has(o.lastKnownFileType)) return false;
  // A file's own name and folders, in plain characters: no quotes, variables or escapes to read twice.
  if (typeof o.path !== 'string' || !/^[\p{L}\p{N} _.+@()&,-]+(?:\/[\p{L}\p{N} _.+@()&,-]+)*$/u.test(o.path) || o.path.split('/').some((part) => part === '..' || part === '.')) return false;
  if (o.name !== undefined && typeof o.name !== 'string') return false;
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

const same = (a: Plist | undefined, b: Plist | undefined): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
function canon(v: Plist | undefined): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (isDict(v)) return Object.keys(v).sort().map((k) => [k, canon(v[k])]);
  return v;
}

/**
 * Whether two versions of a `project.pbxproj` build the same way: the same project but for source files added or
 * removed, as the header says. A version missing, or one the parser doubts, counts as a change.
 */
export function sameBuildGraph(before: string | undefined, after: string | undefined): boolean {
  if (before === undefined || after === undefined) return false;
  let a: Plist, b: Plist;
  try { a = parsePlist(before); b = parsePlist(after); } catch { return false; }
  if (!isDict(a) || !isDict(b) || !isDict(a.objects) || !isDict(b.objects)) return false;
  // Everything outside `objects` is the same.
  const { objects: was, ...aRest } = a, { objects: now, ...bRest } = b;
  if (!same(aRest, bRest)) return false;
  const wasO = was as Dict, nowO = now as Dict;
  const gone = Object.keys(wasO).filter((id) => !Object.hasOwn(nowO, id));
  const added = Object.keys(nowO).filter((id) => !Object.hasOwn(wasO, id));
  if (gone.some((id) => !mayComeOrGo(wasO[id], wasO)) || added.some((id) => !mayComeOrGo(nowO[id], nowO))) return false;
  const moved = new Set([...gone, ...added]);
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
