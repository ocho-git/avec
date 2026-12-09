// What decides what a build runs, and whether a worktree still has it exactly as the commit it was cut from. A
// worktree of a project its owner already allowed builds without a card only while this says nothing differs.
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { ScreenMap } from '@avec/protocol';
import { avecGit, locate, snapshot } from './git.ts';
import { buildTimeSources, sameBuildGraph } from './pbxproj.ts';
export { sameBuildGraph };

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
const NOT_COMPARED = [':(exclude,icase,glob)**/.claude/worktrees/**'];
/** Installed packages git does not track: a fresh worktree has none, or its own. Not compared (docs/USING-AVEC.md). */
const INSTALLED = ['node_modules', 'Pods', '.build', 'DerivedData', 'vendor/bundle'].map((d) => `:(exclude,icase,glob)**/${d}/**`);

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
  // Case-insensitively: on a Mac's disk `Scripts/gen.py` is the file `**/scripts/**` means.
  return new RegExp(`^${out}$`, 'i');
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
export function sameBuildInputs(root: string, base: string, map: ScreenMap | undefined, projectRoot?: string, read?: string): boolean {
  try {
    // `read`: the checkout's tree read just now, off the event loop (lanes.ts `readFirst`, `prepare`).
    const tree = read ?? snapshot(root);
    const files = filesIn(root, tree);
    const paths = files.map((f) => f.path);
    const show = (at: string, path: string) => { try { return avecGit(root, ['cat-file', 'blob', `${at}:${path}`]); } catch { return undefined; } };
    const web = map?.app.web;
    const extra = new Set([...named(root, join(root, web?.cwd ?? '.'), [...(web?.command ?? []), ...(web?.build ?? [])]), ...buildPhaseFiles(root, paths), ...runnerFiles(root, paths)]);
    // What the build itself runs: the sources of the project's tools and of its local packages' plugins and macros,
    // as the approved commit and the checkout name them. Not told: every changed file counts (the owner is asked).
    const toolSources = paths.filter((p) => PBXPROJ.test(p)).flatMap((p) => [base, tree].map((at) => { const text = show(at, p); return text === undefined ? { files: [], dirs: [], patterns: [] } : buildTimeSources(text, dirname(dirname(p)).replace(/^\.$/, '')); }));
    const anything = toolSources.some((t) => t === undefined);
    const lower = (p: string) => p.toLowerCase();
    const extraLower = new Set([...extra, ...toolSources.flatMap((t) => t?.files ?? [])].map(lower));
    const dirs = toolSources.flatMap((t) => t?.dirs ?? []).map(lower);
    const patterns = toolSources.flatMap((t) => t?.patterns ?? []);
    const compared = (path: string) => !WORKTREES.test(path) && (anything || lower(path) === '.avec' || lower(path).startsWith('.avec/') || extraLower.has(lower(path)) || dirs.some((d) => lower(path).startsWith(d)) || patterns.some((re) => re.test(path)) || COMPARED.some((re) => re.test(path)));
    // Changed, added or gone since the commit, committed or not.
    const changed = avecGit(root, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', base, tree]).split('\0').filter(Boolean);
    // An Xcode project that only gained or lost source files is the same build: a file added to a target is compiled
    // as code, which the turn could have written into any file already there (`sameBuildGraph`).
    if (changed.some((path) => compared(path) && !(PBXPROJ.test(path) && !extra.has(path) && sameBuildGraph(show(base, path), show(tree, path))))) return false;
    // A file that came with a project change and is a link is not plain source: the build would read what it points at.
    const mode = new Map(files.map((f) => [f.path, f.mode]));
    if (changed.some((path) => PBXPROJ.test(path)) && changed.some((path) => mode.get(path) === '120000')) return false;
    // A compared file git ignores is in no commit: it must be the same as in the project's own checkout, or this
    // worktree brought it.
    const dir = mkdtempSync(join(tmpdir(), 'avec-index-'));
    let ignored: string[];
    try {
      const specs = [':(icase,literal).avec', ...BUILD_INPUTS.map((glob) => `:(icase,glob)${glob}`), ...[...extra].map((p) => `:(icase,literal)${p}`), ...INSTALLED, ...NOT_COMPARED];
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
