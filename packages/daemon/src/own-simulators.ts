// Avec's own simulators: one per project, made and named by Avec, so the simulators the person uses are never
// installed into, relaunched, repaired, restyled or given a status bar by Avec.
//
// The simulator a project was given (`avec capture <id>`, or the booted one) is only a model: Avec's own is made with
// the same device type and iOS version (`simctl create`: a clone needs its source shut down, and the person's may be
// in use). It is kept across restarts (`ownDevices` in settings.json), booted headless when a round needs it (nothing
// here opens Simulator.app), and deleted when its project goes. At most `maxBooted` of them run at once (about 2 GB
// each, measured in spike 23); one idle for `idleMs` is shut down.
import type { Simulator } from './capture/simulator.ts';

export interface OwnDevice { udid: string; name: string; state: string; isAvailable?: boolean; deviceTypeIdentifier?: string }

export interface OwnSimulatorsOptions {
  /** `xcrun simctl`, as a Simulator with no device runs it. */
  simctl: (...args: string[]) => Promise<{ stdout: string }>;
  /** Avec's own device of each project, as kept in settings.json. */
  kept: () => Record<string, string>;
  /** Keeps a project's own device (or forgets it: undefined) in settings.json. */
  keep: (laneId: string, udid: string | undefined) => void;
  now?: () => number;
}

/** What Avec names its own simulator of a project: plain, and marked as Avec's. */
export const ownName = (title: string) => `Avec · ${title.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40) || 'project'}`;

export class OwnSimulators {
  readonly #o: Required<OwnSimulatorsOptions>;
  /** How many of Avec's own simulators may be booted at once. */
  maxBooted = 2;
  /** How long one may sit unused before it is shut down. */
  idleMs = 20 * 60_000;
  #making = new Map<string, Promise<string>>();
  #used = new Map<string, number>();

  constructor(options: OwnSimulatorsOptions) {
    this.#o = { now: Date.now, ...options };
  }

  async #devices(): Promise<OwnDevice[]> {
    const { stdout } = await this.#o.simctl('list', 'devices', '-j');
    const listed = JSON.parse(stdout) as { devices: Record<string, OwnDevice[]> };
    return Object.entries(listed.devices).flatMap(([runtime, devices]) => devices.map((d) => ({ ...d, runtime })));
  }

  /** The project's own simulator, if Avec has one for it. */
  udid(laneId: string): string | undefined {
    return Object.hasOwn(this.#o.kept(), laneId) ? this.#o.kept()[laneId] : undefined;
  }

  /** Whether a simulator is one of Avec's own. */
  owns(udid: string): boolean {
    return Object.values(this.#o.kept()).includes(udid);
  }

  /**
   * The project's own simulator, made now if it has none (or it was deleted): the same device type and iOS version as
   * `model`, the simulator the person gave the project. Never the model itself.
   */
  ensure(lane: { id: string; title: string }, model: string): Promise<string> {
    const making = this.#making.get(lane.id);
    if (making) return making;
    const next = this.#ensure(lane, model).finally(() => this.#making.delete(lane.id));
    this.#making.set(lane.id, next);
    return next;
  }

  async #ensure(lane: { id: string; title: string }, model: string): Promise<string> {
    const devices = await this.#devices();
    const kept = this.udid(lane.id);
    if (kept && devices.some((d) => d.udid === kept && d.isAvailable !== false)) return kept;
    const source = devices.find((d) => d.udid === model) as (OwnDevice & { runtime: string }) | undefined;
    if (!source?.deviceTypeIdentifier) throw new Error(`The simulator ${model} is not on this Mac any more. Pick one with avec capture <simulator-id>.`);
    const made = (await this.#o.simctl('create', ownName(lane.title), source.deviceTypeIdentifier, source.runtime)).stdout.trim();
    if (!/^[0-9A-F-]{36}$/i.test(made)) throw new Error('Avec could not make its own simulator for this project.');
    this.#o.keep(lane.id, made);
    console.log(`${new Date().toISOString()} ${lane.title}: Avec made its own simulator (${made}), so yours are left alone`);
    return made;
  }

  /**
   * Before a round uses the project's own simulator: noted as in use, and if booting it would put more than
   * `maxBooted` of Avec's own up, the one used longest ago (not `busy`) is shut down first.
   */
  async use(udid: string, busy: (udid: string) => boolean = () => false): Promise<void> {
    this.#used.set(udid, this.#o.now());
    if (!this.owns(udid)) return;
    const booted = (await this.#devices()).filter((d) => d.state === 'Booted' && d.udid !== udid && this.owns(d.udid));
    if (booted.length < this.maxBooted) return;
    const order = booted.filter((d) => !busy(d.udid)).sort((a, b) => (this.#used.get(a.udid) ?? 0) - (this.#used.get(b.udid) ?? 0));
    for (const d of order.slice(0, booted.length - this.maxBooted + 1)) await this.#o.simctl('shutdown', d.udid).catch(() => undefined);
  }

  /** Shuts down Avec's own simulators nobody has used for `idleMs`. Returns how many. */
  async idle(busy: (udid: string) => boolean = () => false): Promise<number> {
    let down = 0;
    for (const d of await this.#devices()) {
      if (d.state !== 'Booted' || !this.owns(d.udid) || busy(d.udid)) continue;
      if (this.#o.now() - (this.#used.get(d.udid) ?? 0) < this.idleMs) continue;
      await this.#o.simctl('shutdown', d.udid).catch(() => undefined);
      down++;
    }
    return down;
  }

  /** The project went: its own simulator is shut down and deleted. */
  async forget(laneId: string): Promise<void> {
    const udid = this.udid(laneId);
    if (!udid) return;
    this.#o.keep(laneId, undefined);
    await this.#o.simctl('shutdown', udid).catch(() => undefined);
    await this.#o.simctl('delete', udid).catch(() => undefined);
  }
}

/** A Simulator with no device: what runs `simctl list`, `create`, `shutdown` and `delete`. */
export const simctlOf = (sim: Simulator) => (...args: string[]) => sim.simctl(...args);
