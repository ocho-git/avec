// Hot reload in a project's preview host: the new code of a change, loaded into the running host, with no build and
// no relaunch (docs/FAST-CAPTURE.md, spikes 18 and 21).
//
// The host is the one today's path builds, with three more settings, launched with Avec's library inserted. The
// library reloads nothing by itself: the daemon asks for each file, after checking three things.
//   1. Both gates: a project's first build waits for its owner's yes, and a change from someone who may not start
//      processes here is held (runs.ts). Launching the host builds the project's code; a reload runs it.
//   2. The change only touches code: no stored property, enum case or type declaration changed (shape.ts), no file
//      that is not Swift, no file added or removed. Anything else goes to today's build.
//   3. Avec has the file's compile command (compile-commands.ts).
// Each reload ends as reloaded (redraw), did not compile (say where, keep the last good pictures) or needs a build.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { mapSizes, type Lane, type ScreenMap } from '@avec/protocol';
import { avecGit, diffTrees } from '../git.ts';
import type { Lanes } from '../lanes.ts';
import type { Runs } from '../runs.ts';
import { buildAndInstall, live, type Exec } from './build.ts';
import { CompileCommands } from './compile-commands.ts';
import { hotLibrary } from './hot-library.ts';
import { defaultClock } from './previews.ts';
import { shapeChange } from './shape.ts';
import { Simulator, endedByAvec } from './simulator.ts';

/** Settings a hot-reload build adds on the command line. The project is not changed. */
export const HOT_SETTINGS = [
  // The compile commands, in the build log, for the engine to recompile one file.
  'EMIT_FRONTEND_COMMAND_LINES=YES',
  // Calls can be pointed at the new code.
  'OTHER_LDFLAGS=$(inherited) -Xlinker -interposable',
  // A private declaration's symbol is local and cannot be rebound: without this, edits in private views do nothing
  // while the engine says they took (spike 21).
  'OTHER_SWIFT_FLAGS=$(inherited) -Xfrontend -enable-private-imports',
  'COMPILATION_CACHE_ENABLE_CACHING=NO',
  // `some View` is compiled as AnyView, as Xcode's previews do: adding a modifier or a subview changes a body's concrete
  // type, and a reloaded body whose type differs from the one its callers were built with hangs or stops the host.
  'SWIFT_ENABLE_OPAQUE_TYPE_ERASURE=YES',
];

/** The host file has the redraw on reload: SwiftUI does not draw a view again because its code changed. */
/** How long what a page has in view counts without a word from it, and how long a chosen size is remembered. */
export const IN_VIEW_MS = 10 * 60_000, CHOSEN_MS = 30 * 60_000;
/** At most this many sizes are remembered as chosen per project: there are fewer device sizes than this. */
export const MAX_CHOSEN = 32;
/** At most this many other people's pages count per project, and this many per person (tabs). */
export const MAX_ROOM_PAGES = 32, MAX_PAGES_PER_PERSON = 4;

/**
 * What someone else's page says it has in view, kept to the pictures the project's map has: a state of a screen in the
 * map, at a size the map draws. Anything else is dropped before it is remembered.
 */
export function hintKeys(map: ScreenMap | undefined, keys: string[]): string[] {
  if (!map) return [];
  const sizes = new Set(mapSizes(map).map((s) => s.name));
  const states = new Map(map.screens.map((screen) => [screen.id, new Set(screen.states.map((state) => state.id))]));
  return keys.filter((key) => {
    // A size chosen for every screen (the page's size control), when the map draws that size.
    const every = /^screen:\*@([^@/]+)$/.exec(key);
    if (every) return sizes.has(every[1]!);
    const parts = /^(?:dark:)?screen:([^/@]+)(?:\/([^@]+))?(?:@([^@/]+))?$/.exec(key);
    const known = parts && states.get(parts[1]!);
    return !!known && (!parts[2] || known.has(parts[2])) && (!parts[3] || sizes.has(parts[3]));
  });
}

/** How often a reload that has not finished checks that the host still runs. */
export const GONE_EVERY_MS = 2000;
/**
 * Past this many files changed since the build, or a reload this slow, the next change is a build, which becomes the
 * new start: each reload compiles every file changed since the build again.
 */
export const RELOAD_MAX_FILES = 6, RELOAD_MAX_MS = 5000;
/**
 * How many reloads in a row over RELOAD_MAX_MS make the next change a build. One is noise: four files reloaded in
 * 4.2 to 4.4 s, and once in 5.07 s, and that single one cost a 7.7 minute round (docs/FAST-CAPTURE.md).
 */
export const RELOAD_SLOW_RUNS = 2;
/**
 * Whether a project reloads its preview host when nobody has set it (`hotReload` in settings.json). On: 0 crashes in
 * 67 reloads over two projects (docs/FAST-CAPTURE.md). A crash still takes only that project off until Avec starts
 * again, a project set to false never reloads, and nothing reloads while a project is guarded.
 */
export const HOT_RELOAD_DEFAULT = true;
export const RELOAD_HOOK = 'INJECTION_BUNDLE_NOTIFICATION';

export type ReloadResult =
  | { kind: 'reloaded'; ms: number; files: string[] }
  | { kind: 'failed'; errors: string[] }
  /** `stopped`: the host stopped by itself; it can be started again with the change (`restart`) before a build. */
  | { kind: 'rebuild'; reason: string; stopped?: true }
  | { kind: 'waits' };

/** The key of a project's second host, on the iPhone Duo's simulator. */
export const duoKey = (laneId: string) => `${laneId}~duo`;

/** In the host asset: the code that draws previews at other sizes off screen. */
export const SIZES_HOOK = 'AvecSizes';

/** One picture the host draws off screen: a preview, at a device's size, safe areas and scale, light or dark. */
/**
 * What the host says of a picture it drew. `whole`: the screen scrolls, and the picture holds all of its content, with
 * the bands that stay put at the top and bottom (points) and the device's own height. `first`: it scrolls, but its
 * scroll view could not be made taller (a sheet, a fixed frame), so the picture is the first screen only.
 */
/** A rectangle in points. */
export interface PointRect { x: number; y: number; width: number; height: number }

export interface DrawnLine { tall?: { top: number; bottom: number; height: number }; first?: true; /** Where live content is: a map, Look Around, a web view, video. */ live?: PointRect[] }

/** `whole`: when the screen scrolls, draw all of its content, not just the first screen (the project's own size). */
export interface SizeAsk { file: string; name: string; width: number; height: number; scale: number; top: number; bottom: number; dark: boolean; whole?: boolean }

export interface ReloadEvent { t: number; event: string; request?: string; file?: string; detail?: string }

interface Host {
  udid: string;
  bundleId: string;
  /** The git tree whose code the host runs. */
  tree: string;
  /** The tree it was launched with: the code of the app as built. */
  launched: string;
  log: string;
  requests: string;
  /** How much of the log has been read. */
  read: number;
  /** Every file loaded since the build, by absolute path: each reload loads all of them again, as one library. */
  loaded: Set<string>;
  /** How long the last reload took. */
  lastMs?: number;
  /** How many reloads in a row took longer than the line (RELOAD_MAX_MS). */
  slow?: number;
  /** Launched with the reload library: off, it only draws sizes and opens states, and never reloads. */
  reloads: boolean;
  /** When it was launched: an end by Avec after this (an install, the input repair) is not a crash. */
  startedAt: number;
  /** Launched while its project was guarded, through the gate's `exec`: the app built from the approved copy. */
  fromCopy: boolean;
}

/** What a redraw drew. `sizes`: the other sizes drawn, by name; the project's own is always drawn. */
export interface Drawn {
  versionId: string;
  map: ScreenMap;
  tree: string;
  sizes: Set<string>;
}

/** Rectangles as the host sends them, checked: at most twenty, each with four finite numbers. */
export function liveRects(value: unknown): PointRect[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((r) => {
    const o = r as Record<string, unknown>;
    const [x, y, width, height] = [o?.x, o?.y, o?.width, o?.height];
    return [x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n)) && (width as number) > 0 && (height as number) > 0 ? [{ x, y, width, height } as PointRect] : [];
  });
}

export interface HotOptions {
  home: string;
  /** The simulator a host is stopped on when the caller names none: the daemon's own (tests give a fake one). */
  simulator?: (udid: string) => Pick<Simulator, 'simctl'>;
  /**
   * Both gates, checked before every launch and every reload. Says false (and raises the card) when either waits.
   * `starting`: asked just before the code goes in, so a yes's pinned version is spent once it passes.
   */
  mayRun(lane: Lane, starting?: boolean): boolean;
  /** Reads what the gate decides on off the event loop first (runs.ts `prepare`); asked before every build, launch and reload. */
  prepare?: (lane: Lane) => Promise<void>;
  library?: (home: string) => Promise<string>;
  build?: typeof buildAndInstall;
  /** How long a reload may take. */
  reloadMs?: number;
  /** The caps on reloading (RELOAD_MAX_FILES, RELOAD_MAX_MS). */
  maxFiles?: number;
  maxMs?: number;
  /** How long drawing a set of sizes may take. */
  drawMs?: number;
  /** Whether the project reloads its host (`hotReload` in settings.json); `HOT_RELOAD_DEFAULT` when it says nothing. */
  reloads?: (lane: Lane) => boolean | undefined;
  /**
   * Where a build or a launch of the project's code starts (runs.ts `exec`): the live folder, or while the project is
   * guarded its approved copy, refused unless that tree was approved.
   */
  exec?: Exec;
  /**
   * The round's copy of its version (round-copy.ts), when the project has one and is not guarded: builds start there
   * instead of the live folder, and reloads compile its files. Edits in the live folder then never reach a round. With
   * `tree`, only when the copy holds that tree: else the live folder, checked as before.
   */
  roundRoot?: (lane: Lane, tree?: string) => string | undefined;
  /** Runs `run` while the round's copy cannot change (round-copy.ts `hold`): around each reload's compile. */
  hold?: <T>(lane: Lane, run: () => Promise<T>) => Promise<T>;
  /**
   * Whether a newer version of the project waits for its round: this round is overtaken. It keeps the host as it is
   * (no build because reloads got slow) and leaves any build to the newest version's round.
   */
  overtaken?: (lane: Lane) => boolean;
  /** Whether the project is guarded now (runs.ts): hot reload is off then, since the engine compiles the live files. */
  guarded?: (lane: Lane) => boolean;
  /**
   * A host with reloads stopped by itself: the project builds every change for the rest of this run. Called once per
   * project, with the simulator it ran on (on iOS 27.0 that simulator starts the host again only once it restarts).
   */
  onStopped?: (laneId: string, udid: string) => void;
}

/**
 * The hold's one gate (runs.ts `mayRun`), as every hot-reload build, launch, reload, draw and Duo capture asks it, and
 * asks again just before its process starts or its code is injected. A reload runs project code, so it waits exactly
 * as a build does. The gate raises the card and stops what runs when it says no.
 */
export function theGate(runs: Pick<Runs, 'mayRun'>): (lane: Lane, starting?: boolean) => boolean {
  return (lane, starting = false) => runs.mayRun(lane, false, starting) === undefined;
}

type Sim = Pick<Simulator, 'udid' | 'simctl' | 'simctlWith' | 'install'>;

export class HotHosts {
  #options: HotOptions;
  #hosts = new Map<string, Host>();
  #inView = new Map<string, Map<string, { keys: string[]; at: number }>>();
  #chosen = new Map<string, Map<string, number>>();
  /** Lanes the owner's own pages said something about since the last catch-up (`ownerAsked`). */
  #ownerAsked = new Set<string>();
  /** What the owner's pages had in view when an exact pass was last started for it (`ownerViewChanged`). */
  #ownerViewSeen = new Map<string, string>();
  /** What the last redraw of each lane drew: its version, the states, the code, and the other sizes drawn. */
  #drawn = new Map<string, Drawn>();
  #live = new Map<string, PointRect[]>();
  /** Hosts known to be in front since their last reload or launch: no need to bring them forward again. */
  #front = new Set<string>();
  /** Projects whose host stopped after a reload: every change builds until Avec starts again. */
  #stopped = new Set<string>();
  /** Counts what makes a lane's pictures in the background out of date: a newer change, someone opening a state live. */
  #generation = new Map<string, number>();

  constructor(options: HotOptions) {
    this.#options = options;
  }

  /** Whether the project can use hot reload: a preview host to build, and a host file with the redraw on reload. */
  usable(lane: Lane, map: ScreenMap): boolean {
    if (!map.app.project || !map.app.previewHost) return false;
    try {
      return readFileSync(join(this.sourceRoot(lane), '.avec', 'host', 'PreviewHostApp.swift'), 'utf8').includes(RELOAD_HOOK);
    } catch {
      return false;
    }
  }

  /**
   * Whether the project reloads its preview host: its setting (`HOT_RELOAD_DEFAULT` without one), and never again in
   * this run once a reload has stopped its host. Off, the host is built and launched without the reload library and
   * only draws sizes and exact stills; every change is a build.
   */
  reloads(lane: Lane): boolean {
    return !this.#stopped.has(lane.id) && !this.#options.guarded?.(lane) && (this.#options.reloads?.(lane) ?? HOT_RELOAD_DEFAULT);
  }

  /** Where the project's code is built and launched from (runs.ts `exec`). */
  get exec(): Exec {
    return this.#options.exec ?? live;
  }
  /** Where the project's code is built (and reloads compile from): the round's copy when it has one, else as `exec`. */
  get buildExec(): Exec {
    const exec = this.exec, round = this.#options.roundRoot;
    if (!round) return exec;
    return (lane, start) => exec(lane, (root, keep) => start(root === lane.repoRoot ? round(lane) ?? root : root, keep));
  }

  /** Whether a newer version of the project waits: its round is overtaken (`overtaken` option). */
  overtaken(lane: Lane): boolean { return this.#options.overtaken?.(lane) === true; }

  /** The folder a reload compiles a project's files in: the round's copy when it has one, else the live folder. */
  sourceRoot(lane: Lane, tree?: string): string { return this.#options.roundRoot?.(lane, tree) ?? lane.repoRoot; }


  /**
   * Whether a running host may be asked anything (a state, sizes, a reload): while its project is guarded, only one
   * launched from the approved copy. One from before the guard is stopped when it begins; this is the check behind it.
   */
  #trusted(lane: Lane, host: Host): boolean {
    return host.fromCopy || !this.#options.guarded?.(lane);
  }

  /** The tree the lane's running host has, when one is running. */
  running(laneId: string): string | undefined {
    return this.#hosts.get(laneId)?.tree;
  }

  commands(laneId: string): CompileCommands {
    return new CompileCommands(this.#options.home, laneId);
  }

  /**
   * Today's preview-host build with the hot-reload settings, in a folder of its own, and the compile commands kept.
   * Returns undefined when a gate waits. The host is not launched yet: today's stills are taken first (`launch`).
   */
  async build(lane: Lane, map: ScreenMap, sim: Sim): Promise<{ seconds: number; app: string; derived: string; root: string } | undefined> {
    if (!(await this.mayRunNow(lane, true)) || !map.app.previewHost) return undefined;
    this.forget(lane.id);
    this.forget(duoKey(lane.id));
    const derived = join(this.#options.home, 'derived', `${lane.id}-hot`);
    // Without reloads, today's build exactly (its settings and its folder): the host only draws.
    const reloads = this.reloads(lane);
    const built = await (this.#options.build ?? buildAndInstall)(this.#options.home, lane, map, sim as Simulator, map.app.previewHost, { settings: reloads ? HOT_SETTINGS : [], derived: reloads ? derived : join(this.#options.home, 'derived', lane.id) }, this.buildExec);
    if (built && reloads) this.commands(lane.id).harvest(join(derived, 'Logs', 'Build'));
    return built;
  }

  /**
   * Launches the host built by `build` with the library inserted, running the code of `tree`. `key`: which of the
   * project's hosts, when it has more than one (the iPhone Duo's is `duoKey`).
   */
  async launch(lane: Lane, map: ScreenMap, sim: Sim, tree: string, key = lane.id): Promise<boolean> {
    const host = map.app.previewHost;
    if (!host || !(await this.mayRunNow(lane))) return false;
    // Without reloads the library is never built nor inserted: the host only draws sizes and opens states.
    const reloads = this.reloads(lane);
    const library = reloads ? await (this.#options.library ?? hotLibrary)(this.#options.home) : undefined;
    // A hold may have begun while the library was built.
    if (!(await this.mayRunNow(lane, true))) return false;
    const dir = join(this.#options.home, 'hot', key);
    const requests = join(dir, 'requests');
    const log = join(dir, 'reload.jsonl');
    rmSync(requests, { recursive: true, force: true });
    mkdirSync(requests, { recursive: true });
    writeFileSync(log, '');
    const commands = this.commands(lane.id);
    if (library) commands.harvest(join(this.#options.home, 'derived', `${lane.id}-hot`, 'Logs', 'Build'));
    // What the map grants or refuses, set for the host's own bundle before it starts (alerts.ts).
    if ('presetPrivacy' in sim && typeof sim.presetPrivacy === 'function') await (sim as Simulator).presetPrivacy(host.bundleId, map.app.launch ?? {});
    const clock = ['-avecNow', map.app.clock ?? defaultClock];
    const startedAt = Date.now();
    // Through the gate's `exec`, as a build is: while guarded, only once the copy's tree is approved, and the simulator
    // (server.ts `mayLaunch`) starts only an app built from that copy.
    let fromCopy = false;
    await this.exec(lane, async (root) => {
      fromCopy = root !== lane.repoRoot;
      if (library) {
        await sim.simctlWith({
          SIMCTL_CHILD_DYLD_INSERT_LIBRARIES: library,
          SIMCTL_CHILD_AVEC_RELOAD_LOG: log,
          SIMCTL_CHILD_AVEC_RELOAD_REQUESTS: requests,
          // The engine's own cache of compile commands is one file in /tmp per app name, shared by every Avec home and
          // every project of that name, and read before the build's log: off, each reload compiles with this build's
          // command, as kept (docs/FAST-CAPTURE.md, the reload crash).
          SIMCTL_CHILD_NO_CACHING: '1',
        }, 'launch', '--terminate-running-process', sim.udid, host.bundleId, '-HotReloadingBuildLogsDir', commands.log, ...clock);
      } else {
        await sim.simctlWith({ SIMCTL_CHILD_AVEC_RELOAD_REQUESTS: requests }, 'launch', '--terminate-running-process', sim.udid, host.bundleId, ...clock);
      }
    });
    const entry: Host = { udid: sim.udid, bundleId: host.bundleId, tree, launched: tree, log, requests, read: 0, loaded: new Set(), reloads: !!library, startedAt, fromCopy };
    // With the library, its first word; without it, the simulator listing the app.
    const started = library ? await this.#until(entry, (events) => events.some((e) => e.event === 'started'), 15_000) : await this.#listed(sim, host.bundleId, 15_000);
    if (!started) return false;
    this.#hosts.set(key, entry);
    return true;
  }

  async #listed(sim: Sim, bundleId: string, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const { stdout } = await sim.simctl('spawn', sim.udid, 'launchctl', 'list').catch(() => ({ stdout: '' }));
      if (stdout.includes(`UIKitApplication:${bundleId}`)) return true;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return false;
  }

  /**
   * Brings the running host to the front on one preview, without relaunching it, and waits until it shows it. Says
   * where live content is on screen, as the host reports it (none from a host file from before that).
   */
  async open(lane: Lane, sim: Sim, preview: { file: string; name: string }, key = lane.id): Promise<PointRect[]> {
    const url = `avecpreview://open?file=${encodeURIComponent(preview.file)}&name=${encodeURIComponent(preview.name)}`;
    const host = this.#hosts.get(key);
    // No host: a link would start the app, past the gate and without the library.
    if (!host) throw new Error('the preview host is not running');
    if (!this.#trusted(lane, host)) { await this.stop(lane.id, sim, key); throw new Error('the preview host was not started from the approved project'); }
    // A host file from before this asks through a link. iOS asks whether to open one when the host is not in front.
    if (!this.drawsSizes(lane)) { await sim.simctl('openurl', sim.udid, url); return []; }
    // In front first, once per redraw: a `launch` of a running app brings it forward without starting it again.
    const brought = !this.#front.has(key);
    if (brought) await this.#toFront(host, key, sim);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ask = join(host.requests, `${id}.open`);
    writeFileSync(`${ask}.part`, url);
    renameSync(`${ask}.part`, ask);
    // Something else may have come to the front since (the app for flows, the live view): iOS suspends a host behind
    // it and it reads nothing. No answer soon, then it is brought forward once and given the rest of the time.
    let nudge = brought ? Infinity : Date.now() + 2000;
    let deadline = Date.now() + 5000;
    while (!existsSync(join(host.requests, `${id}.opened`))) {
      if (Date.now() > nudge) { nudge = Infinity; await this.#toFront(host, key, sim); deadline = Date.now() + 5000; }
      if (Date.now() > deadline) throw new Error('the preview host did not open this state');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const opened = join(host.requests, `${id}.opened`);
    let live: PointRect[] = [];
    for (let tries = 0; tries < 3; tries++) {
      try {
        const text = readFileSync(opened, 'utf8');
        if (text) live = liveRects((JSON.parse(text) as { live?: unknown }).live);
        break;
      } catch { await new Promise((resolve) => setTimeout(resolve, 20)); }
    }
    rmSync(opened, { force: true });
    return live;
  }

  /** Where the host drew live content in a preview at the project's own size, by version and subject. */
  noteLive(laneId: string, versionId: string, key: string, live: PointRect[] | undefined): void {
    const name = `${laneId}|${versionId}|${key}`;
    if (live?.length) this.#live.set(name, live);
    else this.#live.delete(name);
    // A few hundred at most are wanted: the newest version's.
    if (this.#live.size > 2000) this.#live.delete(this.#live.keys().next().value!);
  }

  liveOf(laneId: string, versionId: string, key: string): PointRect[] {
    return this.#live.get(`${laneId}|${versionId}|${key}`) ?? [];
  }

  /** Whether the lane's host still runs, as the simulator's launchd lists apps. */
  async alive(laneId: string, sim: Sim): Promise<boolean> {
    const host = this.#hosts.get(laneId);
    if (!host || host.udid !== sim.udid) return false;
    try {
      const { stdout } = await sim.simctl('spawn', sim.udid, 'launchctl', 'list');
      return stdout.includes(`UIKitApplication:${host.bundleId}`);
    } catch {
      return false;
    }
  }

  /**
   * Loads the code of `tree` into the lane's running host. Every changed file is checked first; any doubt is a build.
   */
  async reload(lane: Lane, sim: Sim, tree: string, key = lane.id): Promise<ReloadResult> {
    // Since the last redraw something else may have come to the front (the app for flows, the live view).
    this.#front.delete(key);
    const host = this.#hosts.get(key);
    if (!this.reloads(lane) || (host && !host.reloads)) return { kind: 'rebuild', reason: this.#options.guarded?.(lane) ? 'hot reload is off while the project is guarded' : 'hot reload is off for this project' };
    if (!host) return { kind: 'rebuild', reason: 'no preview host was running with hot reload' };
    if (!(await this.mayRunNow(lane))) return { kind: 'waits' };
    if (!(await this.alive(key, sim))) {
      const crashed = this.lost(key);
      return { kind: 'rebuild', reason: crashed ? 'the preview host had stopped' : 'Avec had ended the preview host (an install or the input repair)', ...(crashed ? { stopped: true } : {}) };
    }
    // The round's copy (round-copy.ts) does not move while a reload reads it: the files it compiles are `tree`'s.
    const hold = this.#options.hold ?? ((_lane: Lane, run: () => Promise<ReloadResult>) => run());
    return hold(lane, () => this.#reloadNow(lane, sim, tree, key, host));
  }

  async #reloadNow(lane: Lane, sim: Sim, tree: string, key: string, host: Host): Promise<ReloadResult> {
    // Asked again inside the hold: a guard that started while this waited turns hot reload off (the engine would
    // compile the live files, and the round's copy is no longer where this project builds from).
    if (!this.reloads(lane)) return { kind: 'rebuild', reason: 'hot reload is off while the project is guarded' };
    const checked = this.check(lane, host.tree, tree);
    if ('reason' in checked) return { kind: 'rebuild', reason: checked.reason };
    if (!checked.files.length) {
      host.tree = tree;
      return { kind: 'reloaded', ms: 0, files: [] };
    }
    // Every file changed since the build goes into one library, checked against the code the host was built with. A
    // file loaded before and changed back is loaded again: its last library still holds the code it had then.
    const since = this.check(lane, host.launched, tree);
    if ('reason' in since) return { kind: 'rebuild', reason: since.reason };
    const files = [...new Set([...since.files, ...host.loaded])].sort();
    if (files.length > (this.#options.maxFiles ?? RELOAD_MAX_FILES)) return { kind: 'rebuild', reason: `${files.length} files changed since the build: a build makes this the new start` };
    if ((host.slow ?? 0) >= RELOAD_SLOW_RUNS && !this.overtaken(lane)) return { kind: 'rebuild', reason: `the last ${host.slow} reloads took over ${((this.#options.maxMs ?? RELOAD_MAX_MS) / 1000).toFixed(1)} s (the last ${(host.lastMs! / 1000).toFixed(1)} s): a build makes this the new start` };
    const started = Date.now();
    // A host behind another app is suspended by iOS and reads no request (seen after the flows were walked).
    await this.#toFront(host, key, sim);
    // Asked again just before the code goes in: a reload runs project code, as a build does.
    if (!(await this.mayRunNow(lane, true))) return { kind: 'waits' };
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const request = join(host.requests, `${id}.request`);
    writeFileSync(`${request}.part`, files.join('\n'));
    renameSync(`${request}.part`, request);
    const names = checked.files.map((f) => relative(this.sourceRoot(lane, tree), f)).join(', ');
    const seen: ReloadEvent[] = [];
    const events = await this.#until(host, (all) => all.some((e) => e.request === id && e.event === 'finished'), this.#options.reloadMs ?? 60_000, seen, async () => !(await this.alive(key, sim)));
    const mine = (events ?? []).filter((e) => e.request === id);
    if (!events) {
      const gone = !(await this.alive(key, sim));
      const stopped = gone && this.lost(key);
      if (!gone) await this.stop(lane.id, sim, key);
      // What the engine said last, so the log shows where it stopped.
      const last = seen.filter((e) => e.request === id && e.event !== 'finished').at(-1);
      console.log(`${new Date().toISOString()} ${lane.title}: the reload of ${names} stopped after: ${last ? `${last.event}${last.detail ? ` ${last.detail}` : ''}` : 'nothing'}`);
      return stopped ? { kind: 'rebuild', reason: `the preview host stopped during the reload of ${names}`, stopped: true } : { kind: 'rebuild', reason: gone ? `Avec ended the preview host during the reload of ${names}` : `the reload of ${names} did not finish` };
    }
    // The engine compiles every file before it links: one that does not compile loads nothing, and the host keeps
    // the code it had.
    const failed = mine.filter((e) => e.event === 'error').map((e) => e.detail ?? '').filter(Boolean);
    if (failed.length || mine.some((e) => e.event === 'failed')) {
      const which = mine.filter((e) => e.event === 'failed').map((e) => `${e.file ?? 'a file'} did not compile`);
      return { kind: 'failed', errors: [...new Set(failed.length ? failed : which.length ? which : [`${names} did not compile`])] };
    }
    // The engine itself saw a type change, or could not find what to replace. It may have loaded the code anyway
    // on its own retry, so the host is not trusted after this.
    const doubt = mine.find((e) => e.event === 'needsRebuild' || e.event === 'problem');
    if (doubt || !mine.some((e) => e.event === 'reloaded')) {
      await this.stop(lane.id, sim, key);
      return { kind: 'rebuild', reason: doubt?.detail?.slice(0, 200) ?? `the reload of ${names} did not take` };
    }
    if (!(await this.alive(key, sim))) {
      return this.lost(key) ? { kind: 'rebuild', reason: 'the preview host stopped during the reload', stopped: true } : { kind: 'rebuild', reason: 'Avec ended the preview host during the reload' };
    }
    host.loaded = new Set(files);
    host.lastMs = Date.now() - started;
    host.slow = host.lastMs > (this.#options.maxMs ?? RELOAD_MAX_MS) ? (host.slow ?? 0) + 1 : 0;
    host.tree = tree;
    return { kind: 'reloaded', ms: host.lastMs, files: checked.files.map((f) => relative(this.sourceRoot(lane, tree), f)) };
  }

  /** Another app came to the front of this simulator (the app for flows, the live view): the host is behind it now. */
  behind(laneId: string): void {
    this.#front.delete(laneId);
  }

  /**
   * Brings the running host in front: a `launch` of a running app brings it forward without starting it again. Never
   * a start: a host that has stopped would be started without the gate and without the library, so it is left.
   */
  async #toFront(host: Host, key: string, sim: Sim): Promise<void> {
    if (!(await this.alive(key, sim))) return;
    await sim.simctl('launch', sim.udid, host.bundleId).catch(() => undefined);
    this.#front.add(key);
  }

  /** The files to reload between two trees, or why the change needs a build. */
  check(lane: Lane, from: string, to: string): { files: string[] } | { reason: string } {
    if (from === to) return { files: [] };
    let changes: { path: string; status: string }[];
    try {
      changes = diffTrees(lane.repoRoot, from, to);
    } catch {
      return { reason: 'the change could not be read from git' };
    }
    const commands = this.commands(lane.id);
    const files: string[] = [];
    for (const { status, path } of changes) {
      if (!path.endsWith('.swift')) return { reason: `${path} is not Swift code` };
      if (status !== 'M') return { reason: `${path} was ${status === 'A' ? 'added' : status === 'D' ? 'removed' : 'changed'}` };
      const shape = shapeChange(show(lane.repoRoot, from, path), show(lane.repoRoot, to, path), path);
      if (shape) return { reason: shape };
      const local = join(this.sourceRoot(lane, to), path);
      const absolute = [local, realpath(local), xcodePath(local), xcodePath(realpath(local))].find((p) => commands.has(p));
      if (!absolute) return { reason: `Avec has no compile command for ${path} yet` };
      files.push(absolute);
    }
    return { files };
  }

  /**
   * What people have on screen of a lane, by subject key, from every page that said (`from`: this Mac's own page, or
   * someone's connection through the room). Each page's last word counts for ten minutes. Never more than an order
   * for drawing, and which pictures and sizes are wanted: what is drawn is still only what the map and gates allow.
   */
  inView(laneId: string, keys?: string[], from = 'here', now = Date.now()): Set<string> {
    const pages = this.#inView.get(laneId) ?? new Map<string, { keys: string[]; at: number }>();
    // Nothing in view (a page that closed, or a room connection that went): that page no longer counts.
    if (keys && !keys.length) pages.delete(from);
    else if (keys) {
      keys = [...new Set(keys)];
      pages.delete(from);
      pages.set(from, { keys, at: now });
      // Other people's pages are bounded, oldest out first: per person (by the room's `person/connection`), then in all.
      if (from.startsWith('room:')) {
        const person = from.slice(0, from.lastIndexOf('/') + 1 || from.length);
        const theirs = [...pages.keys()].filter((page) => page.startsWith('room:') && page.startsWith(person));
        for (const page of theirs.slice(0, Math.max(0, theirs.length - MAX_PAGES_PER_PERSON))) pages.delete(page);
        const room = [...pages.keys()].filter((page) => page.startsWith('room:'));
        for (const page of room.slice(0, Math.max(0, room.length - MAX_ROOM_PAGES))) pages.delete(page);
      }
      this.#inView.set(laneId, pages);
      if (!from.startsWith('room:')) this.#ownerAsked.add(laneId);
      // A size someone chose, or has a picture of in view, is drawn after every change for half an hour.
      const chosen = this.#chosen.get(laneId) ?? new Map<string, number>();
      for (const [size, at] of chosen) if (at < now - CHOSEN_MS) chosen.delete(size);
      for (const key of keys) {
        const size = /@([^@/]+)$/.exec(key)?.[1];
        if (size && (chosen.has(size) || chosen.size < MAX_CHOSEN)) chosen.set(size, now);
      }
      this.#chosen.set(laneId, chosen);
    }
    const out = new Set<string>();
    for (const [page, said] of pages) {
      if (said.at < now - IN_VIEW_MS) pages.delete(page);
      else for (const key of said.keys) out.add(key);
    }
    return out;
  }

  /**
   * What the owner's own pages on this Mac have in view (`here:…`), without other people's hints. Exact stills are
   * taken on the simulator's screen, which the owner may be watching live: only the owner's own pages may move it.
   */
  ownerInView(laneId: string, now = Date.now()): Set<string> {
    const out = new Set<string>();
    for (const [page, said] of this.#inView.get(laneId) ?? []) if (!page.startsWith('room:') && said.at >= now - IN_VIEW_MS) for (const key of said.keys) out.add(key);
    return out;
  }

  /**
   * Whether what the owner's pages have in view changed since this was last asked for the lane: an exact pass is
   * started only then, not on every hint.
   */
  ownerViewChanged(laneId: string): boolean {
    const now = [...this.ownerInView(laneId)].sort().join('\n');
    if (this.#ownerViewSeen.get(laneId) === now) return false;
    this.#ownerViewSeen.set(laneId, now);
    return true;
  }

  /**
   * Whether the owner's own pages said something about the lane since this was last asked. Only such a pass may bring
   * the host in front of another app: other people's hints never cause anything visible on the simulator.
   */
  ownerAsked(laneId: string): boolean {
    return this.#ownerAsked.delete(laneId);
  }

  #exactAgain = new Set<string>();
  #exactRetried = new Set<string>();
  /** An exact pass stopped for something newer: the next catch-up takes it again, once (`exactAgain`). */
  exactDropped(laneId: string): void {
    if (this.#exactRetried.delete(laneId)) return; // The retry was stopped too: the owner's next look takes it.
    this.#exactAgain.add(laneId);
  }

  /** An exact pass ran to its end: a later stop gets its one retry again. */
  exactFinished(laneId: string): void {
    this.#exactRetried.delete(laneId);
  }

  /** Whether a catch-up takes the exact stills again after a stopped pass. `fresh`: the owner's view changed anyway. */
  exactAgain(laneId: string, fresh = false): boolean {
    const again = this.#exactAgain.delete(laneId);
    if (fresh) this.#exactRetried.delete(laneId);
    else if (again) this.#exactRetried.add(laneId);
    return again;
  }

  /** Whether the lane's host is in front on its simulator (not behind the app for flows or the live view). */
  inFront(laneId: string): boolean {
    return this.#front.has(laneId);
  }

  /** The sizes someone chose for a lane in the last half hour, by name. */
  chosen(laneId: string, now = Date.now()): Set<string> {
    const chosen = this.#chosen.get(laneId);
    return new Set([...(chosen ?? [])].filter(([, at]) => at >= now - CHOSEN_MS).map(([size]) => size));
  }

  /** The last redraw of a lane, for drawing more of the same version when someone wants it (`catchUp`). */
  drew(laneId: string, drawn: Drawn | undefined): void {
    if (drawn) this.#drawn.set(laneId, drawn);
    else this.#drawn.delete(laneId);
  }

  drawnFor(laneId: string): Drawn | undefined {
    return this.#drawn.get(laneId);
  }

  /** The simulator the lane's host runs in, when one runs. */
  udidOf(laneId: string): string | undefined {
    return this.#hosts.get(laneId)?.udid;
  }

  /** A page closed: what it had in view no longer counts. The sizes it chose are kept for their half hour. */
  leftView(laneId: string, from = 'here'): void {
    this.#inView.get(laneId)?.delete(from);
  }

  /** The lane's count, as `supersede` moves it. Work started under an older count stops. */
  generation(laneId: string): number {
    return this.#generation.get(laneId) ?? 0;
  }

  /** Something newer wants the lane's simulator: pictures still being taken in the background for it stop. */
  supersede(laneId: string): void {
    this.#generation.set(laneId, this.generation(laneId) + 1);
  }

  /** Both gates, as every launch, reload and draw checks them. */
  mayRun(lane: Lane): boolean {
    return this.#options.mayRun(lane);
  }

  /** The same, with what it decides on read off the event loop first: before a build, a launch or code going in. */
  async mayRunNow(lane: Lane, starting = false): Promise<boolean> {
    await this.#options.prepare?.(lane);
    return this.#options.mayRun(lane, starting);
  }

  /** Whether the project's host file can draw previews at other sizes off screen (`AvecSizes` in the host asset). */
  drawsSizes(lane: Lane): boolean {
    try {
      return readFileSync(join(this.sourceRoot(lane), '.avec', 'host', 'PreviewHostApp.swift'), 'utf8').includes(SIZES_HOOK);
    } catch {
      return false;
    }
  }

  /**
   * Asks the running host to draw previews off screen, one picture each, in order. `each` gets every picture as it is
   * written, so the first one is on the canvas while the rest are drawn. Returns what went wrong, if anything.
   */
  async draw(lane: Lane, sim: Sim, pictures: SizeAsk[], each: (n: number, png: Buffer, tree: unknown, said: DrawnLine) => void): Promise<string[]> {
    const host = this.#hosts.get(lane.id);
    if (!host || !pictures.length) return [];
    if (!(await this.mayRunNow(lane))) return [];
    if (!this.#trusted(lane, host)) { await this.stop(lane.id, sim, lane.id); return []; }
    // A host behind another app is suspended by iOS and draws nothing (seen for a size picked after the flows).
    if (!this.#front.has(lane.id)) await this.#toFront(host, lane.id, sim);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const out = join(this.#options.home, 'hot', lane.id, 'sizes', id);
    const ask = join(host.requests, `${id}.sizes`);
    writeFileSync(`${ask}.part`, JSON.stringify({ out, pictures }));
    renameSync(`${ask}.part`, ask);
    const problems: string[] = [];
    const deadline = Date.now() + (this.#options.drawMs ?? 5000 + 1500 * pictures.length);
    const log = join(out, 'pictures.jsonl');
    let read = 0, done = false, heard = Date.now(), dead = false;
    try {
      while (!done && Date.now() < deadline) {
        const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
        const end = text.lastIndexOf('\n') + 1;
        for (const line of text.slice(read, end).split('\n')) {
          if (!line.trim()) continue;
          const said = JSON.parse(line) as DrawnLine & { n?: number; problem?: string; done?: boolean };
          if (said.done) done = true;
          else if (said.problem) problems.push(said.problem);
          else if (said.n !== undefined) each(said.n, readFileSync(join(out, `${said.n}.png`)), JSON.parse(readFileSync(join(out, `${said.n}.json`), 'utf8')), said);
        }
        if (end > read) heard = Date.now();
        read = end;
        // Quiet for three seconds: a host that has stopped is not waited for.
        if (!done && Date.now() - heard > 3000) {
          heard = Date.now();
          if (!(await this.alive(lane.id, sim))) { dead = true; break; }
        }
        if (!done) await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
    if (!done) {
      problems.push(dead ? 'the preview host stopped while drawing previews' : 'the preview host did not finish drawing previews');
      if (dead || !(await this.alive(lane.id, sim))) this.lost(lane.id);
    }
    return problems;
  }

  /** Stops the lane's hosts, on its own simulator and on the Duo's, if they run. */
  async stop(laneId: string, sim?: Sim, only?: string): Promise<void> {
    for (const key of only ? [only] : [laneId, duoKey(laneId)]) {
      const host = this.#hosts.get(key);
      this.forget(key);
      if (host) await (sim ?? this.#options.simulator?.(host.udid) ?? new Simulator(host.udid)).simctl('terminate', host.udid, host.bundleId).catch(() => undefined);
    }
  }

  /**
   * A host that stopped by itself: forgotten. One with reloads takes the project off hot reload for the rest of this run
   * (said once, `onStopped`): every reload crash so far was in the same place in SwiftUI, and after one the simulator
   * did not start the host again until it restarted. A host Avec itself ended since its launch (an install over it, the
   * input repair: simulator.ts `markEnded`) did not crash: it is only forgotten. Returns whether it was taken as a crash.
   */
  lost(key: string): boolean {
    const host = this.#hosts.get(key);
    if (!host) return false;
    this.forget(key);
    if (endedByAvec(host.udid, host.bundleId) >= host.startedAt) return false;
    const laneId = key.endsWith('~duo') ? key.slice(0, -'~duo'.length) : key;
    if (!host.reloads || this.#stopped.has(laneId)) return true;
    this.#stopped.add(laneId);
    this.#options.onStopped?.(laneId, host.udid);
    return true;
  }

  /** Forgets the lane's host: the next change goes through today's build. */
  forget(laneId: string): void {
    this.#front.delete(laneId);
    const host = this.#hosts.get(laneId);
    if (host) rmSync(host.requests, { recursive: true, force: true });
    this.#hosts.delete(laneId);
  }

  /** Reads the host's events until `done` says so, or `ms` passes. */
  async #until(host: Host, done: (events: ReloadEvent[]) => boolean, ms: number, seen: ReloadEvent[] = [], gone?: () => Promise<boolean>): Promise<ReloadEvent[] | undefined> {
    const deadline = Date.now() + ms;
    const events = seen;
    let looked = Date.now();
    while (true) {
      if (existsSync(host.log)) {
        const text = readFileSync(host.log, 'utf8');
        const end = text.lastIndexOf('\n') + 1;
        for (const line of text.slice(host.read, end).split('\n')) {
          if (!line.trim()) continue;
          try { events.push(JSON.parse(line) as ReloadEvent); } catch { /* A torn line: skipped. */ }
        }
        host.read = end;
      }
      if (done(events)) return events;
      if (Date.now() > deadline) return undefined;
      // A host that has stopped is not waited for to the end.
      if (gone && Date.now() - looked > GONE_EVERY_MS) {
        looked = Date.now();
        if (await gone()) return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

function show(root: string, tree: string, path: string): string | undefined {
  try {
    // Through Avec's own repository and its one runner (git.ts): nothing in the project's git can run.
    return avecGit(root, ['cat-file', 'blob', `${tree}:${path}`]);
  } catch {
    return undefined;
  }
}

/** How Xcode writes a path in its build log: a folder under /private/tmp or /private/var as /tmp or /var. */
export function xcodePath(path: string): string {
  return path.replace(/^\/private(?=\/(?:tmp|var)\/)/, '');
}

function realpath(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

function relative(root: string, file: string): string {
  for (const at of [root, realpath(root), xcodePath(root), xcodePath(realpath(root))]) if (file.startsWith(`${at}/`)) return file.slice(at.length + 1);
  return file;
}
