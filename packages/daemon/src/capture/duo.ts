// The iPhone Duo as a device group of its own (docs/FAST-CAPTURE.md, spike 22). Closed lights the outer display,
// open the inner one; each is a size of every state, taken in a simulator of its own, never drawn from an iPhone.
//
// The Duo's simulator is Avec's, made once, and only one is ever booted beside the projects' own simulators. It boots
// when someone looks at the Duo group (or chooses it), and shuts down after a while when nobody has. It runs the
// project's code, so both gates are checked before anything is installed, launched or reloaded on it.
import { captureAppearances, type Id, type Lane, type ScreenMap } from '@avec/protocol';
import { assertCaptureTree } from '../refresh.ts';
import type { Store } from '../store.ts';
import { withAppearance } from './appearance.ts';
import { duoKey, type HotHosts } from './hot.ts';
import { Simulator } from './simulator.ts';
import { Stills } from './stills.ts';

/** The two postures, as the sizes their pictures carry. Half open draws the same picture as open (spike 22). */
export const DUO_POSTURES = [
  { size: 'iPhone Duo, closed', degrees: 0, display: 1 },
  { size: 'iPhone Duo, open', degrees: 180, display: 3 },
] as const;

/** The name of Avec's own Duo simulator. Avec boots and shuts down only this one. */
export const DUO_NAME = 'Avec iPhone Duo';

/** How long the Duo stays up after nobody has looked at it. */
export const DUO_IDLE_MS = 10 * 60_000;

type Sim = Pick<Simulator, 'udid' | 'simctl' | 'simctlWith' | 'install' | 'ready' | 'capture' | 'queue'> & { display: number | undefined };

/** What the Duo group needs from the Mac. Fakeable. */
export interface DuoDevices {
  /** Avec's Duo simulator, made if there is none yet. */
  find(): Promise<string>;
  booted(udid: string): Promise<boolean>;
  shutdown(udid: string): Promise<void>;
  /** Sets the hinge, in degrees: 0 closed, 180 open. */
  fold(udid: string, degrees: number): Promise<void>;
  simulator(udid: string): Sim;
}

export interface DuoOptions {
  hot: HotHosts;
  /** Both gates, as hot reload checks them. */
  mayRun(lane: Lane): boolean;
  /**
   * Whether the last built host may go on the Duo: while its project is guarded, only one built from the approved copy
   * (build.ts `builtFromCopy`). One built from the live folder before the guard began waits for the next build.
   */
  mayInstall?(lane: Lane, app: string): boolean;
  devices: DuoDevices;
  idleMs?: number;
  now?: () => number;
}

export const hasDuo = (map: ScreenMap) => !!map.app.devices?.some((g) => g.family === 'duo');

export class DuoGroup {
  #options: DuoOptions;
  #seen = new Map<string, number>();
  #on = new Set<string>();
  /** The host app last built for each project, and the tree it was built from: installed on the Duo when its host is not running. */
  #apps = new Map<string, { app: string; tree: string }>();
  #udid: string | undefined;

  /** Whether the simulator is Avec's own Duo simulator, the one Avec may restart by itself. */
  owns(udid: string): boolean {
    return this.#udid !== undefined && this.#udid === udid;
  }

  constructor(options: DuoOptions) {
    this.#options = options;
  }

  #now() { return (this.#options.now ?? Date.now)(); }

  /** Someone has the Duo group of this project on screen, or chose it. It stays wanted until `look(…, false)`. */
  want(laneId: string): void {
    this.look(laneId, true);
  }

  /**
   * Whether someone has the Duo of this project on screen now. Returns true when that is new. The ten minutes
   * before it shuts down start when nobody has it on screen any more.
   */
  look(laneId: string, on: boolean): boolean {
    const fresh = on && !this.wanted(laneId);
    if (on) this.#on.add(laneId);
    else if (this.#on.delete(laneId)) this.#seen.set(laneId, this.#now());
    if (on) this.#seen.set(laneId, this.#now());
    return fresh;
  }

  wanted(laneId: string): boolean {
    if (this.#on.has(laneId)) return true;
    const seen = this.#seen.get(laneId);
    return seen !== undefined && this.#now() - seen < (this.#options.idleMs ?? DUO_IDLE_MS);
  }

  /** The preview host just built for a project from `tree`, for the Duo to install. */
  built(laneId: string, app: string, tree: string): void {
    this.#apps.set(laneId, { app, tree });
  }

  /**
   * The Duo's pictures of `tree`: every state with a preview, closed and open, light and dark as the map asks. The
   * Duo's host takes the change by hot reload when it can; otherwise the last built host is installed and launched.
   * Nothing happens unless the map has the Duo group, someone wants it, and both gates allow it. As on the project's own
   * simulator (hot-previews.ts `reloadPreviews`), the disk is checked against `tree` before a reload and after it.
   */
  async capture(store: Store, lane: Lane, map: ScreenMap, tree: string, versionId: Id, assertTree: () => void | Promise<void> = () => assertCaptureTree(lane.repoRoot, tree)): Promise<{ frames: Id[]; problems: string[] }> {
    const none = { frames: [], problems: [] };
    if (!hasDuo(map) || !this.wanted(lane.id) || !map.app.previewHost) return none;
    if (!(await this.#options.hot.mayRunNow(lane))) return none;
    const { hot, devices } = this.#options;
    // Nothing to run on it yet: the Duo is not booted for nothing. The next capture builds the host and comes back.
    if (hot.running(duoKey(lane.id)) === undefined && !this.#apps.has(lane.id)) return none;
    const udid = this.#udid ??= await devices.find();
    const sim = devices.simulator(udid);
    return sim.queue.run(async () => {
      await sim.ready();
      const key = duoKey(lane.id);
      let ready = false;
      // The engine compiles the files as they are on disk: saved again in between, the host may hold code of no version.
      const reload = async () => {
        await assertTree();
        const result = await hot.reload(lane, sim, tree, key);
        if (result.kind !== 'rebuild') {
          try { await assertTree(); } catch (error) {
            await hot.stop(lane.id, sim, key);
            throw error;
          }
        }
        return result;
      };
      if (hot.running(key) !== undefined) {
        const result = await reload();
        if (result.kind === 'waits') return none;
        if (result.kind === 'failed') return { frames: [], problems: ['iPhone Duo: the app did not build.'] };
        ready = result.kind === 'reloaded';
      }
      if (!ready) {
        const built = this.#apps.get(lane.id);
        if (!built) return { frames: [], problems: ['iPhone Duo: the preview host has not been built yet.'] };
        if (this.#options.mayInstall && !this.#options.mayInstall(lane, built.app)) return { frames: [], problems: ['iPhone Duo: the project is guarded, so it waits for a build from the approved project.'] };
        await sim.install(built.app);
        // It runs the code it was built from; a newer version is then reloaded into it, as on the project's own
        // simulator. What it cannot reload waits for the next build: no older code is shown as this version.
        if (!(await hot.launch(lane, map, sim, built.tree, key))) return none;
        if (built.tree !== tree) {
          const result = await reload();
          if (result.kind === 'waits') return none;
          if (result.kind !== 'reloaded') {
            await hot.stop(lane.id, sim, key);
            return { frames: [], problems: ['iPhone Duo: this version needs a build first; it is taken after the next one.'] };
          }
        }
      }
      const stills = new Stills(store, lane, versionId);
      const problems: string[] = [];
      let stopped = false;
      for (const posture of DUO_POSTURES) {
        if (stopped) break;
        await devices.fold(udid, posture.degrees);
        sim.display = posture.display;
        for (const appearance of captureAppearances(map)) if (!stopped) await withAppearance(sim, appearance, async () => {
          for (const screen of map.screens) for (const state of screen.states) {
            if (!state.preview) continue;
            // A hold, or a host that stopped: nothing more is taken.
            if (stopped || !this.#options.mayRun(lane) || hot.running(key) === undefined) { stopped = true; return; }
            try {
              await hot.open(lane, sim, state.preview, key);
              const shot = await sim.capture();
              stills.add({
                subject: { screenId: screen.id, stateId: state.id, appearance, size: posture.size }, source: 'preview',
                title: screen.states.length > 1 ? `${screen.title}: ${state.title}` : screen.title,
                png: shot.png, screen: shot.screen, regions: shot.regions, ...(screen.source ? { sourceFile: screen.source } : {}),
              });
            } catch (error) {
              problems.push(`iPhone Duo, ${screen.id}/${state.id}: ${error instanceof Error ? error.message : String(error)}`);
              if (!(await hot.alive(key, sim))) { hot.forget(key); stopped = true; return; }
            }
          }
        });
      }
      const frames = await stills.done();
      console.log(`${new Date().toISOString()} ${lane.title}: iPhone Duo, ${frames.length} stills${problems.length ? `; ${problems.join('; ')}` : ''}`);
      return { frames, problems };
    });
  }

  /** Shuts the Duo down when nobody has wanted it for a while. Run on a timer. */
  async idle(): Promise<void> {
    if (!this.#udid || [...this.#seen.keys()].some((laneId) => this.wanted(laneId))) return;
    const udid = this.#udid;
    if (!(await this.#options.devices.booted(udid))) return;
    for (const laneId of this.#seen.keys()) this.#options.hot.forget(duoKey(laneId));
    await this.#options.devices.shutdown(udid);
  }
}

/**
 * The Mac's side: Avec's Duo simulator found or made with `simctl`, and the hinge set through serve-sim. Only the one
 * Avec created is ever used, by the UDID it kept (`remembered`): a simulator someone else named the same is not Avec's.
 */
export function macDuo(simulator: (udid: string) => Simulator, serveSim: string, remembered: { get(): string | undefined; set(udid: string): void }): DuoDevices {
  const simctl = new Simulator('');
  return {
    async find() {
      const { stdout } = await simctl.simctl('list', 'devices', '-j');
      const devices = Object.values((JSON.parse(stdout) as { devices: Record<string, { name: string; udid: string; isAvailable?: boolean }[]> }).devices).flat();
      const kept = remembered.get();
      const mine = kept ? devices.find((d) => d.udid === kept && d.isAvailable !== false) : undefined;
      if (mine) return mine.udid;
      const { stdout: runtimes } = await simctl.simctl('list', 'runtimes', '-j');
      const ios = (JSON.parse(runtimes) as { runtimes: { identifier: string; isAvailable: boolean; platform?: string; supportedDeviceTypes?: { identifier: string }[] }[] }).runtimes
        .filter((r) => r.isAvailable && r.supportedDeviceTypes?.some((t) => t.identifier.endsWith('.iPhone-Duo')));
      const runtime = ios.at(-1);
      if (!runtime) throw new Error('No installed iOS runtime has the iPhone Duo. Add one in Xcode’s Components settings.');
      const made = (await simctl.simctl('create', DUO_NAME, 'com.apple.CoreSimulator.SimDeviceType.iPhone-Duo', runtime.identifier)).stdout.trim();
      if (!/^[0-9A-F-]{36}$/i.test(made)) throw new Error('The iPhone Duo simulator could not be made.');
      remembered.set(made);
      return made;
    },
    async booted(udid) {
      const { stdout } = await simctl.simctl('list', 'devices', 'booted');
      return stdout.includes(udid);
    },
    async shutdown(udid) {
      await simctl.simctl('shutdown', udid).catch(() => undefined);
    },
    async fold(udid, degrees) {
      const { execFile } = await import('node:child_process');
      await new Promise<void>((resolve, reject) => execFile(process.execPath, [serveSim, 'fold', String(degrees), '-d', udid], { timeout: 20_000 }, (error) => (error ? reject(error) : resolve())));
      // The other display goes dark and this one lights in 1.4 to 2.3 s (spike 22).
      await new Promise((resolve) => setTimeout(resolve, 2500));
    },
    simulator,
  };
}
