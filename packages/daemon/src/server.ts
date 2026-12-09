import { imageFile } from './image-files.ts';
// The daemon's one local server: hooks and tools for the agent, the log and images for the canvas.
// Binds to 127.0.0.1 only. Nothing here runs a command for a caller.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { tmpdir, userInfo } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { GIT, PickRefused, avecGitBytes, listPicks, notCommitted, pickUndoable, restorePick, snapshotAsync, useGitHome } from './git.ts';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  admit, own, parseClientMessage, subjectKey,
  type Actor, type ChangedFile, type Iteration, type Lane, type LogEntry, type Op, type ServerMessage, type Take,
} from '@avec/protocol';
import { buildAndInstall, builtFromCopy, guardedDerived, guardedLaunch, liftBuilds, overtakeBuilds, stopBuilds, type Exec } from './capture/build.ts';
import { Yielding } from './yielding.ts';
import { OncePerTree, RoundWaits } from './agent-answers.ts';
import { type Author, BuildNotes, forAgent, joinAuthors } from './build-notes.ts';
import { OwnSimulators } from './own-simulators.ts';
import { narrowTo, Records, retakes, subjectsOf } from './capture/coverage.ts';
import { captureFlows, readMap } from './capture/flows.ts';
import { capturePreviews, defaultClock } from './capture/previews.ts';
import { HotHosts, hintKeys, theGate } from './capture/hot.ts';
import { buildPreviews, catchUp, launchHot, OVERTAKEN, reloadPreviews } from './capture/hot-previews.ts';
import { DUO_POSTURES, DuoGroup, hasDuo, macDuo } from './capture/duo.ts';
import { forgetInstalls, isAvecStatusBar, serveSim, Simulator, Queue } from './capture/simulator.ts';
import { Wakes, type WakeRun } from './wake.ts';
import { agentWaitLine, Runs, waitLine } from './runs.ts';
import { Devices } from './devices.ts';
import { Chats } from './chat.ts';
import { Conversations, type CodexConnect } from './conversations.ts';
import { Approvals } from './approvals.ts';
import { Iterations, type TakeAgent } from './iterate.ts';
import { newId } from './ids.ts';
import { chatWords, connectClaude, nativeMessage, NativeStreams, nativeUnsent, noteMode } from './native.ts';
import { notePlugin, staleNotice } from './chat-plugin.ts';
import { SourceRefresh, assertCaptureTree, carried, overtakes } from './refresh.ts';
import { RoundCopies } from './round-copy.ts';
import { readiness } from './readiness.ts';
import { Lanes, type HookPayload } from './lanes.ts';
import { parseInput } from './live.ts';
import { sharedProjects } from './projects.ts';
import { captureWeb, newWarmPages, webSnapshotFailures } from './capture/web.ts';
import { WARM_IDLE_MS, warmLaneStays } from './capture/web-warm.ts';
import { routeInventory } from './routes.ts';
import { currentWebCapture, pendingWebSnapshots, webSnapshotSubjects, webSubjectKey } from './capture/web-budget.ts';
import { WebProjects } from './web.ts';
import { carriesWorktree, Share, sharesWorktrees, type Handover, type ShareConfig } from './share.ts';
import { Levels } from './levels.ts';
/** What the owner of a shared project commits, together. */
const PROJECT_FILES = ['.avec/project.json', '.avec/.gitignore'];
import { Comparisons } from './compare.ts';
import { ShareLink, forgetShareConfig, keepUnlink, projectShare, savedShares, saveShareConfig, unlinkPending } from './share-link.ts';
import { readProjectFile, writeProjectFile } from './project-file.ts';
import { clearOldStills, convertStills, type Converted } from './keep.ts';
import { rescaleHelper } from './rescale.ts';
import { Broadcast } from './stream.ts';
import { Reporting } from './reporting.ts';
import { avecHome, Store } from './store.ts';
import { UpdateChecker } from './update.ts';
import { OpenCodes, OWNER_ONLY, PANE_ACTOR, viewerMay, VIEWER_OPS, VIEW_COOKIE, viewToken } from './open-codes.ts';
import { AGENT_HEADER, agentKey, cookie, OWNER_COOKIE, OWNER_HEADER, ownerKey, sameKey } from './key.ts';
import { guarded } from './guard.ts';
import { launchLabel } from './launch-label.ts';
import { ownerBrowser, TrustAsks } from './trust-asks.ts';
import { webDone } from './web-done.ts';
import { addStep, currentJob, step, Timings, type JobKind } from './timings.ts';
import { background as inBackground, efficiencyCores, foreground, watchPerson } from './priority.ts';

export { admit } from '@avec/protocol';

export const defaultPort = 4747;

export interface Daemon {
  port: number;
  store: Store;
  lanes: Lanes;
  iterations: Iterations;
  /** Changes made for someone below level 3 here, and the one gate that keeps them from running (runs.ts). */
  runs: Runs;
  /** Set when this Mac shares a canvas with a room: the first share, for what speaks of one. */
  share?: Share;
  /** The share of one project, when it is shared. */
  shareOf: (laneId: string | undefined) => Share | undefined;
  me: Actor & { kind: 'person' };
  /** What the owner's CLI and browser send. Kept in `owner-key` in the daemon's folder. */
  ownerKey: string;
  /** What the plugin's hooks and tools send on agent routes. Kept in `agent-key` in the daemon's folder. */
  agentKey: string;
  /** Hot reload in the projects' preview hosts. */
  hot: HotHosts;
  /** The viewer's cookie: the canvas beside a chat, which answers nothing for the owner. */
  viewKey: string;
  /** The projects' web previews. */
  web: WebProjects;
  /** How long rounds, tool calls and their steps take (timings.ts). */
  timings: Timings;
  close(): Promise<void>;
}

export interface DaemonOptions {
  codexConnect?: CodexConnect;
  port?: number;
  home?: string;
  /**
   * Other origins a canvas may be served from, such as the Vite dev server. A page there counts as the owner, so by
   * default there are none: only with AVEC_DEV=1 is Vite's port trusted, since most web projects serve there too.
   */
  devOrigins?: string[];
  /** Called after `POST /stop` has closed the daemon. The CLI exits there. */
  onStop?: () => void;
  /** Folder of the built canvas app. Defaults to `packages/canvas/dist` beside this package. */
  canvasDir?: string;
  /** False in tests: do not move old stills into the tile store or clear old ones in the background. */
  tidyStills?: boolean;
  /** Tests: how long a share waits between tries of a move the room turned down, at most, and before parking it. */
  handover?: { retryMs?: number; maxMs?: number; parkMs?: number };
  /** Where Claude Code keeps its transcripts (`~/.claude` by default): read to see a chat that never reports. */
  claudeHome?: string;
  /** "Claude is not reporting" → Fix: installs or updates the plugin as `avec setup claude` does. Resolves to an error in words, or undefined. */
  fixClaude?: () => Promise<string | undefined>;
  /** Simulator transport override for isolated routing tests. */
  simulator?: (udid: string) => Simulator;
  /**
   * Avec makes its own simulator per project and leaves the person's alone. On unless `simulator` stands in for the
   * real ones (tests): then the project's own device is the one in settings.json, as before.
   */
  ownSimulators?: boolean;
  /** How long capture_screens waits for the round of the version as it is now before it answers that it is coming. */
  roundWaitMs?: number;
  /** The hot-reload library, for tests: the path to insert instead of building it. */
  hotLibrary?: (home: string) => Promise<string>;
  /** Share the canvas with this room. Defaults to what `share.json` in the home folder says, if it is there. */
  share?: ShareConfig;
  /** Sharing service; configured on this Mac, never supplied by a web request. */
  rooms?: string;
  /** Where takes' worktrees go. Defaults to `takes` in the daemon's folder. */
  takesDir?: string;
  /** How a woken agent's turn runs. Tests put a stand-in here; the default is Claude Code, headless. */
  wakeRun?: WakeRun;
  /** The daily look for a newer Avec. Tests put one with a stand-in fetch here. */
  update?: UpdateChecker;
}

/** The Mac's owner. In private mode there is one person. */
function localPerson(): Actor & { kind: 'person' } {
  let name = '';
  try {
    name = execFileSync(GIT, ['config', '--global', 'user.name'], { encoding: 'utf8', cwd: tmpdir(), stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // No git name set.
  }
  return { kind: 'person', id: 'p_local', name: name || userInfo().username };
}

export interface Settings {
  /**
   * The simulator each project was given (`avec capture <id>`, or the one booted then): the model for Avec's own one,
   * never used by Avec itself.
   */
  devices: Record<string, string>;
  /** Avec's own simulator of each project (own-simulators.ts), made by Avec and kept across restarts. */
  ownDevices?: Record<string, string>;
  /** Projects whose own simulator is empty, to be cloned from the person's once it is shut down. */
  ownFresh?: string[];
  /** Projects and apps whose data was copied once from the person's simulator into an empty own one ("lane|bundle"). */
  appDataCopied?: string[];
  /** Projects that capture in the person's own simulator, as before 0.6, by their choice. */
  captureInMine?: string[];
  /** The person's simulators whose status bar Avec has put back since 0.6 (an Avec before it fixed the clock there). */
  statusBarCleared?: string[];
  /** Hot reload per project, by lane id; a project not named uses `HOT_RELOAD_DEFAULT` (capture/hot.ts). */
  hotReload?: Record<string, boolean>;
  trusted?: string[]; keepStillsDays?: number; takeAgent?: TakeAgent; takeModel?: string }

/**
 * `settings.json`, with what it leaves out at its default. People edit this file by hand: a file without
 * `devices`, or with something else there, must not stop the daemon a few seconds after it starts.
 */
export function readSettings(file: string): Settings {
  let read: unknown = {};
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8');
    try {
      read = text.trim() ? JSON.parse(text) : {};
    } catch (error) {
      // Not JSON (a hand edit gone wrong): the daemon starts with the defaults, and the file is kept beside, not lost
      // to the next save.
      console.error(`${new Date().toISOString()} settings.json is not valid JSON, so the defaults are used; it is kept as settings.json.broken: ${error instanceof Error ? error.message : String(error)}`);
      try { renameSync(file, `${file}.broken`); } catch { /* Left where it is. */ }
    }
  }
  const settings = (typeof read === 'object' && read !== null && !Array.isArray(read) ? read : {}) as Partial<Settings>;
  const devices = typeof settings.devices === 'object' && settings.devices !== null && !Array.isArray(settings.devices)
    ? Object.fromEntries(Object.entries(settings.devices).filter((e): e is [string, string] => typeof e[1] === 'string'))
    : {};
  return { ...settings, devices };
}

/** Said to an agent whose build or capture meets a new project's gate: what waits, and what to do instead. */
const NEW_CHECKOUT = 'This project is new to Avec on this Mac, so its first build waits for its owner’s yes on the canvas. Finish the change and reply without building.';
/** Said to the owner wherever they meet the gate (the CLI, /avec, web start): one line, the same everywhere. */
export const FIRST_BUILD_WAITS = 'Its first build waits for your yes on the canvas, in your own browser.';
const WAITING_FOR_OWNER = FIRST_BUILD_WAITS;
/** The previews that ran when Avec stopped for an update, for the new version to start again. */
const RESUME_PREVIEWS = 'resume-previews.json';

/** A request's address, or undefined for one that is not an address at all (`//`, for one). */
function parseAddress(path: string | undefined, port: number): URL | undefined {
  try {
    return new URL(path ?? '/', `http://127.0.0.1:${port}`);
  } catch {
    return undefined;
  }
}

/**
 * A promise nobody waited on must not take the daemon down with every lane in it: it is written to the log
 * instead. Set once per process. A thrown error outside any promise still stops it, as it should: the state
 * may be half changed, and the LaunchAgent starts it again.
 */
let strayGuarded = false;
function guardStrayRejections(): void {
  if (strayGuarded) return;
  strayGuarded = true;
  process.on('unhandledRejection', (reason) => {
    console.error(`${new Date().toISOString()} an error nobody handled: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
  });
}

/** Said beside the stills while a project's own simulator is not yet a copy of the person's. */
export const EMPTY_OWN_SIMULATOR = 'Avec’s simulator for this project starts empty. Shut down yours and Avec copies it, with your logins and permissions (or run avec capture --refresh).';

export async function startDaemon(options: DaemonOptions = {}): Promise<Daemon> {
  // libvips works inside this process, so it cannot be put in the background (priority.ts): its threads are capped to
  // the efficiency cores' count instead of one per core.
  sharp.concurrency(efficiencyCores());
  // launchd names the job it started in XPC_SERVICE_NAME: a daemon the LaunchAgent runs says so on /health.
  guardStrayRejections();
  const store = new Store(options.home ?? avecHome());
  const keptAlive = !!process.env.XPC_SERVICE_NAME && process.env.XPC_SERVICE_NAME === launchLabel(store.dir, options.port ?? defaultPort);
  // Avec's own repositories for snapshots (git.ts) live in the daemon's folder. A test's daemon leaves them in a
  // folder of its own process, so daemons sharing one process never move them.
  if (!options.home) useGitHome(join(store.dir, 'git'));
  const lanes = new Lanes(store);
  const timings = new Timings();
  lanes.timings = timings;
  // Rounds give way to the person's own builds, to what someone waits on, and to a hot Mac (yielding.ts).
  const yielding = new Yielding({ self: process.pid });
  watchPerson(() => yielding.userBuilding());
  /** Something someone waits on: rounds wait, and this lane's running builds speed up (priority.ts). */
  const waitedOn = <T>(laneId: string, work: () => Promise<T>): Promise<T> => yielding.foreground(async () => {
    await liftBuilds(laneId);
    return work();
  });
  const webCaptureAbort = new AbortController();
  /** Web lanes with hot reload: the pages in view, kept open between versions (capture/web-warm.ts). */
  const warmPages = newWarmPages();
  const devOrigins = options.devOrigins ?? (process.env.AVEC_DEV === '1' ? ['http://127.0.0.1:5173', 'http://localhost:5173'] : []);
  const key = ownerKey(store.dir);
  const agentSecret = agentKey(store.dir);
  const openCodes = new OpenCodes();
  const nativeStreams = new NativeStreams(store);
  const web = new WebProjects(store.dir, () => [`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...devOrigins], lane => lanes.syncMap(lane));
  lanes.endStaleTurns();
  const me = localPerson();
  // On this Mac's own page its owner is `me`. Once shared, each room has told us who that is there too.
  lanes.loadHere(me.id);
  // Versions measured before a restart against a base head that has moved since.
  lanes.remeasureStale();
  const simulators = new Map<string, Simulator>();
  const deviceJobs = new Map<string, Queue>();
  const deviceQueue = (udid: string) => {
    let queue = deviceJobs.get(udid);
    if (!queue) { queue = new Queue('device'); deviceJobs.set(udid, queue); }
    return queue;
  };
  const makeSimulator = (udid: string) => {
    const sim = options.simulator?.(udid) ?? new Simulator(udid);
    sim.mayLaunch = (bundleId, app) => mayLaunch(udid, bundleId, app);
    // Avec's own simulators: no more of them booted than the cap, the one used longest ago shut down first.
    sim.beforeReady = () => ownSims.use(udid, simulatorBusy);
    // Only Avec's own (and the Duo, which Avec made too) are set up for stills; the person's is only booted.
    sim.mine = () => !ownOn || ownSims.owns(udid) || duo.owns(udid) || capturesInModel(udid);
    // An empty own simulator gets the app's data from the person's, once per app, right after the first install.
    sim.afterInstall = async (bundleId) => {
      if (!ownOn || !ownSims.owns(udid)) return;
      const laneId = Object.entries(settings.ownDevices ?? {}).find(([, u]) => u === udid)?.[0];
      const model = laneId ? settings.devices[laneId] : undefined;
      if (!laneId || !model || !ownSims.isFresh(laneId) || (settings.appDataCopied ?? []).includes(`${laneId}|${bundleId}`)) return;
      const copied = await inBackground(() => ownSims.copyAppData(model, udid, bundleId));
      settings.appDataCopied = [...(settings.appDataCopied ?? []), `${laneId}|${bundleId}`];
      writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      console.log(`${new Date().toISOString()} ${bundleId}: ${copied ? 'the app’s data was copied from your simulator into Avec’s (not its keychain)' : 'no app data to copy from your simulator'}`);
    };
    return sim;
  };
  /** A simulator something is using or about to use, or someone looks at live: never shut down for being idle. */
  const simulatorBusy = (udid: string) => !!deviceJobs.get(udid)?.busy || !!simulators.get(udid)?.queue.busy || showing.has(udid);
  /** The bundles a lane's code runs as: what its map names, live and in Avec's copy (a chat may rename one live). */
  const bundlesOf = (lane: Lane): Set<string> => {
    const found = new Set<string>();
    const add = (m: { app: { bundleId?: string; previewHost?: { bundleId?: string } } } | undefined) => { if (m?.app.bundleId) found.add(m.app.bundleId); if (m?.app.previewHost?.bundleId) found.add(m.app.previewHost.bundleId); };
    add(own(store.state.maps, lane.id));
    const copied = existsSync(runs.copyOf(lane.id)) ? readMap(runs.copyOf(lane.id)) : undefined;
    if (copied && !('problems' in copied)) add(copied.map);
    return found;
  };
  /**
   * The guard on a simulator: while a project is guarded, its code starts there only as built from its own approved
   * copy (its `-guarded` folder, as Avec installed it since the guard began). Refused: an app under a bundle a guarded
   * project's map names that was not, and a link on a guarded project's own simulator (the app it opens is not known).
   * Every other project's apps, on a shared simulator or the Duo, start as ever; Apple's own too. Says the app it must
   * be, for the simulator to check against what it holds (`Simulator.#verify`).
   */
  const mayLaunch = (udid: string, bundleId: string | null, app: string | undefined): string | undefined => guardedLaunch({
    bundleId, app, home: store.dir, bundles: bundlesOf, duo: duo.owns(udid),
    guarded: Object.values(store.state.lanes).filter((lane) => lanes.isLocal(lane) && !lane.retiredAt && runs.guarded(lane)),
    // The lanes this simulator is for: its own (settings.devices), or those looking at the Duo when it is the Duo.
    // The person's simulator counts too: an Avec before 0.6 ran the project there.
    on: (lane) => deviceOf(lane) === udid || settings.devices[lane.id] === udid || (duo.owns(udid) && duo.wanted(lane.id)),
  });
  const canvasDir = options.canvasDir ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'canvas', 'dist');

  // Which simulator each lane captures in, remembered across restarts.
  const settingsFile = join(store.dir, 'settings.json');
  // `trusted` is from before builds were agreed to one version at a time. It is still read, and kept, but no longer
  // counts as a yes.
  const settings = readSettings(settingsFile);
  // Avec's own simulator per project (own-simulators.ts): the person's simulators are only models.
  const ownSims = new OwnSimulators({
    simctl: (...args) => (options.simulator?.('') ?? new Simulator('')).simctl(...args),
    kept: () => settings.ownDevices ?? {},
    fresh: () => settings.ownFresh ?? [],
    setFresh: (laneId, fresh) => {
      const now = new Set(settings.ownFresh ?? []);
      if (fresh === now.has(laneId)) return;
      if (fresh) now.add(laneId); else now.delete(laneId);
      settings.ownFresh = [...now];
      writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    },
    keep: (laneId, udid) => {
      const kept = { ...(settings.ownDevices ?? {}) };
      if (udid) kept[laneId] = udid; else delete kept[laneId];
      settings.ownDevices = kept;
      writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    },
  });
  /** The project's own simulator, when it is an iOS project Avec captures and has made one already. */
  const ownOn = options.ownSimulators ?? !options.simulator;
  /** Whether a project captures in the person's own simulator, by their choice (as before 0.6). */
  const inMine = (laneId: string) => (settings.captureInMine ?? []).includes(laneId);
  /** Whether a simulator is the person's own, given to a project that captures there by their choice. */
  const capturesInModel = (udid: string) => Object.entries(settings.devices).some(([laneId, u]) => u === udid && inMine(laneId));
  const deviceOf = (lane: Lane): string | undefined => (!settings.devices[lane.id] ? undefined : ownOn && !inMine(lane.id) ? ownSims.udid(lane.id) : settings.devices[lane.id]);
  /** The same, made now if needed (from the simulator the person gave the project, as a model). */
  const ensureDevice = async (lane: Lane): Promise<string | undefined> => {
    const model = settings.devices[lane.id];
    if (!model || !ownOn || inMine(lane.id)) return model;
    try {
      return await ownSims.ensure(lane, model);
    } catch (error) {
      // Said on the canvas, with what to do: never a silent fall back to the person's own simulator.
      const versionId = store.state.laneVersions[lane.id]?.at(-1);
      const note = `Avec could not make its own simulator for this project: ${error instanceof Error ? error.message : String(error)}`;
      if (versionId) captureUpdated({ type: 'capture.updated', laneId: lane.id, versionId, phase: 'failed', note: note.slice(0, 500) });
      throw error;
    }
  };

  // Stills from before the tile store move into it, in the background; then old ones go, if the owner said so
  // (`keepStillsDays` in settings.json; without it nothing is ever removed).
  const days = typeof settings.keepStillsDays === 'number' && settings.keepStillsDays >= 1 ? settings.keepStillsDays : undefined;
  let converting: Converted | 'running' | undefined;
  const stillsStatus = () => ({
    ...store.tiles.stats(),
    files: [...new Set(Object.values(store.state.frames).map((f) => f.image.hash))].filter((hash) => store.filePath(hash)).length,
    ...(converting ? { converted: converting } : {}),
    keepDays: days ?? null,
    old: clearOldStills(store, days ?? 30, false),
  });
  const tidy = async (): Promise<void> => {
    if (converting === 'running') return;
    converting = 'running';
    converting = await convertStills(store).catch(() => undefined);
    if (days) clearOldStills(store, days, true);
  };
  if (options.tidyStills !== false) {
    const first = setTimeout(() => void tidy(), 5000);
    first.unref();
    const daily = setInterval(guarded('tidying pictures', () => tidy()), 86_400_000);
    daily.unref();
  }
  // The refs older Avecs kept in the projects' own repositories, removed once.
  const oldRefs = setTimeout(() => { try { lanes.dropOldRefsOnce(); } catch { /* Tried again at the next start. */ } }, 3000);
  oldRefs.unref();
  // Avec's copies of the projects' files: what no version, card, take or still needs is cleared, off the event loop.
  let tidying = false;
  const tidyGit = async (): Promise<void> => {
    if (tidying) return;
    tidying = true;
    try {
      // Avec's private copies nothing needs any more (a retired lane's, one back to normal for a day, a take's gone).
      const copies = runs.tidyCopies();
      if (copies.length) console.log(`${new Date().toISOString()} cleared ${copies.length} of Avec’s private copie${copies.length === 1 ? '' : 's'} no longer needed`);
      const done = await lanes.tidyRepos(runs.keptVersions());
      if (done.dropped) console.log(`${new Date().toISOString()} cleared the files of ${done.dropped} old version${done.dropped === 1 ? '' : 's'} from Avec’s copies of ${done.repos} project${done.repos === 1 ? '' : 's'}`);
    } catch (error) {
      console.error(`${new Date().toISOString()} could not tidy Avec’s copies of the projects: ${error instanceof Error ? error.message : error}`);
    } finally {
      tidying = false;
    }
  };
  if (options.tidyStills !== false) {
    const first = setTimeout(() => void tidyGit(), 600_000);
    first.unref();
    const often = setInterval(guarded('tidying git', () => tidyGit()), 6 * 3_600_000);
    often.unref();
  }


  /** Where a process on the lane's code starts (runs.ts `exec`): the live folder, or its private copy while guarded. */
  // Other projects' folders are never copied into a round's copy, wherever they sit.
  const rounds = new RoundCopies(store.dir, { lanes: () => Object.values(store.state.lanes).map((l) => l.repoRoot) });
  const execIn: Exec = (lane, start) => runs.exec(lane, start);
  /** The same, with a marked repository read off the event loop first. */
  async function gateSoon(lane: Lane, serve = false): Promise<void> {
    const wait = await runs.mayRunNow(lane, serve, true);
    if (wait) throw new Error(wait.kind === 'first' ? WAITING_FOR_OWNER : waitLine(wait));
  }

  /** The last round each lane finished, for capture_screens (agent-answers.ts). */
  const roundWaits = new RoundWaits((laneId) => store.state.laneVersions[laneId] ?? []);
  /**
   * Where a capture stands, said on the canvas. Progress is not in the log and reaches no store subscriber, so a round
   * that ends is told to capture_screens here.
   */
  const captureUpdated = (op: Extract<Op, { type: 'capture.updated' }>) => {
    store.append({ kind: 'system' }, op);
    if (op.phase !== 'updating' && op.note !== 'Skipped for a newer version.') roundWaits.settled(op.laneId, { versionId: op.versionId, phase: op.phase, ...(op.note ? { note: op.note } : {}) });
  };
  /** Builds the lane's app, walks the map's flows in the simulator, and logs one still per step. */
  function capture(lane: Lane, udid: string | undefined, files?: ChangedFile[], subjects?: ReadonlySet<string>, kind: JobKind = udid ? 'round' : 'web', gaveWay = 0): Promise<{ frames: number; problems: string[]; notes?: string[]; buildSeconds?: number; seconds: number; overtaken?: boolean }> {
    const asked = performance.now();
    // A round in the simulator builds from its own copy of its version (round-copy.ts), so it has a queue of its own: a
    // woken or panel turn never waits behind a whole round, nor a round behind a turn. A guarded project's round checks
    // the live folder as it goes, and a web capture reads the live preview: those still take turns with the agents.
    const queue = udid && !runs.guarded(lane) ? `round:${lane.id}` : lane.id;
    return timings.job(kind, lane.id, store.state.laneVersions[lane.id]?.at(-1), () => lanes.serial(queue, async () => {
      addStep('yield-wait', gaveWay);
      addStep('lane-wait', performance.now() - asked);
      lanes.syncMap(lane);
      // The one gate (runs.ts): every capture builds or snapshots the project's code, whoever asked for it. A web
      // capture reads the preview that runs, so it never stops it: it reads the tree that started, which was approved.
      const wait = await runs.mayRunNow(lane, false, true, !udid);
      if (wait) throw new Error(wait.kind === 'first' ? WAITING_FOR_OWNER : waitLine(wait));
      // A guarded preview serves the tree it started with: its stills carry that version, never a newer one.
      const versionId = (!udid ? runs.servedVersion(lane) : undefined) ?? store.state.laneVersions[lane.id]?.at(-1);
      if (!versionId) throw new Error('No version to capture.');
      captureUpdated({ type: 'capture.updated', laneId: lane.id, versionId, phase: 'updating' });
      try {
        lanes.syncMap(lane);
        // What the preview shows is still the server Avec started (web.ts `verify`); else it is stopped, not captured.
        if (!udid) await web.verify(lane.id);
        const preview = web.status(lane);
        if (!udid && !preview.origin) throw Error('The web preview stopped. Start it before taking snapshots.');
        const abort = new AbortController();
        if (!udid) webCaptures.set(lane.id, { versionId, abort });
        // Hot reload for a web lane: what is in view stays open and takes the dev server's updates (capture/web-warm.ts).
        // Never while guarded (`hot.reloads`): asked again just before each page is kept, and once the capture ends.
        const warm = !udid && hot.reloads(lane) ? { pages: warmPages, keep: new Set(inView(lane.id)), allowed: () => hot.reloads(lane) } : undefined;
        if (!udid && !warm) warmPages.dropLane(lane.id);
        const result = !udid ? await captureWeb(store, lane, preview.origin!, versionId, AbortSignal.any([webCaptureAbort.signal, abort.signal]), (done, total) => {
          captureUpdated({ type: 'capture.updated', laneId: lane.id, versionId, phase: 'updating', note: `Snapshots ${done} of ${total}` });
        }, subjects, warm).finally(() => { if (webCaptures.get(lane.id)?.abort === abort) webCaptures.delete(lane.id); if (!hot.reloads(lane)) warmPages.dropLane(lane.id); }) : await deviceQueue(udid).run(() => captureCheckout(lane, udid, files));
        // A note (ignored files the round's copy left out) is said beside the stills; it does not make the round a failure.
        const notes: string[] = 'notes' in result && Array.isArray(result.notes) ? result.notes : [];
        // While Avec's own simulator is empty, say so beside the stills, with how to bring the person's logins over.
        if (ownOn && udid && ownSims.owns(udid) && ownSims.isFresh(lane.id)) notes.push(EMPTY_OWN_SIMULATOR);
        const said = [...result.problems, ...notes].join('; ').slice(0, 500);
        captureUpdated({ type: 'capture.updated', laneId: lane.id, versionId, phase: result.problems.length ? 'failed' : 'ready', ...(said ? { note: said } : {}) });
        return result;
      } catch (error) {
        // Overtaken by a newer version that builds: not a failure. Its round follows at once.
        if (error instanceof Error && error.message === OVERTAKEN) {
          const job = currentJob();
          if (job) job.outcome = 'overtaken';
          captureUpdated({ type: 'capture.updated', laneId: lane.id, versionId, phase: 'ready', note: 'Skipped for a newer version.' });
          console.log(`${new Date().toISOString()} ${lane.title}: skipped for a newer version`);
          return { frames: 0, problems: [], seconds: 0, overtaken: true };
        }
        // A build that failed while the round's copy left ignored files out says which: one of them may be why.
        const leftOut = udid && error instanceof Error && error.message.startsWith('The app did not build') ? rounds.leftOut(lane.id) : undefined;
        const said = leftOut ? new Error(`${(error as Error).message}\n${leftOut}`) : error;
        captureUpdated({ type: 'capture.updated', laneId: lane.id, versionId, phase: 'failed', note: said instanceof Error ? said.message.slice(0, 500) : 'Screen refresh failed.' });
        throw said;
      }
    }), (result) => (result.problems.length ? 'problems' : 'ok'));
  }
  async function captureCheckout(lane: Lane, udid: string, files?: ChangedFile[]): Promise<{ frames: number; problems: string[]; notes?: string[]; buildSeconds?: number; seconds: number }> {
    const capturedVersion = store.state.laneVersions[lane.id]?.at(-1);
    const capturedTree = own(store.state.versions, capturedVersion ?? '')?.tree;
    // The round compiles from Avec's own copy of its version (round-copy.ts), made only once that version may run now:
    // a chat that keeps editing the live folder never ends it, and it finishes under its own version. While guarded,
    // builds come from the approved copy instead (runs.ts), and the live folder is checked as before.
    let roundRoot: string | undefined;
    if (!runs.guarded(lane)) {
      if (!capturedTree) throw new Error('No version to capture.');
      await gateSoon(lane);
      roundRoot = await step('copy', () => rounds.at(lane, capturedTree));
    }
    // Said once: the copy reached its cap on ignored files.
    const copyNote = roundRoot ? rounds.note(lane.id) : undefined;
    // A guard that starts mid-round ends it: what runs from then on is the approved copy's, in the next round.
    const assertTree = roundRoot
      ? async () => { if (runs.guarded(lane)) throw new Error('This project is guarded now. The next round builds from its approved copy.'); await rounds.assert(lane, capturedTree); }
      : () => assertCaptureTree(lane.repoRoot, capturedTree);
    await assertTree();
    lanes.syncMap(lane);
    const whole = readMap(roundRoot ?? lane.repoRoot);
    if (!whole) throw new Error('This lane has no .avec/map.json yet. The agent writes it.');
    if ('problems' in whole) throw new Error(`The screen map has problems:\n- ${whole.problems.join('\n- ')}`);
    const records = new Records(store.dir, lane.id);
    let read = { map: whole.map };
    if (files) {
      // After a turn, a still is taken again only when code it ran has changed, or when it has no picture yet.
      const tree = capturedTree;
      const subjects = subjectsOf(whole.map);
      const reasons = tree ? retakes(lane.repoRoot, records, tree, subjects) : new Map<string, string | undefined>();
      const current = store.state.current[lane.id] ?? {};
      // A preview state with no picture yet is taken too. A flow step may have none because the walk never got there.
      const retake = new Set(subjects.filter((subject) => !tree || reasons.get(subject.key) !== undefined || (subject.preview && !current[subject.key])).map((subject) => subject.key));
      read = { map: narrowTo(whole.map, retake) };
      const states = (map: typeof whole.map) => map.screens.reduce((n, screen) => n + screen.states.filter((state) => state.preview).length, 0);
      const why = [...new Set([...retake].map((key) => reasons.get(key) ?? 'it has no still yet'))].slice(0, 3).join('; ');
      console.log(`${new Date().toISOString()} ${lane.title}: ${files.length} changed file${files.length === 1 ? '' : 's'}, taking ${states(read.map)} of ${states(whole.map)} states and ${read.map.flows.length} of ${whole.map.flows.length} flows again${why ? ` (${why})` : ''}`);
    }
    const sim = simulators.get(udid) ?? makeSimulator(udid);
    simulators.set(udid, sim);
    if (!read.map.screens.length && !read.map.flows.length) return { frames: 0, problems: [], seconds: 0, ...(copyNote ? { notes: [copyNote] } : {}) };
    const started = Date.now();
    await sim.queue.run(() => step('ready', () => sim.ready())); // Boot it first: installing into a simulator that is shut down fails.
    await gateSoon(lane);
    const host = read.map.app.previewHost;
    const was = showing.get(udid);
    // Previews first: they are the steady stills. Then the app itself, for the flows. Each is built only when
    // it has stills to take, or when someone is looking at it live.
    let previews: { frames: string[]; problems: string[] } = { frames: [], problems: [] };
    let hotReady = false, hotApp: string | undefined, exact: (() => Promise<void>) | undefined;
    if (host && (read.map.screens.length || (was && !('app' in was)))) {
      // After a turn, the running host takes the change when it can (capture/hot.ts); otherwise today's build.
      const reloaded = files && capturedTree && capturedVersion && read.map.screens.length ? await reloadPreviews(hot, store, lane, read.map, sim, capturedTree, capturedVersion, assertTree) : undefined;
      if (reloaded) ({ exact, ...previews } = reloaded);
      else ({ ready: hotReady, app: hotApp, ...previews } = await buildPreviews(hot, store, lane, read.map, sim, { records }, capturedVersion, assertTree, async () => {
        const wait = await runs.mayRunNow(lane, true);
        return wait && (wait.kind === 'first' ? WAITING_FOR_OWNER : waitLine(wait));
      }));
      // Nobody watching live: the exact stills of what is in view come next, straight from the host, before the app
      // is built for the flows (they wait behind it in the simulator's queue). With a live view they follow it.
      if (exact && !was) { const pass = exact; void inBackground(() => timings.job('exact', lane.id, capturedVersion, () => pass())).catch(() => undefined); exact = undefined; }
    }
    let built: { seconds: number; app: string; root: string } | undefined;
    let flows: { frames: string[]; problems: string[] } = { frames: [], problems: [] };
    // A newer version waits for its round: this one's stills are kept, but its flows are walked only for the newest
    // version (they take minutes). A version whose flows were skipped shows the nearest earlier flow stills.
    const newerWaits = () => overtaken(lane);
    if ((read.map.flows.length || (was && 'app' in was)) && newerWaits()) console.log(`${new Date().toISOString()} ${lane.title}: flows left to the newer version that waits`);
    else if (read.map.flows.length || (was && 'app' in was)) {
      built = await sim.queue.run(async () => { await gateSoon(lane); await assertTree(); return buildAndInstall(store.dir, lane, read.map, sim, undefined, undefined, hot.buildExec); });
      await assertTree();
      flows = await step('flows', () => captureFlows(store, built ? { ...lane, repoRoot: built.root } : lane, read.map, sim, built && { records, app: built.app }, capturedVersion, newerWaits));
      // The app was in front for the flows: the host behind it is suspended and is brought forward when next asked.
      hot.behind(lane.id);
      // Others on a shared canvas can pull this build and run it in their own simulator.
      const versionId = capturedVersion;
      const share = shareOf(lane.id);
      if (built && share && versionId && read.map.app.bundleId) await share.publishBuild(lane.id, versionId, built.app, read.map.app.bundleId).catch((error) => console.error(`${new Date().toISOString()} the build was not published: ${error instanceof Error ? error.message : error}`));
    }
    // The host just built, launched with hot reload for the next change.
    if (hotReady && capturedTree) {
      await launchHot(hot, lane, read.map, sim, capturedTree);
      // Built, so no size but its own was drawn: the sizes someone chose follow in the host now running.
      if (capturedVersion) { hot.drew(lane.id, { versionId: capturedVersion, map: read.map, tree: capturedTree, sizes: new Set() }); wanted(lane.id); }
    }
    // The iPhone Duo, in its own simulator, when someone has it on screen (capture/duo.ts).
    if (hotApp && capturedTree) duo.built(lane.id, hotApp, capturedTree);
    if (capturedTree && capturedVersion && hasDuo(read.map)) void duo.capture(store, lane, read.map, capturedTree, capturedVersion, assertTree).catch((error) => console.error(`${new Date().toISOString()} ${lane.title}: iPhone Duo: ${error instanceof Error ? error.message : error}`));
    // The capture borrowed the screen. Put back what someone was looking at, now running the new build.
    if (was) await openLive(lane, sim, was).catch(() => showing.delete(udid));
    // The previews are on the canvas; the exact stills of the project's own size follow behind, then the screen is
    // given back to whoever looks at it live.
    if (exact) { const pass = exact; void inBackground(() => timings.job('exact', lane.id, capturedVersion, () => pass())).then(() => { const now = showing.get(udid); if (now) return openLive(lane, sim, now).then(() => undefined); }).catch(() => showing.delete(udid)); }
    return {
      frames: previews.frames.length + flows.frames.length, problems: [...previews.problems, ...flows.problems], ...(copyNote ? { notes: [copyNote] } : {}),
      ...(built ? { buildSeconds: built.seconds } : {}), seconds: Math.round((Date.now() - started) / 1000),
    };
  }

  /** What each simulator was last asked to show live, so it can be put back after a capture has used it. */
  const showing = new Map<string, { app: true } | { screenId: string; stateId: string; appearance?: 'light' | 'dark' }>();

  /** Puts a state's preview, or the app itself, on the simulator's screen. Waits its turn behind a capture. */
  /** Someone looks at it: whatever it starts runs at normal priority, even when a round puts it back (priority.ts). */
  function openLive(lane: Lane, sim: Simulator, what: { app: true } | { screenId: string; stateId?: string; appearance?: 'light' | 'dark' }): Promise<string> {
    return foreground(() => openLiveNow(lane, sim, what));
  }
  async function openLiveNow(lane: Lane, sim: Simulator, what: { app: true } | { screenId: string; stateId?: string; appearance?: 'light' | 'dark' }): Promise<string> {
    // It launches with arguments and a preview from the working copy's map: the one gate (runs.ts) asks first.
    await gateSoon(lane);
    const read = readMap(lane.repoRoot);
    if (!read || 'problems' in read) throw new Error('This lane has no usable screen map.');
    const map = read.map;
    hot.supersede(lane.id); // Someone looks live: exact stills still being taken in the background stop.
    if ('app' in what) {
      if (!map.app.bundleId) throw new Error('The map does not name the app.');
      // Through the gate's `exec`, as a build: while guarded, the simulator starts only the app built from the copy.
      await sim.queue.run(async () => { await gateSoon(lane); return execIn(lane, () => sim.launch(map.app.bundleId!, map.app.launch ?? {})); });
      hot.behind(lane.id);
      showing.set(sim.udid, { app: true });
      return 'app';
    }
    const state = map.screens.find((s) => s.id === what.screenId)?.states.find((s) => s.id === what.stateId || what.stateId === undefined);
    if (!state?.preview || !map.app.previewHost) throw new Error('That state has no preview to open.');
    const { preview } = state, host = map.app.previewHost;
    await sim.queue.run(async () => {
      await sim.ready();
      await gateSoon(lane);
      await sim.simctl('ui', sim.udid, 'appearance', what.appearance ?? 'light');
      // A host with hot reload is brought forward on the state rather than relaunched, so it keeps its new code, and
      // at normal priority now that someone looks at it.
      if (await hot.alive(lane.id, sim)) { await sim.lift(host.bundleId); await hot.open(lane, sim, preview); }
      else await execIn(lane, () => sim.simctl('launch', '--terminate-running-process', sim.udid, host.bundleId, '-previewFile', preview.file, '-previewName', preview.name, '-avecNow', map.app.clock ?? defaultClock));
    });
    showing.set(sim.udid, { screenId: what.screenId, stateId: state.id, appearance: what.appearance });
    return `${what.screenId}/${state.id}`;
  }

  /** A local simulator is always selected by project. Legacy requests work only with one local project. */
  function liveSimulator(requested?: string): { lane: Lane; sim: Simulator } | undefined {
    const locals = Object.values(store.state.lanes).filter((lane) => lanes.isLocal(lane));
    const lane = requested ? locals.find((lane) => lane.id === requested) : locals.length === 1 ? locals[0] : undefined;
    if (!lane) return;
    // The project's own simulator: live, as in the stills.
    const udid = deviceOf(lane);
    if (!udid) return;
    // Captures may share a device serially, but live tabs cannot claim the same phone at once.
    if (locals.some((other) => other.id !== lane.id && deviceOf(other) === udid)) return;
    const sim = simulators.get(udid) ?? makeSimulator(udid);
    simulators.set(udid, sim);
    return { lane, sim };
  }

  /**
   * The stills of one take: the anchor screen's states, and every other state whose code the take changed (from
   * the lane's coverage records). Previews only; flows are walked on the lane itself. The take's preview host
   * is built from its own worktree and installed over the lane's, so takes are photographed one at a time.
   */
  function captureTake(lane: Lane, take: Take, root: string, tree: string, anchor: Iteration['anchor']): Promise<{ frames: number; problems: string[] }> {
    // Building a take runs its code: for takes asked for by someone below level 3 here, only after a yes.
    const shoot = async () => { const udid = await ensureDevice(lane); return deviceQueue(udid ?? lane.id).run(async () => {
      if (!udid) throw new Error('This lane has no simulator yet. Run `avec capture` in it once.');
      const read = readMap(root);
      if (!read || 'problems' in read) throw new Error('The take left the screen map broken.');
      const host = read.map.app.previewHost;
      if (!host) return { frames: 0, problems: ['The map names no preview host.'] };
      const subjects = subjectsOf(read.map);
      const reasons = retakes(root, new Records(store.dir, lane.id), tree, subjects);
      const keys = new Set(subjects.filter((s) => s.preview && (s.screenId === anchor.screenId || reasons.get(s.key) !== undefined)).map((s) => s.key));
      const map = { ...narrowTo(read.map, keys), flows: [] };
      const sim = simulators.get(udid) ?? makeSimulator(udid);
      simulators.set(udid, sim);
      const takeLane: Lane = { ...lane, id: take.id, repoRoot: root };
      await sim.queue.run(() => sim.ready());
      await sim.queue.run(async () => {
        // Asked again as it starts: its project's first build, or a held turn there, may have come up while it waited.
        // A held project stops it too, unless the owner said yes to this take's own card knowing what held it.
        // Its project's first build may have come up while it waited; a guarded project builds the take only from
        // its own copy, on a tree the owner approved (runs.ts `exec`).
        if (lanes.newCheckout(lane.id, true) !== undefined) throw new Error(WAITING_FOR_OWNER);
        return buildAndInstall(store.dir, takeLane, map, sim, host, undefined, (_l, start) => runs.exec(lane, start, { id: take.id, root }));
      });
      const shot = await capturePreviews(store, takeLane, map, sim, undefined, lane.id);
      return { frames: shot.frames.length, problems: shot.problems };
    }); };
    // A marked project's worktrees are read off the event loop first (runs.ts `prepare`).
    // A guarded project's take is copied and hashed first (runs.ts `prepare`).
    return runs.prepare(lane, { id: take.id, root }).catch(() => undefined).then(() => runs.holdTake(lane, take, shoot) ? { frames: 0, problems: ['Its build waits for the yes of this Mac’s owner.'] } : shoot());
  }
  // Changes made for someone below level 3 here: nothing builds or serves them until a yes (runs.ts).
  // A preview's server starts only if the gate still says so as it spawns: the start may have waited on its port.
  web.exec = (lane, start) => runs.exec(lane, start);
  web.checkCommand = (lane, root, argv) => runs.checkCommand(lane, root, argv);
  web.guarded = (lane) => runs.guarded(lane);
  web.secrets = () => [key, viewSecret, agentSecret];
  const runs = new Runs(store, lanes, {
    stopPreview: (lane) => {
      // A build of it already running stops too, and so does a capture of its web preview, and a host with hot reload:
      // the next build starts it again.
      // Its simulator, made if this Avec has not used it yet: what an Avec before a restart launched there runs too.
      // Avec's own simulator only: the person's own simulators are never touched, not even to end the project there.
      const udid = ownOn ? deviceOf(lane) : settings.devices[lane.id];
      const sim = udid ? simulators.get(udid) ?? makeSimulator(udid) : undefined;
      if (udid && sim) simulators.set(udid, sim);
      void hot.stop(lane.id, sim);
      // The project's app and its preview host, however they were started (the live view, a capture, the flows), are its
      // code running on the simulator: they end now, and once more behind whatever was using the simulator (a launch on
      // its way is asked again as it lands, `Simulator.simctlWith`). They start again only as built from the copy.
      if (sim) {
        const end = () => Promise.all([...bundlesOf(lane)].map((bundleId) => sim.simctl('terminate', sim.udid, bundleId).catch(() => undefined)));
        void end();
        void sim.queue.run(end).catch(() => undefined);
        showing.delete(sim.udid);
      }
      stopBuilds(lane.id);
      web.stopBuilds(lane.id);
      webCaptures.get(lane.id)?.abort.abort(new Error('Preview stopped: a change waits for its owner.'));
      // Pages kept open for hot reload ran the live folder's code: closed whether or not the preview still runs.
      warmPages.dropLane(lane.id);
      if (!web.status(lane).running && !web.starting(lane.id)) return false;
      captureAgain.delete(lane.id);
      void web.stop(lane.id);
      return true;
    },
    stopTake: (takeId) => { stopBuilds(takeId); web.stopBuilds(takeId); },
    // Which installed apps were built from the copy is known only for the guard that built them.
    guardChanged: (lane) => { forgetInstalls(bundlesOf(lane)); warmPages.dropLane(lane.id); },
    run: (lane, preview) => {
      lanes.syncMap(lane);
      if (preview) void web.start(lane).then(() => requestCapture(lane), (error) => console.error(`${new Date().toISOString()} the preview did not start again: ${error instanceof Error ? error.message : error}`));
      else requestCapture(lane);
    },
  });
  // Hot reload in each project's preview host. Both gates come first, before every launch and every reload.
  const hot = new HotHosts({
    simulator: makeSimulator,
    home: store.dir,
    ...(options.hotLibrary ? { library: options.hotLibrary } : {}),
    mayRun: theGate(runs),
    prepare: (lane) => runs.prepare(lane),
    exec: execIn,
    guarded: (lane) => runs.guarded(lane),
    // A round compiles from its version's copy (round-copy.ts); never while guarded, when the approved copy builds.
    hold: (lane, run) => rounds.hold(lane.id, run),
    overtaken: (lane) => overtaken(lane),
    roundRoot: (lane, tree) => rounds.rootFor(lane.id, runs.guarded(lane), tree),
    reloads: (lane) => {
      const on = settings.hotReload && typeof settings.hotReload === 'object' ? own(settings.hotReload, lane.id) : undefined;
      return typeof on === 'boolean' ? on : undefined;
    },
    onStopped: (laneId, udid) => void simulatorStopped(laneId, udid),
  });
  // A reload stopped a project's preview host: it builds every change from now on, and on iOS 27.0 its simulator does
  // not start the host again until it restarts. Avec restarts only a simulator it made (the Duo's); a project's own one
  // is the owner's to restart, from one line on their canvas.
  const stoppedSims = new Map<string, string>();
  const simulatorStopped = async (laneId: string, udid: string) => {
    const lane = own(store.state.lanes, laneId);
    console.log(`${new Date().toISOString()} ${lane?.title ?? laneId}: a hot reload stopped the preview host, so this project builds every change until Avec starts again`);
    if (duo.owns(udid)) {
      const sim = simulators.get(udid) ?? makeSimulator(udid);
      await sim.simctl('shutdown', udid).catch(() => undefined);
      await sim.simctl('boot', udid).catch(() => undefined);
      return;
    }
    stoppedSims.set(laneId, udid);
    for (const send of ownerPages) send({ t: 'simulatorStopped', laneId, stopped: true });
  };
  // Someone chose a size or scrolled to new pictures: what the last redraw left out is drawn now (capture/hot-previews.ts).
  const catchUps = new Map<string, ReturnType<typeof setTimeout>>();
  const wanted = (laneId: string) => {
    clearTimeout(catchUps.get(laneId));
    if (closing) return; // Closed: nothing is drawn any more, and no timer outlives the daemon.
    catchUps.set(laneId, setTimeout(guarded('drawing what was asked for', () => {
      catchUps.delete(laneId);
      const lane = own(store.state.lanes, laneId);
      const udid = hot.udidOf(laneId);
      const sim = udid ? simulators.get(udid) : undefined;
      if (lane && sim) void catchUp(hot, store, lane, sim, () => showing.has(sim.udid)).catch((error) => console.error(`${new Date().toISOString()} ${lane.title}: drawing what was asked for failed: ${error instanceof Error ? error.message : error}`));
    }), 150));
  };
  const duo = new DuoGroup({ hot, mayRun: theGate(runs), mayInstall: (lane, app) => !runs.guarded(lane) || app.startsWith(guardedDerived(store.dir, lane.id) + '/'), devices: macDuo((udid) => { const sim = simulators.get(udid) ?? makeSimulator(udid); simulators.set(udid, sim); return sim; }, serveSim, { get: () => store.meta('duo-udid'), set: (udid) => store.setMeta('duo-udid', udid) }) });
  const duoIdle = setInterval(guarded('the Duo going idle', () => void duo.idle().catch(() => undefined)), 60_000);
  duoIdle.unref();
  // Avec's own simulators: one unused for a while is shut down (its host goes with it, and the next round starts it
  // again), and one whose project went is deleted. Existing projects get theirs a moment after Avec starts, without a
  // word to anyone: from then on the simulator each was given is left alone.
  const tendOwnSimulators = async () => {
    if (!ownOn) return;
    const before = new Set(Object.values(settings.ownDevices ?? {}));
    await ownSims.idle(simulatorBusy);
    for (const [laneId, udid] of Object.entries(settings.ownDevices ?? {})) {
      const lane = own(store.state.lanes, laneId);
      if (!lane || lane.retiredAt) { await ownSims.forget(laneId); hot.forget(laneId); continue; }
      if (before.has(udid) && !(await simulatorUp(udid))) hot.forget(laneId);
    }
    for (const lane of localLanes()) if (settings.devices[lane.id] && !deviceOf(lane)) await ensureDevice(lane).catch((error) => console.error(`${new Date().toISOString()} ${lane.title}: Avec could not make its own simulator: ${error instanceof Error ? error.message : error}`));
    // An empty one becomes a clone, with the person's logins and permissions, the first time their simulator is off.
    const booted = (await (options.simulator?.('') ?? new Simulator('')).simctl('list', 'devices', 'booted').catch(() => ({ stdout: '' }))).stdout;
    for (const lane of localLanes()) {
      const model = settings.devices[lane.id], own = deviceOf(lane);
      if (!model || !own || inMine(lane.id) || !ownSims.isFresh(lane.id) || booted.includes(model) || simulatorBusy(own)) continue;
      await ownSims.refresh(lane, model, simulatorBusy).then(() => hot.forget(lane.id), () => undefined);
    }
    // An Avec before 0.6 fixed the clock and bars on the person's own simulator: put back once, while it runs, and only
    // when what is there is exactly what that Avec set (an override of the person's own is theirs).
    for (const model of new Set(Object.values(settings.devices))) {
      if ((settings.statusBarCleared ?? []).includes(model) || !booted.includes(model)) continue;
      const sim = options.simulator?.('') ?? new Simulator('');
      const listed = await sim.simctl('status_bar', model, 'list').then((r) => r.stdout, () => undefined);
      if (listed === undefined) continue;
      if (isAvecStatusBar(listed)) await sim.simctl('status_bar', model, 'clear').catch(() => undefined);
      settings.statusBarCleared = [...(settings.statusBarCleared ?? []), model];
      writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
    }
  };
  const simulatorUp = async (udid: string) => (await (options.simulator?.('') ?? new Simulator('')).simctl('list', 'devices', 'booted').catch(() => ({ stdout: '' }))).stdout.includes(udid);
  const ownIdle = setInterval(guarded('Avec’s own simulators', () => void tendOwnSimulators().catch(() => undefined)), 60_000);
  ownIdle.unref();
  const ownFirst = setTimeout(() => void tendOwnSimulators().catch(() => undefined), 5000);
  ownFirst.unref();
  // Someone chose the Duo group: it boots and takes the newest version. Only the owner: it starts a simulator.
  // How many of the owner's pages have each project's Duo on screen: it is let go only when none has.
  const duoPages = new Map<string, number>();
  const lookDuo = (laneId: string, on: boolean) => {
    const pages = Math.max(0, (duoPages.get(laneId) ?? 0) + (on ? 1 : -1));
    duoPages.set(laneId, pages);
    if (!on && pages > 0) return;
    const lane = own(store.state.lanes, laneId), map = own(store.state.maps, laneId), version = own(store.state.versions, own(store.state.laneVersions, laneId)?.at(-1));
    // Checked where its reload compiles: the round's copy when it holds this version, else the live folder.
    const duoTree = () => (lane && version && !runs.guarded(lane) && rounds.tree(lane.id) === version.tree ? rounds.assert(lane, version.tree) : assertCaptureTree(lane!.repoRoot, version!.tree));
    if (duo.look(laneId, on) && lane && map && version) void duo.capture(store, lane, map, version.tree, version.id, duoTree).catch((error) => console.error(`${new Date().toISOString()} ${lane.title}: iPhone Duo: ${error instanceof Error ? error.message : error}`));
  };
  // Browsers the owner trusts to answer from the shared canvas, and the check on what the room copies down.
  // A newer Avec, if GitHub has one. Off with AVEC_NO_UPDATE_CHECK=1.
  // Updates install themselves only when a restart cuts nothing short: no turn running, no capture, no screens updating.
  // (Asked first while the daemon is still starting, before the capture jobs exist: not idle yet.)
  const idle = () => { try { return !Object.keys(store.state.running ?? {}).length && !captureJobs.size && !Object.values(store.state.captures ?? {}).some((c) => c.phase === 'updating'); } catch { return false; } };
  const update = options.update ?? new UpdateChecker({ dir: store.dir, idle });
  update.start();
  const devices = new Devices(store, lanes, () => anyShare()?.config.canvasId ?? store.meta('canvasId'));
  store.roomGate = devices.gate;
  // One level per person on this Mac, under each room's name for it (levels.ts).
  const levels = new Levels(store, lanes);
  // Each project's last pick, for the canvas's Undo: which takes it brought in and when Avec saved the project before it.
  const lastPicksFile = join(store.dir, 'last-picks.json');
  const lastPicks: Record<string, { iterationId: string; time: number }> = (() => {
    try { const read = JSON.parse(readFileSync(lastPicksFile, 'utf8')); return read && typeof read === 'object' ? Object.assign(Object.create(null), read) : Object.create(null); } catch { return Object.create(null); }
  })();
  const keepLastPicks = () => { try { writeFileSync(lastPicksFile, JSON.stringify(lastPicks) + '\n', { mode: 0o600 }); } catch { /* Undo is offered while the daemon runs. */ } };
  const iterations = new Iterations(store, lanes, {
    capture: captureTake,
    picking: (lane, person, takeId) => runs.picking(lane, person, takeId),
    cleared: (takeId) => { runs.forgetCopy(takeId); },
    picked: (lane, iterationId, time) => { lastPicks[lane.id] = { iterationId, time }; keepLastPicks(); },
    agent: () => settings.takeAgent ?? 'claude',
    mayRunCommands: (laneId, person) => { const lane = own(store.state.lanes, laneId); return !!lane && !runs.restricted(lane, person); },
    model: () => settings.takeModel,
    derivedDir: join(store.dir, 'derived'),
    ...(options.takesDir ? { takesDir: options.takesDir } : {}),
  });
  // The worktrees takes are built in are never lanes of their own.
  lanes.notLanes = [...new Set([...lanes.notLanes, iterations.takesDir])];
  iterations.endStale();
  // Lanes' conversations with their agents, read from the transcripts on this Mac for whoever may see them.
  const chats = new Chats(store);
  // A Claude chat at work here that never reports: the owner's own pages say so, with a Fix (reporting.ts).
  const localLanes = () => Object.values(store.state.lanes).filter((l) => lanes.isLocal(l) && !l.retiredAt);
  const reporting = new Reporting(store, localLanes, (session) => lanes.lastSign(session) > 0, options.claudeHome);
  /** The owner's open pages of this Mac's canvas (not the viewer beside a chat). */
  const ownerPages = new Set<(message: ServerMessage) => void>();
  const lookReporting = () => reporting.check().then((changed) => {
    for (const [laneId, state] of changed) for (const send of ownerPages) send({ t: 'reporting', laneId, state });
  }, (error) => console.error(`${new Date().toISOString()} the reporting check failed:`, error));
  // Where each project's Claude chat stands, in the chat's status line's own words, for the chip on the owner's pages.
  const chatWordsSent = new Map<string, string>();
  const chatWordsNow = () => Object.values(store.state.lanes).filter((l) => lanes.isLocal(l) && !l.retiredAt).map((l) => ({ laneId: l.id, words: chatWords(store, lanes, l.id) }));
  const lookChats = () => {
    const now = chatWordsNow();
    // A project retired or gone is forgotten here too.
    for (const laneId of chatWordsSent.keys()) if (!now.some((l) => l.laneId === laneId)) chatWordsSent.delete(laneId);
    for (const { laneId, words } of now) {
      const said = JSON.stringify(words);
      if (chatWordsSent.get(laneId) === said) continue;
      chatWordsSent.set(laneId, said);
      for (const send of ownerPages) send({ t: 'chatStatus', laneId, words });
    }
  };
  let chatLook: ReturnType<typeof setTimeout> | undefined;
  store.subscribe(() => { chatLook ??= setTimeout(guarded('the chat status', () => { chatLook = undefined; lookChats(); }), 150); });
  const chatTimer = setInterval(guarded('the chat status', lookChats), 5000);
  chatTimer.unref();
  const reportingTimer = setInterval(guarded('the reporting check', lookReporting), 20_000);
  reportingTimer.unref();
  const fixClaude = options.fixClaude ?? (() => new Promise<string | undefined>((done) => {
    // The CLI's own setup for Claude, for this daemon: the plugin installed or updated and pointed at this Node.
    const cli = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'src', 'main.ts');
    execFile(process.execPath, [cli, 'setup', 'claude', '--no-launch-agent', '--no-project'], { env: { ...process.env, AVEC_HOME: store.dir, AVEC_PORT: String(port) }, timeout: 180_000 }, (error, _out, err) => {
      if (error) console.error(`${new Date().toISOString()} the Fix for Claude did not finish: ${String(err || error.message).slice(0, 1000)}`);
      done(error ? 'The Avec plugin did not install. Run avec setup claude in a terminal to see why.' : undefined);
    });
  }));
  const conversations = new Conversations(store, lanes, () => `http://127.0.0.1:${port}`, options.codexConnect);
  // Words typed into an awake Codex chat by someone below level 3 here hold what it makes, as a comment's would.
  conversations.onTool = (sessionId, tool, laneId) => { const lane = own(store.state.lanes, laneId); runs.tool(sessionId, tool, lane ? [lane] : []); };
  conversations.onWords = (laneId, person, sessionId) => {
    const lane = own(store.state.lanes, laneId);
    if (lane && runs.restricted(lane, person.id)) runs.hold(laneId, { id: person.id, name: person.name }, sessionId);
  };
  // What a woken agent asks its owner to allow.
  const approvals = new Approvals(store, lanes);
  // Agents woken from the canvas. Anyone awake when the daemon last stopped is asleep now: say so.
  const wakes = new Wakes(store, lanes, { ...(options.wakeRun ? { run: options.wakeRun } : {}), hold: (laneId, by, sessionId) => runs.hold(laneId, by, sessionId) });
  // Only this Mac's own lanes: one born here carries no host in this Mac's log.
  for (const [laneId, wake] of Object.entries(store.state.wakes)) {
    if (wake.until && own(store.state.lanes, laneId) && own(store.state.lanes, laneId)!.host === undefined) store.append({ kind: 'system' }, { type: 'agent.awake', laneId, until: null });
  }

  // After a turn that changed the app, take the stills again, so the new version has its own pictures to compare.
  const recapturing = new Set<string>();
  const webCaptures = new Map<string, { versionId: string; abort: AbortController }>();
  const webInterested = new Map<string, string[]>();
  // When someone last said what of a web project they have in view (the canvas says it again each minute). Pages kept
  // open for hot reload close once nobody has for `WARM_IDLE_MS`, when the project retires, or its preview's server ends.
  const webInterestAt = new Map<string, number>();
  const inView = (laneId: string) => Date.now() - (webInterestAt.get(laneId) ?? 0) < WARM_IDLE_MS ? webInterested.get(laneId) ?? [] : [];
  web.onServerExit = (laneId) => warmPages.dropLane(laneId);
  const warmSweep = setInterval(guarded('closing idle warm pages', () => warmPages.sweep((laneId) => {
    const lane = own(store.state.lanes, laneId);
    return warmLaneStays(lane, !!lane && web.status(lane).running, webInterestAt.get(laneId));
  })), 30_000);
  warmSweep.unref();
  let closing = false;
  const captureJobs = new Set<Promise<void>>();
  const captureAgain = new Map<string, { native: boolean; files: ChangedFile[]; agents: ('codex' | 'claude')[]; authors?: Author[] }>();
  /**
   * Whether a newer version of the project waits for its round and may run now: the round running is overtaken, and
   * leaves its flows and any build to that one. A newer version held for the owner's yes does not overtake it.
   */
  function overtaken(lane: Lane): boolean { const waiting = captureAgain.get(lane.id); return waiting ? overtakes(waiting, runs.mayRun(lane)) : false; }
  const webRequested = new Map<string, Set<string>>();
  const requestedWeb = (lane: Lane) => {
    let keys=webRequested.get(lane.id);
    if(!keys){try{keys=new Set(JSON.parse(store.meta(`web-capture-requested:${lane.id}`) ?? '[]'));}catch{keys=new Set();}webRequested.set(lane.id,keys!);}
    return keys!;
  };
  const webRetries = new Map<string, Set<string> | 'all'>();
  function applyWebRetries(lane: Lane) {
    const retry=webRetries.get(lane.id);if(!retry)return;
    webRetries.delete(lane.id);
    const versionId=store.state.laneVersions[lane.id]?.at(-1);
    const errors=webSnapshotFailures(store,lane.id,versionId);
    for(const key of Object.keys(errors)) if(retry==='all'||retry.has(key))delete errors[key];
    store.setMeta(`web-capture-errors:${lane.id}`,JSON.stringify({versionId,errors}));
  }
  const fullWebCapture = new Set<string>();
  const webQueueBlocked = new Map<string, string | undefined>();
  const webInterest = (lane: Lane) => [...requestedWeb(lane),...Object.values(store.state.threads).filter(t=>t.anchor.laneId===lane.id && t.status==='open' && t.anchor.screenId && t.anchor.stateId).map(t=>webSubjectKey(t.anchor.screenId!,t.anchor.stateId!,t.anchor.appearance)),...(webInterested.get(lane.id) ?? [])];
  function webQueue(lane: Lane) {
    const version = store.state.laneVersions[lane.id]?.at(-1);
    const completed = webDone(store.state,lane.id,version);
    const failed = new Set(Object.keys(webSnapshotFailures(store,lane.id,version)));
    return {version,completed,failed,pending:pendingWebSnapshots(own(store.state.maps, lane.id),webInterest(lane),completed,failed,fullWebCapture.has(lane.id))};
  }
  const sourceRefresh = new SourceRefresh(lanes);
  // A turn whose Stop never came (the agent crashed, the hook failed) is ended while the daemon runs, not only at
  // its next start: until then hand edits make no versions and the other agent cannot take work.
  // Lanes whose folder is gone (a worktree removed) are retired at the same pace, and once at start.
  lanes.retireGone();
  // Projects an older Avec made for a worktree of a project this Mac has become lanes under it, once.
  lanes.foldDuplicates();
  // A retired project's round copy (round-copy.ts) goes with it.
  const tidyRounds = () => { void rounds.tidy(localLanes().map((l) => l.id)).then((gone) => { if (gone) console.log(`${new Date().toISOString()} cleared ${gone} round cop${gone === 1 ? 'y' : 'ies'} of retired projects`); }, () => undefined); };
  const staleTurns = setInterval(guarded('ending stale work', () => { lanes.endStaleTurns(); lanes.retireGone(); followPromotions(); tidyRounds(); }), 5 * 60_000);
  staleTurns.unref();
  const refreshTimer = setInterval(guarded('the refresh', () => {
    if (closing) return;
    lanes.refreshListening();
    for (const lane of Object.values(store.state.lanes)) {
      if ((!settings.devices[lane.id] && !web.status(lane).running) || !lanes.isLocal(lane)) continue;
      try { lanes.syncMap(lane); if (sourceRefresh.check(lane) && web.status(lane).running) void web.discover(lane);
        if (web.status(lane).running && !recapturing.has(lane.id)) {
          const q = webQueue(lane);
          if (q.pending.size && (!webQueueBlocked.has(lane.id) || webQueueBlocked.get(lane.id)!==q.version)) requestCapture(lane,[],undefined,false,true);
        } } catch { /* Removed or temporarily unavailable checkout. */ }
    }
  }), 5000);
  refreshTimer.unref();
  function requestCapture(lane: Lane, files: ChangedFile[] = [], agent?: 'codex' | 'claude', allWeb = false, background = false, author?: Author) {
    if (closing) return;
    if (allWeb) fullWebCapture.add(lane.id);
    if (!background) webQueueBlocked.delete(lane.id);
    const previous = webCaptures.get(lane.id);
    if (previous && previous.versionId !== store.state.laneVersions[lane.id]?.at(-1)) previous.abort.abort(new Error('A newer version is ready. Capturing that version instead.'));
    // A version that skips one still waiting carries its files forward: the next round is for the newest version and
    // takes every screen either touched (`carried`). The round running now is never stopped for it.
    const waiting = captureAgain.get(lane.id);
    captureAgain.set(lane.id, { native: !background || waiting?.native === true, files: carried(waiting?.files, files), agents: [...new Set([...(waiting?.agents ?? []), ...(agent ? [agent] : [])])], authors: joinAuthors(waiting?.authors, author ? [author] : []) });
    // A round building for an older version stops, unless it is nearly done (capture/build.ts `overtakeBuilds`): the
    // newer round builds anyway, and takes every screen either version touched. Nothing of the stopped one is filed.
    if (recapturing.has(lane.id) && files.length && overtaken(lane)) {
      const stopped = overtakeBuilds(lane.id);
      if (stopped) console.log(`${new Date().toISOString()} ${lane.title}: a round’s build stopped for a newer version`);
    }
    if (recapturing.has(lane.id)) return;
    recapturing.add(lane.id);
    const run = async () => {
      while (!closing && captureAgain.has(lane.id)) {
        // The project quiet for a moment, nobody waiting on Avec, the person not building (yielding.ts): versions that
        // land meanwhile join this round.
        // What it waits for is said on the canvas, quietly, beside the newest version.
        const say = (why: string) => { const versionId = store.state.laneVersions[lane.id]?.at(-1); if (versionId) captureUpdated({ type: 'capture.updated', laneId: lane.id, versionId, phase: 'updating', note: `${why[0]!.toUpperCase()}${why.slice(1)}.` }); };
        const turn = captureAgain.get(lane.id)!.native ? await yielding.turn(lane.id, say) : { waitedMs: 0 };
        if (turn.why && turn.waitedMs > 1000) console.log(`${new Date().toISOString()} ${lane.title}: the round waited ${Math.round(turn.waitedMs / 1000)} s (${turn.why})`);
        if (closing || !captureAgain.has(lane.id)) break;
        const pending = captureAgain.get(lane.id)!; captureAgain.delete(lane.id);
        try {
          const udid = await ensureDevice(lane);
          const done = udid && pending.native ? await capture(lane, udid, pending.files, undefined, 'round', turn.waitedMs) : undefined;
          // Stopped for a newer version: its files go with that one, so the union of what changed is still taken.
          if (done?.overtaken) {
            const newer = captureAgain.get(lane.id);
            captureAgain.set(lane.id, { native: true, files: carried(pending.files, newer?.files ?? []), agents: [...new Set([...pending.agents, ...(newer?.agents ?? [])])], authors: joinAuthors(pending.authors, newer?.authors) });
          }
          if (web.status(lane).running) {
            applyWebRetries(lane);
            const subjects = webQueue(lane).pending;
            if (subjects.size) await capture(lane, undefined, undefined, subjects);
            // Yield the lane lock between small batches so chat and other projects can work.
            if (web.status(lane).running && webQueue(lane).pending.size) requestCapture(lane,[],undefined,false,true);
            else fullWebCapture.delete(lane.id);
          }
          if (done && !done.overtaken) buildNotes.built(lane.id);
        } catch (error) {
          console.error(`${new Date().toISOString()} capture failed: ${error instanceof Error ? error.message : error}`);
          webQueueBlocked.set(lane.id,store.state.laneVersions[lane.id]?.at(-1));
          // The chats whose versions this round stands for, and whose files the errors name, hear it did not build;
          // not yet while a newer version is coming, whose round says whether it still fails (build-notes.ts).
          const newer = captureAgain.get(lane.id);
          if (newer) newer.authors = joinAuthors(pending.authors, newer.authors);
          afterTurnBuild(lane, error, pending.authors ?? [], !!newer);
        }
      }
    };
    // Nobody waits on a round: it and everything it starts run in the background, wherever it was asked for.
    const job = inBackground(run).finally(() => { recapturing.delete(lane.id); captureJobs.delete(job); });
    captureJobs.add(job);
  }
  /**
   * capture_screens: the round for the version as it is now, which takes only the screens its changes touch. Asked for
   * if nothing is coming already; waited on for `roundWaitMs` at most, then answered as still coming, never "again".
   */
  async function roundFor(lane: Lane, tree: string): Promise<{ ok: boolean; current?: boolean; pending?: boolean; behind?: boolean; problems: string[]; versionId?: string }> {
    const versionId = store.state.laneVersions[lane.id]?.at(-1);
    if (!versionId) return { ok: false, problems: ['There is no version to capture yet.'] };
    if (!roundWaits.of(lane.id, versionId) && !recapturing.has(lane.id) && !captureAgain.has(lane.id)) requestCapture(lane, own(store.state.versions, versionId)?.files ?? []);
    const done = await roundWaits.wait(lane.id, versionId, options.roundWaitMs ?? 60_000);
    if (!done) return { ok: true, pending: true, versionId, problems: [] };
    // The newest version is not the caller's tree (edits since, mid-turn): its pictures come with the version its turn
    // makes. Said plainly, never as current.
    const behind = own(store.state.versions, done.versionId)?.tree !== tree;
    return { ok: done.phase === 'ready', ...(behind ? { behind: true } : { current: true }), versionId, problems: done.phase === 'failed' ? [done.note ?? 'The screens could not be updated.'] : [] };
  }
  store.subscribe((entry) => {
    if (closing || entry.op.type !== 'version.created') return;
    const version = entry.op.version, lane = own(store.state.lanes, version.laneId);
    if (!lanes.isLocal(lane)) return;
    // A commit of what the version before already showed (`#commitStep`): its pictures are that version's.
    if (!version.files.length && version.n > 1) return;
    // A moment later: whose words reached the session that made it may be logged just after it.
    if (version.files.length) yielding.versionMade(lane.id);
    setImmediate(() => {
      if (closing) return;
      // A change made for someone below level 3 here waits for a yes instead of being built, and the owner always
      // gets the card for it, whether or not anything would have built it now.
      void runs.mayRunNow(lane).then((wait) => {
        if (wait || closing) return;
        if (!settings.devices[lane.id] && !web.status(lane).running) return;
        const agent = version.sessionId ? version.sessionId.startsWith('codex:') ? 'codex' : 'claude' : undefined;
        requestCapture(lane, version.files, agent, false, false, agent && version.sessionId ? { agent, sessionId: version.sessionId, files: version.files.map((f) => f.path) } : undefined);
      }, () => undefined);
    });
  });
  /**
   * A build or capture acts only on the lane of the chat that asks: Codex's session token for that lane, or a session
   * Avec knows in that very lane. Naming no chat is refused, so one chat cannot build another chat's lane.
   */
  function askerOwnsLane(req: IncomingMessage, body: Record<string, unknown>, laneId: string): boolean {
    const token = req.headers['x-avec-session'];
    if (typeof token === 'string' && token) return conversations.identity(token)?.laneId === laneId;
    const session = askerSession(req, body);
    return !!session && (lanes.sessionLane(session) === laneId || lanes.knowsSession(session, laneId));
  }
  /**
   * A Codex chat outside Avec's own panel: Codex starts its tool server with no thread id and in the plugin's folder
   * (measured with Codex 0.169.1), so it cannot say which chat it is. A tool is called only during a turn, so it is the
   * one Codex chat with a turn running on this Mac. Two at once cannot be told apart, and neither is named.
   */
  function runningCodexSession(): string | undefined {
    const running = Object.keys(store.state.running).filter((s) => s.startsWith('codex:') && lanes.sessionLane(s));
    return running.length === 1 ? running[0] : undefined;
  }
  /** Why a Codex chat outside the panel could not be named, when that is why it was refused. */
  function unnamedCodex(req: IncomingMessage, body: Record<string, unknown>): string | undefined {
    if (body.codex !== true || req.headers['x-avec-session'] || body.session || runningCodexSession()) return undefined;
    return 'Avec could not tell which Codex chat asks: it goes by the one Codex turn running on this Mac, and none or more than one is. Try again when only this one is working.';
  }
  /** The session of the chat that asks: Codex's from its token or its running turn, Claude's as named. */
  function askerSession(req: IncomingMessage, body: Record<string, unknown>): string {
    const token = req.headers['x-avec-session'];
    if (typeof token === 'string' && token) return conversations.identity(token)?.sessionId ?? '';
    if (typeof body.session === 'string' && body.session) return body.session;
    return body.codex === true ? runningCodexSession() ?? '' : '';
  }
  /** A tool call naming its session acts only on that session's own lane. */
  function callerOwnsLane(body: Record<string, unknown>, laneId: string): boolean {
    const session = typeof body.session === 'string' ? body.session : '';
    return !session || lanes.sessionLane(session) === laneId;
  }

  /** The lane's app, built as after a turn. Says what failed, briefly, so the agent can fix it. */
  type AgentBuild = { ok: boolean; seconds?: number; errors?: string; waits?: boolean; tree?: string };
  async function buildForAgent(lane: Lane, runtime: 'ios' | 'web' | undefined, started: (tree: string) => void): Promise<AgentBuild> {
    const wait = await runs.mayRunNow(lane);
    if (wait?.kind === 'first') return { ok: false, waits: true, errors: NEW_CHECKOUT };
    if (wait) return { ok: false, errors: agentWaitLine(wait) };
    if ((runtime ?? lane.platform) === 'web') { const tree = await snapshotAsync(lane.repoRoot, true); started(tree); const built = await web.build(lane); return { ...built, ...(built.errors ? { errors: forAgent(`The web build failed.\n${built.errors}`) } : {}), tree }; }
    const udid = await ensureDevice(lane);
    const read = readMap(lane.repoRoot);
    if (!udid) return { ok: false, errors: 'This lane has no simulator yet. Its owner sets one with avec capture.' };
    if (!read || 'problems' in read) return { ok: false, errors: 'The screen map at .avec/map.json is missing or broken, and it names the app to build.' };
    const sim = simulators.get(udid) ?? makeSimulator(udid);
    simulators.set(udid, sim);
    try {
      const built = await deviceQueue(udid).run(async () => {
        await sim.queue.run(() => sim.ready());
        return sim.queue.run(async () => {
          // Asked again as it starts, behind whatever held the simulator: it may be held by now, or changed.
          const again = await runs.mayRunNow(lane, false, true);
          if (again) throw new Error(again.kind === 'first' ? NEW_CHECKOUT : agentWaitLine(again));
          // The tree as it is now: if it changed while this waited (another chat's edit, say), the build is of that one
          // and says so. Never "build again": the gate above was asked of it just now.
          const tree = await snapshotAsync(lane.repoRoot, true);
          started(tree);
          return { built: await buildAndInstall(store.dir, lane, read.map, sim, undefined, undefined, execIn), tree };
        });
      });
      return built.built ? { ok: true, seconds: built.built.seconds, tree: built.tree } : { ok: false, errors: 'The screen map names no project and scheme to build.' };
    } catch (error) {
      return { ok: false, errors: forAgent(error instanceof Error ? error.message : String(error)) };
    }
  }
  /**
   * build_app, once per tree: a chat whose live tree is the one a build is running for, or has just built, joins it or
   * gets its answer, instead of building the same tree again behind it (agent-answers.ts).
   */
  const agentBuilds = new OncePerTree<AgentBuild>();
  const buildOnce = async (lane: Lane, runtime?: 'ios' | 'web') => {
    const { tree: _tree, ...said } = await agentBuilds.run(`${lane.id}:${runtime ?? ''}`, await snapshotAsync(lane.repoRoot, true), (started) => buildForAgent(lane, runtime, started));
    return said;
  };

  // A build after a turn that fails is told to the chat whose change broke it, so it can fix it: once per break, and
  // only to that chat (build-notes.ts). Another chat's break is never its business. Codex runs one app-server thread
  // per lane, which takes the lane's notes.
  const buildNotes = new BuildNotes();
  function afterTurnBuild(lane: Lane, error: unknown, authors: readonly Author[], newerComing: boolean): void {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith('The app did not build')) return;
    for (const author of buildNotes.tell(lane.id, message, authors, newerComing)) {
      timings.tell('build-failed-note');
      lanes.tell(lane.id, `The build after your last turn failed. Fix it, then check with the avec tool build_app.\n${forAgent(message)}`, author.agent, author.agent === 'codex' ? undefined : author.sessionId);
    }
  }

  let port = options.port ?? defaultPort;

  /**
   * Only this Mac's own pages and processes may talk to the daemon. A web page elsewhere could otherwise
   * reach 127.0.0.1 from the browser and post a comment tagged for the agent. So: the Host must be ours
   * (stops DNS rebinding) and an Origin, when the browser sends one, must be the canvas's.
   */
  const ownOrigins = () => [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  const allowed = (req: IncomingMessage): boolean => {
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host ?? '')) return false;
    const origin = req.headers.origin;
    return origin === undefined || ownOrigins().includes(origin) || devOrigins.includes(origin);
  };
  /**
   * The owner: the CLI with the key in a header, or the owner's browser with it in a cookie. Anything else on this
   * Mac reaches 127.0.0.1 too (the simulator's Safari, a pulled app, a project's dev server), so neither an Origin
   * nor its absence is enough. Cookies on 127.0.0.1 go to every port, so the Origin check above stays as well.
   * In Avec's own development (AVEC_DEV=1) the Vite page also counts, as before.
   */
  const isOwner = (req: IncomingMessage): boolean => {
    const header = req.headers[OWNER_HEADER];
    if (typeof header === 'string' && sameKey(header, key)) return true;
    if (sameKey(cookie(req.headers.cookie, OWNER_COOKIE), key)) return true;
    return req.headers.origin !== undefined && devOrigins.includes(req.headers.origin);
  };
  /** The canvas in a pane Claude can drive (`/avec`): it reads and comments, and answers nothing for the owner. */
  const viewSecret = viewToken(key);
  const trustAsks = new TrustAsks();
  const isViewer = (req: IncomingMessage): boolean => sameKey(cookie(req.headers.cookie, VIEW_COOKIE), viewSecret);
  /** Agent routes: what hooks and tools call. They never act as the owner, and a browser page may not call them. */
  const agentCaller = (req: IncomingMessage): boolean => req.headers.origin === undefined || ownOrigins().includes(req.headers.origin);
  /** The agent key, which the plugin reads from its file, or the owner key, which the CLI sends. */
  const hasAgentKey = (req: IncomingMessage): boolean => {
    const agent = req.headers[AGENT_HEADER], owner = req.headers[OWNER_HEADER];
    return (typeof agent === 'string' && sameKey(agent, agentSecret)) || (typeof owner === 'string' && sameKey(owner, key));
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    // Line and paragraph separators are written as escapes: read as text by an agent, a raw one breaks a line.
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
  };
  const readJson = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 2_000_000) throw new Error('Request too large.');
    }
    const parsed: unknown = body ? JSON.parse(body) : {};
    if (typeof parsed !== 'object' || parsed === null) throw new Error('Expected a JSON object.');
    return parsed as Record<string, unknown>;
  };

  // A request is someone waiting (a hook, an agent's tool, the owner's page): what it starts runs at normal priority,
  // while rounds and their stills run in the background (priority.ts).
  const http: Server = createServer((req, res) => foreground(async () => {
    const url = parseAddress(req.url, port);
    if (!url) return void res.writeHead(400).end('Not an address.');
    // No page of the daemon's may be framed: a page elsewhere could line up a click with Allow.
    res.setHeader('content-security-policy', "frame-ancestors 'none'");
    res.setHeader('x-frame-options', 'DENY');
    if (!allowed(req)) return void res.writeHead(403).end('Not allowed from here.');
    const origin = req.headers.origin;
    if (origin) res.setHeader('access-control-allow-origin', origin);
    try {
      // Unauthenticated, so only whether a newer version exists, and which.
      const newer = update.status();
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, pid: process.pid, timings: timings.summary(), seq: store.state.seq, lanes: Object.keys(store.state.lanes).length, listening: lanes.listening().length, ...(keptAlive ? { keptAlive } : {}), ...(newer ? { update: { available: newer.available, latest: newer.latest, ...(newer.notHere ? { notHere: true, arch: newer.arch } : {}) } } : {}), ...(anyShare() ? { share: openStatus(anyShare()!.status) } : {}), ...(shares.size ? { shares: [...shares.values()].map(({ share, broadcast }) => ({ ...openStatus(share.status), stream: broadcast.status })) } : {}) });
      // The owner's browser gets its cookie here, from the link `avec open` prints. The link carries a code that
      // works once, for a minute, which the CLI asks for with the key; the key itself is never in a link.
      if (req.method === 'POST' && url.pathname === '/open/code') {
        if (!isOwner(req)) return json(res, 403, { error: 'Only this Mac’s owner may do that.' });
        const asked = await readJson(req).catch(() => ({} as Record<string, unknown>));
        return json(res, 200, { code: openCodes.make(asked.role === 'viewer' ? 'viewer' : 'owner') });
      }
      if (req.method === 'GET' && url.pathname === '/open') {
        const role = openCodes.take(url.searchParams.get('code'));
        if (!role) return refusePage(res, 'This link has been used, or is more than a minute old.');
        const to = url.searchParams.get('to') ?? '/';
        // A path here and nothing else: no second slash or backslash, and no whitespace or control character, which
        // browsers drop (`/\t/evil.example` would become `//evil.example`).
        const safe = /^\/(?![/\\])[^\\\s\u0000-\u001f\u007f]*$/.test(to) ? to : '/';
        res.writeHead(303, {
          location: safe, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
          // A viewer link also takes away an owner cookie that browser may have from before.
          'set-cookie': role === 'owner'
            ? `${OWNER_COOKIE}=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`
            : [`${VIEW_COOKIE}=${viewSecret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`, `${OWNER_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`],
        });
        return void res.end();
      }
      if (AGENT.test(url.pathname)) {
        if (!agentCaller(req)) return json(res, 403, { error: 'Not allowed from a web page.' });
        if (!hasAgentKey(req)) return json(res, 403, { error: 'This needs the Avec agent key.' });
        // An agent calling Avec's tools is alive, whatever its hooks say: its turn is not swept as stale. A chat's
        // poll for comments (`/wait`) is not: an idle chat polls too, and a lost Stop would never be swept.
        const asking = url.searchParams.get('session');
        if (asking && url.pathname.startsWith('/tools/')) lanes.touch(asking);
      } else if (!isOwner(req)) {
        if (isViewer(req)) { if (!viewerMay(req.method, url.pathname)) return json(res, 403, { error: OWNER_ONLY }); }
        else return req.method === 'GET' && (req.headers.accept ?? '').includes('text/html') ? refusePage(res) : json(res, 403, { error: 'Only this Mac’s owner may do that. Run `avec open`.' });
      }
      if (req.method === 'POST' && url.pathname === '/stop') {
        // An update stops Avec only at a quiet moment: checked again right before the switch.
        const asked = await readJson(req).catch(() => ({} as Record<string, unknown>));
        const forUpdate = asked.reason === 'update';
        // `now`: the owner ran avec update or avec rollback by hand, and it stops as any stop does.
        if (forUpdate && asked.now !== true && !idle()) return json(res, 409, { error: 'Busy: the update waits for a quiet moment.' });
        // The previews that run now are started again by the new version, so an update takes nothing away.
        if (forUpdate) writeFileSync(join(store.dir, RESUME_PREVIEWS), JSON.stringify({ lanes: web.runningLanes(), at: Date.now() }) + '\n');
        json(res, 200, { ok: true });
        setImmediate(() => void close().then(() => options.onStop?.()));
        return;
      }
      // Canvases made from a checkout that is now a lane of another project (`foldDuplicates`): kept shared until its
      // owner says. Keep says it is meant; stop pauses it as Stop sharing does. Nothing is unlinked or deleted here.
      const dupRoute = /^\/duplicate-shares(?:\/([A-Za-z0-9_-]+)\/(keep|stop|retry))?$/.exec(url.pathname);
      if (dupRoute) {
        if (!isOwner(req)) return json(res, 403, { error: OWNER_ONLY });
        if (req.method === 'GET' && !dupRoute[1]) return json(res, 200, { shares: duplicateShares() });
        if (req.method === 'POST' && dupRoute[1]) {
          const laneId = dupRoute[1], listed = duplicateShares().find((d) => d.laneId === laneId);
          if (!listed) return json(res, 404, { error: 'That canvas is not waiting for a choice.' });
          const parked = 'kind' in listed && listed.kind === 'parked';
          if (parked !== (dupRoute[2] === 'retry')) return json(res, 409, { error: parked ? 'That lane waits to be tried again.' : 'That canvas is not waiting to be tried again.' });
          if (parked) { retryMove(laneId, listed.canvas); return json(res, 200, { ok: true }); }
          if ('kind' in listed && listed.kind === 'promoted') {
            const ownLink = projectShare(store.dir, laneId)!;
            const projectLink = savedShares(store.dir).find((c) => promotedOf(c)?.id === laneId);
            // Keep: the lane's own canvas stays; the gone project's link is closed. Stop sharing: the lane's own link is
            // closed, and the project's canvas goes on with it.
            const closing = dupRoute[2] === 'keep' ? projectLink : ownLink;
            if (closing) { if (shares.has(closing.laneId ?? '')) deactivateShare(closing.laneId!); keepUnlink(store.dir, closing); forgetShareConfig(store.dir, closing.laneId!); }
            followPromotions();
            // Closed in its room now, not at the next start.
            void link.retryClose();
            return json(res, 200, { ok: true });
          }
          store.setMeta(`duplicate-share-kept:${laneId}`, dupRoute[2]!);
          if (dupRoute[2] === 'stop') { const share = shares.get(laneId)?.share; const config = share?.config ?? projectShare(store.dir, laneId); if (link.laneId === laneId) link.cancel(); if (config) { lanes.keepOwner(config.canvasId); saveShareConfig(store.dir, { ...config, paused: true }); } if (share) deactivateShare(laneId); }
          return json(res, 200, { ok: true });
        }
      }
      const shareRoute = /^\/projects\/([A-Za-z0-9_-]+)\/share(?:\/(start|cancel|stop))?$/.exec(url.pathname);
      if (shareRoute) {
        const laneId = shareRoute[1]!, action = shareRoute[2];
        const lane = own(store.state.lanes, laneId);
        if (!lanes.isLocal(lane)) return json(res, 404, { error: 'Not a local project.' });
        let share = shares.get(laneId)?.share;
        // A share stopped for an owner's choice that nothing waits for now: it asks the room again (share.ts ownerStale).
        if (share?.ownerStale) { activateShare(share.config); share = shares.get(laneId)?.share; }
        // One link is made at a time: another project waiting on its approval holds this one back until it is done.
        const other = !share && ['starting', 'waiting'].includes(link.state.phase) && link.laneId !== laneId;
        // A worktree lane goes to its project's canvas through the project's own link, as a lane of it: all of them,
        // or with `shareWorktrees` off the ones its owner adds here. Never a link or a host of its own (one host for
        // this Mac on a canvas), and nothing here touches the project's share but its list. A duplicate an older Avec
        // shared by itself and still sharing there keeps that link (below); one paused, or a worktree an older Avec
        // linked to a canvas of its own, comes here only when its owner adds it (`heldBackOf`).
        const parent = lane.project && !share ? own(store.state.lanes, lane.project) : undefined;
        if (parent) {
          const parentShare = shares.get(parent.id)?.share;
          const parentConfig = parentShare?.config ?? projectShare(store.dir, parent.id);
          const live = !!parentShare && !parentShare.stopped && !parentConfig?.paused;
          const held = parentConfig ? heldBackOf(laneId, parentConfig.canvasId) : undefined;
          const added = !!parentConfig?.worktrees?.includes(laneId);
          // What the project's link carries now, as it says; paused, what it would.
          const carried = parentShare && live ? parentShare.members().includes(laneId) : !!parentConfig && carriesWorktree(parentConfig, laneId) && !held;
          const of = { id: parent.id, title: parent.title, ...(parentConfig ? { url: `${parentConfig.url}/c/${encodeURIComponent(parentConfig.canvasId)}` } : {}), ...(parentConfig?.paused ? { paused: true as const } : {}), ...(live ? { live: true as const } : {}), ...(carried ? { carried: true as const } : {}), ...(parentConfig && sharesWorktrees(parentConfig) ? { auto: true as const } : {}), ...(held === 'moving' ? { moving: true as const } : {}), ...(held === 'parked' ? { parked: handoverOf(laneId, parentConfig!.canvasId)?.reason ?? 'The room turned it down.' } : {}), ...(held === 'elsewhere' && !added ? { elsewhere: true as const } : {}) };
          if (req.method === 'GET' && !action) return json(res, 200, { phase: 'idle', of });
          if (req.method === 'POST' && action) {
            if (!isOwner(req)) return json(res, 403, { error: OWNER_ONLY });
            if (action === 'cancel') return json(res, 200, { ok: true });
            if (!parentConfig) return json(res, 409, { error: `Share ${parent.title} first: its worktrees go to its canvas with it.` });
            // A move the room kept turning down: tried again from now.
            if (action === 'start' && held === 'parked') { retryMove(laneId, parentConfig.canvasId); return json(res, 200, { ok: true }); }
            const elsewhere = held === 'elsewhere';
            if (sharesWorktrees(parentConfig) && !elsewhere) return json(res, 409, { error: action === 'start' ? `It is on ${parent.title}’s canvas already, with its project.` : `It goes with ${parent.title}: stop sharing ${parent.title} to take it off.` });
            if (action === 'start' && held === 'moving') return json(res, 409, { error: `It is moving to ${parent.title}’s canvas: the room has not handed it over yet.` });
            if (action === 'start' && parentConfig.paused) return json(res, 409, { error: `Resume sharing ${parent.title} first.` });
            // Shared to a canvas of its own before: added here, that link is closed (the canvas keeps what it has), and
            // it goes on here from now.
            if (action === 'start' && elsewhere) {
              const old = projectShare(store.dir, laneId);
              if (old) { keepUnlink(store.dir, old); forgetShareConfig(store.dir, laneId); store.setMeta(`duplicate-share-kept:${laneId}`, 'stop'); }
            }
            const list = (parentConfig.worktrees ?? []).filter((id) => id !== laneId);
            const next: ShareConfig = { ...parentConfig, worktrees: action === 'start' ? [...list, laneId] : list };
            if (!next.worktrees!.length) delete next.worktrees;
            saveShareConfig(store.dir, next);
            if (live) activateShare(next);
            return json(res, 200, { ok: true });
          }
        }
        if (req.method === 'GET' && !action) return json(res, 200, other
          ? { phase: 'other', project: own(store.state.lanes, link.laneId ?? '')?.title ?? 'another project' }
          : share ? { phase: 'shared', url: `${share.config.url}/c/${encodeURIComponent(share.config.canvasId)}`, ...(isOwner(req) ? share.status : openStatus(share.status)), ...(() => {
            // A project promoted from a lane with a link of its own to this canvas: held until the room hands it over.
            const handover = handoverOf(laneId, share.config.canvasId);
            if (handover?.s === 'parked') return { parked: handover.reason ?? 'The room turned it down.' };
            return store.meta(`moving:${laneId}`) !== undefined || (handover && handover.s !== 'done') ? { moving: true as const } : {};
          })(), ...(() => {
            // The files that make other checkouts of the repository join this canvas, and keep Avec's ignore file out
            // of every checkout's uncommitted count: one commit, by the owner, when they choose.
            const commit = lane ? notCommitted(lane.repoRoot, PROJECT_FILES) : [];
            return commit.length ? { commit } : {};
          })() }
          : { ...(link.laneId === laneId ? link.state : { phase: 'idle' }), resume: !!projectShare(store.dir, laneId) });
        if (req.method === 'POST' && action) {
          if (other) return json(res, 409, { error: 'Another project is waiting for its approval on avec.dev. Finish or cancel that first.' });
          if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Expected JSON.' });
          const asked = await readJson(req).catch(() => ({} as Record<string, unknown>));
          // A worktree lane never gets a link of its own; one kept from an older Avec resumes or stops, nothing more.
          if (action === 'start' && lane.project && !share && !projectShare(store.dir, laneId)) return json(res, 409, { error: 'A worktree goes to its project’s canvas with its project.' });
          // To a canvas of its own: the project's repository is another than its canvas holds (share.ts REPO_OTHER).
          // Its link there is closed in the room (later, if the room cannot be reached) and forgotten here, never resumed.
          if (action === 'start' && asked.own === true && !lane.project) {
            const old = share?.config ?? projectShare(store.dir, laneId);
            if (share) deactivateShare(laneId);
            link.start(laneId, undefined, lane.repoRoot, true, old);
            forgetShareConfig(store.dir, laneId);
          } else if (action === 'start') { if (!share) {
            const saved = projectShare(store.dir, laneId);
            if (saved) { const config = { ...saved, paused: false }; saveShareConfig(store.dir, config); activateShare(config); }
            else link.start(laneId, readProjectFile(lane.repoRoot, rooms)?.canvas, lane.repoRoot);
          } }
          else if (action === 'cancel') link.cancel();
          else { if (link.laneId === laneId) link.cancel(); if (share) { lanes.keepOwner(share.config.canvasId); saveShareConfig(store.dir, { ...share.config, paused: true }); deactivateShare(laneId); } }
          return json(res, 200, { ok: true });
        }
      }
      // The picks Avec can take back in a project, and taking one back: the owner's own, from the command line.
      const picksRoute = /^\/projects\/([A-Za-z0-9_-]+)\/picks(\/restore|\/undo)?$/.exec(url.pathname);
      if (picksRoute) {
        const lane = own(store.state.lanes, picksRoute[1]!);
        if (!lane || !lanes.isLocal(lane)) return json(res, 404, { error: 'Not a local project.' });
        if (!isOwner(req)) return json(res, 403, { error: OWNER_ONLY });
        if (req.method === 'GET' && !picksRoute[2]) return json(res, 200, { picks: await listPicks(lane.repoRoot) });
        // The canvas's Undo for the project's last pick: offered only while taking it back writes over nothing.
        if (picksRoute[2] === '/undo') {
          const last = own(lastPicks, lane.id);
          if (req.method === 'GET') return json(res, 200, last && !(await pickUndoable(lane.repoRoot, last.time).catch(() => 'unknown')) ? { pick: last } : {});
          if (req.method === 'POST') {
            const asked = (await readJson(req) as { iterationId?: unknown }).iterationId;
            if (!last || asked !== last.iterationId) return json(res, 409, { error: 'That pick can no longer be taken back from here. `avec picks` lists what can.' });
            const why = await pickUndoable(lane.repoRoot, last.time).catch((error) => `Nothing was changed: ${error instanceof Error ? error.message : error}`);
            if (why) return json(res, 409, { error: `Nothing was changed. ${why}` });
            try { await restorePick(lane.repoRoot, last.time); } catch (error) { return json(res, 409, { error: error instanceof PickRefused ? error.message : `Nothing was changed: ${error instanceof Error ? error.message : error}` }); }
            delete lastPicks[lane.id];
            keepLastPicks();
            return json(res, 200, { ok: true });
          }
        }
        if (req.method === 'POST' && picksRoute[2]) {
          const time = Number((await readJson(req) as { time?: unknown }).time);
          if (!Number.isSafeInteger(time)) return json(res, 400, { error: 'Say which pick, by its time from `avec picks`.' });
          try { await restorePick(lane.repoRoot, time); } catch (error) { return json(res, 409, { error: error instanceof PickRefused ? error.message : `Nothing was changed: ${error instanceof Error ? error.message : error}` }); }
          return json(res, 200, { ok: true });
        }
      }
      const webRoute = /^\/projects\/([A-Za-z0-9_-]+)\/web(?:\/(start|stop|snapshots|discover|interest))?$/.exec(url.pathname);
      if (webRoute) {
        const lane = own(store.state.lanes, webRoute[1]!);
        if (!lanes.isLocal(lane)) return json(res, 404, { error: 'Not a local project.' });
        if (req.method === 'GET' && !webRoute[2]) {
          const map = own(store.state.maps, lane.id);
          const version = store.state.laneVersions[lane.id]?.at(-1);
          const current = webDone(store.state, lane.id, version);
          const subjects = webSnapshotSubjects(map,webInterest(lane),fullWebCapture.has(lane.id));
          return json(res, 200, { ...web.status(lane), ...(map?.app.web ? { routes: routeInventory(lane.repoRoot, map) } : {}), capture: store.state.captures?.[lane.id], snapshots: {queued:webQueue(lane).pending.size > 0, current: subjects.filter(k => current.has(k)).length,total:subjects.length,failures:Object.values(webSnapshotFailures(store,lane.id,version))} });
        }
        // Neither a new project's first build nor a held change runs here: only the owner's answer on the card does.
        if (req.method === 'POST' && webRoute[2] === 'start') { const wait = await runs.mayRunNow(lane, true); if (wait) return json(res, 409, { error: wait.kind === 'first' ? WAITING_FOR_OWNER : waitLine(wait) });
          lanes.syncMap(lane); const status = await web.start(lane);
          // First stills are asynchronous: pages are usable while browser setup/capture finishes.
          requestCapture(lane);
          return json(res, 200, status); }
        if (req.method === 'POST' && webRoute[2] === 'discover') {
          if (!web.status(lane).running) return json(res,409,{error:'Start the web preview first.'});
          void web.discover(lane); return json(res,202,web.status(lane));
        }
        if (req.method === 'POST' && webRoute[2] === 'stop') { webCaptures.get(lane.id)?.abort.abort(new Error('Preview stopped.')); captureAgain.delete(lane.id); fullWebCapture.delete(lane.id); warmPages.dropLane(lane.id); await web.stop(lane.id); return json(res, 200, web.status(lane)); }
        if (req.method === 'POST' && (webRoute[2] === 'snapshots' || webRoute[2] === 'interest')) {
          if (!web.status(lane).running) return json(res, 409, {error:'Start the web preview first.'});
          const body = await readJson(req);
          if (body.subjects !== undefined) {
            if (!Array.isArray(body.subjects) || body.subjects.length > 12 || body.subjects.some((s: any) => typeof s?.screenId !== 'string' || typeof s?.stateId !== 'string' || (s.appearance !== undefined && s.appearance !== 'light' && s.appearance !== 'dark') || !own(store.state.maps, lane.id)?.screens.some(screen => screen.id === s.screenId && screen.states.some(t => t.id === s.stateId && t.web)))) return json(res,400,{error:'Choose up to 12 mapped web states.'});
            const keys = body.subjects.map((s: any) => webSubjectKey(s.screenId,s.stateId,s.appearance));
            if(webRoute[2]==='snapshots') {
              const requested=requestedWeb(lane);for(const key of keys)requested.add(key);
              store.setMeta(`web-capture-requested:${lane.id}`,JSON.stringify([...requested]));
            }
            webInterested.set(lane.id,[...(webInterested.get(lane.id) ?? []).filter(k => !keys.includes(k)),...keys].slice(-12)); webInterestAt.set(lane.id, Date.now());
          }
          if (webRoute[2] === 'snapshots') {
            // Apply after the active batch releases its failure snapshot, otherwise its next
            // successful page can write the old failure back over this explicit retry.
            const prior=webRetries.get(lane.id);
            webRetries.set(lane.id,!body.subjects || prior==='all' ? 'all' : new Set([...(prior ?? []),...body.subjects.map((s:any)=>webSubjectKey(s.screenId,s.stateId,s.appearance))]));
          }
          requestCapture(lane, [], undefined, webRoute[2] === 'snapshots' && body.subjects === undefined, true); return json(res, 202, web.status(lane));
        }
        return json(res, 405, { error: 'Unsupported preview request.' });
      }
      if (req.method === 'GET' && url.pathname === '/projects/shared') return json(res, 200, sharedProjects([...shares.values()].map(({ share }) => ({ config: share.config, connected: share.status.connected }))));
      if (req.method === 'GET' && url.pathname === '/setup') return json(res, 200, readiness(lanes, url.searchParams.get('cwd') ?? '', lane => web.status(lane)));
      if (req.method === 'POST' && url.pathname === '/connect') {
        const body = await readJson(req);
        const lane = lanes.laneAt(String(body.cwd ?? ''));
        if (!lane) throw new Error('Run avec setup in this checkout first.');
        const result = await conversations.command({ id: newId('connect'), target: { laneId: lane.id, agent: 'codex' }, action: 'link', threadId: String(body.thread ?? '') }, me);
        return json(res, result.ok ? 200 : 400, result);
      }
      // `avec connect claude`, the owner's, from inside a chat: that chat becomes the lane's chat, with or without the mod.
      if (req.method === 'POST' && url.pathname === '/connect/claude') {
        const body = await readJson(req);
        const result = connectClaude(store, lanes, String(body.cwd ?? ''), body.session);
        conversations.refreshNative(lanes.laneAt(String(body.cwd ?? ''))!.id);
        lanes.refreshListening();
        return json(res, 200, result);
      }
      if (req.method === 'POST' && url.pathname === '/delivery') {
        const body = await readJson(req);
        const lane = lanes.laneAt(String(body.cwd ?? ''));
        if (!lane) throw new Error('Not a registered checkout.');
        const agent = body.agent === 'codex' ? 'codex' : 'claude';
        if (body.action === 'pause') lanes.work.pause(lane.id, agent);
        else if (body.action === 'resume') lanes.work.resume(lane.id, agent);
        else throw new Error('Choose pause or resume.');
        conversations.resumeWaiting();
        return json(res, 200, { ok: true });
      }
      // How much the stills take, and what clearing old ones would free. For `avec status`.
      if (req.method === 'GET' && url.pathname === '/update') return json(res, 200, update.status() ?? { current: update.install.version, available: false, kind: update.install.kind });
      if (req.method === 'GET' && url.pathname === '/stills') return json(res, 200, { ...stillsStatus(), git: await avecGitBytes() });
      // Browsers that may answer for this Mac's owner from the shared canvas. Trusted here only, by the owner.
      if (req.method === 'GET' && url.pathname === '/devices') return json(res, 200, { devices: devices.list() });
      const deviceRoute = /^\/devices\/(dv_[0-9a-f]{24})\/(trust|remove)$/.exec(url.pathname);
      // Trusting takes the owner's own browser and a fresh click there (trust-asks.ts); removing does not.
      const trustAsk = /^\/devices\/(dv_[0-9a-f]{24})\/trust\/ask$/.exec(url.pathname);
      if (req.method === 'POST' && (trustAsk || deviceRoute?.[2] === 'trust')) {
        if (!ownerBrowser(req, { ownOrigins: ownOrigins(), devOrigins, hasOwnerCookie: sameKey(cookie(req.headers.cookie, OWNER_COOKIE), key) })) {
          return json(res, 403, { error: 'Trust a browser from the canvas on this Mac: open it with `avec open`.' });
        }
        const id = (trustAsk ?? deviceRoute)![1]!;
        if (!devices.list().some((d) => d.id === id)) return json(res, 404, { error: 'No browser with that id was offered.' });
        if (trustAsk) return json(res, 200, { token: trustAsks.ask(id), device: devices.list().find((d) => d.id === id) });
        const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
        if (!trustAsks.take(body.token, id)) return json(res, 403, { error: 'That confirmation was used or is more than a minute old. Ask again.' });
        return json(res, 200, { device: devices.trust(id) });
      }
      // Whose Mac this is, when a room named someone else: the owner names the person, in their own browser on this
      // Mac, with a fresh click (ask, then the token back, bound to that person). Never whoever welcomes it next.
      if (req.method === 'POST' && (url.pathname === '/owner/make/ask' || url.pathname === '/owner/make')) {
        if (!ownerBrowser(req, { ownOrigins: ownOrigins(), devOrigins, hasOwnerCookie: sameKey(cookie(req.headers.cookie, OWNER_COOKIE), key) })) {
          return json(res, 403, { error: 'Choose this Mac’s owner from the canvas on this Mac: open it with `avec open`.' });
        }
        const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
        const person = typeof body.person === 'string' ? body.person : '';
        const naming = () => store.metaPrefixed('ownerConflict:').map(([k]) => [k.slice('ownerConflict:'.length), lanes.ownerConflictIn(k.slice('ownerConflict:'.length))] as const).filter(([, c]) => c?.named.id === person);
        let resolved = false;
        if (url.pathname === '/owner/make/ask') {
          // Asked afresh: a revoked link names nobody now, and an email checked since is shown before the yes.
          for (const [canvas] of naming()) {
            const share = [...shares.values()].find(({ share }) => share.config.canvasId === canvas)?.share;
            const found = await share?.askOwner();
            if (found === 'revoked') lanes.keepOwner(canvas);
            // The room names this Mac's own owner again: nothing to choose, and the share goes on.
            else if (found && !lanes.askOwner(canvas, found)) {
              resolved = true;
              if (share?.stopped) activateShare(share.config);
            }
          }
        }
        const named = naming()[0]?.[1];
        // The room names this Mac's own owner again: nothing to choose, and sharing goes on.
        if (!named && resolved) return json(res, 200, { resolved: true });
        if (!named) return json(res, 404, { error: 'No canvas names that person as this Mac’s owner now. Its link may have been revoked.' });
        // A name anyone can choose: without the email they signed in with, nobody can tell who this is.
        // Where they open it: the room this canvas's share dials, which is not avec.dev for every Mac.
        const roomHost = (() => { const share = [...shares.values()].find(({ share }) => share.config.canvasId === naming()[0]?.[0])?.share; try { return share ? new URL(share.config.url).host : new URL(rooms).host; } catch { return 'avec.dev'; } })();
        if (!named.named.email) return json(res, 409, { error: `Avec does not know ${named.named.name}’s email yet. Open ${roomHost} in your browser once, signed in as ${named.named.name}, then check again.`, named: named.named });
        if (url.pathname === '/owner/make/ask') return json(res, 200, { token: trustAsks.ask(`owner:${person}`), named: named.named });
        if (!trustAsks.take(body.token, `owner:${person}`)) return json(res, 403, { error: 'That confirmation was used or is more than a minute old. Ask again.' });
        const { made, stopped } = lanes.makeOwner(person, me.id);
        for (const { share } of [...shares.values()]) {
          if (share.stopped && made.includes(share.config.canvasId)) activateShare(share.config);
          else if (stopped.includes(share.config.canvasId)) share.holdForOwner();
        }
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && deviceRoute) {
        return devices.remove(deviceRoute[1]!) ? json(res, 200, { ok: true }) : json(res, 404, { error: 'That browser was not trusted on this Mac.' });
      }

      // The agent's side: hooks, the idle long poll, and the two tools.
      // The Claude plugin's held line: a `work` line when there may be something to ask for, a blank one every 20 s.
      if (req.method === 'GET' && url.pathname === '/native/wait') {
        const body = { cwd: url.searchParams.get('cwd') ?? '', session: url.searchParams.get('session') ?? '', mode: url.searchParams.get('mode') ?? undefined };
        const lane = lanes.laneAt(body.cwd);
        if (!lane) return json(res, 404, { error: 'Open this project with avec setup first.' });
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
        res.socket?.setNoDelay(true);
        noteMode(lanes, body.session, body.mode);
        if (url.searchParams.has('once')) return void res.on('close', nativeStreams.addOnce(res));
        const close = nativeStreams.add(res, () => {
          try { nativeMessage(store, lanes, `http://127.0.0.1:${port}`, { ...body, action: 'beat' }); conversations.refreshNative(lane.id); } catch { /* The next poll says why. */ }
        });
        res.on('close', close);
        return;
      }
      // `avec doctor` (the owner): does the linked chat of this checkout really hear Avec? A ping down its stream.
      if (req.method === 'POST' && url.pathname === '/native/ping') {
        const lane = lanes.laneAt(String((await readJson(req)).cwd ?? ''));
        if (!lane) return json(res, 404, { error: 'That folder is not a lane. Run avec open in it first.' });
        const answer = await nativeStreams.ping(lane.id);
        return json(res, 200, answer ? { answered: true, ...answer } : { answered: false });
      }
      if (req.method === 'POST' && url.pathname === '/native') {
        const body = await readJson(req);
        const result = nativeMessage(store, lanes, `http://127.0.0.1:${port}`, body) as { batch?: string };
        const lane = lanes.laneAt(String(body.cwd ?? ''));
        if (lane) { conversations.refreshNative(lane.id); lanes.refreshListening(); }
        // A batch that never reached the mod was never submitted: it is let go, to be offered again.
        if (result.batch) {
          const batch = result.batch;
          if (res.destroyed) return nativeUnsent(store, lanes, body, batch);
          res.on('close', () => { if (!res.writableFinished) nativeUnsent(store, lanes, body, batch); });
        }
        return json(res, 200, result);
      }
      if (req.method === 'POST' && url.pathname === '/hooks') {
        // Only the plugin's hook set that reports every tool call says `tools` (lanes.ts vouches for a turn by it). A
        // tool call's hook answered after the hook gave up waiting counts as one Avec may not have seen in time.
        const said = (name: string) => { const v = url.searchParams.get(name); return v && /^[a-z0-9-]{1,40}$/.test(v) ? v : undefined; };
        const payload = { ...((await readJson(req)) as HookPayload), avec_tools: url.searchParams.get('tools') === '1', avec_entry: said('entry'), avec_kind: said('kind') };
        // A turn's start and end read its working copy, and at the end every worktree of a marked repository: read off
        // the event loop first, so the daemon is not blocked hashing them (lanes.ts `prepare`).
        if (['UserPromptSubmit', 'Stop', 'StopFailure'].includes(payload.hook_event_name ?? '') && typeof payload.cwd === 'string') {
          const at = lanes.laneAt(payload.cwd);
          if (at) await runs.prepare(at).catch(() => undefined);
          // A prompt in a new worktree of a project makes it a lane: its first version is read off the event loop.
          else if (payload.hook_event_name === 'UserPromptSubmit') await lanes.readFirst(payload.cwd, true).catch(() => undefined);
        }
        if ((payload.hook_event_name === 'Stop' || payload.hook_event_name === 'StopFailure') && payload.session_id) runs.chatStopped(payload.session_id);
        // A Claude chat's turn names the plugin it runs (none: one from before this Avec). A chat that started before an
        // update is told so once, in a line its own hooks show, whatever plugin it runs.
        const claudeTurn = (payload.agent ?? 'claude') === 'claude' && !!payload.session_id && ['UserPromptSubmit', 'Stop', 'StopFailure'].includes(payload.hook_event_name ?? '') && !!lanes.laneAt(String(payload.cwd ?? ''));
        if (claudeTurn) notePlugin(store, payload.session_id!, url.searchParams.get('plugin'));
        // A chat that closed says so (its SessionEnd): the lane's link by typing lapses at once (lanes.ts `bindingLive`).
        if (payload.hook_event_name === 'SessionEnd' && payload.session_id) lanes.sessionEnded(payload.session_id, payload);
        const hooked = lanes.hook(payload);
        const { ack, nack } = hooked;
        const stale = claudeTurn && payload.hook_event_name === 'UserPromptSubmit' && !payload.managed ? staleNotice(store, payload.session_id!) : undefined;
        const answer = stale ? { ...(hooked.answer ?? {}), systemMessage: stale } : hooked.answer;
        if (!answer) return void res.writeHead(200).end(); // An empty 2xx injects nothing.
        // Comments in the answer are delivered once it is written; a dropped connection offers them again.
        if (res.destroyed) return nack();
        res.on('finish', ack);
        res.on('close', () => { if (!res.writableFinished) nack(); });
        return json(res, 200, answer);
      }
      if (req.method === 'GET' && url.pathname === '/wait') {
        // The chat's permission mode now, when the plugin sends it: a switch while idle is seen before anything is handed over.
        const mode = url.searchParams.get('mode');
        if (mode) lanes.setMode(url.searchParams.get('session') ?? '', mode);
        const { result, cancel } = lanes.wait(url.searchParams.get('session') ?? '');
        res.on('close', cancel);
        const outcome = await result;
        // Delivered only once the hook has the text; a dropped connection offers the comments again.
        if (outcome.status === 200) {
          if (res.destroyed) return outcome.nack();
          res.on('finish', outcome.ack);
          res.on('close', () => { if (!res.writableFinished) outcome.nack(); });
          return void res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(outcome.text);
        }
        if (res.destroyed) return;
        return void res.writeHead(outcome.status).end();
      }
      if (req.method === 'POST' && url.pathname === '/tools/reply') {
        const body = await readJson(req);
        if (typeof body.session === 'string') lanes.touch(body.session);
        const token = req.headers['x-avec-session'];
        const identity = typeof token === 'string' ? conversations.identity(token) : undefined;
        if (token && !identity) return json(res, 403, { error: 'This agent session has ended.' });
        // Without a managed session's token, the reply must name a session this daemon knows in the thread's lane.
        const threadLane = own(store.state.threads, String(body.thread ?? ''))?.anchor.laneId;
        if (threadLane && own(store.state.lanes, threadLane)) runs.carry(identity?.sessionId ?? (typeof body.session === 'string' ? body.session : ''), own(store.state.lanes, threadLane)!);
        if (!identity && threadLane && !(typeof body.session === 'string' && lanes.knowsSession(body.session, threadLane))) return json(res, 403, { error: 'Reply from an agent session working in this lane.' });
        return json(res, 200, lanes.reply(String(body.thread ?? ''), String(body.text ?? ''), String(body.status ?? ''), identity ?? { agent: body.agent === 'codex' ? 'codex' : 'claude', ...(typeof body.session === 'string' ? { sessionId: body.session } : {}) }, typeof body.receipt === 'string' ? body.receipt : undefined));
      }
      if (req.method === 'GET' && url.pathname === '/tools/context') {
        const thread = url.searchParams.get('thread') ?? '';
        const token = req.headers['x-avec-session'];
        if (token && (typeof token !== 'string' || conversations.identity(token)?.laneId !== own(store.state.threads, thread)?.anchor.laneId)) return json(res, 403, { error: 'That thread is not in this agent’s lane.' });
        return json(res, 200, await lanes.context(thread, (typeof token === 'string' ? conversations.identity(token) : undefined) ?? { agent: url.searchParams.get('agent') === 'codex' ? 'codex' : 'claude', ...(url.searchParams.get('session') ? { sessionId: url.searchParams.get('session')! } : {}) }));
      }
      // A woken agent asking its owner to allow something. Answered when the owner does, or no after a while; the
      // tool asks again every 25 seconds until then (one request held for half an hour would be cut off).
      if (req.method === 'POST' && url.pathname === '/tools/approve') {
        const body = await readJson(req);
        const lane = lanes.laneAt(String(body.cwd ?? ''));
        if (!lane) return json(res, 404, { error: 'Not a lane on this Mac.' });
        runs.carry(String(body.session ?? ''), lane);
        const input = typeof body.input === 'object' && body.input !== null ? (body.input as Record<string, unknown>) : {};
        const id = approvals.ask(lane.id, String(body.session ?? ''), String(body.tool_name ?? 'a tool'), input);
        const answer = await approvals.answer(id);
        return json(res, 200, { id, ...(answer ? { answer } : {}) });
      }
      if (req.method === 'GET' && url.pathname === '/tools/approve') {
        const answer = await approvals.answer(url.searchParams.get('id') ?? '');
        return json(res, 200, answer ? { answer } : {});
      }
      // Building the app the way this Mac does after a turn, for the agent to check its work. A fixed build of the
      // lane's own scheme: no command comes from the agent. It waits its turn behind the simulator's other work.
      if (req.method === 'POST' && url.pathname === '/tools/build') {
        const body = await readJson(req);
        const lane = lanes.laneAt(String(body.cwd ?? ''));
        if (!lane) return json(res, 404, { error: 'Not a lane on this Mac.' });
        // Any build request from a chat counts as it being seen there, before anything else is checked.
        runs.carry(askerSession(req, body), lane);
        if (!askerOwnsLane(req, body, lane.id)) return json(res, 403, { error: unnamedCodex(req, body) ?? 'A build acts only on the project of the chat that asks.' });
        const answer = await timings.job('build_app', lane.id, store.state.laneVersions[lane.id]?.at(-1), () => waitedOn(lane.id, () => buildOnce(lane, body.runtime === 'web' ? 'web' : body.runtime === 'ios' ? 'ios' : undefined)), (built) => {
          if (built.ok) return built.reused ? 'reused' : 'ok';
          if (built.waits) { timings.tell('wait'); return 'wait'; }
          return 'failed';
        });
        return json(res, 200, answer);
      }

      // Try again on a card Avec could not read, from the owner's own page (the owner check above): read again, never built.
      if (req.method === 'POST' && url.pathname === '/runs/recheck') {
        const body = await readJson(req);
        const lane = own(store.state.lanes, String(body.laneId ?? ''));
        if (!lane || !localLanes().some((l) => l.id === lane.id)) return json(res, 404, { error: 'No such project on this Mac.' });
        runs.recheck(lane);
        await runs.answered();
        return json(res, 200, { ok: true, unread: store.state.runs?.[lane.id]?.unread ?? null });
      }
      // "Claude is not reporting" → Fix, from the owner's own page (the owner check above): the plugin installed or
      // updated for this Mac; the chat then has to be restarted to load it.
      if (req.method === 'POST' && url.pathname === '/claude/fix') {
        const body = await readJson(req);
        const lane = own(store.state.lanes, String(body.laneId ?? ''));
        if (!lane || !localLanes().some((l) => l.id === lane.id)) return json(res, 404, { error: 'No such project on this Mac.' });
        const error = await fixClaude();
        if (error) return json(res, 500, { error });
        reporting.fixed(lane.id);
        lookReporting();
        return json(res, 200, { ok: true });
      }
      // "The simulator stopped after a hot reload" → Restart it, from the owner's own page (the owner check above): the
      // project's simulator is shut down and booted again. Only the one that simulator stopped on, and only once asked.
      if (req.method === 'POST' && url.pathname === '/simulators/restart') {
        const body = await readJson(req);
        const lane = own(store.state.lanes, String(body.laneId ?? ''));
        const udid = lane ? stoppedSims.get(lane.id) : undefined;
        if (!lane || !udid) return json(res, 404, { error: 'No simulator is waiting to restart for this project.' });
        const sim = simulators.get(udid) ?? makeSimulator(udid);
        try {
          await sim.queue.run(async () => {
            await sim.simctl('shutdown', udid).catch(() => undefined);
            await sim.simctl('boot', udid);
          });
        } catch (error) {
          return json(res, 500, { error: `The simulator did not start again: ${error instanceof Error ? error.message.split('\n')[0] : error}` });
        }
        stoppedSims.delete(lane.id);
        for (const send of ownerPages) send({ t: 'simulatorStopped', laneId: lane.id, stopped: false });
        return json(res, 200, { ok: true });
      }
      // Which checkout a tool call works in, when the agent did not say: the folder it runs in, else its session's lane.
      // The chat points its owner's open canvas at a screen or a thread: "show me checkout". Only this Mac's pages move.
      if (req.method === 'POST' && url.pathname === '/tools/show') {
        const body = await readJson(req);
        const asker = typeof body.session === 'string' ? body.session : '';
        const lane = own(store.state.lanes, lanes.sessionLane(asker) ?? '') ?? lanes.laneAt(String(body.cwd ?? ''));
        if (!lane) return json(res, 404, { error: 'Not a lane on this Mac.' });
        // The calling chat's own project only, as builds are.
        if (!askerOwnsLane(req, body, lane.id)) return json(res, 403, { error: unnamedCodex(req, body) ?? 'A chat shows only its own project.' });
        const threadId = typeof body.thread === 'string' && body.thread ? body.thread : undefined;
        const screen = typeof body.screen === 'string' && body.screen ? body.screen : undefined;
        if (threadId && own(store.state.threads, threadId)?.anchor.laneId !== lane.id) return json(res, 404, { error: 'No such thread on this lane.' });
        const screens = own(store.state.maps, lane.id)?.screens ?? [];
        const found = screen ? screens.find((s) => s.id === screen) ?? screens.find((s) => s.title?.toLowerCase() === screen.toLowerCase()) : undefined;
        if (screen && !found) return json(res, 404, { error: `No screen ${screen.slice(0, 80)} in this lane's map. Screens: ${screens.slice(0, 30).map((s) => s.id).join(', ')}.` });
        if (!threadId && !found) return json(res, 400, { error: 'Name a screen or a thread.' });
        const asked = typeof body.state === 'string' && body.state ? body.state : undefined;
        const state = asked && found ? found.states.find((s) => s.id === asked) ?? found.states.find((s) => s.title?.toLowerCase() === asked.toLowerCase()) : undefined;
        if (asked && found && !state) return json(res, 404, { error: `No state ${asked.slice(0, 80)} on ${found.id}. States: ${found.states.slice(0, 30).map((s) => s.id).join(', ')}.` });
        const stateId = state?.id;
        // One a second per project: a loop cannot keep pulling the owner's canvas around.
        if (Date.now() - (lastShow.get(lane.id) ?? 0) < 1000) return json(res, 429, { error: 'One show a second. Try again in a moment.' });
        lastShow.set(lane.id, Date.now());
        const message = { t: 'show' as const, laneId: lane.id, ...(threadId ? { threadId } : { screenId: found!.id, ...(stateId ? { stateId } : {}) }) };
        let pages = 0;
        for (const show of shows) pages += show(message) ? 1 : 0;
        return json(res, 200, { ok: true, pages, shown: threadId ? `thread ${threadId}` : found!.title ?? found!.id });
      }
      if (req.method === 'GET' && url.pathname === '/tools/lane') {
        const at = (cwd: string | null) => (cwd ? lanes.laneAt(cwd) : undefined);
        const asker = url.searchParams.get('session') || (url.searchParams.get('codex') === '1' ? runningCodexSession() ?? '' : '');
        const sessionLane = own(store.state.lanes, lanes.sessionLane(asker) ?? '');
        const lane = at(url.searchParams.get('cwd')) ?? sessionLane ?? at(url.searchParams.get('fallback'));
        if (lane) runs.carry(asker, lane);
        return lane ? json(res, 200, { cwd: lane.repoRoot }) : json(res, 404, { error: 'Not a lane on this Mac.' });
      }
      // A fresh capture of the lane's screens, for the agent: the same capture `avec capture` runs, in the simulator
      // the owner chose for this lane. No command comes from the agent, and it waits its turn behind the simulator's other work.
      if (req.method === 'POST' && url.pathname === '/tools/capture') {
        const body = await readJson(req);
        const lane = lanes.laneAt(String(body.cwd ?? ''));
        if (!lane) return json(res, 404, { error: 'Not a lane on this Mac.' });
        runs.carry(askerSession(req, body), lane);
        if (!askerOwnsLane(req, body, lane.id)) return json(res, 403, { error: unnamedCodex(req, body) ?? 'A capture acts only on the project of the chat that asks.' });
        // A new project's first build, or a change made for someone below level 3 here, runs only after a yes (runs.ts).
        // A web capture starts the preview, which reloads every later edit: the gate asks as a preview start does.
        const serve = lane.platform === 'web' || body.runtime === 'web';
        const wait = await runs.mayRunNow(lane, serve);
        if (wait) timings.tell('wait');
        if (wait?.kind === 'first') return json(res, 200, { ok: false, waits: true, errors: NEW_CHECKOUT });
        if (wait) return json(res, 200, { ok: false, errors: agentWaitLine(wait) });
        if (serve) { await web.start(lane); return json(res, 200, await capture(lane, undefined, undefined, undefined, 'capture_screens')); }
        const udid = await ensureDevice(lane);
        if (!udid) return json(res, 409, { error: 'This lane has no simulator yet. Its owner sets one with avec capture.' });
        const tree = await snapshotAsync(lane.repoRoot, true);
        lanes.syncVersion(lane);
        // Every screen again only when asked for in so many words: a whole map is minutes of the person's Mac.
        if (body.all === true) return json(res, 200, await capture(lane, udid, undefined, undefined, 'capture_screens'));
        return json(res, 200, await timings.job('capture_screens', lane.id, store.state.laneVersions[lane.id]?.at(-1), () => roundFor(lane, tree), (said) => (said.pending ? 'pending' : said.problems.length ? 'problems' : 'ok')));
      }

      // The owner's side: registering a checkout as a lane.
      if (req.method === 'POST' && url.pathname === '/lanes') {
        const body = await readJson(req);
        await lanes.readFirst(String(body.cwd ?? '')).catch(() => undefined);
        const registered = lanes.register(String(body.cwd ?? ''), me.id, body.agent === 'codex' ? 'codex' : 'claude');
        // Whether its first build still waits for the owner's yes, so the CLI and /avec can say so and start nothing.
        return json(res, 200, { ...registered, ...(lanes.newCheckout(registered.id) ? { firstBuildWaits: true } : {}) });
      }

      // Captures: build the lane's app, walk the map's flows in a simulator, log one still per step.
      if (req.method === 'POST' && url.pathname === '/capture') {
        const body = await readJson(req);
        const lane = lanes.laneAt(String(body.cwd ?? ''));
        if (!lane) throw new Error('That folder is not a lane. Run `avec` in it first.');
        // A new worktree's first build is answered on the canvas, like any run request: not by whoever holds the key.
        // A held change runs only on the owner's answer on the card, in their own browser: the owner key on the command
        // line is not that answer, since an agent allowed to run commands could use it.
        const serve = lane.platform === 'web' || body.runtime === 'web';
        const wait = await runs.mayRunNow(lane, serve);
        if (wait) throw new Error(wait.kind === 'first' ? WAITING_FOR_OWNER : waitLine(wait));
        if (serve) { await web.start(lane); return json(res, 200, await capture(lane, undefined)); }
        const udid = String(body.device ?? '');
        if (!/^[0-9A-F-]{36}$/.test(udid)) throw new Error('Give the simulator to use as "device": its UDID.');
        // The simulator named is the model for Avec's own one: the same device and iOS version, made once.
        if (settings.devices[lane.id] !== udid) { settings.devices[lane.id] = udid; writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); }
        // --refresh: a new copy of the person's simulator, with what they set up there since (it must be shut down).
        if (body.refresh === true && ownOn) await ownSims.refresh(lane, udid, simulatorBusy);
        const ownUdid = await ensureDevice(lane);
        lanes.syncVersion(lane); // Commits and hand edits since the last version become a version of their own first.
        return json(res, 200, await capture(lane, ownUdid));
      }

      // Pulling a build: another lane's app, built on its own Mac, run in a simulator here. That is someone
      // else's code running on this Mac as its owner, so the owner says yes to each build version, never to a person.
      if (req.method === 'GET' && url.pathname === '/builds') {
        return json(res, 200, { builds: Object.entries(store.state.builds).map(([laneId, b]) => {
          const lane = own(store.state.lanes, laneId);
          const mine = !lane || lanes.isLocal(lane);
          return { lane: laneId, title: lane?.title, owner: lane?.owner, ownerName: lane ? ownerName(lane) : undefined, mine, ...b, ...(mine ? {} : { warning: pullWarning(lane) }) };
        }) });
      }
      if (req.method === 'POST' && url.pathname === '/pull') {
        const body = await readJson(req);
        if (!shares.size) throw new Error('This Mac is not on a shared canvas. Run `avec share` first.');
        const lane = own(store.state.lanes, String(body.lane ?? ''));
        if (!lane) throw new Error('There is no such lane.');
        // Through the room of the canvas that sent this project: never another canvas's.
        const share = shareOn(store.canvasOfLane(lane.id) ?? lane.repo);
        if (!share) throw new Error('This Mac does not share to that project’s canvas.');
        const build = store.state.builds[lane.id];
        if (!build) throw new Error('That lane has no build to pull yet. Its Mac publishes one when it next builds.');
        // A lane of this Mac's own is its owner's own code. Anyone else's needs a yes to this very version.
        if (!lanes.isLocal(lane) && body.trust !== build.versionId) {
          return json(res, 403, { error: pullWarning(lane), needsTrust: true, versionId: build.versionId });
        }
        // Only in the simulator the person names: someone else's build is never put into one of theirs by default.
        const udid = String(body.device ?? '');
        if (!/^[0-9A-F-]{36}$/.test(udid)) throw new Error('Name the simulator to run it in: avec pull <project> <simulator UDID> (xcrun simctl list devices shows them).');
        const sim = simulators.get(udid) ?? makeSimulator(udid);
        simulators.set(udid, sim);
        const started = Date.now();
        const fetched = await share.fetchBuild(lane.id);
        try {
          await deviceQueue(udid).run(() => sim.queue.run(async () => {
            await sim.ready();
            await sim.install(fetched.app);
            await sim.launch(fetched.bundleId);
          }));
        } finally {
          rmSync(fetched.dir, { recursive: true, force: true });
        }
        return json(res, 200, { running: fetched.bundleId, seconds: Math.round((Date.now() - started) / 100) / 10 });
      }

      const simRoute = /^\/projects\/([A-Za-z0-9_-]+)(\/sim(?:\/.*)?)$/.exec(url.pathname);
      const requestedProject = simRoute ? simRoute[1]! : undefined;
      if (simRoute) url.pathname = simRoute[2]!;
      // The lane's simulator, live in the canvas. It is the one captures run in, so while a capture runs it is busy.
      // Where the project's stills are taken: Avec's own simulator (copied from the person's again on request), or the
      // person's own, by their choice. The owner's only.
      if (req.method === 'POST' && url.pathname === '/sim/own') {
        if (!isOwner(req)) return json(res, 403, { error: 'Only this Mac’s owner may do that.' });
        const locals = Object.values(store.state.lanes).filter((l) => lanes.isLocal(l));
        const lane = requestedProject ? locals.find((l) => l.id === requestedProject) : locals.length === 1 ? locals[0] : undefined;
        const model = lane ? settings.devices[lane.id] : undefined;
        if (!lane || !model) return json(res, 404, { error: 'This project has no simulator yet. Run `avec capture <simulator UDID>` in it.' });
        const body = await readJson(req).catch(() => ({} as Record<string, unknown>));
        const keep = (on: boolean) => {
          const now = new Set(settings.captureInMine ?? []);
          if (on) now.add(lane.id); else now.delete(lane.id);
          settings.captureInMine = [...now];
          writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
          hot.forget(lane.id);
        };
        if (body.action === 'use-mine') { keep(true); return json(res, 200, { ok: true }); }
        if (body.action === 'use-avec') { keep(false); return json(res, 200, { ok: true }); }
        if (body.action !== 'copy' || !ownOn) return json(res, 400, { error: 'Say copy, use-mine or use-avec.' });
        try {
          await ownSims.refresh(lane, model, simulatorBusy);
          hot.forget(lane.id);
          return json(res, 200, { ok: true });
        } catch (error) {
          return json(res, 409, { error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (url.pathname === '/sim' || url.pathname.startsWith('/sim/')) {
        const live = liveSimulator(requestedProject);
        if (!live) return json(res, 404, { error: 'Choose a project with its own simulator. Run `avec capture <simulator UDID>` in that project; simultaneous live projects need different simulators.' });
        const { lane, sim } = live;
        if (req.method === 'GET' && url.pathname === '/sim') {
          await sim.ready();
          // Reading the tree takes most of a second, so the size is read once and kept.
          const screen = sim.screen ?? (await sim.tree()).screen;
          // Whose simulator it is, for the panel's note: Avec's own (empty until it is a copy of the person's) or theirs.
          const own = ownOn ? { inMine: inMine(lane.id), empty: !inMine(lane.id) && ownSims.isFresh(lane.id) } : undefined;
          return json(res, 200, { lane: lane.id, busy: sim.queue.busy || deviceQueue(sim.udid).busy, screen, showing: showing.get(sim.udid) ?? null, ...(own ? { own } : {}) });
        }
        if (req.method === 'GET' && url.pathname === '/sim/stream.mjpeg') {
          await sim.ready();
          const abort = new AbortController();
          res.on('close', () => abort.abort());
          const upstream = await fetch(`http://127.0.0.1:${sim.port}/helper/${sim.udid}/stream.mjpeg`, { signal: abort.signal });
          if (!upstream.ok || !upstream.body) return json(res, 502, { error: 'The simulator is not streaming.' });
          res.writeHead(200, { 'content-type': upstream.headers.get('content-type') ?? 'multipart/x-mixed-replace', 'cache-control': 'no-store' });
          Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream).on('error', () => res.end()).pipe(res);
          return;
        }
        if (req.method === 'POST' && url.pathname === '/sim/still') {
          // What is on the screen right now, kept as a picture. The canvas places it, like one that was pasted.
          if (sim.queue.busy || deviceQueue(sim.udid).busy) return json(res, 409, { error: 'The simulator is taking stills. Try again when it is done.' });
          await sim.ready();
          const still = await store.putStill(await sim.screenshot());
          const points = sim.screen ?? (await sim.tree()).screen;
          return json(res, 200, { ...still, scale: points.width ? Math.round(still.width / points.width) : 3 });
        }
        if (req.method === 'POST' && url.pathname === '/sim/open') {
          // Show one state's preview, live, or the app itself. Waits its turn behind a capture.
          const body = await readJson(req);
          if (body.appearance !== undefined && body.appearance !== 'light' && body.appearance !== 'dark') return json(res, 400, { error: 'Choose light or dark appearance.' });
          const what = body.app === true ? { app: true as const } : { screenId: String(body.screenId ?? ''), appearance: body.appearance as 'light' | 'dark' | undefined, ...(typeof body.stateId === 'string' ? { stateId: body.stateId } : {}) };
          return json(res, 200, { showing: await waitedOn(lane.id, () => deviceQueue(sim.udid).run(() => openLive(lane, sim, what))) });
        }
        return void res.writeHead(404).end();
      }

      // A picture pasted or dropped onto the canvas: the bytes come here first, then a `media.added` op names the hash.
      if (req.method === 'POST' && url.pathname === '/images') {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += (chunk as Buffer).length;
          if (size > 20_000_000) throw new Error('A picture can be at most 20 MB.');
          chunks.push(chunk as Buffer);
        }
        const bytes = Buffer.concat(chunks);
        const isPng = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
        if (!isPng && !isJpeg) throw new Error('Only PNG and JPEG pictures are taken.');
        const hash = store.putImage(bytes, isPng ? 'png' : 'jpg');
        const { width, height } = await sharp(bytes).metadata().catch(() => ({ width: 0, height: 0 }));
        if (!width || !height) throw new Error('The picture could not be read.');
        return json(res, 200, { hash, width, height });
      }

      // A still's details, kept beside the log (`Frame.details`).
      const details = /^\/details\/([0-9a-f]{32})$/.exec(url.pathname);
      if (req.method === 'GET' && details) {
        const bytes = store.detailsBytes(details[1]!);
        if (!bytes) return void res.writeHead(404).end();
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, max-age=31536000, immutable' });
        return void res.end(bytes);
      }
      // The canvas's side: stored images. The log itself goes over the WebSocket.
      const image = /^\/images\/([0-9a-f]{32})$/.exec(url.pathname);
      if (req.method === 'GET' && image) {
        const tile = url.searchParams.has('tile') ? Number(url.searchParams.get('tile')) : undefined;
        if (tile !== undefined && (!Number.isInteger(tile) || tile < 0 || tile > 1000)) return void res.writeHead(400).end();
        const top = url.searchParams.has('top') ? Number(url.searchParams.get('top')) : undefined;
        const height = url.searchParams.has('height') ? Number(url.searchParams.get('height')) : undefined;
        if ((top !== undefined || height !== undefined) && (tile !== undefined || !Number.isInteger(top) || top! < 0 || top! > 1000000 || !Number.isInteger(height) || height! <= 0 || height! > 32768)) return void res.writeHead(400).end();
        const abort = new AbortController();
        res.on('close', () => abort.abort());
        const priority = Number(url.searchParams.get('priority'));
        const path = await imageFile(store, image[1]!, Number(url.searchParams.get('w')) || undefined, { tile, top, height, priority: Number.isFinite(priority) ? Math.max(0, Math.min(20, priority)) : 10, signal: abort.signal });
        if (res.destroyed) return;
        if (!path) return void res.writeHead(404).end();
        res.writeHead(200, { 'content-type': contentTypes[extname(path)] ?? 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable' });
        return void res.end(readFileSync(path));
      }
      // A Mac that shares its canvas: the page is the room's, where the people, their cursors, the huddle and
      // the shared simulator are. While the room cannot be reached, or with ?local, it stays the page here.
      const room = req.method === 'GET' ? roomPage(url, shareOf(url.searchParams.get('project') ?? undefined)) : undefined;
      if (room) {
        res.writeHead(302, { location: room, 'cache-control': 'no-store' });
        return void res.end();
      }
      // Everything else is the canvas app itself, when it has been built.
      if (req.method === 'GET' && serveCanvas(canvasDir, url.pathname, res)) return;
      res.writeHead(404).end();
    } catch (error) {
      json(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  }));

  // The log, live. A canvas says how far it has got and receives everything after that.
  const sockets = new WebSocketServer({ noServer: true });
  /** The open pages of this Mac's canvas, for `show_on_canvas`. */
  const shows = new Set<(message: ServerMessage) => boolean>();
  /** When each project's canvas was last shown something (`/tools/show`). */
  const lastShow = new Map<string, number>();
  http.on('upgrade', (req, socket, head) => {
    const url = parseAddress(req.url, port);
    if (!url) return void socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n');
    // Both sockets act as the owner: the log takes their proposals as theirs, and input drives the simulator.
    // A viewer's page has the canvas's own line and nothing else: it does not drive the simulator.
    const viewer = !isOwner(req) && isViewer(req) && url.pathname === '/sync';
    if (!allowed(req) || !(isOwner(req) || viewer)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n');
      return;
    }
    if (url.pathname === '/sync') return void sockets.handleUpgrade(req, socket, head, (ws) => serve(ws, viewer));
    const simRoute = /^\/projects\/([A-Za-z0-9_-]+)\/sim\/input$/.exec(url.pathname);
    const project = simRoute ? simRoute[1]! : undefined;
    if (simRoute || url.pathname === '/sim/input') {
      const live = liveSimulator(project);
      if (!live) return void socket.destroy();
      return void touches.handleUpgrade(req, socket, head, (ws) => drive(ws, live.lane.id));
    }
    socket.destroy();
  });

  // Touches, keys and the home button from a canvas to the lane's simulator. Dropped while a capture has it.
  const touches = new WebSocketServer({ noServer: true });
  function drive(ws: WebSocket, project?: string): void {
    ws.on('message', guarded('a simulator input', (raw) => {
      const input = parseInput(String(raw));
      const live = liveSimulator(project);
      if (!input || !live || live.sim.queue.busy || deviceQueue(live.sim.udid).busy) return;
      const sent = input.type === 'key' ? live.sim.key(input.phase, input.usage) : input.type === 'button' ? live.sim.home() : live.sim.touch(input.type, input.x, input.y);
      sent.catch(() => undefined);
    }));
  }

  function serve(ws: WebSocket, viewer = false): void {
    const send = (message: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(message));
    // Every page of this Mac's own canvas follows `show_on_canvas`, the viewer beside the chat too.
    const show = (message: ServerMessage) => (ws.readyState === ws.OPEN ? (send(message), true) : false);
    shows.add(show);
    ws.on('close', () => shows.delete(show));
    // "Claude is not reporting", to the owner's own pages only.
    if (!viewer) {
      lookReporting();
      ownerPages.add(send);
      ws.on('close', () => ownerPages.delete(send));
      for (const [laneId, state] of reporting.current()) send({ t: 'reporting', laneId, state });
      for (const laneId of stoppedSims.keys()) send({ t: 'simulatorStopped', laneId, stopped: true });
      for (const { laneId, words } of chatWordsNow()) if (words) send({ t: 'chatStatus', laneId, words });
    }
    let unsubscribe: (() => void) | undefined;
    let unlisten: (() => void) | undefined;
    let unprogress: (() => void) | undefined;
    let unchat: (() => void) | undefined;
    let conversationStops: (() => void)[] = [];
    const duoOn = new Set<string>();
    // This page's own name for what it has in view, beside other pages' and the room's.
    const page = `here:${Math.random().toString(36).slice(2, 10)}`;
    const viewing = new Set<string>();
    ws.on('message', guarded('a canvas message', (raw) => {
      // A page checking its line is alive, as the room answers it.
      if (String(raw) === 'ping') return void (ws.readyState === ws.OPEN && ws.send('pong'));
      const message = parseClientMessage(String(raw));
      if (!message) return;
      // The owner's selection on this Mac's canvas, for the lane's chat's next prompt (lanes.ts `selected`): the owner's
      // own page only, not the viewer beside a chat.
      if (message.t === 'selected') return void (viewer ? undefined : lanes.selected(message.laneId, message.pick));
      // A chat's status (which carries its approval requests) and its words are the owner's alone: the viewer beside a
      // chat hears neither.
      if (message.t === 'conversations') {
        if (viewer) return;
        for (const off of conversationStops) off();
        conversationStops = message.targets.map((target) => conversations.watch(target, me.id, (update) => send({ t: 'conversation', update })));
        return;
      }
      if (message.t === 'conversationCommand') {
        if (viewer) return; // Asking or waking an agent is the owner's, in their own browser.
        void conversations.command(message.command, me).then((result) => send({ t: 'conversationResult', result }));
        return;
      }
      // This Mac's own page is its owner's: the conversation of any lane here.
      if (message.t === 'inView') {
        // The owner's own pages only, for a project on this Mac: it orders the owner's drawing and can boot the Duo.
        if (viewer || !own(store.state.lanes, message.laneId)) return;
        const keys = message.keys.slice(0, 500).filter((k) => k.length <= 300);
        hot.inView(message.laneId, keys, page);
        viewing.add(message.laneId);
        wanted(message.laneId);
        const on = keys.some((k) => DUO_POSTURES.some((p) => k.endsWith(`@${p.size}`)));
        if (on !== duoOn.has(message.laneId)) { lookDuo(message.laneId, on); if (on) duoOn.add(message.laneId); else duoOn.delete(message.laneId); }
        return;
      }
      if (message.t === 'chat') {
        unchat?.();
        unchat = undefined;
        if (viewer || !message.laneId) return;
        const laneId = message.laneId;
        send({ t: 'chat', laneId, items: chats.history(laneId), reset: true });
        unchat = chats.watch(laneId, (u) => send({ t: 'chat', laneId, items: u.items, ...(u.reset ? { reset: true } : {}) }));
        return;
      }
      if (message.t === 'hello') {
        unsubscribe?.();
        // When this Mac shares its canvas, its own page is told which Mac it is there and who its owner is.
        let you: { host: string; owner: { id: string; name: string } } | undefined;
        try {
          you = JSON.parse(store.meta('identity') ?? 'null') ?? undefined;
        } catch {
          you = undefined;
        }
        send({ t: 'welcome', canvasId: 'local', head: store.state.seq, logId: store.logId, pong: true, ...(viewer ? {} : { owner: true as const }), ...(you && shares.size ? { you } : {}) });
        const missed = store.since(message.since);
        if (missed.length) send({ t: 'entries', entries: missed });
        unsubscribe = store.subscribe((entry: LogEntry) => send({ t: 'entries', entries: [entry] }));
        // Beside the log: where an agent is listening, now and as it changes.
        unlisten?.();
        send({ t: 'listening', lanes: lanes.listening() });
        unlisten = lanes.onListening((listening) => send({ t: 'listening', lanes: listening }));
        // Beside the log too: where delivery and captures stand, now and as it changes.
        unprogress?.();
        send({ t: 'progress', progress: store.progress });
        unprogress = store.onProgress((progress) => send({ t: 'progress', progress }));
        return;
      }
      if (message.t !== 'propose') return; // A host's messages are for the room, not for a daemon.
      if (viewer && !VIEWER_OPS.has((message.op as { type?: string }).type ?? '')) return void send({ t: 'reject', id: message.id, reason: OWNER_ONLY });
      // The owner may tidy anyone's threads when they own the shared canvas too.
      const canvasOwner = !viewer && (lanes.here.owners?.has(store.meta('canvasOwner') ?? '') ?? false);
      // What comes through the pane is the pane's, judged as someone's who is not the owner (open-codes.ts).
      const actor = viewer ? PANE_ACTOR : me;
      const op = admit(message.op, store.state, actor, (hash) => store.hasImage(hash), Date.now(), lanes.here, canvasOwner);
      if (typeof op === 'string') return void send({ t: 'reject', id: message.id, reason: op });
      send({ t: 'ack', id: message.id, seq: store.append(actor, op).seq });
    }));
    ws.on('close', () => {
      for (const laneId of duoOn) lookDuo(laneId, false);
      for (const laneId of viewing) hot.leftView(laneId, page);
      unsubscribe?.();
      unlisten?.();
      unprogress?.();
      unchat?.();
      for (const off of conversationStops) off();
    });
  }

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, '127.0.0.1', () => resolve());
  });
  const address = http.address();
  if (address && typeof address === 'object') port = address.port; // Port 0 in tests: use what the system gave.

  conversations.resumeWaiting();
  // Back after an update: the previews that ran before it start again, unless their project now waits for its owner.
  try {
    const saved = JSON.parse(readFileSync(join(store.dir, RESUME_PREVIEWS), 'utf8')) as { lanes?: unknown; at?: unknown };
    rmSync(join(store.dir, RESUME_PREVIEWS), { force: true });
    if (typeof saved.at === 'number' && Date.now() - saved.at < 15 * 60_000 && Array.isArray(saved.lanes)) {
      for (const id of saved.lanes) {
        const lane = typeof id === 'string' ? own(store.state.lanes, id) : undefined;
        if (lane && lanes.isLocal(lane)) void runs.mayRunNow(lane, true).then((wait) => wait ? undefined : web.start(lane).then(() => requestCapture(lane)), () => undefined);
      }
    }
  } catch { /* Nothing to start again. */ }

  // Shared projects: each follows the local log up to its canvas's room, and brings others' entries down. One per
  // project (by lane id; `*` for an older link that names none), each with its own name in its room.
  const shares = new Map<string, { share: Share; broadcast: Broadcast }>();
  /** The share of one project, or of the older all-projects link. */
  /**
   * Canvases of this Mac's folded duplicates only (`foldDuplicates`: a worktree an older Avec took for a project of its
   * own, now a lane of that project), paused ones too, until their owner keeps or stops them. A worktree lane shared
   * any other way is not listed.
   */
  const duplicateShares = () => [...localLanes().flatMap((lane) => {
    const home = lane.project && lanes.wasFolded(lane.id) ? own(store.state.lanes, lane.project) : undefined;
    const config = home && !store.meta(`duplicate-share-kept:${lane.id}`) ? shares.get(lane.id)?.share.config ?? projectShare(store.dir, lane.id) : undefined;
    return home && config ? [{ laneId: lane.id, title: lane.title, project: home.title, projectId: home.id, canvas: config.canvasId, url: `${config.url}/c/${encodeURIComponent(config.canvasId)}`, paused: !!config.paused }] : [];
  }), ...promotedElsewhere(), ...parkedMoves()];
  /** Lanes whose move to their project's link the room kept turning down (share.ts `Handover`): the owner tries again. */
  const parkedMoves = () => savedShares(store.dir).flatMap((config) => store.metaPrefixed(`handed-over:${config.canvasId}:`).flatMap(([key]) => {
    const laneId = key.slice(`handed-over:${config.canvasId}:`.length), handover = handoverOf(laneId, config.canvasId);
    const lane = own(store.state.lanes, laneId), project = own(store.state.lanes, config.laneId ?? '');
    return handover?.s === 'parked' && lane && project && (lane.project === project.id || lane.id === project.id) ? [{ laneId, title: lane.title, project: project.title, projectId: project.id, canvas: config.canvasId, url: `${config.url}/c/${encodeURIComponent(config.canvasId)}`, paused: !!config.paused, kind: 'parked' as const, reason: handover.reason ?? 'The room turned it down.' }] : [];
  }));
  /**
   * A shared project gone, its eldest lane the project now, that lane with a link of its own to another canvas: the
   * project's link does not follow it until its owner chooses (`followPromotions`). Keep: that canvas stays the lane's
   * and the project's old link is closed. Stop sharing: that link is closed, and the project's canvas goes on with it.
   */
  const promotedElsewhere = () => savedShares(store.dir).flatMap((config) => {
    const next = promotedOf(config);
    const ownLink = next && projectShare(store.dir, next.id);
    return next && ownLink && ownLink.token !== config.token && ownLink.canvasId !== config.canvasId ? [{ laneId: next.id, title: next.title, project: own(store.state.lanes, config.laneId ?? '')?.title ?? next.title, projectId: next.id, canvas: ownLink.canvasId, url: `${ownLink.url}/c/${encodeURIComponent(ownLink.canvasId)}`, paused: !!ownLink.paused, kind: 'promoted' as const }] : [];
  });
  /** The lane a shared project's link would go on with, the project gone (lanes.ts `#promoteAfter`). */
  const promotedOf = (config: ShareConfig) => {
    const old = own(store.state.lanes, config.laneId ?? '');
    const next = old?.retiredAt ? own(store.state.lanes, store.meta(`promoted:${old.id}`) ?? '') : undefined;
    return next && !next.retiredAt && !next.project ? next : undefined;
  };
  const shareOf = (laneId: string | undefined): Share | undefined => (laneId ? shares.get(laneId)?.share : undefined) ?? shares.get('*')?.share;
  /** A share to this canvas: whose room reads another Mac's pictures and builds there. */
  const shareOn = (canvasId: string | undefined): Share | undefined => (canvasId ? [...shares.values()].find((s) => s.share.config.canvasId === canvasId)?.share : undefined) ?? shares.get('*')?.share;
  /** The first share, for what still speaks of one (health, the local page's welcome). */
  const anyShare = (): Share | undefined => shares.values().next().value?.share;
  // The projects shared to a canvas, for the room gate. Nothing to say when no share here is to it (nothing comes
  // from such a room), or for an older all-projects link given to this daemon (tests).
  devices.sharedOn = (canvasId) => {
    const to = [...shares.entries()].filter(([, s]) => s.share.config.canvasId === canvasId);
    // A project's worktree lanes it carries there too (share.ts `includes`): what comes down about them is that canvas's.
    return to.length && !to.some(([key]) => key === '*') ? to.flatMap(([key, s]) => [key, ...s.share.members()]) : undefined;
  };
  // This Mac's stills against its repository's base, through the room of that repository's canvas (compare.ts).
  const comparisons = new Comparisons(store, lanes, (canvasId) => shareOn(canvasId));
  store.subscribe(comparisons.saw);
  /** Stops one project's sharing here (its saved link stays, paused or not, as the caller left it). */
  // This Mac's names in rooms are only those it shares to now: a stopped share's name is no longer this Mac's.
  lanes.sharing = () => [...shares.values()].filter(({ share }) => !share.stopped).map(({ share }) => share.config.canvasId);
  const deactivateShare = (key: string) => {
    const was = shares.get(key);
    if (!was) return;
    was.share.stop(); was.broadcast.stop();
    shares.delete(key);
    lanes.loadHere(me.id);
  };
  const activateShare = (config: ShareConfig) => {
    const key = config.laneId ?? '*';
    deactivateShare(key);
    const share = new Share(store, lanes, config, me.id, chats, conversations);
    share.heldBack = (laneId) => heldBackOf(laneId, config.canvasId, false) as 'moving' | 'elsewhere' | undefined;
    if (options.handover?.retryMs) share.handoverRetryMs = options.handover.retryMs;
    if (options.handover?.maxMs) share.handoverMaxMs = options.handover.maxMs;
    if (options.handover?.parkMs) share.handoverParkMs = options.handover.parkMs;
    // Someone on the shared canvas: what they have in view, and the sizes they chose. Only an order and a wish for this
    // Mac's own drawing; the Duo is never booted for it.
    share.onInView = (laneId, from, keys) => { hot.inView(laneId, hintKeys(own(store.state.maps, laneId), keys.filter((k) => k.length <= 300)), `room:${from}`); wanted(laneId); };
    const broadcast = new Broadcast(store, lanes, config, () => {
      const configured = Object.keys(settings.devices).filter(id => (!config.laneId || config.laneId === id) && own(store.state.lanes, id) && !own(store.state.lanes, id)!.host);
      const live = configured.length === 1 ? liveSimulator(configured[0]) : undefined;
      return live && { laneId: live.lane.id, sim: live.sim };
    });
    // A room that names another owner, or this Mac as another canvas does: that share stops and says why; it stays
    // listed for its status, its name not this Mac's.
    share.onRefused = () => { broadcast.stop(); lanes.loadHere(me.id); };
    // The simulator streams only while the room has welcomed the share: not while it asks, is held or has stopped.
    share.onLive = (live) => { if (live) broadcast.start(); else broadcast.stop(); };
    shares.set(key, { share, broadcast });
    repositoryCanvas(config);
    share.start();
    comparisons.sweep();
    void rescaleHelper(store.dir);
  };
  /**
   * The shared project is a checkout of a repository whose canvas this is: its committed file says so for the next
   * checkout (written once, for its owner to commit), and the project in the log says so for the page.
   */
  const repositoryCanvas = (config: ShareConfig) => {
    const lane = own(store.state.lanes, config.laneId ?? '');
    if (!lane || !lanes.isLocal(lane) || lane.retiredAt) return;
    try { writeProjectFile(lane.repoRoot, { canvas: config.canvasId, room: config.url }); } catch (error) { console.error(`${new Date().toISOString()} ${lane.title}: could not write .avec/project.json: ${error instanceof Error ? error.message : error}`); }
    if (lane.repo !== config.canvasId) store.append({ kind: 'system' }, { type: 'lane.registered', lane: { ...lane, repo: config.canvasId } });
  };
  /**
   * Why a worktree lane is not on its project's canvas yet (share.ts `heldBack`). `moving`: its own link to that canvas
   * is being closed, and the room hands the lane to the project's link once it is (cloud core.ts `mayHandOver`).
   * `elsewhere`: it has, or had, a link to another canvas: it comes only when its owner adds it, and from then on.
   */
  const heldBackOf = (laneId: string, canvasId: string, handing = true): 'moving' | 'parked' | 'elsewhere' | undefined => {
    if (store.meta(`moving:${laneId}`) !== undefined) return 'moving';
    // The share itself holds a lane whose old link is closed until the room has taken it (share.ts `#handOver`).
    const handover = handing ? handoverOf(laneId, canvasId) : undefined;
    if (handover && handover.s !== 'done') return handover.s === 'parked' ? 'parked' : 'moving';
    const mine = shares.get(laneId)?.share.config ?? projectShare(store.dir, laneId);
    if (mine) return mine.canvasId === canvasId ? 'moving' : 'elsewhere';
    const had = store.meta(`own-canvas:${laneId}`);
    return had !== undefined && had !== canvasId ? 'elsewhere' : undefined;
  };
  /**
   * One host for this Mac on a canvas. A worktree lane's own link to the canvas its project's link goes to (an older
   * Avec's, from when a worktree was taken for a project) gives this Mac a second name there, and whichever welcome
   * came last would decide whose levels count. In this order, so a crash anywhere leaves it to be done again at the
   * next start: the move is written down (`moving:`), the old link is kept to be closed in the room with its own token
   * (never the project's, nor one that is the project's), this Mac's name there is the project's again, each person
   * keeps the lower of their two levels, and only then is the old link forgotten. Once the room has closed it, the lane
   * is handed to the project's link (`settleMoves`). A worktree's own link anywhere else is only noted (`own-canvas:`).
   */
  const oneHostPerCanvas = (): void => {
    const saved = savedShares(store.dir);
    for (const config of saved) {
      const lane = own(store.state.lanes, config.laneId ?? '');
      if (!lane?.project) continue;
      if (store.meta(`own-canvas:${lane.id}`) !== config.canvasId) store.setMeta(`own-canvas:${lane.id}`, config.canvasId);
      const project = saved.find((c) => c.laneId === lane.project && c.canvasId === config.canvasId);
      if (!project) continue;
      if (config.token !== project.token) {
        // Its name there, never its token: that stays only in the list of links to close (share-link.ts).
        store.setMeta(`moving:${lane.id}`, JSON.stringify({ canvas: config.canvasId, host: config.host }));
        keepUnlink(store.dir, config, true);
      }
      for (const key of [`identity:${config.canvasId}`, ...(store.meta('canvasId') === config.canvasId ? ['identity'] : [])]) {
        try { const you = JSON.parse(store.meta(key) ?? 'null') as { host?: string } | null; if (you?.host === config.host) store.setMeta(key, JSON.stringify({ ...you, host: project.host })); } catch { /* Not readable: the next welcome writes it. */ }
      }
      lowerLevels(config.host, project.host);
      store.setMeta(`duplicate-share-kept:${lane.id}`, 'stop');
      if (shares.has(lane.id)) deactivateShare(lane.id);
      if (made?.laneId === lane.id) made.cancel();
      forgetShareConfig(store.dir, lane.id);
      if (config.token === project.token) store.setMeta(`handed-over:${config.canvasId}:${lane.id}`, JSON.stringify({ s: 'done', since: Date.now() } satisfies Handover));
      console.log(`${new Date().toISOString()} ${lane.title}: its own link to the canvas its project shares to is being closed; the project's link is this Mac's one name there`);
    }
    lanes.loadHere(me.id);
    settleMoves();
  };
  /**
   * Two names of this Mac on one canvas become one: each person keeps the lower of the levels the owner gave them
   * under either, so nothing the owner lowered comes back.
   */
  const lowerLevels = (from: string, to: string): void => {
    const owner = lanes.macOwner();
    if (!owner || from === to) return;
    const counts = (grant: { by: string } | undefined) => !!grant && (grant.by === owner || !!lanes.here.owners?.has(grant.by));
    // Only a level the owner set under the old name, lower than what the project's gives: no grant there changes
    // nothing, as every carried worktree takes its project's levels by design.
    for (const [person, grant] of Object.entries(store.state.grants[from] ?? {})) {
      if (person === owner || lanes.here.owners?.has(person) || !counts(grant)) continue;
      const there = store.state.grants[to]?.[person];
      const level = counts(there) ? there!.level : 1;
      if (grant.level < level) store.append({ kind: 'person', id: owner, name: store.meta('macOwnerName') ?? me.name }, { type: 'grant.changed', host: to, person, level: grant.level });
    }
  };
  /**
   * Moves whose old link the room has closed: the lane is due to be handed to the project's link, which sends its
   * record and holds everything else of it until the room has taken it (share.ts `#handOver`). Asked again until the
   * room has closed each old link; a move's link is never given up (share-link.ts `move`).
   */
  const settleMoves = (): void => {
    let settled = false;
    for (const [key, value] of store.metaPrefixed('moving:')) {
      let move: { canvas?: string; host?: string } = {};
      try { move = JSON.parse(value) as typeof move; } catch { /* Unreadable: held, and said in the log. */ }
      if (!move.host || !move.canvas) { console.error(`${new Date().toISOString()} ${key}: unreadable, the lane stays held`); continue; }
      if (unlinkPending(store.dir, move.host)) continue;
      const laneId = key.slice('moving:'.length);
      // Due before the move is forgotten: a crash in between leaves both, and the next start settles it again. Once the
      // room has taken it, the lane's entries go up from where its old link stopped (`from`; from the start, skipping
      // what went up under any name, when that link's rows are from before names were kept).
      if (store.meta(`handed-over:${move.canvas}:${laneId}`) === undefined) store.setMeta(`handed-over:${move.canvas}:${laneId}`, JSON.stringify({ s: 'due', since: Date.now(), from: store.lastOut(move.canvas, move.host) ?? 0 } satisfies Handover));
      store.deleteMeta(key);
      settled = true;
    }
    if (settled) for (const { share } of shares.values()) share.refresh();
  };
  /** Tries a parked move again, from now, through the share that carries it. */
  const retryMove = (laneId: string, canvasId: string): void => {
    const share = [...shares.values()].find((s) => s.share.config.canvasId === canvasId && s.share.handoverOf(laneId))?.share;
    if (share) share.retryHandover(laneId);
    else { const was = handoverOf(laneId, canvasId); store.setMeta(`handed-over:${canvasId}:${laneId}`, JSON.stringify({ s: 'due', since: Date.now(), ...(was?.local !== undefined ? { local: was.local } : {}), ...(was?.from !== undefined ? { from: was.from } : {}) } satisfies Handover)); }
  };
  /** A lane's move to its project's link: due, sent, parked, done (share.ts `Handover`); none, it never moved. */
  const handoverOf = (laneId: string, canvasId: string): Handover | undefined => {
    const raw = store.meta(`handed-over:${canvasId}:${laneId}`);
    if (raw === undefined) return undefined;
    try { return JSON.parse(raw) as Handover; } catch { return { s: 'due', since: Date.now() }; }
  };
  /**
   * A shared project retired with lanes under it (a bare layout's), its eldest lane the project now (lanes.ts
   * `#promoteAfter`): the same link carries the new project, and the old one's records (its retirement) still go up
   * through it (`formerly`). Written for the new project before the old is forgotten; done again after a crash.
   */
  const followPromotions = (): void => {
    for (const config of savedShares(store.dir)) {
      const old = own(store.state.lanes, config.laneId ?? '');
      const next = promotedOf(config);
      if (!old || !next) continue;
      // The new project had a link of its own. To another canvas: left as it is, for its owner to choose
      // (`promotedElsewhere`). To this canvas: closed in its room, never written over, and the lane is held until the
      // room has handed it to this link (`settleMoves`, share.ts `#handOver`).
      const ownLink = projectShare(store.dir, next.id);
      if (ownLink && ownLink.token !== config.token) {
        if (ownLink.canvasId !== config.canvasId) continue;
        store.setMeta(`moving:${next.id}`, JSON.stringify({ canvas: ownLink.canvasId, host: ownLink.host }));
        keepUnlink(store.dir, ownLink, true);
        if (shares.has(next.id)) deactivateShare(next.id);
      }
      const moved: ShareConfig = { ...config, laneId: next.id, formerly: [...new Set([...(config.formerly ?? []), old.id])], ...(config.worktrees ? { worktrees: config.worktrees.filter((id) => id !== next.id) } : {}) };
      saveShareConfig(store.dir, moved);
      const live = shares.has(old.id);
      if (live) deactivateShare(old.id);
      forgetShareConfig(store.dir, old.id);
      if (live && !moved.paused) activateShare(moved);
      console.log(`${new Date().toISOString()} ${old.title} is gone: its canvas goes on with ${next.title}`);
    }
  };
  let made: ShareLink | undefined;
  const rooms = options.rooms ?? process.env.AVEC_ROOMS ?? 'https://avec.dev';
  followPromotions();
  oneHostPerCanvas();
  const link = made = new ShareLink(store.dir, rooms, (config) => { activateShare(config); oneHostPerCanvas(); });
  // The room closes old links in the background; each time it has, the lanes they held move on.
  void link.closingOld.then(settleMoves);
  const movesTimer = setInterval(() => { if (store.metaPrefixed('moving:').length) void link.retryClose().then(settleMoves); }, 60_000);
  movesTimer.unref();
  // Every project's saved link that is not paused, and a link given to this daemon. Legacy all-project links must be
  // scoped explicitly before they can resume.
  const saved = options.share ? [options.share] : savedShares(store.dir);
  for (const config of saved) if (!config.paused && (config.laneId || options.share)) activateShare(config);

  /** Whose a lane is, by the name they last wrote under. */
  function ownerName(lane: Lane): string {
    if (lane.owner === me.id || lanes.here.owners?.has(lane.owner)) return me.name;
    const comment = Object.values(store.state.comments).findLast((c) => c.author.kind === 'person' && c.author.id === lane.owner);
    return comment?.author.kind === 'person' ? comment.author.name : 'another person';
  }
  function pullWarning(lane: Lane | undefined): string {
    return `This runs ${lane ? ownerName(lane) : 'another person'}'s code on your Mac with your access.`;
  }

  let closed: Promise<void> | undefined;
  const close = (): Promise<void> => (closed ??= closeNow());
  const closeNow = async (): Promise<void> => {
    closing = true; captureAgain.clear(); link.cancel();
    nativeStreams.close();
    clearInterval(refreshTimer); clearInterval(movesTimer);
    clearInterval(duoIdle);
    clearInterval(ownIdle);
    clearTimeout(ownFirst);
    for (const timer of catchUps.values()) clearTimeout(timer);
    catchUps.clear();
    clearInterval(staleTurns);
    clearInterval(warmSweep);
    clearInterval(reportingTimer); clearInterval(chatTimer); if (chatLook) clearTimeout(chatLook);
    update.stop();
    webCaptureAbort.abort();
    await warmPages.close();
    await web.close();
    await conversations.stop();
    await Promise.allSettled(captureJobs);
    return new Promise<void>((resolve) => {
      wakes.stop();
      runs.close();
      iterations.close();
      chats.stop();
      approvals.stop();
      for (const key of [...shares.keys()]) deactivateShare(key);
      levels.stop();
      comparisons.stop();
      for (const ws of [...sockets.clients, ...touches.clients]) ws.terminate();
      sockets.close();
      touches.close();
      http.closeAllConnections();
      http.close(() => {
        store.close();
        resolve();
      });
    });
  };

  return { port, store, lanes, runs, iterations, web, me, ownerKey: key, viewKey: viewSecret, agentKey: agentSecret, hot, timings, get share() { return anyShare(); }, shareOf, close };
}

/**
 * A share's status for the open `/health` and for a page that is not its owner's: whether it waits for the owner, never
 * who says this Mac is theirs or their emails, which are for the owner's routes only.
 */
function openStatus<T extends { ownerConflict?: unknown }>(status: T): Omit<T, 'ownerConflict'> {
  const { ownerConflict: _, ...rest } = status;
  return rest;
}

/** Owner routes are everything but these and `/health`. Hooks and the plugin's tools call these with the agent key. */
const AGENT = /^\/(hooks|wait|native|native\/wait|delivery|setup)$|^\/tools\//;

/** What a browser without the owner's cookie sees instead of the canvas. */
function refusePage(res: ServerResponse, why = 'This page needs this Mac’s owner.'): void {
  res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  res.end(`<!doctype html><meta charset="utf-8"><title>Avec</title><body style="font: 15px -apple-system, system-ui, sans-serif; margin: 15vh auto; max-width: 28em; padding: 0 16px; color: #333"><p>${why}</p><p>Run <code>avec open</code> in a terminal to open it.</p></body>`);
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json',
};

/** The shared canvas's address in its room, when a request for this Mac's page should go there instead. */
export function roomPage(url: URL, share: Pick<Share, 'config' | 'status'> | undefined): string | undefined {
  if (!share?.status.connected || url.searchParams.has('local')) return undefined;
  if (share.config.laneId && url.searchParams.get('project') !== share.config.laneId) return undefined;
  // The page only: a path that is not a file and not one of ours.
  if (extname(url.pathname) !== '' || OURS.test(url.pathname)) return undefined;
  return `${share.config.url.replace(/\/$/, '')}/c/${encodeURIComponent(share.config.canvasId)}`;
}

const OURS = /^\/(images|details|tools|hooks|wait|sync|lanes|capture|health|sim|builds|pull|stills|touch|projects|open|stop|connect|native|delivery|setup|devices|update)(\/|$)/;

/** Serves a file of the built canvas, or its index for any path that is not a file. False when there is no build. */
function serveCanvas(dir: string, pathname: string, res: ServerResponse): boolean {
  const index = join(dir, 'index.html');
  if (!existsSync(index)) return false;
  if (OURS.test(pathname)) return false; // Ours: a miss there is a 404.
  const wanted = normalize(join(dir, decodeURIComponent(pathname)));
  const isFile = wanted.startsWith(dir + '/') && extname(wanted) !== '';
  if (isFile && !existsSync(wanted)) return false; // A missing asset is a 404, not the page.
  const file = isFile ? wanted : index;
  // Hashed assets never change; the index always might.
  const cache = file === index ? 'no-cache' : 'public, max-age=31536000, immutable';
  res.writeHead(200, { 'content-type': contentTypes[extname(file)] ?? 'application/octet-stream', 'cache-control': cache });
  res.end(readFileSync(file));
  return true;
}
