// One simulator, driven for captures: screenshots through simctl, the accessibility tree and taps through serve-sim.
// Everything goes through a queue, so two jobs never use the simulator at once (spike 3: a launch during a
// test run made xcodebuild hang for ten minutes).
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ElementRegion, Rect } from '@avec/protocol';
import { fingerprint, namedElements, regionsWithin, type AxNode } from './regions.ts';

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// serve-sim exports its middleware but not its command, so the command is found beside the middleware.
const serveSim = join(dirname(createRequire(import.meta.url).resolve('serve-sim/middleware')), 'serve-sim.js');

export interface ScreenCapture {
  png: Buffer;
  /** Size in points. */
  screen: { width: number; height: number };
  regions: ElementRegion[];
  /** Every named element with its frame as the tree reports it, off-screen ones included. */
  elements: ElementRegion[];
  /** Set on a stitched still of a whole scrolling screen. `screen` is then the device's screen, not the picture. */
  pinned?: { top: number; bottom: number };
}

/** Runs jobs one after another. */
export class Queue {
  #tail: Promise<unknown> = Promise.resolve();
  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(job, job);
    this.#tail = next.catch(() => undefined);
    return next;
  }
}

export class Simulator {
  readonly udid: string;
  /**
   * Port of serve-sim's local server for this simulator, bound to 127.0.0.1 by serve-sim. The port asked for is
   * only a wish: when a server already runs for the device, serve-sim reuses it and reports that one's port.
   */
  port: number;
  readonly queue = new Queue();
  #repaired = false;

  constructor(udid: string, port: number) {
    this.udid = udid;
    this.port = port;
  }

  simctl(...args: string[]): Promise<{ stdout: string; stderr: string }> {
    return run('xcrun', ['simctl', ...args], { maxBuffer: 20_000_000 });
  }

  /** Boots the simulator if needed and makes sure serve-sim is attached to it. */
  async ready(): Promise<void> {
    await this.simctl('bootstatus', this.udid, '-b');
    // A fixed clock and full bars, so the status bar is the same in every still and never shows up as a change.
    await this.simctl('status_bar', this.udid, 'override', '--time', '9:41', '--batteryState', 'charged', '--batteryLevel', '100', '--wifiBars', '3', '--cellularBars', '4').catch(() => undefined);
    // The same text size and appearance for every still, whatever someone last set on this simulator.
    // Other sizes and dark mode are states of their own to capture, not an accident of the device.
    await this.simctl('ui', this.udid, 'content_size', 'large').catch(() => undefined);
    await this.simctl('ui', this.udid, 'appearance', 'light').catch(() => undefined);
    if (await this.#alive()) return;
    // No --allow-exec, ever: this server only needs the tree and touch input.
    const { stdout } = await run(process.execPath, [serveSim, '--detach', '--quiet', '-p', String(this.port), this.udid], { timeout: 60_000 });
    try {
      const started = JSON.parse(stdout.trim().split('\n').at(-1) ?? '{}') as { port?: number };
      if (started.port) this.port = started.port;
    } catch {
      // Keep the port we asked for.
    }
    for (let i = 0; i < 50 && !(await this.#alive()); i++) await sleep(200);
    if (!(await this.#alive())) throw new Error(`serve-sim did not start for simulator ${this.udid}.`);
  }

  async #alive(): Promise<boolean> {
    try {
      return (await fetch(`http://127.0.0.1:${this.port}/helper/${this.udid}/health`, { signal: AbortSignal.timeout(1500) })).ok;
    } catch {
      return false;
    }
  }

  async tree(): Promise<{ screen: { width: number; height: number }; regions: ElementRegion[]; elements: ElementRegion[] }> {
    const res = await fetch(`http://127.0.0.1:${this.port}/helper/${this.udid}/ax`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`The accessibility tree could not be read (${res.status}).`);
    const { screen, elements } = namedElements((await res.json()) as AxNode[]);
    return { screen, elements, regions: regionsWithin(elements, screen) };
  }

  async screenshot(): Promise<Buffer> {
    const dir = mkdtempSync(join(tmpdir(), 'avec-shot-'));
    try {
      const file = join(dir, 'screen.png');
      await this.simctl('io', this.udid, 'screenshot', '--type=png', file);
      return readFileSync(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Waits until two readings of the tree in a row are the same, then captures the picture and the tree. */
  async capture(settleMs = 600, timeoutMs = 6000): Promise<ScreenCapture> {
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
    return { png: await this.screenshot(), screen: reading.screen, regions: reading.regions, elements: reading.elements };
  }

  /** Taps the middle of a region. */
  async tap(frame: Rect, screen: { width: number; height: number }): Promise<void> {
    const x = (frame.x + frame.width / 2) / screen.width, y = (frame.y + frame.height / 2) / screen.height;
    await run(process.execPath, [serveSim, 'tap', '-d', this.udid, x.toFixed(4), y.toFixed(4)], { timeout: 15_000 });
  }

  /**
   * Drags a finger slowly up the middle of the screen, which scrolls the content down by about half a screen.
   * Slow on purpose: a quick flick would throw the content further than one screen and leave a gap.
   */
  async scrollDown(): Promise<void> {
    const event = (type: string, y: number) => run(process.execPath, [serveSim, 'gesture', '-d', this.udid, JSON.stringify({ type, x: 0.5, y })], { timeout: 15_000 });
    await event('begin', 0.7);
    for (const y of [0.66, 0.6, 0.52, 0.44, 0.4, 0.4]) await event('move', y);
    await event('end', 0.4);
  }

  /** Types text into whatever has focus. serve-sim types on a US keyboard. */
  async type(text: string): Promise<void> {
    await run(process.execPath, [serveSim, 'type', '-d', this.udid, text], { timeout: 30_000 });
  }

  /** On Xcode 27 the first taps can be ignored until input is repaired once. It restarts SpringBoard and closes apps. */
  async repairInput(): Promise<boolean> {
    if (this.#repaired) return false;
    this.#repaired = true;
    await run(process.execPath, [serveSim, 'repair-input', '-d', this.udid], { timeout: 90_000 });
    await run(process.execPath, [serveSim, '-k', this.udid], { timeout: 30_000 }).catch(() => undefined);
    await this.ready();
    return true;
  }

  async install(appPath: string): Promise<void> {
    await this.simctl('install', this.udid, appPath);
  }

  /** Starts the app fresh, with the permissions and location the map asks for, so no system prompt gets in the way. */
  async launch(bundleId: string, options: { permissions?: string[]; location?: { latitude: number; longitude: number }; arguments?: string[] } = {}): Promise<void> {
    await this.simctl('terminate', this.udid, bundleId).catch(() => undefined);
    for (const permission of options.permissions ?? []) await this.simctl('privacy', this.udid, 'grant', permission, bundleId);
    if (options.location) await this.simctl('location', this.udid, 'set', `${options.location.latitude},${options.location.longitude}`);
    await this.simctl('launch', this.udid, bundleId, ...(options.arguments ?? []));
  }
}
