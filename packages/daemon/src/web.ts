const appearanceScript = readFileSync(new URL('./web-appearance.js', import.meta.url), 'utf8');
// One origin per local project. The preview owns no daemon API and only proxies a configured loopback server.
import { createServer, request, type Server } from 'node:http';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { readFileSync, openSync, closeSync, mkdirSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { mapPathProblems, type Lane } from '@avec/protocol';
import { readMap } from './capture/flows.ts';
import { discoverWebPages, type DiscoveryResult } from './web-catalog.ts';
import { syncWebRoutes } from './routes.ts';
import type { IncomingHttpHeaders } from 'node:http';

/**
 * What of a browser's request reaches the project's server through the preview. The canvas and the preview are both
 * on 127.0.0.1, and a browser sends a host's cookies to every port, so Avec's own (its owner key, the pane's key) would
 * reach whatever is proxied: the project's code, a friend's change, or anything listening on that port. Avec's cookies
 * and headers are taken out; an Authorization header goes only if it is not one of Avec's keys. Everything else the
 * app's own pages send (its cookies, its own headers) goes as it came.
 */
export function forwardedHeaders(headers: IncomingHttpHeaders, target: URL, secrets: readonly string[] = []): IncomingHttpHeaders {
  const out: IncomingHttpHeaders = {};
  const avec = (value: string) => secrets.some((s) => s && value.includes(s));
  for (const [name, value] of Object.entries(headers)) {
    const n = name.toLowerCase();
    if (value === undefined || n.startsWith('x-avec-') || n === 'content-length' || n === 'host') continue;
    if (n === 'cookie') {
      const kept = String(value).split(';').map((c) => c.trim()).filter((c) => c && !isAvecCookie(c.split('=')[0]!.trim()) && !avec(c));
      if (kept.length) out.cookie = kept.join('; ');
      continue;
    }
    if ((n === 'authorization' || n === 'proxy-authorization') && avec(String(value))) continue;
    out[n] = value;
  }
  out.host = target.host;
  out['accept-encoding'] = 'identity';
  if (out.origin) out.origin = target.origin;
  return out;
}

const run = promisify(execFile);

/**
 * The processes listening on a local TCP port, each with its process group (lsof and ps, which ship with macOS). One
 * this user cannot see (another user's) is not listed, so it never counts as Avec's.
 */
export async function listenersOn(port: number): Promise<{ pid: number; pgid: number }[]> {
  let pids: number[];
  try {
    const { stdout } = await run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], { timeout: 5000 });
    pids = [...new Set(stdout.split('\n').filter((l) => l.startsWith('p')).map((l) => Number(l.slice(1))).filter((n) => n > 0))];
  } catch { return []; } // lsof exits 1 when nothing listens.
  if (!pids.length) return [];
  try {
    const { stdout } = await run('/bin/ps', ['-o', 'pid=,pgid=', '-p', pids.join(',')], { timeout: 5000 });
    return stdout.split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter(([pid, pgid]) => pid! > 0 && pgid! > 0).map(([pid, pgid]) => ({ pid: pid!, pgid: pgid! }));
  } catch { return []; }
}

/** Whether what listens on the port is the server Avec started, in that server's own process group, and nothing else. */
export async function listensAsStarted(child: ChildProcess, port: number): Promise<boolean> {
  if (!child.pid || child.exitCode !== null) return false;
  const listeners = await listenersOn(port);
  return listeners.length > 0 && listeners.every((l) => l.pgid === child.pid);
}

/** Vite moves to the next free port when its own is taken; told `--strictPort`, it stops instead. */
export function strictPort(argv: readonly string[]): string[] {
  const vite = argv.slice(0, 4).some((a) => /^vite(\.js|\.mjs)?$/.test(basename(a)));
  return vite && !argv.some((a) => /^--strict-?port\b/i.test(a)) ? [...argv, '--strictPort'] : [...argv];
}

const NOT_OURS = (target: URL) => `Something other than the server Avec started is listening on port ${target.port || '80'}, so the preview was stopped. Stop that process, or have the project's server keep its port (for Vite, --strictPort), then start the preview again.`;

/** Avec's own cookie names: never sent to a project, never set by one. */
export function isAvecCookie(name: string): boolean {
  return /^avec[_-]/i.test(name.trim());
}

/** A project's cookies as the preview passes them on: one named like Avec's is dropped (it would replace the owner's). */
export function previewCookies(setCookie: readonly string[]): string[] {
  return setCookie.filter((c) => !isAvecCookie(c.split('=')[0] ?? '')).map((c) => c.replace(/;\s*Domain=[^;]+/ig, ''));
}
const bridge = readFileSync(new URL('./web-bridge.js', import.meta.url), 'utf8');
/** A guarded project whose copy's map has no command: its server would be the owner's own, not one from the copy (runs.ts `OWN_SERVER_LINE`). */
export const OWN_SERVER_GUARDED = 'This project uses your own dev server. While guarded Avec does not show it.';
interface Preview { origin: string; target: string; proxy: Server; sockets: WebSocketServer; child?: ChildProcess; note?: string; discovery?: Omit<DiscoveryResult,'pages'> & {added:number}; scanning?: boolean; abort?: AbortController; scan?: Promise<void> }
export class WebProjects {
  #running = new Map<string, Preview>();
  #starting = new Map<string, Promise<object>>();
  readonly home: string;
  readonly parents: () => string[];
  readonly onDiscovered: (lane:Lane)=>void;
  constructor(home: string, parents: () => string[], onDiscovered: (lane:Lane)=>void = ()=>{}) { this.home = home; this.parents = parents; this.onDiscovered=onDiscovered; }
  /** Told when a preview's own dev server exits by itself (its pages kept open for hot reload close then). */
  onServerExit?: (laneId: string) => void;
  /** The lanes whose preview runs now: an update starts them again after the switch. */
  runningLanes(): string[] { return [...this.#running.keys()]; }
  status(lane: Lane) {
    const running = this.#running.get(lane.id), config = readMap(lane.repoRoot);
    return { configured: !!(config && !('problems' in config) && config.map.app.web), running: !!running, origin: running?.origin, target: running?.target, note: running?.note, discovery: running?.discovery, scanning: running?.scanning ?? false };
  }
  async discover(lane:Lane): Promise<void> {
    const running=this.#running.get(lane.id), read=readMap(lane.repoRoot);
    if (!running || !read || 'problems' in read || !read.map.app.web) return;
    if (running.scan) return running.scan;
    running.scanning=true; running.abort=new AbortController();
    running.scan=(async()=> {
      try {
        const {pages,...result}=await discoverWebPages(lane.repoRoot,read.map,running.abort!.signal);
        if (running.abort?.signal.aborted) return;
        const added=syncWebRoutes(lane.repoRoot,pages,result.navigation);
        running.discovery={...result,added};this.onDiscovered(lane);
      } catch { if (!running.abort?.signal.aborted) running.note='Page discovery could not finish. Try discovering pages again.'; }
      finally {running.scanning=false;running.scan=undefined;}
    })();
    return running.scan;
  }
  /** Whether the lane's preview is starting now. */
  starting(laneId: string): boolean { return this.#starting.has(laneId); }
  /** Builds of the lane running now, stopped by a hold (runs.ts). */
  #builds = new Map<string, Set<ChildProcess>>();
  /** Stops counted per lane: a build or server about to start after one does not start. */
  #stops = new Map<string, number>();
  stopBuilds(laneId: string): void { this.#stops.set(laneId, (this.#stops.get(laneId) ?? 0) + 1); for (const child of this.#builds.get(laneId) ?? []) this.#kill(child); }
  /**
   * Where a process on the lane's code starts (runs.ts `exec`): `start` is given the folder, the live one or Avec's
   * private copy while the project is guarded, and throws to stop it.
   */
  exec: <T>(lane: Lane, start: (root: string, keep: (child: ChildProcess) => void) => T | Promise<T>) => Promise<T> = async (lane, start) => start(lane.repoRoot, () => {});
  /**
   * Refuses a command that would read or run something outside the folder it starts in (runs.ts `checkCommand`):
   * the live folder by full path while building from the copy, Avec's folder, another project. Throws to refuse.
   */
  checkCommand: (lane: Lane, root: string, argv: readonly string[]) => void = () => {};
  /**
   * Whether the project is guarded (runs.ts): then only a server Avec starts from the approved copy is shown, at the
   * origin the copy's map names; the owner's own dev server, or anything already listening there, never is.
   */
  guarded: (lane: Lane) => boolean = () => false;
  /** Avec's own keys (the owner's, the pane's, the agents'): never passed on to a project's server. */
  secrets: () => readonly string[] = () => [];
  /** The map that decides what runs in `root`: the live one when it is the project's own folder, else the copy's. */
  #mapIn(lane: Lane, root: string, live: ReturnType<typeof readMap>) {
    const read = root === lane.repoRoot ? live : readMap(root);
    if (!read || 'problems' in read || !read.map.app.web) throw Error(read && 'problems' in read ? read.problems.join(' ') : 'Configure app.web in .avec/map.json first.');
    // From Avec's copy (a guarded project): every path the map names stays in it.
    const paths = root === lane.repoRoot ? [] : mapPathProblems(read.map);
    if (paths.length) throw Error(paths.join(' '));
    return read.map.app.web;
  }
  start(lane: Lane): Promise<object> {
    const pending = this.#starting.get(lane.id);
    if (pending) return pending;
    const task = this.#start(lane).finally(() => this.#starting.delete(lane.id));
    this.#starting.set(lane.id, task); return task;
  }
  async #start(lane: Lane): Promise<object> {
    if (this.#running.has(lane.id)) return this.status(lane);
    const read = readMap(lane.repoRoot);
    if (!read || 'problems' in read || !read.map.app.web) throw Error(read && 'problems' in read ? read.problems.join(' ') : 'Configure app.web in .avec/map.json first.');
    let config = read.map.app.web, target = new URL(config.origin);
    if (this.parents().includes(target.origin)) throw Error('The web origin must be your app server, not Avec.');
    const cwd = resolve(lane.repoRoot, config.cwd ?? '.');
    if (relative(lane.repoRoot, cwd).startsWith('..')) throw Error('Web working directory must stay in the project.');
    let child: ChildProcess | undefined;
    // A slow/data-dependent homepage must not make an already listening dev server look absent.
    // Functional readiness is checked separately by the project's read-only data checks.
    const reachable = () => new Promise<boolean>(resolve => {
      const socket=createConnection({host:target.hostname.replace(/^\[|\]$/g,''),port:Number(target.port)||80});
      const finish=(ok:boolean)=>{socket.destroy();resolve(ok);};
      socket.setTimeout(1500);socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));socket.once('timeout',()=>finish(false));
    });
    // Guarded: what listens at the live map's origin says nothing; the copy decides, inside the gate (below).
    const guarded = this.guarded(lane);
    const existing = guarded ? false : await reachable();
    if (existing && config.command) throw Error(`Port ${target.port || '80'} is already in use. Stop that server or omit app.web.command to explicitly use the existing server.`);
    if (!existing) {
      if (!config.command && !guarded) throw Error(`Start the project server at ${target.origin}, or add app.web.command to its map.`);
      mkdirSync(join(this.home, 'web'), { recursive: true });
      const log = openSync(join(this.home, 'web', `${lane.id}.log`), 'a');
      const stops = this.#stops.get(lane.id) ?? 0;
      try {
        // What runs, where, and what it serves are read from the folder the gate hands over, as it is at that moment:
        // while guarded, the copy whose tree the owner approved, never the live map a chat may be editing.
        child = await this.exec(lane, async (root, keep) => {
          if ((this.#stops.get(lane.id) ?? 0) !== stops) throw Error('The preview was stopped: the project is guarded.');
          const inner = this.#mapIn(lane, root, read);
          if (!inner.command && root !== lane.repoRoot) throw Error(OWN_SERVER_GUARDED);
          if (!inner.command) throw Error(`Start the project server at ${inner.origin}, or add app.web.command to its map.`);
          if (root !== lane.repoRoot) {
            // From the copy: the origin is the copy's, and nothing may be listening there already (a server Avec did
            // not start from the copy would be shown as the approved one).
            target = new URL(inner.origin);
            if (this.parents().includes(target.origin)) throw Error('The web origin must be your app server, not Avec.');
            if (await reachable()) throw Error(`Port ${target.port || '80'} is already in use. While the project is guarded Avec shows only a server it starts from the approved project: stop that server.`);
          }
          const at = resolve(root, inner.cwd ?? '.');
          if (relative(root, at).startsWith('..')) throw Error('Web working directory must stay in the project.');
          this.checkCommand(lane, root, inner.command);
          const argv = strictPort(inner.command);
          const started = spawn(argv[0]!, argv.slice(1), { cwd: at, stdio: ['ignore', log, log], detached: true, env: { ...process.env, HOST: '127.0.0.1' } });
          keep(started);
          config = inner;
          target = new URL(inner.origin);
          return started;
        });
      } finally { closeSync(log); }
      let failed: Error | undefined; child.once('error', e => { failed = e; });
      const deadline = Date.now() + 60_000;
      while (!(await reachable())) {
        if (failed || child.exitCode !== null || child.signalCode !== null || Date.now() > deadline) { this.#kill(child); throw Error(failed?.message ?? `The web server did not become ready. See web/${lane.id}.log in the Avec data folder.`); }
        await new Promise(r => setTimeout(r, 200));
      }
      // What answers must be what Avec started: a server that moved to another port while something else holds this
      // one would have that something shown (and captured) as the project.
      if (!(await listensAsStarted(child, Number(target.port) || 80))) { this.#kill(child); throw Error(NOT_OURS(target)); }
    }
    const parents = this.parents();
    const sockets = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
    const nonce = randomBytes(16).toString('base64');
    const proxy = createServer((req, res) => {
      if (!req.url?.startsWith('/') || req.url.startsWith('//') || /[\\\r\n]/.test(req.url)) { res.writeHead(400).end(); return; }
      if (!req.headers.host || !/^127\.0\.0\.1:\d+$/.test(req.headers.host)) { res.writeHead(403).end(); return; }
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}` && !parents.includes(req.headers.origin)) { res.writeHead(403).end(); return; }
      if (req.url === '/__avec_appearance.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(appearanceScript); return; }
      if (req.url === '/__avec_bridge.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(bridge); return; }
      const headers = forwardedHeaders(req.headers, target, this.secrets());
      const upstream = request(target, { path: req.url, method: req.method, headers }, incoming => {
        const h = { ...incoming.headers };
        delete h['x-frame-options']; delete h['content-length'];
        if (h.location?.startsWith(target.origin)) h.location = h.location.slice(target.origin.length) || '/';
        if (h['set-cookie']) h['set-cookie'] = previewCookies(h['set-cookie']);
        const html = String(h['content-type']).includes('text/html');
        const policy = typeof h['content-security-policy'] === 'string' ? h['content-security-policy'] : '';
        const directives = policy.split(';');
        if (html && !directives.some(d => /^\s*script-src\s/.test(d)) && directives.some(d => /^\s*default-src\s/.test(d))) directives.push((directives.find(d => /^\s*default-src\s/.test(d))!).replace('default-src', 'script-src'));
        h['content-security-policy'] = directives.map(v => v.trim()).filter(v => v && !v.startsWith('frame-ancestors')).map(v => html && /^script-src(?:-elem)?\s/.test(v) ? `${v} 'nonce-${nonce}'` : v).concat(`frame-ancestors ${parents.join(' ')}`).join('; ');
        if (!html) { res.writeHead(incoming.statusCode ?? 502, h); incoming.pipe(res); return; }
        h['cache-control'] = 'no-store'; delete h.etag;
        const chunks: Buffer[] = []; let bytes = 0;
        incoming.on('data', chunk => { bytes += chunk.length; if (bytes > 20 * 1024 * 1024) { upstream.destroy(); res.writeHead(502).end('Preview page is too large.'); } else chunks.push(chunk); });
        incoming.on('end', () => {
          if (res.writableEnded) return;
          const script = `<script nonce="${nonce}" src="/__avec_bridge.js" data-parents='${JSON.stringify(parents).replace(/'/g, '&#39;')}'></script>`;
          const theme = `<script nonce="${nonce}" src="/__avec_appearance.js" data-theme='${JSON.stringify(config.theme ?? {}).replace(/'/g, '&#39;')}'></script>`;
          const raw = Buffer.concat(chunks).toString('utf8');
          const body = /<head[^>]*>/i.test(raw) ? raw.replace(/<head[^>]*>/i, head => head + theme) : theme + raw;
          res.writeHead(incoming.statusCode ?? 502, h).end(body.includes('</head>') ? body.replace('</head>', `${script}</head>`) : script + body);
        });
      });
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }); res.end('The project server is unavailable. Restart it from Avec.'); });
      upstream.setTimeout(90_000, () => upstream.destroy(Error('Preview timed out')));
      res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
      req.pipe(upstream);
    });
    proxy.on('upgrade', (req, socket, head) => {
      if (!req.url?.startsWith('/') || req.url.startsWith('//') || /[\\\r\n]/.test(req.url)) { socket.destroy(); return; }
      const host = req.headers.host;
      if (!host || !/^127\.0\.0\.1:\d+$/.test(host) || (req.headers.origin && req.headers.origin !== `http://${host}`)) { socket.destroy(); return; }
      sockets.handleUpgrade(req, socket, head, client => {
        const dest = new URL(req.url ?? '/', target); dest.protocol = 'ws:';
        const protocols = req.headers['sec-websocket-protocol']?.split(',').map(s => s.trim());
        const remote = new WebSocket(dest, protocols, { origin: target.origin });
        const pending: { data: Buffer; binary: boolean }[] = [];
        client.on('message', (data, binary) => { if (remote.readyState === WebSocket.OPEN) remote.send(data, { binary }); else if (pending.length < 64 && pending.reduce((n, p) => n + p.data.length, 0) + (data as Buffer).length < 1_000_000) pending.push({ data: data as Buffer, binary }); else client.close(1009); });
        remote.on('open', () => { for (const m of pending) remote.send(m.data, { binary: m.binary }); pending.length = 0; });
        remote.on('message', (data, binary) => { if (client.readyState === WebSocket.OPEN) client.send(data, { binary }); });
        client.on('close', () => remote.terminate()); remote.on('close', () => client.close());
        client.on('error', () => remote.terminate()); remote.on('error', () => client.close());
      });
    });
    try { await new Promise<void>((ok, fail) => { proxy.once('error', fail); proxy.listen(0, '127.0.0.1', ok); }); }
    catch (e) { this.#kill(child); throw e; }
    const port = (proxy.address() as { port: number }).port;
    const preview: Preview = { origin: `http://127.0.0.1:${port}`, target: target.origin, proxy, sockets, ...(child ? { child } : {}) };
    child?.once('exit', () => { preview.note = 'The web process stopped. Restart the preview.'; this.onServerExit?.(lane.id); });
    this.#running.set(lane.id, preview);
    void this.discover(lane);
    return this.status(lane);
  }
  async build(lane: Lane) {
    const read = readMap(lane.repoRoot);
    if (!read || 'problems' in read || !read.map.app.web?.build) return { ok: false, errors: 'Set app.web.build to the project’s build command in .avec/map.json.' };
    const started = Date.now();
    const stops = this.#stops.get(lane.id) ?? 0;
    return this.exec(lane, (root, keep) => new Promise<{ ok: boolean; seconds: number; errors?: string }>(resolveResult => {
      if ((this.#stops.get(lane.id) ?? 0) !== stops) return resolveResult({ ok: false, seconds: 0, errors: 'The build was stopped: the project is guarded.' });
      // The command and its folder from the folder the gate handed over (the approved copy, while guarded).
      const config = this.#mapIn(lane, root, read), args = config.build;
      if (!args) return resolveResult({ ok: false, seconds: 0, errors: 'Set app.web.build to the project’s build command in .avec/map.json.' });
      const at = resolve(root, config.cwd ?? '.');
      if (relative(root, at).startsWith('..')) return resolveResult({ ok: false, seconds: 0, errors: 'Web working directory must stay in the project.' });
      this.checkCommand(lane, root, args);
      const child = spawn(args[0]!, args.slice(1), { cwd: at, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      keep(child);
      const builds = this.#builds.get(lane.id) ?? new Set();
      this.#builds.set(lane.id, builds.add(child));
      child.once('exit', () => builds.delete(child)); child.once('error', () => builds.delete(child));
      let output = ''; const readOutput = (b: Buffer) => { output = (output + b.toString()).slice(-8000); };
      child.stdout.on('data', readOutput); child.stderr.on('data', readOutput);
      const timer = setTimeout(() => child.kill('SIGTERM'), 300_000);
      child.once('error', e => { clearTimeout(timer); resolveResult({ ok: false, seconds: 0, errors: e.message }); });
      child.once('exit', code => { clearTimeout(timer); resolveResult({ ok: code === 0, seconds: (Date.now() - started) / 1000, ...(code !== 0 ? { errors: output || 'Build stopped.' } : {}) }); });
    })).catch((error: unknown) => ({ ok: false, seconds: 0, errors: error instanceof Error ? error.message : String(error) }));
  }
  /**
   * Before a capture: the preview Avec started is still what listens on its port. If not, it is stopped and the capture
   * refused. A preview of the owner's own server (no command, not guarded) has nothing of Avec's to check.
   */
  async verify(laneId: string): Promise<void> {
    const p = this.#running.get(laneId);
    if (!p?.child) return;
    const target = new URL(p.target);
    if (await listensAsStarted(p.child, Number(target.port) || 80)) return;
    await this.stop(laneId);
    throw Error(NOT_OURS(target));
  }

  async stop(laneId: string) {
    const pending = this.#starting.get(laneId); if (pending) await pending.catch(() => {});
    const p = this.#running.get(laneId); if (!p) return;
    p.abort?.abort();await p.scan;
    this.#running.delete(laneId); this.#kill(p.child);
    for (const ws of p.sockets.clients) ws.terminate(); p.sockets.close(); p.proxy.closeAllConnections();
    await new Promise<void>(resolve => p.proxy.close(() => resolve()));
  }
  #kill(child?: ChildProcess) { if (!child?.pid || child.exitCode !== null) return; try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); } }
  async close() { await Promise.allSettled([...new Set([...this.#running.keys(), ...this.#starting.keys()])].map(id => this.stop(id))); }
}
