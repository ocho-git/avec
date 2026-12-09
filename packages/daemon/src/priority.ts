// How hard Avec's work may lean on the Mac. Work nobody waits on (a round after a turn, the stills, the flows) runs in
// the background: on Apple silicon that is the efficiency cores, with disk and network throttled, so the person's own
// build and their apps keep the machine. Work someone waits on (an agent's `build_app`, opening a screen live, play)
// runs at normal priority, and lifts background work of the same project that is already running.
//
// The mechanism, measured on this Mac (macOS 27, M4 Max): a process started normally and then lowered with
// `taskpolicy -b -p <pid>` runs at priority 4 (PRIO_DARWIN_BG), every child it starts afterwards inherits that, and
// `taskpolicy -B -p <pid>` lifts it back to 31. A process started under `taskpolicy -b <program>` is lowered too, but
// `-B` does not lift it again, so Avec never starts work that way. A background process gets throttled disk I/O with
// it (setpriority(2): PRIO_DARWIN_BG). So a command is started through `/bin/sh`, which lowers itself and then
// `exec`s the command in the same process: lowered before it starts anything, and liftable later.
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

const LOWER = '/usr/sbin/taskpolicy -b -p $$ >/dev/null 2>&1; exec "$@"';

/**
 * The command line to start `command` with at the current priority: unchanged in the foreground, through `/bin/sh` that
 * lowers itself and `exec`s it in the background. The process id is the command's own either way.
 */
export function lowered(command: string, args: readonly string[], priority: Priority = currentPriority()): [string, string[]] {
  if (priority === 'foreground') return [command, [...args]];
  return ['/bin/sh', ['-c', LOWER, 'avec-background', command, ...args]];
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

/** The priority of a process, as `ps` says it (4: background, 31: normal). For tests and checks. */
export function priorityOf(pid: number): Promise<number | undefined> {
  return new Promise((resolve) => execFile('/bin/ps', ['-o', 'pri=', '-p', String(pid)], { timeout: 5000 }, (error, stdout) => resolve(error ? undefined : Number.parseInt(stdout.trim(), 10))));
}
