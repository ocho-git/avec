// Avec's own simulators: one per project, made and named by Avec, so the simulators the person uses are never
// installed into, relaunched, repaired, restyled or given a status bar by Avec.
//
// The simulator a project was given (`avec capture <id>`, or the booted one) is only a model: Avec's own is a clone of
// it (`simctl clone`: its apps, logins, permissions and keychain come along), made only while the model is shut down,
// since a clone needs that and the person's simulator is never shut down for Avec. While the model is in use Avec makes
// an empty one of the same device type and iOS version instead, and replaces it with a clone the first time the model
// is shut down (`fresh`). The person can ask for a new clone at any time (`refresh`). It is kept across restarts
// (`ownDevices` in settings.json), booted headless when a round needs it (nothing here opens Simulator.app), and
// deleted when its project goes. At most `maxBooted` of them run at once; one idle for `idleMs` is shut down.
import { execFile } from 'node:child_process';
import { lstatSync, readdirSync } from 'node:fs';
import type { Simulator } from './capture/simulator.ts';
import { lowered } from './priority.ts';

export interface OwnDevice { udid: string; name: string; state: string; isAvailable?: boolean; deviceTypeIdentifier?: string }

export interface OwnSimulatorsOptions {
  /** `xcrun simctl`, as a Simulator with no device runs it. */
  simctl: (...args: string[]) => Promise<{ stdout: string }>;
  /** Avec's own device of each project, as kept in settings.json. */
  kept: () => Record<string, string>;
  /** Keeps a project's own device (or forgets it: undefined) in settings.json. */
  keep: (laneId: string, udid: string | undefined) => void;
  /** Projects whose own simulator is empty, not a clone yet, as kept in settings.json. */
  fresh: () => readonly string[];
  setFresh: (laneId: string, fresh: boolean) => void;
  now?: () => number;
}

/** What Avec names its own simulator of a project: plain, and marked as Avec's. */
export const ownName = (title: string) => `Avec · ${title.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40) || 'project'}`;

export class OwnSimulators {
  readonly #o: Required<OwnSimulatorsOptions>;
  /** How many of Avec's own simulators may be booted at once. */
  maxBooted = 2;
  /** How long one may sit unused before it is shut down. */
  idleMs = 10 * 60_000;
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
    // One that is gone or unavailable is deleted (an unavailable one still takes disk), and a new one made.
    if (kept) await this.#o.simctl('delete', kept).catch(() => undefined);
    return this.#make(lane, model, devices);
  }

  /** A clone of the model when it is shut down, else an empty one of its kind, marked to be cloned later. */
  async #make(lane: { id: string; title: string }, model: string, devices: OwnDevice[]): Promise<string> {
    const source = devices.find((d) => d.udid === model) as (OwnDevice & { runtime: string }) | undefined;
    if (!source?.deviceTypeIdentifier) throw new Error(`The simulator this project was given (${model}) is not on this Mac any more. Pick one with avec capture <simulator-id>.`);
    const clone = source.state === 'Shutdown';
    const made = (clone
      ? await this.#o.simctl('clone', model, ownName(lane.title))
      : await this.#o.simctl('create', ownName(lane.title), source.deviceTypeIdentifier, source.runtime)).stdout.trim();
    if (!/^[0-9A-F-]{36}$/i.test(made)) throw new Error('Avec could not make its own simulator for this project.');
    this.#o.keep(lane.id, made);
    this.#o.setFresh(lane.id, !clone);
    console.log(`${new Date().toISOString()} ${lane.title}: Avec made its own simulator (${made}, ${clone ? `a clone of ${source.name}` : `empty: ${source.name} is in use, so it is cloned once it is shut down`}), so yours are left alone`);
    return made;
  }

  /** Whether the project's own simulator is empty, waiting for a clone of its model. */
  isFresh(laneId: string): boolean {
    return this.#o.fresh().includes(laneId);
  }

  /**
   * A new clone of the model in place of the project's own simulator: what the person asks for after logging in or
   * granting permissions in their own. Refused while the model runs (a clone needs it shut down; Avec never shuts it).
   */
  refresh(lane: { id: string; title: string }, model: string, busy: (udid: string) => boolean = () => false): Promise<string> {
    const before = this.#making.get(lane.id);
    const next = (async () => { await before?.catch(() => undefined); return this.#refresh(lane, model, busy); })();
    const held = next.finally(() => { if (this.#making.get(lane.id) === held) this.#making.delete(lane.id); });
    this.#making.set(lane.id, held);
    held.catch(() => undefined);
    return next;
  }

  async #refresh(lane: { id: string; title: string }, model: string, busy: (udid: string) => boolean): Promise<string> {
    const devices = await this.#devices();
    const source = devices.find((d) => d.udid === model);
    if (!source) throw new Error(`The simulator this project was given (${model}) is not on this Mac any more. Pick one with avec capture <simulator-id>.`);
    if (source.state !== 'Shutdown') throw new Error(`Shut down ${source.name} first: Avec copies it only while it is off, and never turns it off itself.`);
    const old = this.udid(lane.id);
    if (old && busy(old)) throw new Error('Avec is using this project’s simulator right now. Try again in a moment.');
    if (old) { await this.#o.simctl('shutdown', old).catch(() => undefined); await this.#o.simctl('delete', old).catch(() => undefined); }
    this.#o.keep(lane.id, undefined);
    return this.#make(lane, model, devices);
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
  /**
   * Best effort, for an own simulator that is still empty: the app's data (its documents, preferences, caches,
   * databases) copied from the person's simulator into Avec's, right after the app is installed there, so the first
   * stills are not of an app logged out or in onboarding. Read only on the person's side: their simulator is never
   * written to, nor its app stopped; a database caught mid-write is copied as it is (SQLite replays its journal).
   * Not carried: the keychain (a login kept there is not), app group containers and permissions. Returns whether
   * anything was copied.
   */
  async copyAppData(model: string, own: string, bundleId: string): Promise<boolean> {
    if (model === own || !this.owns(own)) return false;
    const container = async (udid: string) => (await this.#o.simctl('get_app_container', udid, bundleId, 'data').catch(() => ({ stdout: '' }))).stdout.trim();
    const from = await container(model), to = await container(own);
    if (!from.startsWith('/') || !to.startsWith('/') || from === to) return false;
    let names: string[];
    try { if (!lstatSync(from).isDirectory()) return false; names = readdirSync(from); } catch { return false; }
    if (!names.length) return false;
    // Avec's copy of the app is not running while its data is replaced.
    await this.#o.simctl('terminate', own, bundleId).catch(() => undefined);
    const [file, args] = lowered('/bin/cp', ['-c', '-R', '-p', '--', ...names.map((n) => `${from}/${n}`), `${to}/`]);
    return new Promise((resolve) => execFile(file, args, { timeout: 120_000, maxBuffer: 1_000_000 }, (error) => resolve(!error)));
  }

  async forget(laneId: string): Promise<void> {
    const udid = this.udid(laneId);
    if (!udid) return;
    this.#o.keep(laneId, undefined);
    this.#o.setFresh(laneId, false);
    await this.#o.simctl('shutdown', udid).catch(() => undefined);
    await this.#o.simctl('delete', udid).catch(() => undefined);
  }
}

/** A Simulator with no device: what runs `simctl list`, `create`, `shutdown` and `delete`. */
export const simctlOf = (sim: Simulator) => (...args: string[]) => sim.simctl(...args);
