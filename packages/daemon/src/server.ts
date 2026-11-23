// The daemon's one local server: hooks and tools for the agent, the log and images for the canvas.
// Binds to 127.0.0.1 only. Nothing here runs a command for a caller.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { userInfo } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  mayPropose, parseClientMessage, parseMentions, thumbnailWidths,
  type Actor, type Anchor, type CanvasState, type ChangedFile, type Lane, type LogEntry, type Op, type ServerMessage,
} from '@avec/protocol';
import { affectedBy, narrow } from './capture/affected.ts';
import { buildAndInstall } from './capture/build.ts';
import { captureFlows, readMap } from './capture/flows.ts';
import { capturePreviews } from './capture/previews.ts';
import { Simulator } from './capture/simulator.ts';
import { Lanes, type HookPayload } from './lanes.ts';
import { avecHome, Store } from './store.ts';

export const defaultPort = 4747;

export interface Daemon {
  port: number;
  store: Store;
  lanes: Lanes;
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
  const devOrigins = options.devOrigins ?? ['http://127.0.0.1:5173', 'http://localhost:5173'];
  const simulators = new Map<string, Simulator>();
  const canvasDir = options.canvasDir ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'canvas', 'dist');

  // Which simulator each lane captures in, remembered across restarts.
  const settingsFile = join(store.dir, 'settings.json');
  const settings: { devices: Record<string, string> } = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : { devices: {} };

  /** Builds the lane's app, walks the map's flows in the simulator, and logs one still per step. */
  async function capture(lane: Lane, udid: string, files?: ChangedFile[]): Promise<{ frames: number; problems: string[]; buildSeconds?: number; seconds: number }> {
    lanes.syncMap(lane);
    const whole = readMap(lane.repoRoot);
    if (!whole) throw new Error('This lane has no .avec/map.json yet. The agent writes it.');
    if ('problems' in whole) throw new Error(`The screen map has problems:\n- ${whole.problems.join('\n- ')}`);
    // After a turn, only what the changed files can have touched is taken again.
    const read = { map: files ? narrow(whole.map, affectedBy(whole.map, files)) : whole.map };
    if (!read.map.screens.length && !read.map.flows.length) return { frames: 0, problems: [], seconds: 0 };
    const sim = simulators.get(udid) ?? new Simulator(udid, 3300 + simulators.size);
    simulators.set(udid, sim);
    const started = Date.now();
    await sim.queue.run(() => sim.ready()); // Boot it first: installing into a simulator that is shut down fails.
    const host = read.map.app.previewHost;
    // Previews first: they are the steady stills. Then the app itself, for the flows.
    if (host) await sim.queue.run(() => buildAndInstall(store.dir, lane, read.map, sim, host));
    const previews = await capturePreviews(store, lane, read.map, sim);
    const built = await sim.queue.run(() => buildAndInstall(store.dir, lane, read.map, sim));
    const flows = await captureFlows(store, lane, read.map, sim);
    return {
      frames: previews.frames.length + flows.frames.length, problems: [...previews.problems, ...flows.problems],
      ...(built ? { buildSeconds: built.seconds } : {}), seconds: Math.round((Date.now() - started) / 1000),
    };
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
      .catch((error) => console.error(`${new Date().toISOString()} capture after version ${op.version.n} failed: ${error instanceof Error ? error.message : error}`))
      .finally(() => recapturing.delete(lane.id));
  });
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
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, seq: store.state.seq, lanes: Object.keys(store.state.lanes).length });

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
      if (req.method === 'GET' && url.pathname === '/tools/context') return json(res, 200, lanes.context(url.searchParams.get('thread') ?? ''));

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
        const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) =>
          execFile('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', store.imagePath(hash)!], (error, out) => (error ? reject(error) : resolve({ stdout: out }))));
        const width = Number(/pixelWidth: (\d+)/.exec(stdout)?.[1]), height = Number(/pixelHeight: (\d+)/.exec(stdout)?.[1]);
        if (!width || !height) throw new Error('The picture could not be read.');
        return json(res, 200, { hash, width, height });
      }

      // The canvas's side: stored images. The log itself goes over the WebSocket.
      const image = /^\/images\/([0-9a-f]{32})$/.exec(url.pathname);
      if (req.method === 'GET' && image) {
        const path = await imageFile(store, image[1]!, Number(url.searchParams.get('w')) || undefined);
        if (!path) return void res.writeHead(404).end();
        res.writeHead(200, { 'content-type': path.endsWith('.jpg') ? 'image/jpeg' : 'image/png', 'cache-control': 'private, max-age=31536000, immutable' });
        return void res.end(readFileSync(path));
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
    if (url.pathname !== '/sync' || !allowed(req)) return void socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => serve(ws));
  });

  function serve(ws: WebSocket): void {
    const send = (message: ServerMessage) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(message));
    let unsubscribe: (() => void) | undefined;
    ws.on('message', (raw) => {
      const message = parseClientMessage(String(raw));
      if (!message) return;
      if (message.t === 'hello') {
        unsubscribe?.();
        send({ t: 'welcome', canvasId: 'local', head: store.state.seq, logId: store.logId });
        const missed = store.since(message.since);
        if (missed.length) send({ t: 'entries', entries: missed });
        unsubscribe = store.subscribe((entry: LogEntry) => send({ t: 'entries', entries: [entry] }));
        return;
      }
      const op = admit(message.op, store.state, me, (hash) => store.imagePath(hash) !== undefined);
      if (typeof op === 'string') return void send({ t: 'reject', id: message.id, reason: op });
      send({ t: 'ack', id: message.id, seq: store.append(me, op).seq });
    });
    ws.on('close', () => unsubscribe?.());
  }

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, '127.0.0.1', () => resolve());
  });
  const address = http.address();
  if (address && typeof address === 'object') port = address.port; // Port 0 in tests: use what the system gave.

  return {
    port, store, lanes, me,
    close: () =>
      new Promise<void>((resolve) => {
        for (const ws of sockets.clients) ws.terminate();
        sockets.close();
        http.closeAllConnections();
        http.close(() => {
          store.close();
          resolve();
        });
      }),
  };
}

/**
 * Checks an op proposed by a canvas and rebuilds it from the parts a person may set.
 * The author, the time and the tags are ours to decide, never the sender's. Returns the op to append, or why not.
 */
export function admit(proposed: Op, state: CanvasState, me: Actor, hasImage: (hash: string) => boolean = () => false): Op | string {
  if (!mayPropose(proposed)) return 'A canvas cannot send this.';
  const now = Date.now();
  const idOk = (id: unknown): id is string => typeof id === 'string' && /^[a-z]{1,8}_[A-Za-z0-9]{6,40}$/.test(id);
  const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() && value.length <= 4000 ? value.trim() : undefined);

  switch (proposed.type) {
    case 'thread.opened': {
      const body = text(proposed.comment?.text);
      const anchor = anchorOf(proposed.thread?.anchor, state);
      if (!idOk(proposed.thread?.id) || !idOk(proposed.comment?.id) || state.threads[proposed.thread.id] || state.comments[proposed.comment.id]) return 'Bad or reused id.';
      if (!body) return 'A comment needs text, at most 4000 characters.';
      if (!anchor) return 'The comment is not attached to a known lane.';
      const versionId = state.laneVersions[anchor.laneId]?.at(-1);
      // Drawings the comment is about: only ones that exist, and not more than a handful.
      const drawn = Array.isArray(proposed.thread.strokes) ? proposed.thread.strokes.filter((id): id is string => typeof id === 'string' && !!state.strokes[id]).slice(0, 20) : [];
      return {
        type: 'thread.opened',
        thread: { id: proposed.thread.id, anchor, status: 'open', ...(versionId ? { versionId } : {}), ...(drawn.length ? { strokes: drawn } : {}), createdAt: now },
        comment: { id: proposed.comment.id, threadId: proposed.thread.id, author: me, text: body, mentions: parseMentions(body), createdAt: now },
      };
    }
    case 'comment.added': {
      const body = text(proposed.comment?.text);
      if (!idOk(proposed.comment?.id) || state.comments[proposed.comment.id]) return 'Bad or reused id.';
      if (!state.threads[proposed.comment.threadId]) return 'There is no such thread.';
      if (!body) return 'A comment needs text, at most 4000 characters.';
      return { type: 'comment.added', comment: { id: proposed.comment.id, threadId: proposed.comment.threadId, author: me, text: body, mentions: parseMentions(body), createdAt: now } };
    }
    case 'thread.resolved':
    case 'thread.reopened':
      return state.threads[proposed.threadId] ? { type: proposed.type, threadId: proposed.threadId } : 'There is no such thread.';
    case 'thread.released':
      return state.threads[proposed.threadId] ? { type: 'thread.released', threadId: proposed.threadId, released: proposed.released === true } : 'There is no such thread.';
    case 'stroke.added': {
      const s = proposed.stroke;
      const anchor = anchorOf(s?.anchor, state);
      if (!idOk(s?.id) || state.strokes[s.id]) return 'Bad or reused id.';
      if (!anchor) return 'The drawing is not attached to a known lane.';
      if (!Array.isArray(s.points) || s.points.length < 1 || s.points.length > 5000) return 'A drawing needs 1 to 5000 points.';
      const points = s.points.map((p) => [Number(p?.[0]), Number(p?.[1]), Number(p?.[2] ?? 0.5)] as [number, number, number]);
      if (points.some((p) => p.some((n) => !Number.isFinite(n)))) return 'A drawing has a point that is not a number.';
      if (typeof s.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(s.color)) return 'The colour must look like #rrggbb.';
      const width = Number(s.width);
      if (!(width >= 0.5 && width <= 40)) return 'The width must be between 0.5 and 40.';
      return { type: 'stroke.added', stroke: { id: s.id, anchor, points, color: s.color.toLowerCase(), width, author: me, createdAt: now } };
    }
    case 'stroke.removed':
      return state.strokes[proposed.strokeId] ? { type: 'stroke.removed', strokeId: proposed.strokeId } : 'There is no such drawing.';
    case 'media.added': {
      const m = proposed.media;
      if (!idOk(m?.id) || state.media[m.id]) return 'Bad or reused id.';
      if (typeof m.laneId !== 'string' || !state.lanes[m.laneId]) return 'The picture is not attached to a known lane.';
      const place = m.place as unknown as Record<string, unknown> | undefined;
      if (!place || !['grid', 'flows', 'map', 'play'].includes(String(place.view)) || ![place.x, place.y, place.width].every((n) => Number.isFinite(n)) || !((place.width as number) > 0)) return 'The picture needs a place: a view, x, y and a width.';
      const image = m.image as unknown as Record<string, unknown> | undefined;
      if (!image || typeof image.hash !== 'string' || !hasImage(image.hash)) return 'Upload the picture first: its hash is not known here.';
      if (![image.width, image.height, image.scale].every((n) => Number.isFinite(n) && (n as number) > 0)) return 'The picture needs its width, height and scale.';
      return {
        type: 'media.added',
        media: {
          id: m.id, laneId: m.laneId, place: { view: place.view as 'grid', x: place.x as number, y: place.y as number, width: place.width as number },
          image: { hash: image.hash, width: image.width as number, height: image.height as number, scale: image.scale as number }, author: me, createdAt: now,
        },
      };
    }
    case 'media.removed':
      return state.media[proposed.mediaId] ? { type: 'media.removed', mediaId: proposed.mediaId } : 'There is no such picture.';
    default:
      return 'A canvas cannot send this.';
  }
}

/** Keeps only the anchor fields we know, and only for a lane that exists. */
function anchorOf(input: unknown, state: CanvasState): Anchor | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const a = input as Record<string, unknown>;
  if (typeof a.laneId !== 'string' || !state.lanes[a.laneId]) return undefined;
  const short = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : undefined);
  const anchor: Anchor = { laneId: a.laneId };
  const screenId = short(a.screenId), stateId = short(a.stateId), element = short(a.element);
  if (screenId) anchor.screenId = screenId;
  if (stateId) anchor.stateId = stateId;
  if (element) anchor.element = element;
  const flowId = short(a.flowId);
  if (flowId && Number.isInteger(a.stepIndex) && (a.stepIndex as number) >= 0) {
    anchor.flowId = flowId;
    anchor.stepIndex = a.stepIndex as number;
  }
  const place = a.place as Record<string, unknown> | undefined;
  if (place && ['grid', 'flows', 'map', 'play'].includes(String(place.view)) && Number.isFinite(place.x) && Number.isFinite(place.y)) {
    anchor.place = { view: place.view as 'grid', x: place.x as number, y: place.y as number };
  }
  return anchor;
}

/** The stored image, or a narrower copy of it made once and kept. */
async function imageFile(store: Store, hash: string, width?: number): Promise<string | undefined> {
  const original = store.imagePath(hash);
  if (!original || !width || !original.endsWith('.png')) return original;
  const bucket = thumbnailWidths.find((w) => w >= width);
  if (!bucket || bucket >= readFileSync(original).readUInt32BE(16)) return original; // PNG width sits at byte 16.
  const dir = join(store.dir, 'images', 'scaled');
  const scaled = join(dir, `${hash}@${bucket}.png`);
  if (existsSync(scaled)) return scaled;
  mkdirSync(dir, { recursive: true });
  const made = await new Promise<boolean>((resolve) => execFile('sips', ['--resampleWidth', String(bucket), original, '--out', scaled], (error) => resolve(!error)));
  return made ? scaled : original;
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.map': 'application/json',
};

/** Serves a file of the built canvas, or its index for any path that is not a file. False when there is no build. */
function serveCanvas(dir: string, pathname: string, res: ServerResponse): boolean {
  const index = join(dir, 'index.html');
  if (!existsSync(index)) return false;
  if (/^\/(images|tools|hooks|wait|sync|lanes|capture|health)(\/|$)/.test(pathname)) return false; // Ours: a miss there is a 404.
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
