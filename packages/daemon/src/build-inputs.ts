// What decides what a build runs, and whether a worktree still has it exactly as the commit it was cut from. A
// worktree of a project its owner already allowed builds without a card only while this says nothing differs.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { ScreenMap } from '@avec/protocol';
import { git } from './git.ts';

/**
 * The files compared, as git globs. The same list a turn acting on someone else's words may not edit (wake.ts:
 * WAKE_DENIED_BUILD_INPUTS), less the installed packages git does not track, plus Ruby's and fastlane's files and
 * the files that change what git itself shows.
 */
export const BUILD_INPUTS = [
  '**/*.xcodeproj/**', '**/*.xcworkspace/**', '**/*.xcconfig', '**/*.xcfilelist', '**/project.yml', '**/Package.swift', '**/Package.resolved',
  '**/Podfile', '**/Podfile.lock', '**/Gemfile', '**/Gemfile.lock', '**/Fastfile', '**/fastlane/**', '**/Makefile',
  '**/package.json', '**/package-lock.json', '**/npm-shrinkwrap.json', '**/yarn.lock', '**/pnpm-lock.yaml', '**/bun.lock', '**/bun.lockb', '**/.npmrc',
  '**/*.config.*', '**/*.sh', '**/scripts/**', '**/.env*', '**/.dev.vars',
  '**/.claude/**', '**/.gitignore', '**/.gitattributes', '**/.gitmodules',
];
/** Worktrees inside a checkout are lanes of their own, compared on their own. */
const NOT_COMPARED = [':(exclude,glob)**/.claude/worktrees/**'];

/** Files of the project a command names: `scripts/dev.sh` in a map command, `"$SRCROOT/build.sh"` in a build phase. */
function named(root: string, at: string, words: string[]): string[] {
  const found: string[] = [];
  for (const word of words) {
    const path = relative(root, isAbsolute(word) ? word : join(at, word));
    if (path && !path.startsWith('..') && !isAbsolute(path) && existsSync(join(root, path))) found.push(path);
  }
  return found;
}

/** The scripts the Xcode projects' build phases name, as paths in the checkout. */
export function buildPhaseFiles(root: string): string[] {
  const found: string[] = [];
  let projects: string[] = [];
  try { projects = git(root, ['ls-files', '--', ':(glob)**/*.xcodeproj/project.pbxproj']).split('\n').filter(Boolean); } catch { return found; }
  for (const project of projects) {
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
 * Whether nothing that decides what the checkout at `root` builds differs from `base`: the files above, every file
 * the map's commands and the Xcode build phases name, and what git could be told not to show. Fails closed.
 */
export function sameBuildInputs(root: string, base: string, map: ScreenMap | undefined): boolean {
  try {
    const web = map?.app.web;
    const files = new Set([...named(root, join(root, web?.cwd ?? '.'), [...(web?.command ?? []), ...(web?.build ?? [])]), ...buildPhaseFiles(root)]);
    const specs = ['.avec', ...BUILD_INPUTS.map((glob) => `:(glob)${glob}`), ...[...files].map((p) => `:(literal)${p}`), ...NOT_COMPARED];
    if (git(root, ['diff', '--name-only', base, '--', ...specs])) return false;
    if (git(root, ['ls-files', '--others', '--exclude-standard', '--', ...specs])) return false;
    // A compared file git was told to stop looking at: assume-unchanged (a lowercase tag) or skip-worktree (S).
    if (git(root, ['ls-files', '-v', '--', ...specs]).split('\n').some((line) => /^[a-zS] /.test(line))) return false;
    // A compared file hidden by the repository's own exclude list, which no commit shows.
    for (const exclude of excludeFiles(root)) {
      if (git(root, ['ls-files', '--others', '--ignored', `--exclude-from=${exclude}`, '--', ...specs])) return false;
    }
    // A compared path, or a folder above it, swapped for a link: git does not follow it, the build does.
    for (const line of git(root, ['ls-files', '-s', '--', ...specs]).split('\n').filter(Boolean)) {
      const [mode, , , path] = line.split(/\s+/, 4) as [string, string, string, string];
      if (linkedOnTheWay(root, path, mode === '120000')) return false;
    }
    // Any submodule not at the commit the project records, or with changes of its own.
    if (git(root, ['diff', '--name-only', base, '--', '.gitmodules'])) return false;
    if (git(root, ['submodule', 'status', '--recursive']).split('\n').some((line) => /^[+\-U]/.test(line))) return false;
    const links = gitlinks(root);
    if (links.length && git(root, ['diff', '--name-only', '--ignore-submodules=none', base, '--', ...links.map((p) => `:(literal)${p}`)])) return false;
    return true;
  } catch {
    return false;
  }
}

/** The exclude lists of the repository: its shared one and the worktree's own, when there are any. */
function excludeFiles(root: string): string[] {
  const dirs = new Set([git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']), git(root, ['rev-parse', '--path-format=absolute', '--git-dir'])]);
  return [...dirs].map((d) => join(d, 'info', 'exclude')).filter((f) => existsSync(f) && readFileSync(f, 'utf8').split('\n').some((l) => l.trim() && !l.trim().startsWith('#')));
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

/** The submodules' paths, as git records them. */
function gitlinks(root: string): string[] {
  return git(root, ['ls-files', '-s']).split('\n').filter((l) => l.startsWith('160000 ')).map((l) => l.split('\t')[1]!).filter(Boolean);
}
