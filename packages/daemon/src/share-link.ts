// Local-only linking coordinator. Device and host credentials never go to the canvas page.
import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { readShareConfig, type ShareConfig } from './share.ts';
import { repoClaim } from './git.ts';

export type LinkState =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | { phase: 'waiting'; url: string; expires: number; oldLinkOpen?: true }
  | { phase: 'linked' }
  | { phase: 'error'; problem: string };

export class ShareLink {
  laneId?: string;
  state: LinkState = { phase: 'idle' };
  #abort?: AbortController;
  #canvas: string | undefined;
  #repoRoot: string | undefined;
  #own = false;
  private home: string; private rooms: string; private activate: (config: ShareConfig) => void;
  private request: typeof fetch; private interval: number;
  constructor(home: string, rooms: string, activate: (config: ShareConfig) => void, request: typeof fetch = fetch, interval = 2000) {
    this.home = home; this.rooms = rooms; this.activate = activate; this.request = request; this.interval = interval;
    // Links given up before a restart are closed in the background.
    this.#closeOld();
  }

  /** Whether a link this Mac gave up is still open in the room, as last tried. */
  #oldLinkOpen = false;
  #closing: Promise<void> | undefined;
  #closeAgain = false;
  /** Closes kept links in the background, one try at a time: never on the way of a share. */
  #closeOld(): Promise<void> {
    // One kept while a try is out: tried again right after it.
    if (this.#closing) { this.#closeAgain = true; return this.#closing; }
    if (!readUnlinks(this.home).length) { this.#oldLinkOpen = false; return Promise.resolve(); }
    const closing = this.#closing = flushUnlinks(this.home, this.request).then((left) => {
      this.#oldLinkOpen = left > 0;
      if (this.state.phase === 'waiting') this.state = { ...this.state, ...(left ? { oldLinkOpen: true as const } : { oldLinkOpen: undefined }) };
    }, () => undefined).finally(() => {
      if (this.#closing === closing) this.#closing = undefined;
      if (this.#closeAgain) { this.#closeAgain = false; void this.#closeOld(); }
    });
    return closing;
  }
  /** Tries the kept links again now (a lane waits on one to move over, server.ts `settleMoves`). */
  retryClose(): Promise<void> { return this.#closeOld(); }
  /** For tests: the background close in flight, if any. */
  get closingOld(): Promise<void> { return this.#closing ?? Promise.resolve(); }

  /**
   * `canvas`: the one the project's committed file names, suggested on the approve page. `repoRoot`: the project's
   * checkout, whose repository goes with the ask (the room checks it on approval). `own`: to a new canvas of its own.
   * `old`: the link `own` replaces, closed in the room before the new one is asked for (kept to close later if the
   * room cannot be reached, so its token is never simply dropped while the room still honours it).
   */
  start(laneId: string, canvas?: string, repoRoot?: string, own = false, old?: ShareConfig): void {
    if (old) keepUnlink(this.home, old);
    void this.#closeOld();
    // Already asking for this project: asked again the same way, it goes on; asked for its own canvas, it asks anew.
    if ((this.state.phase === 'starting' || this.state.phase === 'waiting') && (this.laneId !== laneId || this.#own || !own)) return;
    this.cancel();
    this.laneId = laneId;
    this.#canvas = own ? undefined : canvas;
    this.#repoRoot = repoRoot;
    this.#own = own;
    const abort = this.#abort = new AbortController();
    this.state = { phase: 'starting' };
    void this.#run(abort).catch(error => {
      if (!abort.signal.aborted) this.state = { phase: 'error', problem: error instanceof Error ? error.message : 'Sharing could not start.' };
    });
  }
  cancel(): void { this.#abort?.abort(); this.state = { phase: 'idle' }; }

  async #run(abort: AbortController): Promise<void> {
    const origin = new URL(this.rooms).origin;
    const ask = (path: string, body: unknown) => this.request(origin + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]), redirect: 'error',
    });
    const repo = this.#repoRoot ? await repoClaim(this.#repoRoot) : undefined;
    const started = await ask('/api/link/start', { name: hostname().replace(/\.local$/, ''), ...(repo ? { repo } : {}) });
    if (!started.ok) throw Error(`Sharing could not start (${started.status}). Try again.`);
    const link = await started.json() as { device: string; url: string; expires: number };
    if (typeof link.device !== 'string' || !Number.isFinite(link.expires) || new URL(link.url).origin !== origin) throw Error('The sharing service returned an invalid link.');
    if (abort.signal.aborted) return;
    const url = new URL(link.url);
    if (this.#canvas) url.searchParams.set('canvas', this.#canvas);
    if (this.#own) url.searchParams.set('new', '1');
    this.state = { phase: 'waiting', url: url.href, expires: link.expires, ...(this.#oldLinkOpen && readUnlinks(this.home).length ? { oldLinkOpen: true as const } : {}) };
    while (Date.now() < link.expires) {
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); abort.signal.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, this.interval); timer.unref();
        abort.signal.addEventListener('abort', done, { once: true });
      });
      if (abort.signal.aborted) return;
      const answer = await ask('/api/link/collect', { device: link.device });
      if (answer.status === 202) continue;
      if (answer.status !== 200) throw Error('This sharing link expired or was already used. Try again.');
      const linked = await answer.json() as { host: string; token: string; canvas: string };
      if (![linked.host, linked.token, linked.canvas].every(v => typeof v === 'string' && v.length > 0)) throw Error('The sharing service returned an incomplete connection.');
      if (abort.signal.aborted) return;
      const config = { laneId: this.laneId!, url: origin, canvasId: linked.canvas, host: linked.host, token: linked.token };
      saveShareConfig(this.home, config);
      this.activate(config);
      this.state = { phase: 'linked' };
      return;
    }
    throw Error('The sharing link expired. Try again.');
  }
  pause(config: ShareConfig): void { this.cancel(); saveShareConfig(this.home, { ...config, paused: true }); }
}

export function saveShareConfig(home: string, config: ShareConfig): void {
  for (const name of ['share.json', ...(config.laneId ? [`share-${config.laneId}.json`] : [])]) {
    const file = join(home, name), temp = file + '.tmp';
    writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600 });
    chmodSync(temp, 0o600); renameSync(temp, file);
  }
}
/** Forgets a project's saved link, so it is not resumed: it goes to a canvas of its own next (`start` with `own`). */
export function forgetShareConfig(home: string, laneId: string): void {
  for (const name of [`share-${laneId}.json`, 'share.json']) {
    const file = join(home, name);
    try { if ((JSON.parse(readFileSync(file, 'utf8')) as ShareConfig).laneId === laneId) rmSync(file); } catch { /* None kept. */ }
  }
}

/** Links this Mac gave up but the room may still honour: closed with their own token when the room can be reached. */
const UNLINK = 'unlink-pending.json';
/** Kept this long at most: a link the room has not closed in a month is left to its owner, who can stop sharing. */
const UNLINK_DAYS = 30;
/** `host`: the name the link had in its room. `move`: a lane waits on it to move to its project's link (server.ts). */
type Unlink = { url: string; token: string; since: number; host?: string; move?: true };
function readUnlinks(home: string): Unlink[] {
  try {
    const list = JSON.parse(readFileSync(join(home, UNLINK), 'utf8')) as unknown;
    // Entries from before `since` was kept count from now.
    return Array.isArray(list) ? list.filter((u): u is Unlink => typeof u?.url === 'string' && typeof u?.token === 'string').map((u) => ({ ...u, since: Number.isFinite(u.since) ? u.since : Date.now() })) : [];
  } catch { return []; }
}
function writeUnlinks(home: string, list: Unlink[]): void {
  const file = join(home, UNLINK);
  if (!list.length) { rmSync(file, { force: true }); return; }
  writeFileSync(file + '.tmp', JSON.stringify(list), { mode: 0o600 });
  chmodSync(file + '.tmp', 0o600); renameSync(file + '.tmp', file);
}
/** Whether the link a room knew as `host` is still waiting to be closed there. */
export function unlinkPending(home: string, host: string): boolean {
  return readUnlinks(home).some((u) => u.host === host);
}
/**
 * Keeps a link to close in its room with its own token. `move`: a lane waits on it to move to its project's link, so it
 * is tried for as long as it takes, never given up after a month.
 */
export function keepUnlink(home: string, config: ShareConfig, move = false): void {
  if (!config.token) return;
  const list = readUnlinks(home);
  const had = list.find((u) => u.token === config.token);
  if (had) { if (move && !had.move) writeUnlinks(home, list.map((u) => (u === had ? { ...u, move: true as const, host: config.host } : u))); return; }
  writeUnlinks(home, [...list, { url: config.url, token: config.token, since: Date.now(), host: config.host, ...(move ? { move: true as const } : {}) }]);
}
/** Closes every kept link the room will answer for; returns how many are still open. */
export async function flushUnlinks(home: string, request: typeof fetch = fetch): Promise<number> {
  const oldest = Date.now() - UNLINK_DAYS * 86_400_000;
  const all = readUnlinks(home);
  const stale = all.filter((u) => u.since <= oldest && !u.move);
  for (const u of stale) console.log(`${new Date().toISOString()} a link given up ${UNLINK_DAYS} days ago was never closed by ${new URL(u.url).host}; no longer tried`);
  if (stale.length) writeUnlinks(home, all.filter((u) => !stale.includes(u)));
  const list = all.filter((u) => !stale.includes(u));
  if (!list.length) return 0;
  // All at once: a slow room costs one wait, not one per link.
  const closed = await Promise.all(list.map((u) => request(new URL(u.url).origin + '/api/host/unlink', { method: 'POST', headers: { authorization: `Bearer ${u.token}` }, signal: AbortSignal.timeout(10_000), redirect: 'error' }).then((r) => r.ok, () => false)));
  const left = list.filter((_, i) => !closed[i]);
  // Kept against what else was added meanwhile.
  writeUnlinks(home, readUnlinks(home).filter((u) => left.some((l) => l.token === u.token) || !list.some((l) => l.token === u.token)));
  return left.length;
}

export function projectShare(home: string, laneId: string): ShareConfig | undefined {
  const file = join(home, `share-${laneId}.json`);
  if (!existsSync(file)) return;
  try { const config = JSON.parse(readFileSync(file, 'utf8')) as ShareConfig;
    return config.laneId === laneId && typeof config.token === 'string' ? config : undefined;
  } catch { return; }
}

/**
 * Every project's saved link (`share-<lane>.json`), paused ones too. A folder from before projects were linked one by
 * one has only `share.json`: that one, then.
 */
export function savedShares(home: string): ShareConfig[] {
  let names: string[] = [];
  try { names = readdirSync(home).filter((n) => /^share-[A-Za-z0-9_-]+\.json$/.test(n)); } catch { /* No folder yet. */ }
  const found = names.map((n) => projectShare(home, n.slice('share-'.length, -'.json'.length))).filter((c): c is ShareConfig => !!c);
  if (found.length) return found.sort((a, b) => (a.laneId! < b.laneId! ? -1 : 1));
  const legacy = readShareConfig(home);
  return legacy ? [legacy] : [];
}
