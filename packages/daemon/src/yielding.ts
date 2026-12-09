// Avec gives way. A round starts only once its project has been quiet for a moment (a burst of saves from several
// chats becomes one round), and not while the person builds their own app, while someone waits on Avec for something
// (`build_app`, a screen opened live, play), or while the Mac is hot. A background build already running is paused
// (SIGSTOP on its whole tree) while the person's own build runs or someone waits on Avec, and continued after.
//
// Giving way has a limit: a person who builds without a pause would otherwise never see a picture. After
// `maxYieldMs` of waiting, a round goes ahead for at least `minRunMs` (in the background, on the efficiency cores),
// then gives way again.
import { execFile } from 'node:child_process';

export interface ProcessRow { pid: number; ppid: number; comm: string }
export interface Power { battery: boolean; lowPower: boolean; thermal: 'nominal' | 'serious' }

/** What counts as someone building: Xcode's build tools, when Avec did not start them. */
const BUILD_TOOLS = /(^|\/)(xcodebuild|XCBBuildService|SWBBuildService|swift-frontend|swift-build|swift-driver)$/;

export interface YieldOptions {
  /** The daemon's process: whatever runs below it is Avec's own. */
  self: number;
  /** Every process, as `ps` lists it. */
  processes?: () => Promise<ProcessRow[]>;
  /** The Mac's power and heat. */
  power?: () => Promise<Power>;
  /** Builds Avec runs in the background now, by their leader's process id (capture/build.ts). */
  backgroundBuilds?: () => number[];
  /** Sends a signal to a process (tests put a stand-in here). */
  signal?: (pid: number, signal: 'SIGSTOP' | 'SIGCONT') => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** The pause after a project's last version before its round starts: a burst of saves makes one round. */
export const QUIET_MS = 3000;
/** The same, on battery or in Low Power Mode. */
export const QUIET_ON_BATTERY_MS = 20_000;

export function psRows(): Promise<ProcessRow[]> {
  return new Promise((resolve) => execFile('/bin/ps', ['-A', '-o', 'pid=,ppid=,comm='], { maxBuffer: 20_000_000, timeout: 5000 }, (error, stdout) => {
    if (error) return resolve([]);
    resolve(stdout.trim().split('\n').flatMap((line) => {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
      return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), comm: m[3]! }] : [];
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
  /** How long a round gives way at most before it goes ahead anyway. */
  maxYieldMs = 45_000;
  /** How long it then runs before it gives way again. */
  minRunMs = 15_000;
  /** Foreground requests running now (someone waits on them). */
  #foreground = 0;
  /** When each project last made a version. */
  #lastVersion = new Map<string, number>();
  #power: { at: number; value: Power } | undefined;
  #rows: { at: number; value: Promise<ProcessRow[]> } | undefined;
  /** Builds paused by Avec now, by leader, with every process of each tree that was stopped. */
  #paused = new Map<number, number[]>();
  /** Since when giving way has been held back (a round went ahead after `maxYieldMs`). */
  #goingAheadUntil = 0;
  #yieldingSince: number | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: YieldOptions) {
    this.#o = {
      processes: psRows,
      power: readPower,
      backgroundBuilds: () => [],
      signal: (pid, signal) => { try { process.kill(pid, signal); } catch { /* gone */ } },
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      ...options,
    };
  }

  /** Runs `work` as something someone waits on: rounds wait and background builds pause until it ends. */
  async foreground<T>(work: () => Promise<T>): Promise<T> {
    this.#foreground++;
    void this.tick();
    try {
      return await work();
    } finally {
      this.#foreground--;
      void this.tick();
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

  /** Whether the person is building something: one of Xcode's build tools runs that Avec did not start. */
  async userBuilding(): Promise<boolean> {
    const rows = await this.#processes();
    const parent = new Map(rows.map((r) => [r.pid, r.ppid]));
    const mine = (pid: number) => { for (let p = pid, i = 0; p > 1 && i < 64; p = parent.get(p) ?? 0, i++) if (p === this.#o.self) return true; return false; };
    return rows.some((r) => BUILD_TOOLS.test(r.comm) && !mine(r.pid));
  }

  /** Off with AVEC_YIELD=off (the test guard sets it): rounds start at once and nothing is paused. */
  off = process.env.AVEC_YIELD === 'off';

  /** Why a round should not start now, in words for the log; undefined when it may. */
  async reason(laneId: string): Promise<string | undefined> {
    if (this.off) return undefined;
    const power = await this.power();
    const quiet = power.battery || power.lowPower ? QUIET_ON_BATTERY_MS : QUIET_MS;
    const since = this.#o.now() - (this.#lastVersion.get(laneId) ?? 0);
    if (since < quiet) return 'the project is still changing';
    if (this.#o.now() < this.#goingAheadUntil) return undefined;
    if (this.#foreground > 0) return 'someone waits on Avec';
    if (power.thermal === 'serious') return 'the Mac is hot';
    if (await this.userBuilding()) return 'you are building';
    return undefined;
  }

  /**
   * Waits until a round of the project may start. Gives way at most `maxYieldMs` (the quiet pause after the last version
   * always), then lets rounds go ahead for `minRunMs`. Returns how long it waited and the last reason.
   */
  async turn(laneId: string, abort?: AbortSignal): Promise<{ waitedMs: number; why?: string }> {
    const started = this.#o.now();
    let why: string | undefined;
    for (;;) {
      if (abort?.aborted) return { waitedMs: this.#o.now() - started, why };
      const now = await this.reason(laneId);
      if (!now) { this.#yieldingSince = undefined; return { waitedMs: this.#o.now() - started, why }; }
      why = now;
      if (now !== 'the project is still changing') {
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

  /** Pauses or continues Avec's background builds as the person's builds and foreground requests come and go. */
  async tick(): Promise<void> {
    if (this.off) return;
    const builds = this.#o.backgroundBuilds();
    // Builds that ended while paused are forgotten.
    for (const leader of [...this.#paused.keys()]) if (!builds.includes(leader)) this.#paused.delete(leader);
    if (!builds.length && !this.#paused.size) return;
    const yieldNow = this.#o.now() >= this.#goingAheadUntil && (this.#foreground > 0 || (await this.userBuilding()) || (await this.power()).thermal === 'serious');
    if (yieldNow) {
      this.#yieldingSince ??= this.#o.now();
      if (this.#o.now() - this.#yieldingSince >= this.maxYieldMs) {
        this.#goingAheadUntil = this.#o.now() + this.minRunMs;
        this.#yieldingSince = undefined;
        this.#continueAll();
        return;
      }
      const rows = await this.#processes();
      for (const leader of builds) {
        if (this.#paused.has(leader)) continue;
        const tree = treeOf(rows, leader);
        for (const pid of tree) this.#o.signal(pid, 'SIGSTOP');
        this.#paused.set(leader, tree);
      }
    } else {
      this.#yieldingSince = undefined;
      this.#continueAll();
    }
  }

  /** Continues one paused build now: someone waits on its result. */
  resume(leader: number): void {
    const tree = this.#paused.get(leader);
    if (!tree) return;
    for (const pid of tree) this.#o.signal(pid, 'SIGCONT');
    this.#paused.delete(leader);
  }

  #continueAll(): void {
    for (const leader of [...this.#paused.keys()]) this.resume(leader);
  }

  /** Whether a build is paused now. */
  paused(leader: number): boolean {
    return this.#paused.has(leader);
  }

  /** Looks every second while Avec has background builds running. */
  start(): void {
    this.#timer ??= setInterval(() => void this.tick().catch(() => undefined), 1000);
    this.#timer.unref?.();
  }

  /** Continues everything paused and stops looking. */
  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#continueAll();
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
