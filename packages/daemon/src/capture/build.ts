// Builds the lane's app for the simulator and installs it, so flows are walked on what the code is now.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { mapPathProblems, type Lane, type ScreenMap } from '@avec/protocol';
import { readMap } from './flows.ts';
import { coverageSettings } from './coverage.ts';
import type { Simulator } from './simulator.ts';
import { isRoundCopy, roundDerived } from '../round-copy.ts';
import { step } from '../timings.ts';
import { currentPriority, jobsFor, liftTree, lowered, type Priority } from '../priority.ts';

const run = promisify(execFile);

/** Said when a round's build was stopped for a newer version: nothing of it is filed, and the newer round follows. */
export const OVERTAKEN = 'A newer version is waiting, and its round builds the app. The previous screens remain visible.';

/** Builds running now, by lane: a hold (runs.ts) stops them, and someone waiting on the lane lifts them. */
const running = new Map<string, Set<AbortController>>();
/** Each running build: its leader once started (xcodebuild; its build service is its child), priority, start. */
const builds = new WeakMap<AbortController, { leader?: number; priority: Priority; startedAt: number }>();
/** How long the last builds of each lane took, newest last: what "nearly done" is measured against. */
const took = new Map<string, number[]>();

/** Stops every build of the lane that is running now. */
export function stopBuilds(laneId: string): void {
  for (const abort of running.get(laneId) ?? []) abort.abort();
}

/**
 * Marks every build of the lane running in the background as waited on: someone waits on the lane now, and a build
 * already under way is the quickest way to an answer. Its processes stay at the utility level they started at (it can
 * only be set at the start, priority.ts); one lowered further after the fact is lifted back to it. Returns the leaders.
 */
export async function liftBuilds(laneId: string): Promise<number[]> {
  const lifted: number[] = [];
  for (const abort of running.get(laneId) ?? []) {
    const build = builds.get(abort);
    if (!build || build.priority === 'foreground') continue;
    build.priority = 'foreground';
    // By the tree, not the process group: SWBBuildService is xcodebuild's child but leads a group of its own
    // (measured with Xcode 27.1), and the compilers are its children.
    if (build.leader) { await liftTree(build.leader); lifted.push(build.leader); }
  }
  return lifted;
}

/** Whether a build `elapsed` ms in is past `nearly` of the median time of the lane's last builds (`last`, in ms). */
export function nearlyDone(elapsed: number, last: readonly number[], nearly = 0.7): boolean {
  if (!last.length) return false;
  const typical = [...last].sort((a, b) => a - b)[Math.floor(last.length / 2)]!;
  return elapsed >= nearly * typical;
}

/**
 * Stops the lane's background builds for a newer version, except one nearly done: past `nearly` of the time its last
 * builds took, finishing is cheaper than starting again. Returns how many were stopped.
 */
export function overtakeBuilds(laneId: string, nearly = 0.7, now = Date.now()): number {
  let stopped = 0;
  for (const abort of running.get(laneId) ?? []) {
    const build = builds.get(abort);
    if (!build || build.priority !== 'background') continue;
    if (nearlyDone(now - build.startedAt, took.get(laneId) ?? [], nearly)) continue;
    abort.abort(OVERTAKEN);
    stopped++;
  }
  return stopped;
}

/**
 * Builds and installs when the map names a project and a scheme. Without them the app is taken as installed already.
 * Returns how long the build took and where the app is, or undefined when there was nothing to build.
 * The build carries the compiler's coverage counters, so a still can say which code drew it (coverage.ts).
 */
/** Where a process on a lane's code starts (runs.ts `exec`): the live folder, or Avec's private copy while guarded. */
export type Exec = (lane: Lane, start: (root: string, keep: (child: ChildProcess) => void) => Promise<unknown>) => Promise<unknown>;
export const live: Exec = (lane, start) => start(lane.repoRoot, () => {});

/** Where builds from a guarded project's approved copy go: a folder of their own, never the live builds'. */
export const guardedDerived = (home: string, laneId: string) => join(home, 'derived', `${laneId}-guarded`);

/**
 * The guard on a simulator (server.ts `mayLaunch`): while a project is guarded, its code starts there only as built from
 * its own approved copy, in the launching lane's own `-guarded` folder (the lane the simulator is for, when one of them
 * is; never another guarded lane's build of the same bundle). Refused: an app under a bundle a guarded project's map
 * names that was not, and a link on a guarded project's simulator or on the Duo while it looks at it (the app a link
 * opens is not known). Every other project's apps start as ever; Apple's own too. Returns the app it must be.
 */
export function guardedLaunch(input: { bundleId: string | null; app: string | undefined; guarded: readonly Lane[]; bundles: (lane: Lane) => ReadonlySet<string>; on: (lane: Lane) => boolean; duo: boolean; home: string }): string | undefined {
  const { bundleId, app, guarded, bundles, on, duo, home } = input;
  if (bundleId?.startsWith('com.apple.') || !guarded.length) return undefined;
  if (bundleId === null) {
    const mine = guarded.find(on);
    if (mine) throw new Error(`${mine.title} is guarded: Avec opens no links on its simulator${duo ? ' (the Duo)' : ''}.`);
    return undefined;
  }
  const owners = guarded.filter((lane) => bundles(lane).has(bundleId));
  if (!owners.length) return undefined;
  const launching = owners.filter(on);
  const from = launching.length ? launching : owners;
  if (app && from.some((lane) => app.startsWith(guardedDerived(home, lane.id) + '/'))) return app;
  throw new Error(`${owners[0]!.title} is guarded, and what is installed on the simulator was not built from its approved copy. It is built again first.`);
}

/** Whether an app was built from a guarded project's approved copy (it lies in a `guardedDerived` folder). */
export function builtFromCopy(home: string, app: string): boolean {
  const derived = join(home, 'derived') + '/';
  return app.startsWith(derived) && /^[^/]+-guarded\//.test(app.slice(derived.length));
}

export async function buildAndInstall(home: string, lane: Lane, map: ScreenMap, sim: Simulator, target: { scheme?: string; bundleId?: string } = map.app, extra: { settings: readonly string[]; derived: string } = { settings: [], derived: join(home, 'derived', lane.id) }, exec: Exec = live): Promise<{ seconds: number; app: string; derived: string; root: string } | undefined> {
  const { project } = map.app;
  const { scheme } = target;
  let wanted = target.bundleId;
  if (!project || !scheme) return undefined;
  // Builds from the private copy (a guarded project) keep a derived folder of their own: going in and out of the
  // guard would otherwise rebuild everything each way (measured: 27 s against 2 s on a small app with pods).
  let derived = extra.derived;
  let settings = extra.settings;
  const started = Date.now();
  const abort = new AbortController();
  const mine = running.get(lane.id) ?? new Set();
  running.set(lane.id, mine.add(abort));
  const entry = { priority: currentPriority(), startedAt: Date.now() } as { leader?: number; priority: Priority; startedAt: number };
  builds.set(abort, entry);
  let root = lane.repoRoot;
  try {
    // The stop is registered above, before the gate hashes the copy: a stop meanwhile is seen here.
    await exec(lane, (at, keep) => {
      if (abort.signal.aborted) throw new Error('stopped');
      root = at;
      // What builds is read from the folder the gate handed over: while guarded, the copy whose tree the owner
      // approved, never the live map a chat may be editing.
      let build = { project, scheme };
      if (at !== lane.repoRoot) {
        // A round's copy of its version (round-copy.ts) builds as the live folder would, into the same folders, so hot
        // reload works from its paths; only a guarded project's approved copy builds apart, with today's settings.
        const round = isRoundCopy(home, at);
        // The app a round builds goes into a folder of its own: `avec build` builds the live folder into the usual one,
        // and the two would otherwise rebuild everything each time they took turns (the source paths differ).
        if (round && derived === join(home, 'derived', lane.id)) derived = roundDerived(home, lane.id);
        if (!round) {
          derived = guardedDerived(home, lane.id);
          // Hot reload is off while guarded (it compiles live files): the copy builds with today's settings only.
          settings = [];
        }
        const read = readMap(at);
        if (!read || 'problems' in read) throw new Error(round ? 'The screen map in this version is missing or broken, and it names the app to build.' : 'The screen map in the approved project is missing or broken, and it names the app to build.');
        const paths = mapPathProblems(read.map);
        if (paths.length) throw new Error(paths.join(' '));
        const inner = target === map.app ? read.map.app : read.map.app.previewHost;
        if (!read.map.app.project || !inner?.scheme) throw new Error('The screen map in the approved project names no project and scheme to build.');
        build = { project: read.map.app.project, scheme: inner.scheme };
        wanted = inner.bundleId;
      }
      // In the background at the utility level (priority.ts), which gives the cores to the person's work when it wants
      // them; with no cap on jobs on Apple silicon (`jobsFor`).
      return step('build', () => inGroup('xcodebuild', [...jobsFor(entry.priority), 'build', '-project', join(at, build.project), '-scheme', build.scheme, '-configuration', 'Debug', '-destination', `id=${sim.udid}`, '-derivedDataPath', derived, '-quiet', ...coverageSettings, ...settings], { maxBuffer: 50_000_000, timeout: 20 * 60_000, signal: abort.signal }, (child) => { if (child.pid) entry.leader = child.pid; keep(child); }));
    });
  } catch (error) {
    if (abort.signal.reason === OVERTAKEN) throw new Error(OVERTAKEN);
    if (abort.signal.aborted) throw new Error('The build was stopped: the project is guarded.');
    if (!(error as { stdout?: unknown }).stdout && !(error as { stderr?: unknown }).stderr && error instanceof Error && !/xcodebuild/.test(error.message)) throw error;
    const output = String((error as { stdout?: string }).stdout ?? '') + String((error as { stderr?: string }).stderr ?? '');
    const errors = output.split('\n').filter((line) => /error:/.test(line)).slice(0, 8);
    throw new Error(`The app did not build.\n${errors.join('\n') || output.slice(-1500)}`);
  } finally {
    mine.delete(abort);
  }
  if (abort.signal.reason === OVERTAKEN) throw new Error(OVERTAKEN);
  if (abort.signal.aborted) throw new Error('The build was stopped: the project is guarded.');
  took.set(lane.id, [...(took.get(lane.id) ?? []), Date.now() - entry.startedAt].slice(-5));
  const products = join(derived, 'Build', 'Products', 'Debug-iphonesimulator');
  const apps = existsSync(products) ? readdirSync(products).filter((name) => name.endsWith('.app')) : [];
  let app: string | undefined;
  for (const name of apps) {
    const { stdout } = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', join(products, name, 'Info.plist')]).catch(() => ({ stdout: '' }));
    if (!wanted || stdout.trim() === wanted) { app = join(products, name); break; }
  }
  if (!app) throw new Error(`The build finished but no app${wanted ? ` with bundle id ${wanted}` : ''} was found.`);
  await step('install', () => sim.install(app));
  return { seconds: Math.round((Date.now() - started) / 1000), app, derived, root };
}

/**
 * Runs a command in a process group of its own, as `execFile` would (its output, an error with `stdout` and `stderr`
 * when it fails), so that stopping it stops everything it started: xcodebuild's build service and script phases
 * outlive xcodebuild itself otherwise. `keep` is handed the leader (runs.ts waits for its whole group).
 */
export function inGroup(command: string, args: string[], options: { maxBuffer: number; timeout: number; signal: AbortSignal }, keep: (child: ChildProcess) => void): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // At the priority of the work it is for (priority.ts): the group leader keeps its process id either way.
    const [file, argv] = lowered(command, args);
    const child = spawn(file, argv, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    keep(child);
    let stdout = '', stderr = '', size = 0, why: string | undefined, running = true;
    // What it started, recorded while it runs with each process's start time: xcodebuild's build service leads a group
    // of its own and can be handed to launchd when xcodebuild goes, out of reach of both the group and the tree.
    const started = new Map<number, string>();
    const watch = async () => {
      while (running && child.pid) {
        for (const [pid, at] of descendants(await listing(), child.pid)) if (!started.has(pid)) started.set(pid, at);
        await new Promise((r) => setTimeout(r, WATCH_MS));
      }
    };
    void watch().catch(() => undefined);
    // Everything below it and everything it started that still runs, then its group.
    // Listed before anything is killed: a process whose parent dies first is handed to launchd, out of the tree.
    const killGroup = (reason: string) => {
      why ??= reason;
      const pid = child.pid;
      const group = () => { try { if (pid) process.kill(-pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } };
      if (!pid) return group();
      void killStarted(pid, started).finally(group);
    };
    const add = (into: 'out' | 'err') => (chunk: Buffer) => {
      size += chunk.length;
      if (size > options.maxBuffer) return killGroup('maxBuffer exceeded');
      if (into === 'out') stdout += chunk; else stderr += chunk;
    };
    child.stdout!.on('data', add('out'));
    child.stderr!.on('data', add('err'));
    const timer = setTimeout(() => killGroup('timed out'), options.timeout);
    const onAbort = () => killGroup('stopped');
    options.signal.addEventListener('abort', onAbort, { once: true });
    if (options.signal.aborted) onAbort();
    child.once('error', (error) => { clearTimeout(timer); reject(Object.assign(error, { stdout, stderr })); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      running = false;
      // Whatever it left running, in its group or started by it elsewhere, goes with it.
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ }
      if (child.pid) void killStarted(child.pid, started);
      if (code === 0 && !why) resolve({ stdout, stderr });
      else reject(Object.assign(new Error(`${command} ${why ?? (signal ? `was killed (${signal})` : `failed (${code})`)}`), { stdout, stderr }));
    });
  });
}

/** How often a running build's processes are recorded. */
const WATCH_MS = 1000;

type Row = { pid: number; ppid: number; at: string };

/** Every process, with its parent and its start time (which tells a process from a later one given the same id). */
function listing(): Promise<Row[]> {
  return new Promise((resolve) => execFile('/bin/ps', ['-A', '-o', 'pid=,ppid=,lstart='], { encoding: 'utf8', maxBuffer: 20_000_000, timeout: 5000 }, (error, stdout) => {
    if (error) return resolve([]);
    resolve(stdout.trim().split('\n').flatMap((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/); return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), at: m[3]!.trim() }] : []; }));
  }));
}

/** A process and everything below it now, with start times, deepest last. */
function descendants(rows: readonly Row[], root: number): [number, string][] {
  const kids = new Map<number, Row[]>();
  for (const r of rows) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r]);
  const out: [number, string][] = [];
  const walk = (pid: number) => { for (const k of kids.get(pid) ?? []) if (out.length < 2000) { out.push([k.pid, k.at]); walk(k.pid); } };
  const self = rows.find((r) => r.pid === root);
  if (self) out.push([root, self.at]);
  walk(root);
  return out;
}

/**
 * Kills a build's processes: everything below its leader now, and every process recorded below it while it ran that
 * still runs with the same start time (so a process id reused since is never touched). Deepest first.
 */
export async function killStarted(root: number, started: ReadonlyMap<number, string> = new Map()): Promise<void> {
  const rows = await listing();
  if (!rows.length) return;
  const now = new Map(rows.map((r) => [r.pid, r.at]));
  const doomed = new Map(descendants(rows, root));
  for (const [pid, at] of started) if (now.get(pid) === at) doomed.set(pid, at);
  for (const [pid, at] of started) for (const [kid, kidAt] of descendants(rows, pid)) if (now.get(pid) === at) doomed.set(kid, kidAt);
  for (const pid of [...doomed.keys()].reverse()) { if (pid === process.pid) continue; try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
}
