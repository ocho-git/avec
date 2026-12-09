// Avec gives way. A round starts only once its project has been quiet for a moment (a burst of saves from several
// chats becomes one round), and not while the person builds their own app, while someone waits on Avec for something
// (`build_app`, a screen opened live, play), or while the Mac is hot. A build already running is never stopped or
// paused: it runs at background priority (priority.ts), which already keeps it off the person's way.
//
// Giving way has limits: a person who builds without a pause, or chats that never stop editing, would otherwise never
// see a picture. After `maxYieldMs` of giving way to builds and waiters, a round goes ahead for at least `minRunMs`;
// and no round waits more than `maxWaitMs` in all, whatever the reason.
import { execFile } from 'node:child_process';

export interface ProcessRow { pid: number; ppid: number; comm: string; args?: string }
export interface Power { battery: boolean; lowPower: boolean; thermal: 'nominal' | 'serious' }

/**
 * What counts as someone building: an `xcodebuild`, or a compiler or linker at work, that Avec did not start and that no
 * agent's chat runs (its own builds are its turn, not the person's). Xcode's build service alone does not count: it
 * stays alive whenever a workspace is open. Indexing (`-index-file`, `-fsyntax-only`) does not count either.
 */
const BUILDING = /(^|\/)(xcodebuild|swift-frontend|swift-driver|swiftc|clang|clang\+\+|ld|ibtool|actool)$/;
const INDEXING = / -index-file\b| -fsyntax-only\b/;
/** A chat's agent: whatever runs below it is that chat's work. */
const AGENT = /(^|\/)(claude|codex)$/;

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
export const QUIET_ON_BATTERY_MS = 20_000;

export function psRows(): Promise<ProcessRow[]> {
  return new Promise((resolve) => execFile('/bin/ps', ['-A', '-o', 'pid=,ppid=,args='], { maxBuffer: 50_000_000, timeout: 5000 }, (error, stdout) => {
    if (error) return resolve([]);
    resolve(stdout.trim().split('\n').flatMap((line) => {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      // The program is the first word (Xcode's tools live in paths without spaces).
      return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), comm: m[3]!.split(' ')[0]!, args: m[3]! }] : [];
    }));
  }));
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
  maxYieldMs = 45_000;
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

  /** Whether the person is building something now (`BUILDING`, not Avec's, not a chat's, not indexing). */
  async userBuilding(): Promise<boolean> {
    const rows = await this.#processes();
    const byPid = new Map(rows.map((r) => [r.pid, r]));
    const ownedBy = (pid: number) => {
      for (let p = byPid.get(pid)?.ppid ?? 0, i = 0; p > 1 && i < 64; p = byPid.get(p)?.ppid ?? 0, i++) {
        if (p === this.#o.self) return 'avec';
        if (AGENT.test(byPid.get(p)?.comm ?? '')) return 'agent';
      }
      return undefined;
    };
    return rows.some((r) => BUILDING.test(r.comm) && !INDEXING.test(r.args ?? '') && r.pid !== this.#o.self && !ownedBy(r.pid));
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
