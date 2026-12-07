// Hot reload for web lanes (docs/FAST-CAPTURE.md, "Web lanes: hot reload"): the pages someone has in view stay open
// between versions, already past their steps, and take the dev server's HMR update as the live page does. A new
// version's still of such a page is then shot as soon as the update has landed: no load, no steps, no fonts.
import type { Browser, BrowserContext, Page } from 'playwright';
import { trackRequests } from './web-quiet.ts';

/** At most this many pages stay open per project: what a page has in view at once. */
export const MAX_WARM_PAGES = 12;
/** How long a warm page waits for its HMR line before it is shot anyway (a change it does not import says nothing). */
export const LANDED_MS = 3_000;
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
  /** HMR lines seen, and how many of them the last still already showed. */
  updates: number;
  shown: number;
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

/** Until the page's HMR line for what changed since its last still, or `LANDED_MS` without one. */
export async function landed(warm: Warm, ms = LANDED_MS): Promise<void> {
  const until = Date.now() + ms;
  while (warm.updates <= warm.shown && Date.now() < until && !warm.page.isClosed()) await new Promise((r) => setTimeout(r, 20));
}

export class WarmPages {
  #browser?: Promise<Browser>;
  #pages = new Map<string, Map<string, Warm>>();
  readonly #launch: () => Promise<Browser>;
  constructor(launch: () => Promise<Browser>) { this.#launch = launch; }

  /** The one browser warm pages live in, started when first needed. */
  browser(): Promise<Browser> {
    this.#browser ??= this.#launch().then((browser) => { browser.on('disconnected', () => { this.#browser = undefined; this.#pages.clear(); }); return browser; }, (error) => { this.#browser = undefined; throw error; });
    return this.#browser;
  }

  /** The warm page for a subject, if one is open. */
  get(laneId: string, key: string): Warm | undefined { return this.#pages.get(laneId)?.get(key); }

  /** Keeps a page open for the next version, past its steps; the oldest beyond the cap is closed. */
  keep(laneId: string, key: string, sig: string, context: BrowserContext, page: Page, requests: ReturnType<typeof trackRequests>): Warm {
    const pages = this.#pages.get(laneId) ?? new Map<string, Warm>();
    this.#pages.set(laneId, pages);
    const prior = pages.get(key);
    if (prior && prior.context !== context) void prior.context.close().catch(() => {});
    const warm: Warm = { context, page, requests, sig, url: page.url(), updates: 0, shown: 0, reloaded: false, used: Date.now() };
    page.on('console', (message) => { if (HMR_LINE.test(message.text())) warm.updates++; });
    page.on('load', () => { warm.reloaded = true; });
    pages.set(key, warm);
    for (const [old, w] of [...pages].sort((a, b) => a[1].used - b[1].used).slice(0, Math.max(0, pages.size - MAX_WARM_PAGES))) this.drop(laneId, old, w);
    return warm;
  }

  /** A still was just taken from it: what it showed is the newest update. */
  shot(warm: Warm): void { warm.shown = warm.updates; warm.used = Date.now(); }

  drop(laneId: string, key: string, warm = this.get(laneId, key)): void {
    if (!warm) return;
    this.#pages.get(laneId)?.delete(key);
    warm.requests.stop();
    void warm.context.close().catch(() => {});
  }

  /** Every page of a project: its preview stopped, or its hot reload was turned off. */
  dropLane(laneId: string): void { for (const [key, warm] of [...(this.#pages.get(laneId) ?? [])]) this.drop(laneId, key, warm); this.#pages.delete(laneId); }

  /** How many pages a project keeps open. */
  count(laneId: string): number { return this.#pages.get(laneId)?.size ?? 0; }

  async close(): Promise<void> {
    const browser = this.#browser;
    this.#browser = undefined;
    this.#pages.clear();
    if (browser) await browser.then((b) => b.close()).catch(() => {});
  }
}
