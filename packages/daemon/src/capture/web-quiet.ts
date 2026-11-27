// Waiting until a web page has finished showing what it loads after it loaded: a leaderboard, a feed, avatars.
// The "load" event fires before data fetched by scripts arrives, so a still taken then shows the loading state.
//
// Quiet means all of: no request of the page's own still on its way (fetches, scripts, images, fonts), nothing in the
// page changed for a moment, and nothing on screen says it is still loading (a busy region, a progress bar, a
// skeleton or a pulsing placeholder). Long-lived connections (sockets, event streams, a request open for seconds)
// are not waited for: dev servers and live data keep those open for good. And it never waits past `maxMs`.
import type { Page, Request } from 'playwright';

/** Watched in the page from the first script on: when anything in it last changed. */
export const quietScript = `(() => {
  window.__avecChanged = performance.now();
  const seen = () => { window.__avecChanged = performance.now(); };
  const start = () => new MutationObserver(seen).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
})();`;

/** What a page shows while it is still loading. Only counted when visible. */
const BUSY = [
  '[aria-busy="true"]',
  '[role="progressbar"]',
  '[data-loading="true"]',
  '[data-state="loading"]',
  '.animate-pulse',
  '.animate-spin',
  '[class*="skeleton" i]',
  '[class*="shimmer" i]',
  '[class*="spinner" i]',
].join(',');

const KINDS = new Set(['document', 'script', 'fetch', 'xhr', 'image', 'font', 'stylesheet']);

/** Follows the page's own requests from now on. */
export function trackRequests(page: Page): { inFlight(now: number): number; lastSettled(): number; stop(): void } {
  const open = new Map<Request, number>();
  let settled = Date.now();
  const add = (r: Request) => {
    if (KINDS.has(r.resourceType())) open.set(r, Date.now());
  };
  const done = (r: Request) => {
    if (open.delete(r)) settled = Date.now();
  };
  page.on('request', add);
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return {
    // A request open this long is a stream or a long poll, not something the page waits on to draw.
    inFlight: (now) => [...open.values()].filter((at) => now - at < 4_000).length,
    lastSettled: () => settled,
    stop: () => {
      page.off('request', add);
      page.off('requestfinished', done);
      page.off('requestfailed', done);
    },
  };
}

/**
 * Waits until the page is quiet (see the top of this file), at most `maxMs`. Returns how long it waited and,
 * when it gave up, what was still going on, for the capture's notes.
 */
export async function waitForQuiet(page: Page, requests: ReturnType<typeof trackRequests>, { maxMs = 8_000, quietMs = 500 } = {}): Promise<{ waited: number; gaveUp?: string }> {
  const start = Date.now();
  let why = '';
  while (Date.now() - start < maxMs) {
    const now = Date.now();
    const busy = (await page.evaluate(`(() => {
      const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0; };
      return { busy: [...document.querySelectorAll(${JSON.stringify(BUSY)})].filter(visible).length, since: performance.now() - (window.__avecChanged ?? 0) };
    })()`)) as { busy: number; since: number };
    const flying = requests.inFlight(now);
    const netQuiet = flying === 0 && now - requests.lastSettled() >= quietMs;
    if (netQuiet && busy.busy === 0 && busy.since >= quietMs) return { waited: now - start };
    why = [flying ? `${flying} request${flying === 1 ? '' : 's'} on the way` : '', busy.busy ? `${busy.busy} loading indicator${busy.busy === 1 ? '' : 's'} on screen` : '', busy.since < quietMs ? 'the page still changing' : ''].filter(Boolean).join(', ');
    await page.waitForTimeout(100);
  }
  return { waited: Date.now() - start, gaveUp: why || 'not quiet' };
}
