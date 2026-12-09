// Which stills does a change need retaken? The ones that ran the changed code.
//
// The app is built with the compiler's coverage counters. While a still is drawn the counters say which
// functions ran, and that is kept with the still's subject. After a change, the changed lines are set against
// those functions: a still is retaken when a function it ran changed, or when the change is to something the
// counters cannot see (a constant, a stored property, an asset). Measured in docs/spikes/7-coverage.md.
//
// Reading the source instead does not work: by name every screen reaches every other through navigation.
import { avecGit } from '../git.ts';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { captureAppearances, subjectKey, type ScreenMap } from '@avec/protocol';
import { lowered } from '../priority.ts';

const run = promisify(execFile);

/** Added to the `xcodebuild` line. Nothing changes in the app's project. */
export const coverageSettings = ['CLANG_COVERAGE_MAPPING=YES', 'CLANG_ENABLE_CODE_COVERAGE=YES'];

/** First and last line of a function, both included. */
export type Range = [start: number, end: number];
/** Per source file, relative to the repo root. */
export type Ranges = Record<string, Range[]>;

/** What is kept for one still. */
export interface Record_ {
  /** Git tree of the source the still was drawn from. */
  tree: string;
  /** The functions that ran while it was drawn. */
  ran: Ranges;
}

/** One run of the app with its counters going to a folder of its own. */
export interface Profile {
  /** Environment for `simctl launch`: where the launched app keeps its counters. */
  env: Record<string, string>;
  /** Reads the counters as they are now. `all` is every function in the build; `ran` those that have run. */
  read(app: string, root: string): Promise<{ all: Ranges; ran: Ranges } | undefined>;
  /** Removes the folder. */
  done(): void;
}

export function profile(): Profile {
  const dir = mkdtempSync(join(tmpdir(), 'avec-profile-'));
  return {
    // %c: the counters live in the file while the app runs, so ending the app from outside loses nothing.
    env: { SIMCTL_CHILD_LLVM_PROFILE_FILE: join(dir, 'run-%c.profraw') },
    async read(app, root) {
      try {
        const raws = readdirSync(dir).filter((name) => name.endsWith('.profraw')).map((name) => join(dir, name));
        if (!raws.length) return undefined;
        const data = join(dir, `read-${Date.now()}.profdata`);
        await run(...lowered('xcrun', ['llvm-profdata', 'merge', '-sparse', ...raws, '-o', data]));
        // A debug build keeps the app's code in a library beside a small launcher.
        const name = basename(app, '.app');
        const objects = [join(app, `${name}.debug.dylib`), join(app, name)].filter(existsSync);
        if (!objects.length) return undefined;
        const { stdout } = await run(...lowered('xcrun', ['llvm-cov', 'export', '-format=text', `-instr-profile=${data}`, objects[0]!, ...objects.slice(1).flatMap((o) => ['-object', o])]), { maxBuffer: 500_000_000 });
        return functionsOf(JSON.parse(stdout), root);
      } catch {
        return undefined; // No counters is not a failed still: it is then retaken on every change.
      }
    },
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

interface Export {
  data: { functions: { count: number; filenames: string[]; regions: number[][] }[] }[];
}

/** Turns `llvm-cov export` into line ranges, for the files under `root` only. */
export function functionsOf(exported: Export, root: string): { all: Ranges; ran: Ranges } {
  const all: Ranges = {}, ran: Ranges = {};
  const prefix = root.endsWith('/') ? root : `${root}/`;
  for (const fn of exported.data[0]?.functions ?? []) {
    const file = fn.filenames[0], region = fn.regions[0];
    if (!file?.startsWith(prefix) || !region) continue;
    const path = file.slice(prefix.length), range: Range = [region[0]!, region[2]!];
    (all[path] ??= []).push(range);
    if (fn.count > 0) (ran[path] ??= []).push(range);
  }
  return { all, ran };
}

/** What changed in one file between two trees. Line numbers are the old file's unless said otherwise. */
export interface FileChange {
  path: string;
  status: 'A' | 'M' | 'D';
  /** Old lines that were changed or removed. */
  lines: number[];
  /** Text put in with nothing taken out: the old line it follows, and the new file's lines it became. */
  inserts: { after: number; added: Range }[];
  /** Old lines replaced by new ones: which became which. Absent where nothing came in their place. */
  replaced?: { old: Range; added: Range }[];
}

/** Parses `git diff -U0 --no-renames` between two trees. */
export function parseDiff(text: string): FileChange[] {
  const files: FileChange[] = [];
  let current: FileChange | undefined;
  for (const line of text.split('\n')) {
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (header) {
      current = { path: header[2]!, status: 'M', lines: [], inserts: [] };
      files.push(current);
    } else if (current && line.startsWith('new file mode')) {
      current.status = 'A';
    } else if (current && line.startsWith('deleted file mode')) {
      current.status = 'D';
    } else if (current) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!hunk) continue;
      const from = Number(hunk[1]), count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      const to = Number(hunk[3]), added = hunk[4] === undefined ? 1 : Number(hunk[4]);
      if (count === 0) current.inserts.push({ after: from, added: [to, to + added - 1] });
      else {
        for (let n = from; n < from + count; n++) current.lines.push(n);
        if (added > 0) (current.replaced ??= []).push({ old: [from, from + count - 1], added: [to, to + added - 1] });
      }
    }
  }
  return files;
}

/** The `#Preview("name") { … }` blocks of a Swift file, by line. The counters do not cover them. */
export function previewBlocks(text: string): { name: string; range: Range }[] {
  const found: { name: string; range: Range }[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const start = /^\s*#Preview\s*\(\s*"((?:[^"\\]|\\.)*)"/.exec(lines[i]!);
    if (!start) continue;
    let depth = 0, opened = false, end = i;
    for (let j = i; j < lines.length && !(opened && depth === 0); j++) {
      // Braces inside strings are rare in a preview; a miss here only makes the block a line longer or shorter.
      for (const c of lines[j]!.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/\/.*$/, '')) {
        if (c === '{') { depth++; opened = true; }
        else if (c === '}') depth--;
      }
      end = j;
    }
    found.push({ name: start[1]!, range: [i + 1, end + 1] });
    i = end;
  }
  return found;
}

/** What one still is, for the question of whether a change touches it. */
export interface Subject {
  record: Record_ | undefined;
  /** The preview that draws it, when it is a preview still: its file's name and its own name. */
  preview?: { file: string; name: string };
}

/** Files that cannot change what the app looks like. */
const inert = /(^|\/)(\.avec\/|docs\/)|\.(md|txt)$|(^|\/)\.gitignore$/;
const blank = /^\s*(\/\/.*)?$/;

const innermost = (ranges: Range[] | undefined, from: number, to: number): Range | undefined =>
  (ranges ?? []).filter((r) => r[0] <= from && to <= r[1]).sort((a, b) => a[1] - a[0] - (b[1] - b[0]))[0];
const has = (ranges: Range[] | undefined, range: Range): boolean => (ranges ?? []).some((r) => r[0] === range[0] && r[1] === range[1]);

export interface Sources {
  /** Every function of the build the still was drawn from. */
  all: Ranges;
  /** A file as it was then, and as it is now. Undefined when it does not exist on that side. */
  before(path: string): string | undefined;
  after(path: string): string | undefined;
}

/**
 * Does this change mean the still has to be taken again? Returns why, or undefined when it does not.
 * Errs towards taking it again: anything the counters cannot see counts as touching every still.
 */
export function retakeReason(subject: Subject, changes: FileChange[], sources: Sources): string | undefined {
  const { record, preview } = subject;
  if (!record) return 'nothing is known about what it ran';
  const mine = (path: string, name: string) => preview !== undefined && preview.name === name && basename(path) === basename(preview.file);
  for (const change of changes) {
    const { path } = change;
    if (inert.test(path)) continue;
    // An asset, a string table, the project itself: any still might use it.
    if (!path.endsWith('.swift')) return `${path} is not Swift source`;
    // A new file is used by nothing until something else changes to use it, and that change is in the list.
    if (change.status === 'A') continue;
    const fns = sources.all[path];
    const was = sources.before(path);
    if (was === undefined) return `${path} could not be read as it was`;
    const old = was.split('\n');
    const previews = previewBlocks(old.join('\n'));
    const within = (from: number, to: number): string | undefined => {
      const fn = innermost(fns, from, to);
      if (fn) return has(record.ran[path], fn) ? `it ran ${path}:${fn[0]}` : undefined;
      const block = previews.find((p) => p.range[0] <= from && to <= p.range[1]);
      if (block) return mine(path, block.name) ? `its preview changed` : undefined;
      return `${path}:${from} is outside any function`;
    };
    const now = change.inserts.length || change.replaced?.length ? sources.after(path)?.split('\n') ?? [] : [];
    // Whether what came in place of an old line is code: a comment taken out of the way runs from now on.
    const becameCode = (line: number): boolean => {
      const hunk = change.replaced?.find((h) => h.old[0] <= line && line <= h.old[1]);
      if (!hunk) return false;
      for (let n = hunk.added[0]; n <= hunk.added[1]; n++) if (!blank.test(now[n - 1] ?? '')) return true;
      return false;
    };
    for (const line of change.lines) {
      if (blank.test(old[line - 1] ?? '') && !becameCode(line)) continue; // A comment or an empty line, still one.
      const reason = within(line, line);
      if (reason) return reason;
    }
    for (const insert of change.inserts) {
      // Only comments and empty lines were put in: nothing to draw differently.
      let silent = now.length > 0;
      for (let n = insert.added[0]; n <= insert.added[1] && silent; n++) silent = blank.test(now[n - 1] ?? 'x');
      if (silent) continue;
      // Put inside a function or a preview: that function or preview changed.
      if (innermost(fns, insert.after, insert.after + 1) || previews.some((p) => p.range[0] <= insert.after && insert.after + 1 <= p.range[1])) {
        const reason = within(insert.after, insert.after + 1);
        if (reason) return reason;
        continue;
      }
      // Put between declarations. New previews, comments and empty lines touch no existing still.
      const added = previewBlocks(now.join('\n'));
      for (let n = insert.added[0]; n <= insert.added[1]; n++) {
        if (blank.test(now[n - 1] ?? '')) continue;
        const block = added.find((p) => p.range[0] <= n && n <= p.range[1]);
        if (!block) return `${path}: something new was declared at line ${n}`;
        if (mine(path, block.name)) return 'its preview changed';
      }
    }
  }
  return undefined;
}

/** What was kept for each still of a lane, on disk beside the log. Private to this Mac; never sent to a canvas. */
export class Records {
  #dir: string;
  constructor(home: string, laneId: string) {
    this.#dir = join(home, 'coverage', laneId);
  }
  #file(kind: 'ran' | 'all', name: string): string {
    return join(this.#dir, `${kind}-${name.replace(/[^A-Za-z0-9_.-]/g, '_')}.json`);
  }
  get(subject: string): Record_ | undefined {
    try {
      return JSON.parse(readFileSync(this.#file('ran', subject), 'utf8')) as Record_;
    } catch {
      return undefined;
    }
  }
  /** Every function of the build made from that tree. */
  all(tree: string): Ranges | undefined {
    try {
      return JSON.parse(readFileSync(this.#file('all', tree), 'utf8')) as Ranges;
    } catch {
      return undefined;
    }
  }
  put(subject: string, tree: string, read: { all: Ranges; ran: Ranges }): void {
    mkdirSync(this.#dir, { recursive: true });
    writeFileSync(this.#file('ran', subject), JSON.stringify({ tree, ran: read.ran } satisfies Record_));
    if (!existsSync(this.#file('all', tree))) writeFileSync(this.#file('all', tree), JSON.stringify(read.all));
  }
  /** Every tree a still of this lane was drawn from: kept in Avec's repository while the record is (git.ts `tidyAvecRepo`). */
  trees(): string[] {
    const trees = new Set<string>();
    let names: string[] = [];
    try { names = readdirSync(this.#dir); } catch { return []; }
    for (const name of names) {
      if (name.startsWith('all-')) trees.add(name.slice(4, -'.json'.length));
      else if (name.startsWith('ran-')) try { trees.add((JSON.parse(readFileSync(join(this.#dir, name), 'utf8')) as Record_).tree); } catch { /* Half written: its tree is in an `all-` name too. */ }
    }
    return [...trees];
  }
  /** Forgets a still's record, so it is retaken at the next change. */
  drop(subject: string): void {
    rmSync(this.#file('ran', subject), { force: true });
  }
}

const show = (root: string, tree: string, path: string): string | undefined => {
  try {
    return avecGit(root, ['cat-file', 'blob', `${tree}:${path}`], { maxBuffer: 50_000_000 });
  } catch {
    return undefined;
  }
};

/**
 * Decides, for each still of a lane, whether the source as it is in `tree` needs it retaken.
 * Stills are compared with the tree they were each drawn from, which may be several versions back.
 */
export function retakes(root: string, records: Records, tree: string, subjects: { key: string; preview?: { file: string; name: string } }[]): Map<string, string | undefined> {
  const diffs = new Map<string, FileChange[]>();
  const answers = new Map<string, string | undefined>();
  const texts = new Map<string, string | undefined>();
  const text = (at: string, path: string): string | undefined => {
    const key = `${at}:${path}`;
    if (!texts.has(key)) texts.set(key, show(root, at, path));
    return texts.get(key);
  };
  for (const subject of subjects) {
    const record = records.get(subject.key);
    const all = record && records.all(record.tree);
    if (!record || !all) {
      answers.set(subject.key, 'nothing is known about what it ran');
      continue;
    }
    if (record.tree === tree) {
      answers.set(subject.key, undefined);
      continue;
    }
    let changes = diffs.get(record.tree);
    if (!changes) {
      try {
        changes = parseDiff(avecGit(root, ['diff', '-U0', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', record.tree, tree]));
      } catch {
        answers.set(subject.key, 'the source it was drawn from is gone');
        continue;
      }
      diffs.set(record.tree, changes);
    }
    const from = record.tree;
    answers.set(subject.key, retakeReason({ record, ...(subject.preview ? { preview: subject.preview } : {}) }, changes, { all, before: (path) => text(from, path), after: (path) => text(tree, path) }));
  }
  return answers;
}

/**
 * The stills whose code ran in a file when they were last drawn: where an edit to that file shows. Only subject
 * keys leave this Mac (in `file.changed`); the records themselves stay here.
 */
export function stillsThatRan(records: Records, subjects: readonly string[], path: string): string[] {
  return subjects.filter((key) => (records.get(key)?.ran[path]?.length ?? 0) > 0);
}

/** Every still the map asks for: one per state with a preview, one per flow step. */
export function subjectsOf(map: ScreenMap): { key: string; preview?: { file: string; name: string }; screenId?: string; stateId?: string; flowId?: string }[] {
  return captureAppearances(map).flatMap(appearance => [
    ...map.screens.flatMap((screen) => screen.states.filter((state) => state.preview).map((state) => ({ key: subjectKey({ screenId: screen.id, stateId: state.id, appearance }), preview: state.preview!, screenId: screen.id, stateId: state.id }))),
    ...map.flows.flatMap((flow) => flow.steps.map((step, stepIndex) => ({ key: subjectKey({ screenId: step.screen, flowId: flow.id, stepIndex, appearance }), flowId: flow.id }))),
  ]);
}

/** The part of the map to capture: the states to retake, and the flows with a step to retake. A flow is walked whole. */
export function narrowTo(map: ScreenMap, retake: ReadonlySet<string>): ScreenMap {
  return {
    ...map,
    screens: map.screens
      .map((screen) => ({ ...screen, states: screen.states.filter((state) => state.preview && captureAppearances(map).some(appearance => retake.has(subjectKey({ screenId: screen.id, stateId: state.id, appearance })))) }))
      .filter((screen) => screen.states.length),
    flows: map.flows.filter((flow) => flow.steps.some((step, stepIndex) => captureAppearances(map).some(appearance => retake.has(subjectKey({ screenId: step.screen, flowId: flow.id, stepIndex, appearance }))))),
  };
}
