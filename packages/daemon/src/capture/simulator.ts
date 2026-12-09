// One simulator, driven for captures: screenshots through simctl, the accessibility tree and taps through serve-sim.
// Everything goes through a queue, so two jobs never use the simulator at once (spike 3: a launch during a
// test run made xcodebuild hang for ten minutes).
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import type { ElementRegion, Rect } from '@avec/protocol';
import { promptAnswers, systemAlert, systemInFront, type PromptShape } from './alerts.ts';
import { fingerprint, namedElements, regionsWithin, type AxNode } from './regions.ts';
import { addStep } from '../timings.ts';
import { currentPriority, followThePerson, lowered, stopFollowing } from '../priority.ts';

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// serve-sim exports its middleware but not its command, so the command is found beside the middleware.
export const serveSim = join(dirname(createRequire(import.meta.url).resolve('serve-sim/middleware')), 'serve-sim.js');

export interface ScreenCapture {
  png: Buffer;
  /** Size in points. */
  screen: { width: number; height: number };
  regions: ElementRegion[];
  /** Every named element with its frame as the tree reports it, off-screen ones included. */
  elements: ElementRegion[];
  /** Set on a stitched still of a whole scrolling screen. `screen` is then the device's screen, not the picture. */
  pinned?: { top: number; bottom: number };
  /** The tree's root had no name: a system prompt was in front (alerts.ts). */
  nameless?: boolean;
}

/** A port on this Mac that nothing is listening on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('No free port.'))));
    });
  });
}

/** Runs jobs one after another. The time a job waits its turn is a step of the job it runs for (timings.ts). */
export class Queue {
  #tail: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  readonly name: string;
  constructor(name = 'queue') {
    this.name = name;
  }
  /** True while a job is running or queued. */
  get busy(): boolean {
    return this.#waiting > 0;
  }
  run<T>(job: () => Promise<T>): Promise<T> {
    this.#waiting++;
    const asked = performance.now();
    const start = () => { addStep(`${this.name}-wait`, performance.now() - asked); return job(); };
    const next = this.#tail.then(start, start).finally(() => void this.#waiting--);
    this.#tail = next.catch(() => undefined);
    return next;
  }
}

/** The flag the Device Hub sets in a simulator when it has taken over its input. */
export const INPUT_CUT = 'com.apple.coredevice.dtuhidd.active';

/** Whether `notifyutil -g` says the Device Hub has cut the simulator's input. */
export const inputCut = (said: string) => said.trim() === `${INPUT_CUT} 1`;

/**
 * When Avec itself last ended apps on a simulator: every app (the input repair), by UDID, or one app (an install over
 * it), by UDID and bundle.
 */
const endedAt = new Map<string, number>();
/** Says Avec is about to end, or has ended, `bundleId` on `udid` (every app when none is named): that is no crash. */
export function markEnded(udid: string, bundleId?: string, at = Date.now()): void {
  const key = bundleId ? `${udid}/${bundleId}` : udid;
  endedAt.set(key, Math.max(endedAt.get(key) ?? 0, at));
}
/** When Avec last ended `bundleId` on `udid`, or every app there; 0 if never. */
export function endedByAvec(udid: string, bundleId: string): number {
  return Math.max(endedAt.get(udid) ?? 0, endedAt.get(`${udid}/${bundleId}`) ?? 0);
}

/** The app last installed for each bundle on each simulator, by path: a launch while a project is guarded checks where it was built. */
const installed = new Map<string, string>();
export const installedApp = (udid: string, bundleId: string): string | undefined => installed.get(`${udid}|${bundleId}`);
/** Forgets where these bundles' installed apps came from, on every simulator: a guard began or ended for them. */
export function forgetInstalls(bundleIds: ReadonlySet<string>): void {
  for (const key of [...installed.keys()]) if (bundleIds.has(key.slice(key.indexOf('|') + 1))) installed.delete(key);
}

/**
 * What an app runs, for comparing two copies of it: a digest of its executable and every file of code it carries: the
 * libraries beside it (a Debug build's code is in `<name>.debug.dylib`), everything in `Frameworks/` (Flutter's
 * `App.framework` included) and `PlugIns/`, and any JavaScript bundle (`*.jsbundle`). Signatures are left out. Undefined
 * when it cannot be read. `cache`: a build Avec made is hashed once per build, until its executable changes.
 */
export async function appDigest(app: string, cache = false): Promise<string | undefined> {
  try {
    const { stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', join(app, 'Info.plist')]);
    const executable = stdout.trim();
    if (!executable || !existsSync(join(app, executable))) return undefined;
    const stamp = (() => { const s = statSync(join(app, executable)); return `${s.size}:${s.mtimeMs}:${s.ino}`; })();
    const kept = cache ? digests.get(app) : undefined;
    if (kept?.stamp === stamp) return kept.digest;
    const names = [executable, ...codeFiles(app)].filter((n, i, all) => all.indexOf(n) === i);
    const hash = createHash('sha256');
    for (const name of names) hash.update(name).update('\0').update(readFileSync(join(app, name))).update('\0');
    const digest = hash.digest('hex');
    if (cache) digests.set(app, { stamp, digest });
    return digest;
  } catch {
    return undefined;
  }
}
const digests = new Map<string, { stamp: string; digest: string }>();

/** The files of code in an app bundle, relative to it, sorted: what `appDigest` covers besides the executable. */
export function codeFiles(app: string): string[] {
  const out: string[] = [];
  const walk = (rel: string, all: boolean) => {
    for (const entry of readdirSync(join(app, rel), { withFileTypes: true })) {
      if (entry.name === '_CodeSignature' || entry.isSymbolicLink()) continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path, all || entry.name === 'Frameworks' || entry.name === 'PlugIns');
      else if (entry.isFile() && (all || entry.name.endsWith('.dylib') || entry.name.endsWith('.jsbundle'))) out.push(path);
    }
  };
  walk('', false);
  return out.sort();
}

/**
 * The bundle a `simctl` call starts, when it starts one: `launch` names it after its flags and the simulator, and
 * `openurl` starts whichever app takes the link (`null`: not known). `undefined`: the call starts nothing.
 */
export function launchedBy(args: readonly string[]): { udid: string; bundleId: string | null } | undefined {
  if (args[0] === 'openurl') return { udid: args[1] ?? '', bundleId: null };
  if (args[0] !== 'launch') return undefined;
  const plain = args.slice(1);
  let i = 0;
  while (i < plain.length && plain[i]!.startsWith('-')) i++;
  return { udid: plain[i] ?? '', bundleId: plain[i + 1] ?? null };
}

export class Simulator {
  readonly udid: string;
  /**
   * Asked before anything is launched on this simulator (server.ts: the guard). `bundleId` null: a link, whose app is
   * not known; `app`: where the installed app was built, when Avec installed it. Throws to refuse.
   */
  mayLaunch?: (bundleId: string | null, app: string | undefined) => void | string | Promise<void | string>;
  /**
   * Port of serve-sim's local server for this simulator, bound to 127.0.0.1 by serve-sim. The port asked for is
   * only a wish: when a server already runs for the device, serve-sim reuses it and reports that one's port.
   */
  port: number;
  readonly queue = new Queue('simulator');
  #input: WebSocket | undefined;
  #touches: Promise<void> = Promise.resolve();
  /** The screen's size in points, once it has been read. It does not change for a simulator. */
  screen: { width: number; height: number } | undefined;
  /** The device's own scale (pixels per point), from the last still whose size was read; it does not change for a device. */
  pixelScale: number | undefined;
  /** Which display a screenshot is of, on a device with two (the iPhone Duo: 1 outer, 3 inner). */
  display: number | undefined;

  /** The process each bundle was last launched as here, by Avec. */
  readonly pids = new Map<string, number>();

  /** Brings an app Avec launched in the background up to normal priority: someone is looking at it now. */
  async lift(bundleId: string): Promise<void> {
    const pid = this.pids.get(bundleId);
    if (pid) await stopFollowing(pid);
  }

  /** How long a `simctl` call may take (`simctlTimeout`). */
  timeouts = { short: 60_000, long: 5 * 60_000 };

  constructor(udid: string, port = 0) {
    this.udid = udid;
    this.port = port;
  }

  /**
   * `xcrun simctl`, with a time limit: one call that hangs would otherwise hold this simulator's queue for good.
   * Booting and installing get longer.
   */
  simctl(...args: string[]): Promise<{ stdout: string; stderr: string }> {
    return this.simctlWith({}, ...args);
  }

  /** `simctl` with extra environment. A variable named `SIMCTL_CHILD_X` reaches a launched app as `X`. */
  async simctlWith(env: Record<string, string>, ...args: string[]): Promise<{ stdout: string; stderr: string }> {
    // Every launch on this simulator passes here, whoever asks for it: a guarded project's code starts only as built
    // from its approved copy.
    const launch = launchedBy(args);
    if (!launch || !this.mayLaunch) return this.xcrun(args, env);
    const ask = () => this.mayLaunch!(launch.bundleId, launch.bundleId ? installedApp(launch.udid, launch.bundleId) : undefined);
    // A path back: the app must be that one. What the simulator holds is compared with it first, and put back from it
    // when it differs (installed over by hand, or by something Avec does not know of).
    const expected = await ask();
    if (typeof expected === 'string' && launch.bundleId) await this.#verify(launch.udid, launch.bundleId, expected);
    const out = await this.xcrun(args, env);
    // An app started for work nobody waits on (Avec's preview host drawing stills) runs at normal priority, lowered
    // only while the person builds (priority.ts `followThePerson`): the background level made drawing previews 27 times
    // slower, and the utility level can only be set by whoever starts a process. `launch` says `<bundle>: <pid>`.
    const pid = launch.bundleId ? Number(/:\s*(\d+)\s*$/.exec(out.stdout.trim())?.[1]) : NaN;
    if (launch.bundleId && pid > 0) {
      this.pids.set(launch.bundleId, pid);
      if (currentPriority() === 'background') followThePerson(pid);
    }
    // A guard that began while this launch was on its way: asked again, and the app ended if the answer changed.
    if (launch.bundleId) {
      try { await ask(); } catch (error) {
        await this.xcrun(['terminate', launch.udid, launch.bundleId]).catch(() => undefined);
        throw error;
      }
    }
    return out;
  }

  /** Makes sure the simulator runs `app` for `bundleId`: reinstalled from it when what is installed differs. */
  async #verify(udid: string, bundleId: string, app: string): Promise<void> {
    const want = await appDigest(app, true);
    if (!want) throw new Error('The app built from the approved project cannot be read. It is built again first.');
    const container = (await this.xcrun(['get_app_container', udid, bundleId, 'app']).catch(() => ({ stdout: '' }))).stdout.trim();
    if (container && (await appDigest(container)) === want) return;
    await this.install(app);
    const again = (await this.xcrun(['get_app_container', udid, bundleId, 'app']).catch(() => ({ stdout: '' }))).stdout.trim();
    if (!again || (await appDigest(again)) !== want) throw new Error('What is installed on the simulator is not the app built from the approved project.');
  }

  /** The one place `xcrun simctl` runs. */
  protected xcrun(args: readonly string[], env: Record<string, string> = {}): Promise<{ stdout: string; stderr: string }> {
    return run(...lowered('xcrun', ['simctl', ...args]), { maxBuffer: 20_000_000, ...(Object.keys(env).length ? { env: { ...process.env, ...env } } : {}), timeout: simctlTimeout(args, this.timeouts), killSignal: 'SIGKILL' });
  }

  /** Boots the simulator if needed and makes sure serve-sim is attached to it. */
  /** Asked before the simulator is booted or used for a round (server.ts: Avec's own simulators, own-simulators.ts). */
  beforeReady?: () => Promise<void>;
  /** Called once an app is installed on one of Avec's own simulators (the daemon copies the person's app data in). */
  afterInstall?: (bundleId: string) => Promise<void>;
  /**
   * Whether this simulator is Avec's to set up: its input repaired (which closes its apps), its status bar fixed and its
   * text size set. False for a simulator the person uses (server.ts: own-simulators.ts); then it is only booted.
   */
  mine: () => boolean = () => true;

  async ready(): Promise<void> {
    await this.beforeReady?.();
    await this.simctl('bootstatus', this.udid, '-b');
    if (this.mine()) {
      // Before anything runs on it: the repair restarts the simulator's input services and closes its apps.
      await this.repairInput();
      // A fixed clock and full bars, so the status bar is the same in every still and never shows up as a change.
      await this.simctl('status_bar', this.udid, 'override', '--time', '9:41', '--batteryState', 'charged', '--batteryLevel', '100', '--wifiBars', '3', '--cellularBars', '4').catch(() => undefined);
      // The same text size and appearance for every still, whatever someone last set on this simulator.
      // Other sizes and dark mode are states of their own to capture, not an accident of the device.
      await this.simctl('ui', this.udid, 'content_size', 'large').catch(() => undefined);
    }
    // Capture jobs select and restore appearance inside the simulator queue.
    if (await this.#alive()) return;
    // No --allow-exec, ever: this server only needs the tree and touch input.
    // A port nothing else has: asking for one that another simulator's server holds makes serve-sim answer with
    // that server, which does not serve this simulator.
    const { stdout } = await run(...lowered(process.execPath, [serveSim, '--detach', '--quiet', '-p', String(await freePort()), this.udid]), { timeout: 60_000 });
    try {
      const started = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as { port?: number; device?: string };
      if (started.device && started.device !== this.udid) throw new Error(`serve-sim answered for another simulator (${started.device}).`);
      if (started.port) this.port = started.port;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('serve-sim answered')) throw error;
      // Not JSON: keep the port we have.
    }
    for (let i = 0; i < 50 && !(await this.#alive()); i++) await sleep(200);
    if (!(await this.#alive())) throw new Error(`serve-sim did not start for simulator ${this.udid}.`);
  }

  async #alive(): Promise<boolean> {
    if (!this.port) return false; // Not known yet: serve-sim will say which port serves this simulator.
    try {
      return (await fetch(`http://127.0.0.1:${this.port}/helper/${this.udid}/health`, { signal: AbortSignal.timeout(1500) })).ok;
    } catch {
      return false;
    }
  }

  /** `nameless`: the root has no name, as when a system prompt is in front of every app (alerts.ts). */
  async tree(): Promise<{ screen: { width: number; height: number }; regions: ElementRegion[]; elements: ElementRegion[]; nameless?: boolean }> {
    const res = await fetch(`http://127.0.0.1:${this.port}/helper/${this.udid}/ax`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`The accessibility tree could not be read (${res.status}).`);
    const tree = (await res.json()) as AxNode[];
    const { screen, elements } = namedElements(tree);
    if (screen.width && screen.height) this.screen = screen;
    return { screen, elements, regions: regionsWithin(elements, screen), nameless: !tree[0]?.AXLabel?.trim() };
  }

  /** The app serve-sim says is in front, by bundle: iOS's own (SpringBoard) while one of its prompts is up. */
  async foreground(): Promise<string | undefined> {
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/helper/${this.udid}/foreground`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return undefined;
      const said = (await res.json()) as { bundleId?: unknown };
      return typeof said.bundleId === 'string' ? said.bundleId : undefined;
    } catch {
      return undefined;
    }
  }

  /** The prompt shapes to say no to, from the screen map of what runs here now (`promptAnswers`). */
  denied = new Set<PromptShape>();

  async screenshot(): Promise<Buffer> {
    const dir = mkdtempSync(join(tmpdir(), 'avec-shot-'));
    try {
      const file = join(dir, 'screen.png');
      await this.simctl('io', this.udid, 'screenshot', '--type=png', ...(this.display ? [`--display=${this.display}`] : []), file);
      return readFileSync(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Waits until two readings of the tree in a row are the same, then captures the picture and the tree. A system prompt
   * over the app (alerts.ts) is answered and the picture taken again: one never ends up in a still.
   */
  async capture(settleMs = 600, timeoutMs = 6000): Promise<ScreenCapture> {
    for (let answered = 0; ; answered++) {
      const shot = await this.#settled(settleMs, timeoutMs);
      // Read again after the picture: a prompt that came up while it was taken is in it.
      const after = await this.tree();
      const alert = systemAlert(shot.elements, !!shot.nameless, this.denied) ?? systemAlert(after.elements, !!after.nameless, this.denied);
      if (!alert) return shot;
      // The shape alone is never tapped: iOS's own process must be in front, or it is a screen of the app's (alerts.ts).
      if (!systemInFront(await this.foreground())) return shot;
      if (answered === 3) throw new Error(`A system prompt stays over the app: “${alert.title}”. No still was kept.`);
      console.log(`${new Date().toISOString()} simulator ${this.udid}: answered a system prompt over the app (“${alert.title}”: ${alert.answer.label ?? alert.shape})`);
      await this.tap(alert.answer.frame, shot.screen);
      settleMs = 800;
    }
  }

  async #settled(settleMs: number, timeoutMs: number): Promise<ScreenCapture> {
    await sleep(settleMs);
    let reading = await this.tree();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(350);
      const again = await this.tree();
      const same = fingerprint(again.elements) === fingerprint(reading.elements);
      reading = again;
      if (same) break;
    }
    // Right after an app launches the tree can say 0 × 0: the device's size is the last good one read (`tree`), so one
    // early reading does not fail the whole capture. Checked against the screenshot, as the device may have turned or
    // changed screens (the Duo's posture) since.
    const png = await this.screenshot();
    const good = !!(reading.screen.width && reading.screen.height);
    if (good) { const w = pngWidth(png); if (w) this.pixelScale = Math.round((w[0] / reading.screen.width) * 100) / 100; }
    const screen = good ? reading.screen : this.screen ? sizeFor(png, this.screen, this.pixelScale) : reading.screen;
    return { png, screen, regions: reading.regions, elements: reading.elements, ...(reading.nameless ? { nameless: true } : {}) };
  }

  /**
   * One input event, sent straight to serve-sim's input socket for this simulator.
   * serve-sim's framing: one byte for the kind of input, then the event as JSON. Only three kinds are ever
   * sent: a touch (3), a hardware button (4) and a key (6). The socket takes other things too, and none of
   * them go through here.
   */
  #send(kind: 3 | 4 | 6, event: object): Promise<void> {
    // One after another, in the order they were asked for: a begin and an end that arrive together
    // must not overtake each other while the socket is still opening.
    const sent = this.#touches.then(async () => {
      const ws = await this.#inputSocket();
      ws.send(Buffer.concat([Buffer.from([kind]), Buffer.from(JSON.stringify(event))]));
    });
    this.#touches = sent.catch(() => undefined);
    return sent;
  }

  /** One touch event. `x` and `y` run from 0 to 1. */
  touch(type: 'begin' | 'move' | 'end', x: number, y: number): Promise<void> {
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    return this.#send(3, { type, x: clamp(x), y: clamp(y) });
  }

  /** One key going down or coming up, by its USB keyboard usage. The simulator reads a US keyboard. */
  key(phase: 'down' | 'up', usage: number): Promise<void> {
    return this.#send(6, { type: phase, usage });
  }

  /** Presses the home button. */
  home(): Promise<void> {
    return this.#send(4, { button: 'home' });
  }

  #inputSocket(): Promise<WebSocket> {
    const open = this.#input;
    if (open && open.readyState === WebSocket.OPEN) return Promise.resolve(open);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}/helper/${this.udid}/ws`);
      ws.once('open', () => { this.#input = ws; resolve(ws); });
      ws.once('error', reject);
      ws.on('close', () => { if (this.#input === ws) this.#input = undefined; });
    });
  }

  /** Taps the middle of a region. */
  async tap(frame: Rect, screen: { width: number; height: number }): Promise<void> {
    const x = (frame.x + frame.width / 2) / screen.width, y = (frame.y + frame.height / 2) / screen.height;
    await this.touch('begin', x, y);
    await sleep(60);
    await this.touch('end', x, y);
  }

  /**
   * Drags a finger slowly up the middle of the screen, which scrolls the content down by about half a screen.
   * Slow on purpose: a quick flick would throw the content further than one screen and leave a gap.
   */
  async scrollDown(): Promise<void> {
    const from = 0.74, to = 0.36, steps = 40;
    await this.touch('begin', 0.5, from);
    for (let i = 1; i <= steps; i++) {
      await sleep(20);
      // Fast at first, creeping at the end: the finger is all but still when it lifts, so nothing is thrown on.
      const eased = 1 - (1 - i / steps) ** 3;
      await this.touch('move', 0.5, from + (to - from) * eased);
    }
    await sleep(120);
    await this.touch('end', 0.5, to);
  }

  /** Types text into whatever has focus. serve-sim types on a US keyboard. */
  async type(text: string): Promise<void> {
    await run(process.execPath, [serveSim, 'type', '--url', `http://127.0.0.1:${this.port}`, '-d', this.udid, text], { timeout: 30_000 });
  }

  /**
   * On Xcode 27 the Device Hub cuts the simulator's own touch and keyboard input on every boot: taps and swipes
   * reach nothing until the input services are restarted. Checked in 0.1 s; repaired only when cut, which restarts
   * the input services, closes running apps and needs serve-sim attached again. Returns whether it repaired.
   */
  async repairInput(): Promise<boolean> {
    const spawn = (...args: string[]) => this.simctl('spawn', this.udid, ...args);
    const cut = await spawn('notifyutil', '-g', INPUT_CUT).then(({ stdout }) => inputCut(stdout), () => false);
    if (!cut) return false;
    console.log(`${new Date().toISOString()} simulator ${this.udid}: the Device Hub had cut touch input; restoring it`);
    await spawn('notifyutil', '-s', INPUT_CUT, '0');
    markEnded(this.udid); // Running apps close with the input services: no app crashed.
    await spawn('launchctl', 'kickstart', '-k', 'system/com.apple.backboardd');
    markEnded(this.udid);
    // serve-sim's connection to the old input services is dead: it is started again.
    this.#input?.close();
    this.#input = undefined;
    await run(process.execPath, [serveSim, '-k', this.udid], { timeout: 30_000 }).catch(() => undefined);
    this.port = 0;
    await this.simctl('bootstatus', this.udid, '-b');
    return true;
  }

  async install(appPath: string): Promise<void> {
    // Installing over a running app ends it: that is not a crash. Only that app: another app's crash is still one.
    const bundleId = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', join(appPath, 'Info.plist')]).then(({ stdout }) => stdout.trim() || undefined, () => undefined);
    // Not known: nothing is marked, so a real crash of any app is never hidden (the host may then show one card too many).
    if (bundleId) markEnded(this.udid, bundleId);
    // Whatever was installed before under this bundle is replaced: until this one is in, nothing of it counts as known.
    if (bundleId) installed.delete(`${this.udid}|${bundleId}`);
    await this.simctl('install', this.udid, appPath);
    if (bundleId) { markEnded(this.udid, bundleId); installed.set(`${this.udid}|${bundleId}`, appPath); }
    if (bundleId && this.mine()) await this.afterInstall?.(bundleId).catch(() => undefined);
  }

  /**
   * What the screen map grants (`permissions`) and refuses (`deny`) is set before `bundleId` launches, where
   * `simctl privacy` can set it; prompts for the rest are answered by their shape (alerts.ts). Default: yes.
   */
  async presetPrivacy(bundleId: string, options: { permissions?: string[]; deny?: string[] }, strict = false): Promise<void> {
    const { revoke, shapes } = promptAnswers(options.deny);
    this.denied = shapes;
    // `launch` is strict: a permission simctl does not know fails it, as a typo in the map should.
    const grant = (permission: string) => this.simctl('privacy', this.udid, 'grant', permission, bundleId);
    for (const permission of options.permissions ?? []) if (!revoke.includes(permission)) await (strict ? grant(permission) : grant(permission).catch(() => undefined));
    for (const permission of revoke) await this.simctl('privacy', this.udid, 'revoke', permission, bundleId).catch(() => undefined);
  }

  /** Starts the app fresh, with the permissions and location the map asks for, so no system prompt gets in the way. */
  async launch(bundleId: string, options: { permissions?: string[]; deny?: string[]; location?: { latitude: number; longitude: number }; arguments?: string[]; env?: Record<string, string> } = {}): Promise<void> {
    await this.simctl('terminate', this.udid, bundleId).catch(() => undefined);
    await this.presetPrivacy(bundleId, options, true);
    if (options.location) await this.simctl('location', this.udid, 'set', `${options.location.latitude},${options.location.longitude}`);
    await this.simctlWith(options.env ?? {}, 'launch', this.udid, bundleId, ...(options.arguments ?? []));
  }
}

/** How long one `simctl` call may take: five minutes to boot or install, one minute for anything else. */
export function simctlTimeout(args: readonly string[], limits = { short: 60_000, long: 5 * 60_000 }): number {
  return args[0] === 'bootstatus' || args[0] === 'boot' || args[0] === 'install' ? limits.long : limits.short;
}

/** A PNG's width and height in pixels, if it is one. */
function pngWidth(png: Buffer): [number, number] | undefined {
  if (png.length < 24 || png.toString('ascii', 12, 16) !== 'IHDR') return undefined;
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  return w && h ? [w, h] : undefined;
}

/**
 * The size in points of a screenshot, given the device's last good size and its own scale: that size when the picture
 * has its shape, turned when the picture is turned, else the picture's size at the device's scale. Another shape and
 * no known scale: 0 × 0, so the still is refused rather than mapped wrong. A picture with no size: the last.
 */
export function sizeFor(png: Buffer, last: { width: number; height: number }, scale?: number): { width: number; height: number } {
  const size = pngWidth(png);
  if (!size) return last;
  const [w, h] = size;
  const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
  if (near(w / h, last.width / last.height)) return last;
  if (near(w / h, last.height / last.width)) return { width: last.height, height: last.width };
  if (!scale) return { width: 0, height: 0 };
  return { width: Math.round(w / scale), height: Math.round(h / scale) };
}

/**
 * Whether a simulator's status bar overrides (`simctl status_bar <udid> list`) are exactly those an Avec before 0.6 set
 * on the person's own simulator: 9:41, full battery, three Wi-Fi bars, four cell bars (as iOS 27.1 lists them). Any
 * other override, or one more, is the person's own and is left alone.
 */
export function isAvecStatusBar(listed: string): boolean {
  const lines = listed.split('\n').map((l) => l.trim()).filter((l) => l && !/^Current Status Bar Overrides:$|^=+$/.test(l));
  const expected = [/^Time: 0?9:41$/, /^WiFi Mode: \d+, WiFi Bars: 3$/, /^Cell Mode: \d+, Cell Bars: 4$/, /^Battery State: 2, Battery Level: 100, Not Charging: 0$/];
  // What iOS fills in beside them by itself.
  const filled = [/^DataNetworkType: \d+$/, /^Operator Name: Carrier$/];
  return expected.every((re) => lines.some((l) => re.test(l))) && lines.every((l) => expected.some((re) => re.test(l)) || filled.some((re) => re.test(l)));
}
