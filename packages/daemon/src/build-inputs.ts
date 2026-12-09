// What decides what a build runs, and whether a worktree still has it exactly as the commit it was cut from. A
// worktree of a project its owner already allowed builds without a card only while this says nothing differs.
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { ScreenMap } from '@avec/protocol';
import { avecGit, locate, snapshot } from './git.ts';

/**
 * The files compared, as git globs. The same list a turn acting on someone else's words may not edit (wake.ts:
 * WAKE_DENIED_BUILD_INPUTS), less the installed packages git does not track, plus Ruby's and fastlane's files and
 * the files that change what git itself shows.
 */
export const BUILD_INPUTS = [
  '**/*.xcodeproj/**', '**/*.xcworkspace/**', '**/*.xcconfig', '**/*.xcfilelist', '**/project.yml', '**/Package.swift', '**/Package.resolved',
  '**/Podfile', '**/Podfile.lock', '**/Gemfile', '**/Gemfile.lock', '**/Fastfile', '**/fastlane/**', '**/Makefile',
  '**/package.json', '**/package-lock.json', '**/npm-shrinkwrap.json', '**/yarn.lock', '**/pnpm-lock.yaml', '**/bun.lock', '**/bun.lockb', '**/.npmrc',
  '**/*.config.*', '**/*.sh', '**/scripts/**', '**/.env*', '**/.dev.vars', '**/vendor/**',
  '**/.claude/**', '**/.gitignore', '**/.gitattributes', '**/.gitmodules',
];
/** Worktrees inside a checkout are lanes of their own, compared on their own. */
const NOT_COMPARED = [':(exclude,glob)**/.claude/worktrees/**'];
/** Installed packages git does not track: a fresh worktree has none, or its own. Not compared (docs/USING-AVEC.md). */
const INSTALLED = ['node_modules', 'Pods', '.build', 'DerivedData', 'vendor/bundle'].map((d) => `:(exclude,glob)**/${d}/**`);

/** Files of the project a command names: `scripts/dev.sh` in a map command, `"$SRCROOT/build.sh"` in a build phase. */
function named(root: string, at: string, words: string[]): string[] {
  const found: string[] = [];
  for (const word of words) {
    const path = relative(root, isAbsolute(word) ? word : join(at, word));
    // Files only: a folder named as an argument (`src`) would make the app's own code count as what the build runs.
    if (path && !path.startsWith('..') && !isAbsolute(path) && isFile(join(root, path))) found.push(path);
  }
  return found;
}

/** A git glob as a regular expression over a path. */
function globRegex(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (glob.startsWith('**/', i)) { out += '(?:.*/)?'; i += 2; }
    else if (glob.startsWith('/**', i) && i + 3 === glob.length) { out += '/.*'; i += 2; }
    else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}
const COMPARED = BUILD_INPUTS.map(globRegex);
const INSTALLED_DIRS = /(?:^|\/)(?:node_modules|Pods|\.build|DerivedData|vendor\/bundle)\//;
const WORKTREES = /(?:^|\/)\.claude\/worktrees\//;

/** Every file in the checkout's tree, as Avec reads it (git.ts): path and mode. */
function filesIn(root: string, tree = snapshot(root)): { path: string; mode: string }[] {
  return avecGit(root, ['ls-tree', '-r', '-z', '--full-tree', tree]).split('\0').filter(Boolean).map((e) => ({ mode: e.slice(0, e.indexOf(' ')), path: e.slice(e.indexOf('\t') + 1) }));
}

/** The files the Makefiles' recipes and the package.json scripts name, as paths in the checkout. */
export function runnerFiles(root: string, paths: string[] = filesIn(root).map((f) => f.path)): string[] {
  const found: string[] = [];
  for (const file of paths.filter((p) => (p === 'Makefile' || p.endsWith('/Makefile') || p === 'package.json' || p.endsWith('/package.json')) && !INSTALLED_DIRS.test(p))) {
    let text = '';
    try { text = readFileSync(join(root, file), 'utf8'); } catch { continue; }
    const dir = dirname(join(root, file));
    let commands: string[] = [];
    if (file.endsWith('package.json')) {
      try { commands = Object.values((JSON.parse(text) as { scripts?: Record<string, unknown> }).scripts ?? {}).filter((v): v is string => typeof v === 'string'); } catch { continue; }
    } else {
      commands = text.split('\n').filter((line) => line.startsWith('\t'));
    }
    for (const command of commands) found.push(...named(root, dir, command.replace(/\$[({]?(?:CURDIR|PWD)[)}]?/g, dir).split(/[\s"'`;|&()<>=]+/).filter(Boolean)));
  }
  return found;
}

/** The scripts the Xcode projects' build phases name, as paths in the checkout. */
export function buildPhaseFiles(root: string, paths: string[] = filesIn(root).map((f) => f.path)): string[] {
  const found: string[] = [];
  for (const project of paths.filter((p) => /(?:^|\/)[^/]+\.xcodeproj\/project\.pbxproj$/.test(p))) {
    let text = '';
    try { text = readFileSync(join(root, project), 'utf8'); } catch { continue; }
    const dir = dirname(dirname(join(root, project)));
    for (const [, body] of text.matchAll(/shellScript = "((?:[^"\\]|\\.)*)"/g)) {
      const script = body!.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      const words = script.replace(/\$\{?(?:SRCROOT|PROJECT_DIR|SOURCE_ROOT)\}?|\$\((?:SRCROOT|PROJECT_DIR|SOURCE_ROOT)\)/g, dir).split(/[\s"'`;|&()<>]+/).filter(Boolean);
      found.push(...named(root, dir, words));
    }
  }
  return found;
}

/**
 * Whether nothing that decides what the checkout at `root` builds differs from the commit `base`: the files above,
 * every file the map's commands and the Xcode build phases name, ignored copies of them, links on the way to them, and
 * submodules. Compared as trees in Avec's own repository (git.ts), so nothing the checkout's git settings say (an
 * index entry marked unchanged, an exclude list, another ignore file) hides a change. Fails closed.
 */
export function sameBuildInputs(root: string, base: string, map: ScreenMap | undefined, projectRoot?: string): boolean {
  try {
    const tree = snapshot(root);
    const files = filesIn(root, tree);
    const paths = files.map((f) => f.path);
    const web = map?.app.web;
    const extra = new Set([...named(root, join(root, web?.cwd ?? '.'), [...(web?.command ?? []), ...(web?.build ?? [])]), ...buildPhaseFiles(root, paths), ...runnerFiles(root, paths)]);
    const compared = (path: string) => !WORKTREES.test(path) && (path === '.avec' || path.startsWith('.avec/') || extra.has(path) || COMPARED.some((re) => re.test(path)));
    // Changed, added or gone since the commit, committed or not.
    const changed = avecGit(root, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', base, tree]).split('\0').filter(Boolean);
    // An Xcode project that only gained or lost source files is the same build: a file added to a target is compiled
    // as code, which the turn could have written into any file already there (`sameBuildGraph`).
    const show = (at: string, path: string) => { try { return avecGit(root, ['cat-file', 'blob', `${at}:${path}`]); } catch { return undefined; } };
    if (changed.some((path) => compared(path) && !(PBXPROJ.test(path) && !extra.has(path) && sameBuildGraph(show(base, path), show(tree, path))))) return false;
    // A compared file git ignores is in no commit: it must be the same as in the project's own checkout, or this
    // worktree brought it.
    const dir = mkdtempSync(join(tmpdir(), 'avec-index-'));
    let ignored: string[];
    try {
      const specs = ['.avec', ...BUILD_INPUTS.map((glob) => `:(glob)${glob}`), ...[...extra].map((p) => `:(literal)${p}`), ...INSTALLED, ...NOT_COMPARED];
      ignored = avecGit(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ...specs], { work: true, env: { GIT_INDEX_FILE: join(dir, 'index') } }).split('\0').filter(Boolean);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    for (const path of ignored) {
      if (INSTALLED_DIRS.test(path) || !compared(path)) continue;
      if (!projectRoot || !sameFile(join(root, path), join(projectRoot, path))) return false;
    }
    // A compared path, or a folder above it, swapped for a link: the build follows it.
    for (const { path, mode } of files) if (compared(path) && linkedOnTheWay(root, path, mode === '120000')) return false;
    // Submodules the commit records: one not checked out builds nothing of its own while its folder is empty; one
    // checked out must hold exactly the tree of the commit recorded (read from its own objects); a folder filled by hand
    // is never the same.
    for (const entry of avecGit(root, ['ls-tree', '-r', '-z', '--full-tree', base]).split('\0').filter((e) => e.startsWith('160000 '))) {
      const commit = entry.split(' ')[2]!.split('\t')[0]!;
      const path = entry.slice(entry.indexOf('\t') + 1);
      const folder = join(root, path);
      if (!hasEntries(folder)) continue;
      if (lstatSync(folder).isSymbolicLink() || !locate(folder)) return false;
      if (snapshot(folder) !== avecGit(folder, ['rev-parse', '--verify', '-q', `${commit}^{tree}`]).trim()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Whether a folder holds anything; a missing folder holds nothing. A link where the folder should be counts. */
function hasEntries(path: string): boolean {
  try {
    if (lstatSync(path).isSymbolicLink()) return true;
    return readdirSync(path).length > 0;
  } catch { return false; }
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

/** Whether two files hold the same bytes; a missing one is never the same. */
function sameFile(a: string, b: string): boolean {
  try { return readFileSync(a).equals(readFileSync(b)); } catch { return false; }
}

/** Whether `path`, or a folder on the way to it, is a link in the checkout where git records none. */
function linkedOnTheWay(root: string, path: string, recordedLink: boolean): boolean {
  const parts = path.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const at = join(root, ...parts.slice(0, i));
    let link = false;
    try { link = lstatSync(at).isSymbolicLink(); } catch { return false; }
    if (link && !(i === parts.length && recordedLink)) return true;
  }
  return false;
}

const PBXPROJ = /(?:^|\/)[^/]+\.xcodeproj\/project\.pbxproj$/;
const ID = '[0-9A-Fa-f]{24}';
/** A one-line build file with no settings: a file in a build phase, compiled or copied as its phase does. */
const BUILD_FILE = new RegExp(`^\\s*(${ID})(?: /\\*[^*]*\\*/)? = \\{isa = PBXBuildFile; fileRef = ${ID}(?: /\\*[^*]*\\*/)?; \\};$`);
/** A one-line file reference. */
const FILE_REF = new RegExp(`^\\s*(${ID})(?: /\\*[^*]*\\*/)? = \\{isa = PBXFileReference; (.*)\\};$`);
/** One member of a list (`children = (`, `files = (`): an id, its comment, a comma. */
const LIST_ENTRY = new RegExp(`^\\s*(${ID})(?: /\\*[^*]*\\*/)?,$`);

/**
 * Whether two versions of a `project.pbxproj` build the same way: nothing differs but source files added or removed
 * (their file references, their build files with no settings, and their places in groups and build phases). Anything
 * else (a setting, a build phase, a script, a build file's own flags, a package, a reference outside the project or
 * one on more than one line) counts. Only what is added or removed is let through: an object both versions have must
 * be the same. Undefined (a version missing) counts.
 */
export function sameBuildGraph(before: string | undefined, after: string | undefined): boolean {
  if (before === undefined || after === undefined) return false;
  const a = before.split('\n'), b = after.split('\n');
  // Every one-line build file and file reference, and whether it may come or go (a file reference only if plain).
  const ids = (lines: string[]) => new Map(lines.flatMap((line) => {
    if (BUILD_FILE.test(line)) return [[BUILD_FILE.exec(line)![1]!, true] as const];
    const ref = FILE_REF.exec(line);
    return ref ? [[ref[1]!, plainReference(ref[2]!)] as const] : [];
  }));
  const was = ids(a), now = ids(b);
  // Only those one version has; one both have is left in, so a change to it differs.
  const only = new Set([...[...was.keys()].filter((id) => !now.has(id)), ...[...now.keys()].filter((id) => !was.has(id))]);
  if ([...only].some((id) => !(was.get(id) ?? now.get(id)))) return false;
  const rest = (lines: string[]) => lines.filter((line) => {
    const id = BUILD_FILE.exec(line)?.[1] ?? FILE_REF.exec(line)?.[1] ?? LIST_ENTRY.exec(line)?.[1];
    return !(id && only.has(id));
  }).join('\n');
  return rest(a) === rest(b);
}

/** A file reference inside the project: a relative path that never climbs out, in the project or a group. */
function plainReference(fields: string): boolean {
  const path = /(?:^|; )path = ("(?:[^"\\]|\\.)*"|[^;]+);/.exec(fields)?.[1]?.replace(/^"|"$/g, '');
  const tree = /(?:^|; )sourceTree = ("(?:[^"\\]|\\.)*"|[^;]+);/.exec(fields)?.[1]?.replace(/^"|"$/g, '');
  if (!path || path.startsWith('/') || path.split('/').includes('..') || path.includes('$')) return false;
  return tree === '<group>' || tree === 'SOURCE_ROOT';
}
