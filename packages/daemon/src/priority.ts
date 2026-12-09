// How hard Avec's work may lean on the Mac. Work nobody waits on (a round after a turn, the stills, the flows) runs at
// the utility level: one thread at full speed on a performance core, a few cores in all, and the scheduler hands the
// cores to the person's own work (their build, their apps) the moment it wants them. Work someone waits on (an agent's
// `build_app`, opening a screen live, play) runs at normal priority.
//
// Measured on this Mac (macOS 27, M4 Max: 12 performance and 4 efficiency cores), 8 busy threads:
// - normal: 2.4 s alone; beside 12 busy threads of the person's, theirs took ×1.6 to ×1.75 as long;
// - utility (`taskpolicy -c utility`): 4.4 s alone (one thread 2.1 s, as normal; 12 threads 7.2 s); the person's ×1.08
//   to ×1.2;
// - background (PRIO_DARWIN_BG, `taskpolicy -b`): 60 to 68 s alone, 27 times normal (efficiency cores only, slowly
//   clocked), and disk throttled (2,000 small files: 2.6 s against 0.5); the person's ×1.13. That was 0.6.0's level, and
//   why its previews came 112 s after the last edit instead of 6 to 39.
// Throughput and latency tiers (`-t`, `-l`) and `nice` changed nothing measurable.
//
// The utility clamp can only be set when a program starts, and stays: `taskpolicy -c utility <program>` `exec`s the
// program in the same process (its pid is the program's), and everything it starts inherits it. So a background build
// that someone comes to wait on stays at utility (one thread at full speed still). Processes Avec does not start itself
// (Chromium, which Playwright starts) are lowered after the fact with `taskpolicy -b -p`, which `-B` lifts again.
//
// Which kind a piece of work is follows the async context: `foreground(() => ...)` marks everything it starts.
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, execFileSync } from 'node:child_process';
import { availableParallelism } from 'node:os';

export type Priority = 'background' | 'foreground';

const context = new AsyncLocalStorage<Priority>();

/** Runs `work` with everything it starts at normal priority. */
export function foreground<T>(work: () => T): T {
  return context.run('foreground', work);
}

/** Runs `work` with everything it starts in the background, even inside foreground work. */
export function background<T>(work: () => T): T {
  return context.run('background', work);
}

/** Off with AVEC_PRIORITY=normal: every process at normal priority, as before. */
const enabled = () => process.env.AVEC_PRIORITY !== 'normal' && process.platform === 'darwin';

/** The priority work started here gets: background unless inside `foreground`. */
export function currentPriority(): Priority {
  return enabled() ? context.getStore() ?? 'background' : 'foreground';
}

/**
 * The command line to start `command` with at the current priority: unchanged in the foreground, under
 * `taskpolicy -c utility` in the background. The process id is the command's own either way.
 */
export function lowered(command: string, args: readonly string[], priority: Priority = currentPriority()): [string, string[]] {
  if (priority === 'foreground') return [command, [...args]];
  return ['/usr/sbin/taskpolicy', ['-c', 'utility', command, ...args]];
}

/**
 * On an Intel Mac there are no efficiency cores: background priority still runs work at the lowest priority with its
 * disk and network throttled, but on the same cores as everything else, so a background build there would take every
 * core it can when the Mac is otherwise idle and compete harder when it is not. There, and only there, a background
 * xcodebuild is held to half the cores (`-jobs`); a build someone comes to wait on keeps that cap (Intel Macs are not
 * a case Avec tunes for further).
 */
export function jobsFor(priority: Priority, arch: string = process.arch): string[] {
  return arch === 'x64' && priority === 'background' ? ['-jobs', String(Math.max(2, Math.floor(availableParallelism() / 2)))] : [];
}

let efficiency: number | undefined;
/** The Mac's efficiency cores (where background work runs), at least 2. */
export function efficiencyCores(): number {
  if (efficiency !== undefined) return efficiency;
  try {
    efficiency = Number(execFileSync('/usr/sbin/sysctl', ['-n', 'hw.perflevel1.physicalcpu'], { encoding: 'utf8', timeout: 2000 }).trim());
  } catch {
    efficiency = NaN;
  }
  if (!Number.isFinite(efficiency) || efficiency! < 1) efficiency = Math.max(1, Math.floor(availableParallelism() / 4));
  efficiency = Math.max(2, efficiency!);
  return efficiency;
}

/** Every process in a process group, by `ps`. */
function groupMembers(pgid: number): Promise<number[]> {
  return new Promise((resolve) => execFile('/bin/ps', ['-A', '-o', 'pid=,pgid='], { maxBuffer: 10_000_000, timeout: 5000 }, (error, stdout) => {
    if (error) return resolve([pgid]);
    resolve(stdout.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter(([, g]) => g === pgid).map(([p]) => p!));
  }));
}

/** Every process below `pid` (and `pid`), by `ps`. */
function treeOf(pid: number): Promise<number[]> {
  return new Promise((resolve) => execFile('/bin/ps', ['-A', '-o', 'pid=,ppid='], { maxBuffer: 10_000_000, timeout: 5000 }, (error, stdout) => {
    // A process ps does not list (or no listing) is not confirmed: nothing is changed.
    if (error) return resolve([]);
    const kids = new Map<number, number[]>();
    const listed = new Set<number>();
    for (const [p, pp] of stdout.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number))) { listed.add(p!); kids.set(pp!, [...(kids.get(pp!) ?? []), p!]); }
    if (!listed.has(pid)) return resolve([]);
    const out: number[] = [];
    const walk = (p: number) => { out.push(p); for (const k of kids.get(p) ?? []) if (out.length < 2000) walk(k); };
    walk(pid);
    resolve(out);
  }));
}

const policy = (flag: '-b' | '-B', pids: readonly number[]) => Promise.all(pids.map((pid) => new Promise<void>((resolve) => execFile('/usr/sbin/taskpolicy', [flag, '-p', String(pid)], { timeout: 5000 }, () => resolve()))));

/** Lifts a background process group (a build Avec started) to normal priority: someone waits on it now. */
export async function liftGroup(pgid: number): Promise<number> {
  if (!enabled()) return 0;
  const pids = await groupMembers(pgid);
  await policy('-B', pids);
  return pids.length;
}

/** Lowers a process Avec started some other way (Chromium, an app in Avec's own simulator) and what runs below it. */
export async function lowerTree(pid: number): Promise<number> {
  if (!enabled()) return 0;
  const pids = await treeOf(pid);
  await policy('-b', pids);
  return pids.length;
}

/**
 * Lowers the processes `parent` started whose command matches (Chromium, which Playwright starts itself) and everything
 * below them: what they start afterwards inherits it.
 */
export async function lowerChildren(parent: number, match: RegExp): Promise<number> {
  if (!enabled()) return 0;
  const rows = await new Promise<string>((resolve) => execFile('/bin/ps', ['-A', '-o', 'pid=,ppid=,comm='], { maxBuffer: 10_000_000, timeout: 5000 }, (error, stdout) => resolve(error ? '' : stdout)));
  let lowered = 0;
  for (const line of rows.trim().split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (m && Number(m[2]) === parent && match.test(m[3]!)) lowered += await lowerTree(Number(m[1]));
  }
  return lowered;
}

/** Lifts a process and what runs below it to normal priority. */
export async function liftTree(pid: number): Promise<number> {
  if (!enabled()) return 0;
  const pids = await treeOf(pid);
  await policy('-B', pids);
  return pids.length;
}

/** The priority of a process, as `ps` says it (4: background, 20: utility, 31: normal). For tests and checks. */
export function priorityOf(pid: number): Promise<number | undefined> {
  return new Promise((resolve) => execFile('/bin/ps', ['-o', 'pri=', '-p', String(pid)], { timeout: 5000 }, (error, stdout) => resolve(error ? undefined : Number.parseInt(stdout.trim(), 10))));
}

// Processes Avec did not start itself and wants out of the way only while the person builds (the preview host drawing
// stills: the utility level cannot be set on it after the fact, and the background level made it 27 times slower).
// They run at normal priority and are lowered with `taskpolicy -b` while `person()` says the person is building,
// lifted again (-B) when they stop: checked every `FOLLOW_MS`.
export const FOLLOW_MS = 1000;
const following = new Map<number, 'low' | 'normal'>();
let person: (() => Promise<boolean>) | undefined;
let followTimer: NodeJS.Timeout | undefined;
let ticking = false;

/** How Avec tells the person is building (yielding.ts); set once by the daemon. */
export function watchPerson(building: (() => Promise<boolean>) | undefined): void {
  person = building;
}

/** Lowers `pid` and what runs below it while the person builds, from now until it ends or `stopFollowing`. */
export function followThePerson(pid: number, every = FOLLOW_MS): void {
  if (!enabled() || !(pid > 0)) return;
  following.set(pid, 'normal');
  void followTick();
  followTimer ??= setInterval(() => void followTick(), every);
  followTimer.unref();
}

/** Stops following `pid` and lifts it (someone looks at it now). */
export async function stopFollowing(pid: number): Promise<void> {
  following.delete(pid);
  if (!following.size && followTimer) { clearInterval(followTimer); followTimer = undefined; }
  await liftTree(pid);
}

async function followTick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    if (!following.size) { if (followTimer) clearInterval(followTimer); followTimer = undefined; return; }
    const want = (await person?.().catch(() => false)) ? 'low' : 'normal';
    for (const [pid, now] of [...following]) {
      if (now === want) continue;
      // A process that ended (ps lists no tree for it) is forgotten.
      const changed = want === 'low' ? await lowerTree(pid) : await liftTree(pid);
      if (!changed) following.delete(pid);
      else if (following.has(pid)) following.set(pid, want);
    }
  } finally {
    ticking = false;
  }
}
