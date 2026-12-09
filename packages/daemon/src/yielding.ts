// Avec gives way. A round starts only once its project has been quiet for a moment (a burst of saves from several
// chats becomes one round), and not while the person builds their own app, while someone waits on Avec for something
// (`build_app`, a screen opened live, play), or while the Mac is hot. A build already running is never stopped or
// paused: it runs at background priority (priority.ts), which already keeps it off the person's way.
//
// Giving way is a courtesy, kept short now that rounds run at background priority anyway: a round waits for an
// explicit build of the person's, not for whatever Xcode compiles by itself after an edit. After `maxYieldMs` of
// giving way to builds and waiters, a round goes ahead for at least `minRunMs`; and no round waits more than
// `maxWaitMs` in all, whatever the reason.
import { execFile } from 'node:child_process';

/** A process: `comm` is its program's full path (spaces and all), `args` its command line. */
export interface ProcessRow { pid: number; ppid: number; comm: string; args?: string }
export interface Power { battery: boolean; lowPower: boolean; thermal: 'nominal' | 'serious' }

/**
 * What counts as the person building, when Avec did not start it and no agent's chat runs it (its builds are its turn):
 * - an explicit build: `xcodebuild` or `swift-build`;
 * - Xcode building: a compiler or linker below Xcode's build service, kept up for `SERVICE_MS` (Xcode also compiles
 *   by itself for a moment after an edit, for previews and diagnostics: that alone is not someone building).
 * Indexing (`-index-file`, `-fsyntax-only`) never counts, nor Xcode's build service on its own: it stays alive whenever
 * a workspace is open.
 */
const EXPLICIT = /(^|\/)(xcodebuild|swift-build)$/;
const COMPILING = /(^|\/)(swift-frontend|swift-driver|swiftc|clang|clang\+\+|ld|ibtool|actool)$/;
const SERVICE = /(^|\/)(SWBBuildService|XCBBuildService)$/;
const INDEXING = / -index-file\b| -fsyntax-only\b/;
/** A chat's agent, by its program or the script node runs: whatever runs below it is that chat's work. */
const AGENT = /(^|\/)(claude|codex)$/;
const AGENT_SCRIPT = /^\S*node\S* \S*\/(claude|codex)(\s|$)/;
/** How long Xcode's own compiling must last to count as the person building. */
export const SERVICE_MS = 5000;

export interface YieldOptions {
  /** The daemon's process: whatever runs below it is Avec's own. */
  self: number;
  /** Every process, as `ps` lists it. */
  processes?: () => Promise<ProcessRow[]>;
  /** The Mac's power and heat. */
  power?: () => Promise<Power>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** The pause after a project's last version before its round starts: a burst of saves makes one round. */
export const QUIET_MS = 3000;
/** The same, on battery or in Low Power Mode. */
export const QUIET_ON_BATTERY_MS = 8000;

export function psRows(): Promise<ProcessRow[]> {
  // Two listings, each with its free-text column last, so a path with spaces (Xcode at "/Applications/Xcode 26.app")
  // is read whole.
  const ps = (columns: string) => new Promise<string>((resolve) => execFile('/bin/ps', ['-A', '-o', columns], { maxBuffer: 50_000_000, timeout: 5000 }, (error, stdout) => resolve(error ? '' : stdout)));
  return Promise.all([ps('pid=,ppid=,comm='), ps('pid=,args=')]).then(([comms, argv]) => {
    const args = new Map(argv.trim().split('\n').flatMap((line) => { const m = line.trim().match(/^(\d+)\s+(.*)$/); return m ? [[Number(m[1]), m[2]!] as const] : []; }));
    return comms.trim().split('\n').flatMap((line) => {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), comm: m[3]!, args: args.get(Number(m[1])) ?? m[3]! }] : [];
    });
  });
}

/** `pmset`: on battery, Low Power Mode, a thermal warning. Unknown reads as plugged in and cool. */
export function readPower(): Promise<Power> {
  const pmset = (...args: string[]) => new Promise<string>((resolve) => execFile('/usr/bin/pmset', args, { timeout: 5000 }, (error, stdout) => resolve(error ? '' : stdout)));
  return Promise.all([pmset('-g', 'batt'), pmset('-g'), pmset('-g', 'therm')]).then(([batt, all, therm]) => parsePower(batt, all, therm));
}

/** What `pmset -g batt`, `pmset -g` and `pmset -g therm` say, read. */
export function parsePower(batt: string, all: string, therm: string): Power {
  const battery = /Now drawing from 'Battery Power'/.test(batt);
  const lowPower = /^\s*lowpowermode\s+1\b/m.test(all) || /^\s*powermode\s+1\b/m.test(all) && battery;
  // "CPU_Speed_Limit = 100" or no warning recorded: cool. A speed limit below 100, or a thermal warning level: hot.
  const limit = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(therm);
  const warning = /thermal warning level set to (\d+)/i.exec(therm) ?? /Thermal_Level\s*=\s*(\d+)/i.exec(therm);
  const thermal = (limit && Number(limit[1]) < 80) || (warning && Number(warning[1]) > 0) ? 'serious' : 'nominal';
  return { battery, lowPower, thermal };
}

export class Yielding {
  readonly #o: Required<YieldOptions>;
  /** How long a round gives way to builds and waiters before it goes ahead anyway. */
  maxYieldMs = 15_000;
  /** How long it then runs before it gives way again. */
  minRunMs = 15_000;
  /** The most a round waits for any reason, the project still changing included. */
  maxWaitMs = 120_000;
  /** Foreground requests running now (someone waits on them). */
  #foreground = 0;
  /** When each project last made a version. */
  #lastVersion = new Map<string, number>();
  #power: { at: number; value: Power } | undefined;
  #rows: { at: number; value: Promise<ProcessRow[]> } | undefined;
  /** Until when rounds go ahead without giving way (after `maxYieldMs`). */
  #goingAheadUntil = 0;
  #yieldingSince: number | undefined;
  /** Since when Xcode's build service has had a compiler at work, without a break. */
  #serviceSince: number | undefined;

  constructor(options: YieldOptions) {
    this.#o = {
      processes: psRows,
      power: readPower,
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      ...options,
    };
  }

  /** Runs `work` as something someone waits on: rounds wait until it ends. */
  async foreground<T>(work: () => Promise<T>): Promise<T> {
    this.#foreground++;
    try {
      return await work();
    } finally {
      this.#foreground--;
    }
  }

  get waitedOn(): boolean {
    return this.#foreground > 0;
  }

  /** A project made a version: its round waits for the project to be quiet. */
  versionMade(laneId: string): void {
    this.#lastVersion.set(laneId, this.#o.now());
  }

  async power(): Promise<Power> {
    if (this.#power && this.#o.now() - this.#power.at < 30_000) return this.#power.value;
    const value = await this.#o.power().catch((): Power => ({ battery: false, lowPower: false, thermal: 'nominal' }));
    this.#power = { at: this.#o.now(), value };
    return value;
  }

  #processes(): Promise<ProcessRow[]> {
    if (this.#rows && this.#o.now() - this.#rows.at < 1000) return this.#rows.value;
    const value = this.#o.processes().catch(() => []);
    this.#rows = { at: this.#o.now(), value };
    return value;
  }

  /** Whether the person is building something now (`EXPLICIT`, or `COMPILING` below Xcode's build service). */
  async userBuilding(): Promise<boolean> {
    const rows = await this.#processes();
    const byPid = new Map(rows.map((r) => [r.pid, r]));
    const above = (pid: number) => { const out: ProcessRow[] = []; for (let p = byPid.get(pid)?.ppid ?? 0, i = 0; p > 1 && i < 64; p = byPid.get(p)?.ppid ?? 0, i++) { const r = byPid.get(p); if (r) out.push(r); } return out; };
    const others = (r: ProcessRow) => r.pid !== this.#o.self && !above(r.pid).some((a) => a.pid === this.#o.self || AGENT.test(a.comm) || AGENT_SCRIPT.test(a.args ?? ''));
    if (rows.some((r) => EXPLICIT.test(r.comm) && others(r))) return true;
    const xcode = rows.some((r) => COMPILING.test(r.comm) && !INDEXING.test(r.args ?? '') && above(r.pid).some((a) => SERVICE.test(a.comm)) && others(r));
    if (!xcode) { this.#serviceSince = undefined; return false; }
    this.#serviceSince ??= this.#o.now();
    return this.#o.now() - this.#serviceSince >= SERVICE_MS;
  }

  /** Off with AVEC_YIELD=off (the test guard sets it): rounds start at once. */
  off = process.env.AVEC_YIELD === 'off';

  /** Why a round should not start now, in words for the canvas and the log; undefined when it may. */
  async reason(laneId: string): Promise<string | undefined> {
    if (this.off) return undefined;
    const power = await this.power();
    const quiet = power.battery || power.lowPower ? QUIET_ON_BATTERY_MS : QUIET_MS;
    const since = this.#o.now() - (this.#lastVersion.get(laneId) ?? 0);
    if (since < quiet) return 'waiting for edits to settle';
    if (this.#o.now() < this.#goingAheadUntil) return undefined;
    if (this.#foreground > 0) return 'waiting while someone waits on Avec';
    if (power.thermal === 'serious') return 'waiting for the Mac to cool down';
    if (await this.userBuilding()) return 'waiting for your build to finish';
    return undefined;
  }

  /**
   * Waits until a round of the project may start. Gives way to builds and waiters at most `maxYieldMs`, then lets rounds
   * go ahead for `minRunMs`; never waits more than `maxWaitMs` in all. `saying` is told each new reason (the canvas
   * shows it). Returns how long it waited and the last reason.
   */
  async turn(laneId: string, saying?: (why: string) => void): Promise<{ waitedMs: number; why?: string }> {
    const started = this.#o.now();
    let why: string | undefined;
    for (;;) {
      const now = await this.reason(laneId);
      if (!now) { this.#yieldingSince = undefined; return { waitedMs: this.#o.now() - started, why }; }
      if (now !== why) saying?.(now);
      why = now;
      if (this.#o.now() - started >= this.maxWaitMs) return { waitedMs: this.#o.now() - started, why: `${now}; went ahead after ${Math.round(this.maxWaitMs / 1000)} s` };
      if (now !== 'waiting for edits to settle') {
        this.#yieldingSince ??= this.#o.now();
        if (this.#o.now() - this.#yieldingSince >= this.maxYieldMs) {
          // Given way long enough: rounds go ahead for a while, in the background.
          this.#goingAheadUntil = this.#o.now() + this.minRunMs;
          this.#yieldingSince = undefined;
          return { waitedMs: this.#o.now() - started, why: `${now}; went ahead after ${Math.round(this.maxYieldMs / 1000)} s` };
        }
      }
      await this.#o.sleep(500);
    }
  }
}

/** A process and everything below it, from one `ps` listing. */
export function treeOf(rows: readonly ProcessRow[], root: number): number[] {
  const kids = new Map<number, number[]>();
  for (const r of rows) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r.pid]);
  const out: number[] = [];
  const walk = (pid: number) => { out.push(pid); for (const k of kids.get(pid) ?? []) if (out.length < 2000) walk(k); };
  walk(root);
  return out;
}
