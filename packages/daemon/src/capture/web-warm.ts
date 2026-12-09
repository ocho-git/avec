// Hot reload for web lanes (docs/FAST-CAPTURE.md, "Web lanes: hot reload"): the pages someone has in view stay open
// between versions, already past their steps, and take the dev server's HMR update as the live page does. A new
// version's still of such a page is then shot as soon as the update has landed: no load, no steps, no fonts.
import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { liftTree, lowerTree } from '../priority.ts';
import { avecGitAsync } from '../git.ts';
import { trackRequests } from './web-quiet.ts';

/** At most this many pages stay open per project: what a page has in view at once. */
export const MAX_WARM_PAGES = 12;
/** And at most this many across every project, the least recently used closed first. */
export const MAX_WARM_TOTAL = 24;
/** How long a warm page waits for the HMR update of what changed before it is taken cold instead. */
export const LANDED_MS = 3_000;
/** Once an update came, how long the HMR lines must stay quiet: Vite logs one line per module it updated. */
export const SETTLE_MS = 250;
/** A web project's pages kept open close once nobody has said for this long what they have in view. */
export const WARM_IDLE_MS = 3 * 60_000;
/** How long a subject whose warm page hung is taken cold only, before it is kept open again. */
export const HUNG_BACKOFF_MS = 5 * 60_000;
/** How long a warm page may take to answer whether it can be trusted; a page that hangs is closed then. */
export const CHECK_MS = 5_000;
/** What a dev server says in the page's console once an update is applied: Vite, Next and webpack's own lines. */
export const HMR_LINE = /\[vite\] hot updated|\[vite\] css hot updated|\[Fast Refresh\] done|\[HMR\] Updated modules|\[HMR\] App is up to date/;
/** The dev server's error overlay: a page showing one is taken cold, which shows the same error honestly. */
const OVERLAY = 'vite-error-overlay, nextjs-portal [data-nextjs-dialog], #webpack-dev-server-client-overlay';

export interface Warm {
  context: BrowserContext;
  page: Page;
  requests: ReturnType<typeof trackRequests>;
  /** The origin, the map's recipe and appearance it was opened for. */
  sig: string;
  /** Where the page was once past its steps. */
  url: string;
  /** The tree of the version its last still showed. */
  tree: string;
  /** When its last still was taken. */
  shotAt: number;
  /** When each HMR line came. */
  lines: number[];
  /** The paths it loaded from its own origin (its modules, on Vite), and whether Vite serves it. */
  modules: ReadonlySet<string>;
  /** The page loaded again on its own (a full reload): its steps are gone. */
  reloaded: boolean;
  used: number;
}

/** Why a warm page is not used as it is, or undefined when it is. */
export async function untrusted(warm: Warm, sig: string): Promise<string | undefined> {
  if (warm.sig !== sig) return 'its page changed';
  if (warm.page.isClosed()) return 'it closed';
  if (warm.reloaded) return 'it loaded again';
  if (warm.page.url() !== warm.url) return 'it moved';
  if (await warm.page.locator(OVERLAY).count().catch(() => 1)) return 'it shows an error';
  return undefined;
}

/** Every path a page asks its own origin for, from the moment it opens: on Vite, the modules it runs. */
export function watchModules(page: Page, origin: string): Set<string> {
  const paths = new Set<string>();
  page.on('request', (request) => { try { const url = new URL(request.url()); if (url.origin === new URL(origin).origin) paths.add(decodeURIComponent(url.pathname)); } catch { /* not a URL */ } });
  return paths;
}

/**
 * Files Vite does not serve as modules of their own but that change what a page shows: a stylesheet pulled in by
 * `@import`, the page's HTML, a build or style config, the environment.
 */
const UNSEEN = /\.(css|scss|sass|less|styl|stylus|pcss|postcss|html?)$|(^|\/)[^/]*\.config\.[cm]?[jt]s$|(^|\/)(package\.json|tsconfig[^/]*\.json|\.env[^/]*|\.browserslistrc|\.postcssrc[^/]*)$/i;

/**
 * The changed files (repository paths) a warm page could show, or undefined when that cannot be told (it is taken
 * cold). On Vite, those it loaded as modules, and none it did not but a stylesheet, HTML or config file, which it may
 * show without having loaded it by that path; elsewhere (Next, webpack: bundles, no paths) every changed file but the
 * map and notes, so an update must come for each change.
 */
export function relevant(warm: Pick<Warm, 'modules'>, root: string, changed: readonly string[] | undefined): string[] | undefined {
  if (!changed) return undefined;
  const files = changed.filter((f) => !f.startsWith('.avec/') && !/\.(md|txt)$/i.test(f));
  if (!warm.modules.has('/@vite/client')) return files;
  const paths = [...warm.modules].filter((m) => /\.[^/]+$/.test(m));
  const loaded = (f: string) => paths.some((m) => (m.startsWith('/@fs/') ? m.slice(4) === join(root, f) : `/${f}`.endsWith(m)));
  if (files.some((f) => !loaded(f) && UNSEEN.test(f))) return undefined;
  return files.filter(loaded);
}

/** The files that differ between two trees (kept in Avec's own git store, as versions are). */
export async function changedFiles(root: string, from: string, to: string): Promise<string[]> {
  if (from === to) return [];
  return (await avecGitAsync(root, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', from, to], { timeout: 10_000 })).split('\0').filter(Boolean);
}

/**
 * Whether the page took the update for `files` (repository paths, as on disk now): an HMR line after the newest of
 * them was written and after the page's last still, then `SETTLE_MS` with no more lines. No line within `ms`, or a file gone: false, and the page is
 * taken cold, so a still never shows an older version than the one it is saved for; so is one whose `files` could
 * not be told (undefined). Nothing it could show: true.
 */
export async function landed(warm: Warm, root: string, files: readonly string[] | undefined, ms = LANDED_MS, settle = SETTLE_MS): Promise<boolean> {
  if (!files) return false;
  if (!files.length) return true;
  // Never a line from before the page's last still, even when a copy kept older save times (rsync -a, cp -p).
  let since = warm.shotAt;
  for (const file of files) {
    try { since = Math.max(since, statSync(join(root, file)).mtimeMs); } catch { return false; }
  }
  const until = Date.now() + ms;
  const after = () => warm.lines.filter((at) => at >= since);
  while (Date.now() < until && !warm.page.isClosed()) {
    const seen = after();
    if (seen.length && Date.now() - seen.at(-1)! >= settle) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

/** `work`, or `drop` and a rejection after `ms`: a page whose script hangs is closed, not waited on. */
export function bounded<T>(ms: number, drop: () => void, work: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => { timer = setTimeout(() => { drop(); fail(new Error('the page did not answer')); }, ms); });
  return Promise.race([work(), late]).finally(() => clearTimeout(timer));
}

/** Whether a project's warm pages stay open: it is not retired, its preview runs, and someone had it in view lately. */
export function warmLaneStays(lane: { retiredAt?: number } | undefined, running: boolean, lastInView: number | undefined, now = Date.now()): boolean {
  return !!lane && !lane.retiredAt && running && lastInView !== undefined && now - lastInView < WARM_IDLE_MS;
}

/** How long closing a browser may take before its processes are killed: a close that never ends held rounds and tests. */
export const BROWSER_CLOSE_MS = 10_000;
const browserPids = new WeakMap<Browser, number[]>();

type Row = { pid: number; ppid: number; pgid: number; comm: string };

/** Every process: id, parent, process group and executable. Tried up to `tries` times; undefined when ps failed. */
async function processes(tries = 3): Promise<Row[] | undefined> {
  for (let i = 0; i < tries; i++) {
    const rows = await new Promise<Row[] | undefined>((resolve) => execFile('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=,comm='], { maxBuffer: 10_000_000, timeout: 10_000 }, (error, stdout) => resolve(error ? undefined : stdout.trim().split('\n').flatMap((line) => {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
      return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), comm: m[4]! }] : [];
    }))));
    if (rows?.length) return rows;
  }
  return undefined;
}

/**
 * Whether a process is Playwright's Chromium: its executable, or one in the same bundle folder (its helpers). Exactly,
 * not by name: a project's own process under a folder called "chromebar" is not.
 */
function isChromium(comm: string): boolean {
  return chromiumBundles().some((dir) => comm.startsWith(dir));
}
/**
 * Where this Playwright's Chromium lives: headless launches run its headless shell, a bundle beside the full browser
 * of the same revision (ms-playwright/chromium-1255/… and ms-playwright/chromium_headless_shell-1255/…).
 */
function chromiumBundles(): string[] {
  const exe = chromium.executablePath();
  const m = /^(.*)\/chromium-(\d+)\//.exec(exe);
  return m ? [`${m[1]}/chromium-${m[2]}/`, `${m[1]}/chromium_headless_shell-${m[2]}/`] : [`${dirname(exe)}/`];
}

/** The leader of every browser recorded so far and still in use: a new one is never mistaken for one of these. */
const leaders = new Set<number>();
let launching: Promise<unknown> = Promise.resolve();

/**
 * Launches a browser and records its process group, so a close that hangs can end it. Launches run one at a time, so
 * the one new Chromium child of this process that leads its own group is this browser. Nothing is recorded when that
 * cannot be told (ps failed, or more than one candidate): the browser works, it just cannot be ended by force.
 */
export function launchTracked(launch: () => Promise<Browser>): Promise<Browser> {
  return serially(async () => record(await launch()));
}

/**
 * Records the process group of a browser launched some other way (warm pages are given a launcher, which may already
 * track). Only the listing runs one at a time: a launcher that itself goes through `launchTracked` never waits on it.
 */
export async function adoptBrowser(browser: Browser): Promise<Browser> {
  if (browserPids.has(browser)) return browser;
  return serially(() => record(browser));
}

function serially<T>(work: () => Promise<T>): Promise<T> {
  const run = launching.catch(() => {}).then(work);
  launching = run;
  return run;
}

async function record(browser: Browser): Promise<Browser> {
  if (browserPids.has(browser)) return browser;
  const rows = await processes();
  const found = (rows ?? []).filter((p) => p.ppid === process.pid && p.pgid === p.pid && isChromium(p.comm) && !leaders.has(p.pid)).map((p) => p.pid);
  if (found.length === 1) {
    const [leader] = found as [number];
    browserPids.set(browser, [leader]);
    leaders.add(leader);
    browser.on('disconnected', () => { void killBrowser(browser).finally(() => leaders.delete(leader)); });
  } else {
    browserPids.set(browser, []);
    console.log(`${new Date().toISOString()} Chromium's processes could not be told (${rows ? `${found.length} candidates` : 'ps failed'}): a hung close cannot be ended by force.`);
  }
  return browser;
}

/** A browser's own process group, by its leader, as recorded at launch (empty when it could not be told). */
export function browserProcesses(browser: Browser): number[] { return browserPids.get(browser) ?? []; }

const priorityChain = new WeakMap<Browser, Promise<unknown>>();
/**
 * Lowers or lifts a browser and what runs below it. Changes to one browser apply in the order asked, so a lift still
 * running when the page is done cannot land after the lowering that follows it.
 */
export function setBrowserPriority(browser: Browser, to: 'background' | 'normal'): Promise<void> {
  const next = (priorityChain.get(browser) ?? Promise.resolve()).catch(() => {}).then(async () => {
    for (const leader of browserProcesses(browser)) await (to === 'background' ? lowerTree(leader) : liftTree(leader));
  });
  priorityChain.set(browser, next);
  return next.then(() => undefined, () => undefined);
}

/** Closes a browser, at most `ms`; then whatever is left of its process group is killed (helpers too, always). */
export async function closeBrowser(browser: Browser, ms = BROWSER_CLOSE_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    browser.close().catch(() => {}),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); }),
  ]);
  clearTimeout(timer);
  await killBrowser(browser);
}

/**
 * Ends a browser's own processes at once: every call still waiting on it then fails instead of waiting forever.
 * Playwright starts Chromium in a process group of its own, led by the browser: the whole group is killed, so helpers
 * (GPU, renderers) that hold Playwright's pipe open go too, also when the browser itself already died. Only a group
 * whose every member is Playwright's Chromium, and whose leader, if still there, is this process's child: while any
 * member lives, its id is never given to another process, and an id reused once the group is gone leads no Chromium
 * group of ours.
 */
export async function killBrowser(browser: Browser): Promise<void> {
  const recorded = browserPids.get(browser) ?? [];
  if (!recorded.length) return;
  const all = await processes(2);
  if (!all) return;
  for (const leader of recorded) {
    const members = all.filter((p) => p.pgid === leader);
    const head = all.find((p) => p.pid === leader);
    if (!members.length || !members.every((p) => isChromium(p.comm)) || (head && head.ppid !== process.pid)) continue;
    try { process.kill(-leader, 'SIGKILL'); } catch { /* gone */ }
  }
}

/** How long past a page's own deadline its browser may go on not answering before it is killed. */
export const BROWSER_STUCK_MS = 60_000;

export class WarmPages {
  #browser?: Promise<Browser>;
  #closed = false;
  #pages = new Map<string, Map<string, Warm>>();
  #hung = new Map<string, number>();
  readonly #launch: () => Promise<Browser>;
  constructor(launch: () => Promise<Browser>) { this.#launch = launch; }

  /** The one browser warm pages live in, started when first needed. */
  browser(): Promise<Browser> {
    if (this.#closed) return Promise.reject(new Error('Warm pages are closed.'));
    this.#browser ??= this.#launch().then(adoptBrowser).then((browser) => { browser.on('disconnected', () => { this.#browser = undefined; this.#stopAll(); }); return browser; }, (error) => { this.#browser = undefined; throw error; });
    return this.#browser;
  }

  /** The warm page for a subject, if one is open. */
  get(laneId: string, key: string): Warm | undefined { return this.#pages.get(laneId)?.get(key); }

  /** Keeps a page open for the next version, past its steps; the least recently used beyond either cap is closed. */
  keep(laneId: string, key: string, sig: string, context: BrowserContext, page: Page, requests: ReturnType<typeof trackRequests>, tree: string, modules: ReadonlySet<string> = new Set()): Warm {
    const pages = this.#pages.get(laneId) ?? new Map<string, Warm>();
    this.#pages.set(laneId, pages);
    const prior = pages.get(key);
    if (prior && prior.context !== context) { prior.requests.stop(); void prior.context.close().catch(() => {}); }
    const now = Date.now();
    const warm: Warm = { context, page, requests, sig, url: page.url(), tree, shotAt: now, lines: [], modules, reloaded: false, used: now };
    page.on('console', (message) => { if (HMR_LINE.test(message.text())) warm.lines.push(Date.now()); });
    page.on('load', () => { warm.reloaded = true; });
    pages.set(key, warm);
    for (const [old, w] of [...pages].sort((a, b) => a[1].used - b[1].used).slice(0, Math.max(0, pages.size - MAX_WARM_PAGES))) this.drop(laneId, old, w);
    const all = [...this.#pages].flatMap(([lane, map]) => [...map].map(([k, w]) => ({ lane, k, w })));
    for (const { lane, k, w } of all.sort((a, b) => a.w.used - b.w.used).slice(0, Math.max(0, all.length - MAX_WARM_TOTAL))) this.drop(lane, k, w);
    return warm;
  }

  /** A still of the version with this tree was just taken from it. */
  shot(warm: Warm, tree: string): void { warm.tree = tree; warm.shotAt = warm.used = Date.now(); }

  /** A page that did not answer in time: closed, and its subject is not kept open again for `HUNG_BACKOFF_MS`. */
  hung(laneId: string, key: string, warm?: Warm): void { this.#hung.set(`${laneId}\0${key}`, Date.now() + HUNG_BACKOFF_MS); this.drop(laneId, key, warm); }

  /** Whether a subject may be kept open: not while it is backing off after it hung. */
  mayKeep(laneId: string, key: string): boolean {
    const until = this.#hung.get(`${laneId}\0${key}`);
    if (until !== undefined && until <= Date.now()) this.#hung.delete(`${laneId}\0${key}`);
    return !(until && until > Date.now());
  }

  /** Closes the pages of every project `stays` says no to (`warmLaneStays`). */
  sweep(stays: (laneId: string) => boolean): void { for (const laneId of this.lanes()) if (!stays(laneId)) this.dropLane(laneId); }

  /** The projects with pages open. */
  lanes(): string[] { return [...this.#pages.keys()]; }

  #stopAll(): void { for (const pages of this.#pages.values()) for (const warm of pages.values()) warm.requests.stop(); this.#pages.clear(); }

  drop(laneId: string, key: string, warm = this.get(laneId, key)): void {
    if (!warm) return;
    // Only that page: one kept since under the same subject stays.
    if (this.get(laneId, key) === warm) this.#pages.get(laneId)?.delete(key);
    warm.requests.stop();
    void warm.context.close().catch(() => {});
  }

  /** Every page of a project: its preview stopped, or its hot reload was turned off. */
  dropLane(laneId: string): void { for (const [key, warm] of [...(this.#pages.get(laneId) ?? [])]) this.drop(laneId, key, warm); this.#pages.delete(laneId); }

  /** How many pages a project keeps open, or every project when none is named. */
  count(laneId?: string): number { return laneId === undefined ? [...this.#pages.values()].reduce((n, p) => n + p.size, 0) : this.#pages.get(laneId)?.size ?? 0; }

  async close(): Promise<void> {
    const browser = this.#browser;
    this.#browser = undefined;
    this.#closed = true;
    this.#stopAll();
    if (browser) await browser.then((b) => closeBrowser(b)).catch(() => {});
  }
}
