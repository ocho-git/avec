// The daemon's one local server: hooks and tools for the agent, the log and images for the canvas.
// Binds to 127.0.0.1 only. Nothing here runs a command for a caller.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { userInfo } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  admit, parseClientMessage, subjectKey, thumbnailWidths,
  type Actor, type ChangedFile, type Iteration, type Lane, type LogEntry, type ServerMessage, type Take,
} from '@avec/protocol';
import { buildAndInstall } from './capture/build.ts';
import { narrowTo, Records, retakes, subjectsOf } from './capture/coverage.ts';
import { captureFlows, readMap } from './capture/flows.ts';
import { capturePreviews, defaultClock } from './capture/previews.ts';
import { Simulator } from './capture/simulator.ts';
import { Wakes, type WakeRun } from './wake.ts';
import { Chats } from './chat.ts';
import { Approvals } from './approvals.ts';
import { Iterations, type TakeAgent } from './iterate.ts';
import { Lanes, type HookPayload } from './lanes.ts';
import { parseInput } from './live.ts';
import { readShareConfig, Share, type ShareConfig } from './share.ts';
import { clearOldStills, convertStills, type Converted } from './keep.ts';
import { rescaleHelper } from './rescale.ts';
import { Broadcast } from './stream.ts';
import { avecHome, Store } from './store.ts';

export { admit } from '@avec/protocol';

export const defaultPort = 4747;

export interface Daemon {
  port: number;
  store: Store;
  lanes: Lanes;
  iterations: Iterations;
  /** Set when this Mac shares its canvas with a room. */
  share?: Share;
  me: Actor & { kind: 'person' };
  close(): Promise<void>;
}

export interface DaemonOptions {
  port?: number;
  home?: string;
  /** Other origins a canvas may be served from, such as the Vite dev server. */
  devOrigins?: string[];
  /** Folder of the built canvas app. Defaults to `packages/canvas/dist` beside this package. */
  canvasDir?: string;
  /** False in tests: do not move old stills into the tile store or clear old ones in the background. */
  tidyStills?: boolean;
  /** Share the canvas with this room. Defaults to what `share.json` in the home folder says, if it is there. */
  share?: ShareConfig;
  /** Where takes' worktrees go. Defaults to `~/.avec/takes`. */
  takesDir?: string;
  /** How a woken agent's turn runs. Tests put a stand-in here; the default is Claude Code, headless. */
  wakeRun?: WakeRun;
}

/** The Mac's owner. In private mode there is one person. */
function localPerson(): Actor & { kind: 'person' } {
  let name = '';
  try {
    name = execFileSync('git', ['config', '--global', 'user.name'], { encoding: 'utf8' }).trim();
  } catch {
    // No git name set.
  }
  return { kind: 'person', id: 'p_local', name: name || userInfo().username };
}

export async function startDaemon(options: DaemonOptions = {}): Promise<Daemon> {
  const store = new Store(options.home ?? avecHome());
  const lanes = new Lanes(store);
  lanes.endStaleTurns();
  const me = localPerson();
  // On this Mac's own page its owner is `me`. Once shared, the room has told us who that is there too.
  const known = (() => {
    try {
      return JSON.parse(store.meta('identity') ?? 'null') as { host: string; owner: { id: string } } | null;
    } catch {
      return null;
    }
  })();
  lanes.here = known ? { host: known.host, owners: new Set([me.id, known.owner.id]) } : { owners: new Set([me.id]) };
  const devOrigins = options.devOrigins ?? ['http://127.0.0.1:5173', 'http://localhost:5173'];
  const simulators = new Map<string, Simulator>();
  const canvasDir = options.canvasDir ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'canvas', 'dist');

  // Which simulator each lane captures in, remembered across restarts.
  const settingsFile = join(store.dir, 'settings.json');
  const settings: { devices: Record<string, string>; trusted?: string[]; keepStillsDays?: number; takeAgent?: TakeAgent; takeModel?: string } = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : { devices: {} };
  /** People whose builds this Mac's owner has agreed to run here. */
  const trusted: string[] = settings.trusted ?? [];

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
    const daily = setInterval(() => void tidy(), 86_400_000);
    daily.unref();
  }


  /** Builds the lane's app, walks the map's flows in the simulator, and logs one still per step. */
  async function capture(lane: Lane, udid: string, files?: ChangedFile[]): Promise<{ frames: number; problems: string[]; buildSeconds?: number; seconds: number }> {
    lanes.syncMap(lane);
    const whole = readMap(lane.repoRoot);
    if (!whole) throw new Error('This lane has no .avec/map.json yet. The agent writes it.');
    if ('problems' in whole) throw new Error(`The screen map has problems:\n- ${whole.problems.join('\n- ')}`);
    const records = new Records(store.dir, lane.id);
    let read = { map: whole.map };
    if (files) {
      // After a turn, a still is taken again only when code it ran has changed, or when it has no picture yet.
      const tree = store.state.versions[store.state.laneVersions[lane.id]?.at(-1) ?? '']?.tree;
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
    if (!read.map.screens.length && !read.map.flows.length) return { frames: 0, problems: [], seconds: 0 };
    const sim = simulators.get(udid) ?? new Simulator(udid);
    simulators.set(udid, sim);
    const started = Date.now();
    await sim.queue.run(() => sim.ready()); // Boot it first: installing into a simulator that is shut down fails.
    const host = read.map.app.previewHost;
    const was = showing.get(udid);
    // Previews first: they are the steady stills. Then the app itself, for the flows. Each is built only when
    // it has stills to take, or when someone is looking at it live.
    let previews: { frames: string[]; problems: string[] } = { frames: [], problems: [] };
    if (host && (read.map.screens.length || (was && !('app' in was)))) {
      const built = await sim.queue.run(() => buildAndInstall(store.dir, lane, read.map, sim, host));
      previews = await capturePreviews(store, lane, read.map, sim, built && { records, app: built.app });
    }
    let built: { seconds: number; app: string } | undefined;
    let flows: { frames: string[]; problems: string[] } = { frames: [], problems: [] };
    if (read.map.flows.length || (was && 'app' in was)) {
      built = await sim.queue.run(() => buildAndInstall(store.dir, lane, read.map, sim));
      flows = await captureFlows(store, lane, read.map, sim, built && { records, app: built.app });
      // Others on a shared canvas can pull this build and run it in their own simulator.
      const versionId = store.state.laneVersions[lane.id]?.at(-1);
      if (built && share && versionId && read.map.app.bundleId) await share.publishBuild(lane.id, versionId, built.app, read.map.app.bundleId).catch((error) => console.error(`${new Date().toISOString()} the build was not published: ${error instanceof Error ? error.message : error}`));
    }
    // The capture borrowed the screen. Put back what someone was looking at, now running the new build.
    if (was) await openLive(lane, sim, was).catch(() => showing.delete(udid));
    return {
      frames: previews.frames.length + flows.frames.length, problems: [...previews.problems, ...flows.problems],
      ...(built ? { buildSeconds: built.seconds } : {}), seconds: Math.round((Date.now() - started) / 1000),
    };
  }

  /** What each simulator was last asked to show live, so it can be put back after a capture has used it. */
  const showing = new Map<string, { app: true } | { screenId: string; stateId: string }>();

  /** Puts a state's preview, or the app itself, on the simulator's screen. Waits its turn behind a capture. */
  async function openLive(lane: Lane, sim: Simulator, what: { app: true } | { screenId: string; stateId?: string }): Promise<string> {
    const read = readMap(lane.repoRoot);
    if (!read || 'problems' in read) throw new Error('This lane has no usable screen map.');
    const map = read.map;
    if ('app' in what) {
      if (!map.app.bundleId) throw new Error('The map does not name the app.');
      await sim.queue.run(() => sim.launch(map.app.bundleId!, map.app.launch ?? {}));
      showing.set(sim.udid, { app: true });
      return 'app';
    }
    const state = map.screens.find((s) => s.id === what.screenId)?.states.find((s) => s.id === what.stateId || what.stateId === undefined);
    if (!state?.preview || !map.app.previewHost) throw new Error('That state has no preview to open.');
    const { preview } = state, host = map.app.previewHost;
    await sim.queue.run(async () => {
      await sim.ready();
      await sim.simctl('launch', '--terminate-running-process', sim.udid, host.bundleId, '-previewFile', preview.file, '-previewName', preview.name, '-avecNow', map.app.clock ?? defaultClock);
    });
    showing.set(sim.udid, { screenId: what.screenId, stateId: state.id });
    return `${what.screenId}/${state.id}`;
  }

  /** The simulator of the first lane that has one. In private mode there is one lane to look at. */
  function liveSimulator(): { lane: Lane; sim: Simulator } | undefined {
    for (const [laneId, udid] of Object.entries(settings.devices)) {
      const lane = store.state.lanes[laneId];
      if (!lane) continue;
      const sim = simulators.get(udid) ?? new Simulator(udid);
      simulators.set(udid, sim);
      return { lane, sim };
    }
    return undefined;
  }

  /**
   * The stills of one take: the anchor screen's states, and every other state whose code the take changed (from
   * the lane's coverage records). Previews only; flows are walked on the lane itself. The take's preview host
   * is built from its own worktree and installed over the lane's, so takes are photographed one at a time.
   */
  let takeShots: Promise<unknown> = Promise.resolve();
  function captureTake(lane: Lane, take: Take, root: string, tree: string, anchor: Iteration['anchor']): Promise<{ frames: number; problems: string[] }> {
    const turn = takeShots.then(async () => {
      const udid = settings.devices[lane.id];
      if (!udid) throw new Error('This lane has no simulator yet. Run `avec capture` in it once.');
      const read = readMap(root);
      if (!read || 'problems' in read) throw new Error('The take left the screen map broken.');
      const host = read.map.app.previewHost;
      if (!host) return { frames: 0, problems: ['The map names no preview host.'] };
      const subjects = subjectsOf(read.map);
      const reasons = retakes(root, new Records(store.dir, lane.id), tree, subjects);
      const keys = new Set(subjects.filter((s) => s.preview && (s.screenId === anchor.screenId || reasons.get(s.key) !== undefined)).map((s) => s.key));
      const map = { ...narrowTo(read.map, keys), flows: [] };
      const sim = simulators.get(udid) ?? new Simulator(udid);
      simulators.set(udid, sim);
      const takeLane: Lane = { ...lane, id: take.id, repoRoot: root };
      await sim.queue.run(() => sim.ready());
      await sim.queue.run(() => buildAndInstall(store.dir, takeLane, map, sim, host));
      const shot = await capturePreviews(store, takeLane, map, sim, undefined, lane.id);
      return { frames: shot.frames.length, problems: shot.problems };
    });
    takeShots = turn.catch(() => undefined);
    return turn;
  }
  const iterations = new Iterations(store, lanes, {
    capture: captureTake,
    agent: () => settings.takeAgent ?? 'claude',
    model: () => settings.takeModel,
    derivedDir: join(store.dir, 'derived'),
    ...(options.takesDir ? { takesDir: options.takesDir } : {}),
  });
  iterations.endStale();
  // Lanes' conversations with their agents, read from the transcripts on this Mac for whoever may see them.
  const chats = new Chats(store);
  // What a woken agent asks its owner to allow.
  const approvals = new Approvals(store, lanes);
  // Agents woken from the canvas. Anyone awake when the daemon last stopped is asleep now: say so.
  const wakes = new Wakes(store, lanes, options.wakeRun ? { run: options.wakeRun } : {});
  // Only this Mac's own lanes: one born here carries no host in this Mac's log.
  for (const [laneId, wake] of Object.entries(store.state.wakes)) {
    if (wake.until && store.state.lanes[laneId] && store.state.lanes[laneId]!.host === undefined) store.append({ kind: 'system' }, { type: 'agent.awake', laneId, until: null });
  }

  // After a turn that changed the app, take the stills again, so the new version has its own pictures to compare.
  const recapturing = new Set<string>();
  store.subscribe((entry) => {
    const op = entry.op;
    if (op.type !== 'version.created' || op.version.kind !== 'turn') return;
    const lane = store.state.lanes[op.version.laneId], udid = settings.devices[op.version.laneId];
    if (!lane || !udid || recapturing.has(lane.id)) return;
    recapturing.add(lane.id);
    capture(lane, udid, op.version.files)
      .then(() => failedBuilds.delete(lane.id))
      .catch((error) => {
        console.error(`${new Date().toISOString()} capture after version ${op.version.n} failed: ${error instanceof Error ? error.message : error}`);
        afterTurnBuild(lane, error);
      })
      .finally(() => recapturing.delete(lane.id));
  });
  /** The lane's app, built as after a turn. Says what failed, briefly, so the agent can fix it. */
  async function buildForAgent(lane: Lane): Promise<{ ok: boolean; seconds?: number; errors?: string }> {
    const udid = settings.devices[lane.id];
    const read = readMap(lane.repoRoot);
    if (!udid) return { ok: false, errors: 'This lane has no simulator yet. Its owner sets one with avec capture.' };
    if (!read || 'problems' in read) return { ok: false, errors: 'The screen map at .avec/map.json is missing or broken, and it names the app to build.' };
    const sim = simulators.get(udid) ?? new Simulator(udid);
    simulators.set(udid, sim);
    try {
      await sim.queue.run(() => sim.ready());
      const built = await sim.queue.run(() => buildAndInstall(store.dir, lane, read.map, sim));
      return built ? { ok: true, seconds: built.seconds } : { ok: false, errors: 'The screen map names no project and scheme to build.' };
    } catch (error) {
      return { ok: false, errors: error instanceof Error ? error.message : String(error) };
    }
  }

  // A build after a turn that fails is told to the agent, so it can fix it. At most twice in a row per lane, so a
  // break it cannot fix does not loop.
  const failedBuilds = new Map<string, number>();
  function afterTurnBuild(lane: Lane, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith('The app did not build')) return;
    const times = (failedBuilds.get(lane.id) ?? 0) + 1;
    failedBuilds.set(lane.id, times);
    if (times > 2) return;
    lanes.tell(lane.id, `The build after your last turn failed. Fix it, then check with the avec tool build_app.\n${message}`);
  }

  let port = options.port ?? defaultPort;

  /**
   * Only this Mac's own pages and processes may talk to the daemon. A web page elsewhere could otherwise
   * reach 127.0.0.1 from the browser and post a comment tagged for the agent. So: the Host must be ours
   * (stops DNS rebinding) and an Origin, when the browser sends one, must be the canvas's.
   */
  const allowed = (req: IncomingMessage): boolean => {
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host ?? '')) return false;
    const origin = req.headers.origin;
    return origin === undefined || hosts.some((h) => origin === `http://${h}`) || devOrigins.includes(origin);
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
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

  const http: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (!allowed(req)) return void res.writeHead(403).end('Not allowed from here.');
    const origin = req.headers.origin;
    if (origin) res.setHeader('access-control-allow-origin', origin);
    try {
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, seq: store.state.seq, lanes: Object.keys(store.state.lanes).length, listening: lanes.listening().length, ...(share ? { share: share.status } : {}), ...(broadcast ? { stream: broadcast.status } : {}) });
      // How much the stills take, and what clearing old ones would free. For `avec status`.
      if (req.method === 'GET' && url.pathname === '/stills') return json(res, 200, stillsStatus());

      // The agent's side: hooks, the idle long poll, and the two tools.
      if (req.method === 'POST' && url.pathname === '/hooks') {
        const answer = lanes.onHook((await readJson(req)) as HookPayload);
        return answer ? json(res, 200, answer) : void res.writeHead(200).end(); // An empty 2xx injects nothing.
      }
      if (req.method === 'GET' && url.pathname === '/wait') {
        const { result, cancel } = lanes.wait(url.searchParams.get('session') ?? '');
        res.on('close', cancel);
        const outcome = await result;
        if (res.destroyed) return;
        return outcome.status === 200 ? void res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(outcome.text) : void res.writeHead(outcome.status).end();
      }
      if (req.method === 'POST' && url.pathname === '/tools/reply') {
        const body = await readJson(req);
        return json(res, 200, lanes.reply(String(body.thread ?? ''), String(body.text ?? ''), String(body.status ?? '')));
      }
      if (req.method === 'GET' && url.pathname === '/tools/context') return json(res, 200, await lanes.context(url.searchParams.get('thread') ?? ''));
      // A woken agent asking its owner to allow something. Answered when the owner does, or no after a while; the
      // tool asks again every 25 seconds until then (one request held for half an hour would be cut off).
      if (req.method === 'POST' && url.pathname === '/tools/approve') {
        const body = await readJson(req);
        const lane = lanes.laneAt(String(body.cwd ?? ''));
        if (!lane) return json(res, 404, { error: 'Not a lane on this Mac.' });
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
        return json(res, 200, await buildForAgent(lane));
      }

      // The owner's side: registering a checkout as a lane.
      if (req.method === 'POST' && url.pathname === '/lanes') {
        const body = await readJson(req);
        return json(res, 200, lanes.register(String(body.cwd ?? ''), me.id));
      }

      // Captures: build the lane's app, walk the map's flows in a simulator, log one still per step.
      if (req.method === 'POST' && url.pathname === '/capture') {
        const body = await readJson(req);
        const lane = lanes.laneAt(String(body.cwd ?? ''));
        if (!lane) throw new Error('That folder is not a lane. Run `avec` in it first.');
        const udid = String(body.device ?? '');
        if (!/^[0-9A-F-]{36}$/.test(udid)) throw new Error('Give the simulator to use as "device": its UDID.');
        settings.devices[lane.id] = udid;
        writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
        lanes.syncVersion(lane); // Commits and hand edits since the last version become a version of their own first.
        return json(res, 200, await capture(lane, udid));
      }

      // Pulling a build: another lane's app, built on its own Mac, run in a simulator here. That is someone
      // else's code running on this Mac, so its owner must have said yes to that person once.
      if (req.method === 'GET' && url.pathname === '/builds') {
        return json(res, 200, { builds: Object.entries(store.state.builds).map(([laneId, b]) => ({ lane: laneId, title: store.state.lanes[laneId]?.title, owner: store.state.lanes[laneId]?.owner, mine: !store.state.lanes[laneId]?.host || store.state.lanes[laneId]?.host === lanes.here.host, trusted: trusted.includes(store.state.lanes[laneId]?.owner ?? ''), ...b })) });
      }
      if (req.method === 'POST' && url.pathname === '/pull') {
        const body = await readJson(req);
        if (!share) throw new Error('This Mac is not on a shared canvas. Run `avec share` first.');
        const lane = store.state.lanes[String(body.lane ?? '')];
        if (!lane) throw new Error('There is no such lane.');
        // A lane of this Mac's own is its owner's own code.
        if ((lane.host !== undefined && lane.host !== lanes.here.host) && !trusted.includes(lane.owner)) {
          if (body.trust !== true) return json(res, 403, { error: 'This would run code built on another Mac. Say yes to that first.', needsTrust: true });
          trusted.push(lane.owner);
          settings.trusted = trusted;
          writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
        }
        const udid = String(body.device ?? Object.values(settings.devices)[0] ?? '');
        if (!/^[0-9A-F-]{36}$/.test(udid)) throw new Error('Give the simulator to run it in as "device": its UDID.');
        const sim = simulators.get(udid) ?? new Simulator(udid);
        simulators.set(udid, sim);
        const started = Date.now();
        const fetched = await share.fetchBuild(lane.id);
        try {
          await sim.queue.run(async () => {
            await sim.ready();
            await sim.install(fetched.app);
            await sim.launch(fetched.bundleId);
          });
        } finally {
          rmSync(fetched.dir, { recursive: true, force: true });
        }
        return json(res, 200, { running: fetched.bundleId, seconds: Math.round((Date.now() - started) / 100) / 10 });
      }

      // The lane's simulator, live in the canvas. It is the one captures run in, so while a capture runs it is busy.
      if (url.pathname === '/sim' || url.pathname.startsWith('/sim/')) {
        const live = liveSimulator();
        if (!live) return json(res, 404, { error: 'No simulator yet. Run `avec capture <simulator UDID>` in the lane once.' });
        const { lane, sim } = live;
        if (req.method === 'GET' && url.pathname === '/sim') {
          await sim.ready();
          // Reading the tree takes most of a second, so the size is read once and kept.
          const screen = sim.screen ?? (await sim.tree()).screen;
          return json(res, 200, { lane: lane.id, busy: sim.queue.busy, screen, showing: showing.get(sim.udid) ?? null });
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
          if (sim.queue.busy) return json(res, 409, { error: 'The simulator is taking stills. Try again when it is done.' });
          await sim.ready();
          const still = await store.putStill(await sim.screenshot());
          const points = sim.screen ?? (await sim.tree()).screen;
          return json(res, 200, { ...still, scale: points.width ? Math.round(still.width / points.width) : 3 });
        }
        if (req.method === 'POST' && url.pathname === '/sim/open') {
          // Show one state's preview, live, or the app itself. Waits its turn behind a capture.
          const body = await readJson(req);
          const what = body.app === true ? { app: true as const } : { screenId: String(body.screenId ?? ''), ...(typeof body.stateId === 'string' ? { stateId: body.stateId } : {}) };
          return json(res, 200, { showing: await openLive(lane, sim, what) });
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

      // The canvas's side: stored images. The log itself goes over the WebSocket.
      const image = /^\/images\/([0-9a-f]{32})$/.exec(url.pathname);
      if (req.method === 'GET' && image) {
        const path = await imageFile(store, image[1]!, Number(url.searchParams.get('w')) || undefined);
        if (!path) return void res.writeHead(404).end();
        res.writeHead(200, { 'content-type': contentTypes[extname(path)] ?? 'application/octet-stream', 'cache-control': 'private, max-age=31536000, immutable' });
        return void res.end(readFileSync(path));
      }
      // A Mac that shares its canvas: the page is the room's, where the people, their cursors, the huddle and
      // the shared simulator are. While the room cannot be reached, or with ?local, it stays the page here.
      const room = req.method === 'GET' ? roomPage(url, share) : undefined;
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
  });

  // The log, live. A canvas says how far it has got and receives everything after that.
  const sockets = new WebSocketServer({ noServer: true });
  http.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (!allowed(req)) return void socket.destroy();
    if (url.pathname === '/sync') return void sockets.handleUpgrade(req, socket, head, (ws) => serve(ws));
    if (url.pathname === '/sim/input') return void touches.handleUpgrade(req, socket, head, (ws) => drive(ws));
    socket.destroy();
  });

  // Touches, keys and the home button from a canvas to the lane's simulator. Dropped while a capture has it.
  const touches = new WebSocketServer({ noServer: true });
  function drive(ws: WebSocket): void {
    ws.on('message', (raw) => {
      const input = parseInput(String(raw));
      const live = liveSimulator();
      if (!input || !live || live.sim.queue.busy) return;
      const sent = input.type === 'key' ? live.sim.key(input.phase, input.usage) : input.type === 'button' ? live.sim.home() : live.sim.touch(input.type, input.x, input.y);
      sent.catch(() => undefined);
    });
  }

  function serve(ws: WebSocket): void {
    const send = (message: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(message));
    let unsubscribe: (() => void) | undefined;
    let unlisten: (() => void) | undefined;
    let unchat: (() => void) | undefined;
    ws.on('message', (raw) => {
      const message = parseClientMessage(String(raw));
      if (!message) return;
      // This Mac's own page is its owner's: the conversation of any lane here.
      if (message.t === 'chat') {
        unchat?.();
        unchat = undefined;
        if (!message.laneId) return;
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
        send({ t: 'welcome', canvasId: 'local', head: store.state.seq, logId: store.logId, ...(you && share ? { you } : {}) });
        const missed = store.since(message.since);
        if (missed.length) send({ t: 'entries', entries: missed });
        unsubscribe = store.subscribe((entry: LogEntry) => send({ t: 'entries', entries: [entry] }));
        // Beside the log: where an agent is listening, now and as it changes.
        unlisten?.();
        send({ t: 'listening', lanes: lanes.listening() });
        unlisten = lanes.onListening((listening) => send({ t: 'listening', lanes: listening }));
        return;
      }
      if (message.t !== 'propose') return; // A host's messages are for the room, not for a daemon.
      const op = admit(message.op, store.state, me, (hash) => store.hasImage(hash), Date.now(), lanes.here);
      if (typeof op === 'string') return void send({ t: 'reject', id: message.id, reason: op });
      send({ t: 'ack', id: message.id, seq: store.append(me, op).seq });
    });
    ws.on('close', () => {
      unsubscribe?.();
      unlisten?.();
      unchat?.();
    });
  }

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, '127.0.0.1', () => resolve());
  });
  const address = http.address();
  if (address && typeof address === 'object') port = address.port; // Port 0 in tests: use what the system gave.

  // A shared canvas: follow the local log up to its room, and bring others' entries down.
  const shareConfig = options.share ?? readShareConfig(store.dir);
  const share = shareConfig ? new Share(store, lanes, shareConfig, me.id, chats) : undefined;
  share?.start();
  // The same canvas can watch this Mac's simulator. Nothing is sent until someone is watching.
  const broadcast = shareConfig ? new Broadcast(store, lanes, shareConfig, () => { const live = liveSimulator(); return live && { laneId: live.lane.id, sim: live.sim }; }) : undefined;
  broadcast?.start();
  // The helper that makes smaller streams is built now, not when the first person starts watching.
  if (broadcast) void rescaleHelper(store.dir);

  return {
    port, store, lanes, iterations, me, ...(share ? { share } : {}),
    close: () =>
      new Promise<void>((resolve) => {
        wakes.stop();
        chats.stop();
        approvals.stop();
        share?.stop();
        broadcast?.stop();
        for (const ws of [...sockets.clients, ...touches.clients]) ws.terminate();
        sockets.close();
        touches.close();
        http.closeAllConnections();
        http.close(() => {
          store.close();
          resolve();
        });
      }),
  };
}

/**
 * The stored image, or a narrower copy of it made once and kept. The original is exact, pixel for pixel: it is
 * what stills are compared by. A narrower copy is only ever looked at small, so it is packed for size: about a
 * fifth of an exact copy (measured on zwaailicht: 27 KB against 119 KB at 320 wide).
 */
async function imageFile(store: Store, hash: string, width?: number): Promise<string | undefined> {
  if (!store.hasImage(hash)) return undefined;
  const bucket = width ? thumbnailWidths.find((w) => w >= width) : undefined;
  if (!bucket) return store.exactFile(hash);
  const dir = join(store.dir, 'images', 'scaled');
  const scaled = join(dir, `${hash}@${bucket}q.webp`);
  if (existsSync(scaled)) return scaled;
  try {
    if (bucket >= ((await store.image(hash)!.metadata()).width ?? 0)) return store.exactFile(hash);
    mkdirSync(dir, { recursive: true });
    const making = `${scaled}.${process.pid}.making`;
    await store.image(hash)!.resize({ width: bucket }).webp({ quality: 82, effort: 4 }).toFile(making);
    renameSync(making, scaled);
    return scaled;
  } catch {
    return store.exactFile(hash);
  }
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json',
};

/** The shared canvas's address in its room, when a request for this Mac's page should go there instead. */
export function roomPage(url: URL, share: Pick<Share, 'config' | 'status'> | undefined): string | undefined {
  if (!share?.status.connected || url.searchParams.has('local')) return undefined;
  // The page only: a path that is not a file and not one of ours.
  if (extname(url.pathname) !== '' || OURS.test(url.pathname)) return undefined;
  return `${share.config.url.replace(/\/$/, '')}/c/${encodeURIComponent(share.config.canvasId)}`;
}

const OURS = /^\/(images|tools|hooks|wait|sync|lanes|capture|health|sim|builds|pull|stills|touch)(\/|$)/;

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
