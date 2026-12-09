import { webElements } from './web-elements.ts';
import { quietScript, trackRequests, waitForQuiet } from './web-quiet.ts';
// Optional versioned stills for history/sharing; the canvas itself uses the live page.
import { chromium, type BrowserContext, type Page } from 'playwright';
import { existsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { own, captureAppearances, type Lane } from '@avec/protocol';
import { readMap } from './flows.ts';
import { Stills } from './stills.ts';
import type { Store } from '../store.ts';
import { assertCaptureTree } from '../refresh.ts';
import { webSubjectKey, currentWebCapture, WEB_CAPTURE_SCALE, WEB_CAPTURE_CHROME_VERSION } from './web-budget.ts';
import { imageFile } from '../image-files.ts';
import { BROWSER_STUCK_MS, bounded, browserProcesses, changedFiles, closeBrowser, killBrowser, launchTracked, CHECK_MS, landed, relevant, untrusted, watchModules, WarmPages as WarmPagesClass, type Warm, type WarmPages } from './web-warm.ts';
import { currentPriority, liftTree, lowerChildren, lowerTree } from '../priority.ts';
const appearanceScript = readFileSync(new URL('../web-appearance.js', import.meta.url), 'utf8');
let installing: Promise<void> | undefined;
// One snapshot browser across projects. Live frames use the viewer's browser independently.
let captureTail: Promise<unknown> = Promise.resolve();
export interface WebSnapshotFailure { title: string; path: string; message: string }
export function webSnapshotFailures(store: Store, laneId: string, versionId: string | undefined): Record<string,WebSnapshotFailure> {
  try { const saved=JSON.parse(store.meta(`web-capture-errors:${laneId}`) ?? '{}'); return saved.versionId===versionId ? saved.errors ?? {} : {}; } catch {return {};}
}
/** Hot reload for a web lane: where its warm pages live, and which subjects (those in view) to keep warm. */
export interface WebWarm { pages: WarmPages; keep: ReadonlySet<string>; /** Asked just before a page is kept: no once the project is guarded. */ allowed?: () => boolean }
export function captureWeb(store: Store, lane: Lane, origin: string, versionId: string, signal?: AbortSignal, progress?: (done: number, total: number) => void, subjects?: ReadonlySet<string>, warm?: WebWarm) {
  const run = captureTail.catch(() => {}).then(() => captureWebNow(store, lane, origin, versionId, signal, progress, subjects, warm));
  captureTail = run.catch(() => {});
  return run;
}
/** The warm pages of every web lane, in one browser started when first needed (web-warm.ts). */
export function newWarmPages(): WarmPages {
  return new WarmPagesClass(async () => { await prepareBrowser(); return launchChromium(); });
}
/** Chromium for stills, in the background (priority.ts): it and every page it opens run on the efficiency cores. */
async function launchChromium() {
  const priority = currentPriority();
  const browser = await launchTracked(() => chromium.launch({ headless: true }));
  if (priority === 'background') await lowerChildren(process.pid, /chrom|headless_shell/i);
  return browser;
}
export async function prepareBrowser(): Promise<void> {
  if (existsSync(chromium.executablePath())) return;
  installing ??= new Promise<void>((ok, fail) => {
    const cli = join(dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
    execFile(process.execPath, [cli, 'install', 'chromium'], { timeout: 180_000, maxBuffer: 2_000_000 }, error => error ? fail(Error('Browser setup failed. Run avec web install and try again.')) : ok());
  }).finally(() => { installing = undefined; });
  return installing;
}
async function captureWebNow(store: Store, lane: Lane, origin: string, versionId: string, signal?: AbortSignal, progress?: (done: number, total: number) => void, subjects?: ReadonlySet<string>, warm?: WebWarm) {
  const started = Date.now(), read = readMap(lane.repoRoot);
  if (!read || 'problems' in read || !read.map.app.web) throw Error('Configure the web screen map first.');
  const tree = own(store.state.versions, versionId)?.tree;
  await assertCaptureTree(lane.repoRoot, tree);
  signal?.throwIfAborted();
  await prepareBrowser();
  signal?.throwIfAborted();
  let browser = await launchChromium();
  const abort = () => { void browser.close(); };
  signal?.addEventListener('abort', abort, { once: true });
  // From here on, the browser is closed whatever happens.
  try {
  const problems: string[] = [], stills = new Stills(store, lane, versionId);
  const failures = webSnapshotFailures(store,lane.id,versionId);
  const saveFailures = () => store.setMeta(`web-capture-errors:${lane.id}`,JSON.stringify({versionId,errors:failures}));
  const captured = new Set(Object.values(store.state.frames).filter(f => f.laneId === lane.id && f.versionId === versionId && currentWebCapture(f)).map(f => webSubjectKey(f.subject.screenId, f.subject.stateId!, f.subject.appearance)));
  const wanted = (screenId: string, stateId: string, appearance: string) => !subjects || subjects.has(webSubjectKey(screenId,stateId,appearance));
  const total = read.map.screens.reduce((sum, s) => sum + s.states.reduce((n,t) => n + (t.web ? captureAppearances(read.map).filter(a => wanted(s.id,t.id,a)).length : 0), 0), 0);
  let done = 0;
  // Warm pages (web-warm.ts): each must have taken the update of what changed since its last still, or it is taken
  // cold. They wait together, at most `LANDED_MS`; a page that does not answer is closed.
  const sigOf = (recipe: unknown, appearance: string) => JSON.stringify([origin, recipe, appearance, read.map.app.web!.theme ?? {}]);
  const ready = new Map<string, Warm>();
  if (warm && tree) {
    const waits: Promise<void>[] = [];
    for (const screen of read.map.screens) for (const state of screen.states) for (const appearance of captureAppearances(read.map)) {
      const key = webSubjectKey(screen.id, state.id, appearance), w = warm.pages.get(lane.id, key);
      if (!w || !state.web || !wanted(screen.id, state.id, appearance) || captured.has(key)) continue;
      const drop = () => warm.pages.drop(lane.id, key, w), hung = () => warm.pages.hung(lane.id, key, w);
      const sig = sigOf(state.web, appearance);
      waits.push((async () => {
        // A diff that fails is not "nothing changed": undefined, and the page is taken cold.
        const fresh = await bounded(CHECK_MS, hung, () => untrusted(w, sig)).then((why) => !why, () => false)
          && await landed(w, lane.repoRoot, relevant(w, lane.repoRoot, await changedFiles(lane.repoRoot, w.tree, tree).catch(() => undefined)));
        if (fresh) ready.set(key, w); else drop();
      })());
    }
    await Promise.all(waits);
  }
    for (const screen of read.map.screens) for (const state of screen.states) for (const appearance of captureAppearances(read.map)) {
      signal?.throwIfAborted();
      if (!state.web || !wanted(screen.id,state.id,appearance)) continue;
      if (captured.has(webSubjectKey(screen.id, state.id, appearance))) { progress?.(++done, total); continue; }
      await assertCaptureTree(lane.repoRoot, tree);
      const recipe = state.web;
      const key = webSubjectKey(screen.id, state.id, appearance);
      const hot = ready.get(key);
      // The same deadline as a cold page: a warm page whose script hangs is closed, and the capture goes on cold.
      const dropHot = () => { if (hot) warm?.pages.hung(lane.id, key, hot); };
      if (hot && warm && tree && (warm.allowed?.() ?? true) && !(await bounded(CHECK_MS, dropHot, () => untrusted(hot, sigOf(recipe, appearance))).catch(() => 'it did not answer'))) {
        try {
          const { png, regions, truncated } = await bounded(recipe.timeoutMs ?? 30_000, dropHot, async () => {
            await hot.page.evaluate('document.fonts.ready');
            await waitForQuiet(hot.page, hot.requests);
            const shot = await captureWebPage(hot.page, hot.requests);
            // A full reload or a move while it was shot: the picture may be of neither version, so it is taken cold.
            if (hot.page.isClosed() || hot.reloaded || hot.page.url() !== hot.url) throw new Error('it loaded again while shot');
            return shot;
          });
          await assertCaptureTree(lane.repoRoot, tree);
          signal?.throwIfAborted();
          warm.pages.shot(hot, tree);
          stills.add({ subject: { screenId: screen.id, stateId: state.id, appearance }, source: 'web', web: recipe, webCapture: { truncated, elementsVersion: 2, chromeVersion: WEB_CAPTURE_CHROME_VERSION }, pinned: { top: 0, bottom: 0 }, title: screen.title, png, screen: recipe.viewport, regions, ...(screen.source ? { sourceFile: screen.source } : {}) });
          await stills.done();
          delete failures[key]; saveFailures();
          progress?.(++done, total);
          continue;
        } catch (error) {
          // Taken cold below instead; a stop or a newer tree ends the capture as it does there.
          signal?.throwIfAborted(); await assertCaptureTree(lane.repoRoot, tree);
          warm.pages.drop(lane.id, key, hot);
        }
      } else if (hot && warm) warm.pages.drop(lane.id, key, hot);
      // In view with hot reload on: opened in the warm browser and kept open for the next version.
      const keep = !!warm?.keep.has(key) && warm.pages.mayKeep(lane.id, key);
      let used = keep ? await warm!.pages.browser() : browser;
      // Chromium runs lowered for a round (priority.ts). A page that misses its own deadline that way is taken once
      // more with its browser lifted, then lowered again: a missed still costs more than seconds of CPU, and a page
      // that really hangs costs at most two deadlines (stretching them instead would hold every hung page longer).
      let lifted = false;
      try {
      for (let attempt = 0; ; attempt++) {
      let kept = false, late = false;
      // Every call on Chromium below ends: past the page's deadline and a margin, its browser is killed, which fails
      // whatever still waits on it (a context that never closes, a page that never opens). A capture can fail, not hang.
      // A hung font, script or navigation must not block the rest of the catalog indefinitely.
      const timeout = recipe.timeoutMs ?? 30_000;
      const stuck = setTimeout(() => void killBrowser(used), timeout + BROWSER_STUCK_MS);
      // At the page's deadline its context is closed. Lowered, its browser is lifted first: closing it, and the second
      // try, are then not starved as the first was.
      let open: BrowserContext | undefined;
      const now = used;
      const deadline = setTimeout(() => {
        late = true;
        void (async () => {
          if (attempt === 0 && currentPriority() === 'background') { lifted = true; for (const pid of browserProcesses(now)) await liftTree(pid); }
          await open?.close();
        })().catch(() => {});
      }, timeout);
      // Lowered, a page that missed its deadline (or whose browser was killed as stuck) is tried once more, lifted.
      const second = async (error: unknown) => {
        if (attempt > 0 || currentPriority() !== 'background' || !(late || !used.isConnected() || (error instanceof Error && error.name === 'TimeoutError'))) return false;
        lifted = true;
        if (!used.isConnected()) {
          if (keep) used = await warm!.pages.browser();
          else { const dead = browser; browser = used = await launchChromium(); void closeBrowser(dead, 0); }
        }
        for (const pid of browserProcesses(used)) await liftTree(pid);
        return true;
      };
      const failed = (error: unknown) => {
        failures[webSubjectKey(screen.id,state.id,appearance)] = {title:`${screen.title} / ${state.title}`,path:recipe.path,message:String(error instanceof Error ? error.message : error).slice(0,500)};
        saveFailures();
      };
      try {
      let context: BrowserContext;
      try { context = await used.newContext({ viewport: recipe.viewport, deviceScaleFactor: WEB_CAPTURE_SCALE, reducedMotion: 'reduce', colorScheme: appearance });
      } catch (error) { signal?.throwIfAborted(); if (await second(error)) continue; failed(error); break; }
      open = context;
      try {
        // Past the deadline already: its context is closing, so no page is opened in it.
        if (late) throw new Error('The page did not open in time.');
        await context.addInitScript({ content: `window.name=${JSON.stringify('avec:')} + ${JSON.stringify(appearance)}; window.__avecThemeConfig=${JSON.stringify(JSON.stringify(read.map.app.web.theme ?? {}))};` + appearanceScript + quietScript });
        const page = await context.newPage(); page.setDefaultTimeout(Math.min(15_000,timeout));
        const requests = trackRequests(page), modules = keep ? watchModules(page, origin) : new Set<string>();
        const response = await page.goto(origin + recipe.path, { waitUntil: recipe.ready ? 'domcontentloaded' : 'load', timeout: recipe.timeoutMs ?? 20_000 });
        if (response && response.status() >= 400) throw Error(`Page returned HTTP ${response.status()}`);
        if (recipe.ready) await page.locator(recipe.ready).first().waitFor({ state: 'visible' });
        for (const step of recipe.steps ?? []) {
          const element = page.locator(step.selector).first();
          if (step.fill !== undefined) await element.fill(step.fill);
          if (step.click) await element.click();
        }
        // Not networkidle, which never comes on a dev server or with live data: until the page's own requests are
        // done, it stopped changing and no loading indicator shows (web-quiet.ts). Data a page fetches after
        // "load", like a leaderboard, is then in the still instead of its loading state.
        await page.evaluate('document.fonts.ready');
        await waitForQuiet(page, requests);
        const { png, regions, truncated } = await captureWebPage(page, requests);
        await assertCaptureTree(lane.repoRoot, tree);
        signal?.throwIfAborted();
        if (keep && tree && (warm!.allowed?.() ?? true)) { warm!.pages.keep(lane.id, key, sigOf(recipe, appearance), context, page, requests, tree, modules); kept = true; }
        else requests.stop();
        stills.add({ subject: { screenId: screen.id, stateId: state.id, appearance }, source: 'web', web: recipe, webCapture: { truncated, elementsVersion: 2, chromeVersion: WEB_CAPTURE_CHROME_VERSION }, pinned: { top: 0, bottom: 0 }, title: screen.title, png, screen: recipe.viewport, regions, ...(screen.source ? { sourceFile: screen.source } : {}) });
        // Publish each finished preview and release its PNG before navigating to the next page.
        await stills.done();
        // Prepare the tiny initial viewport once, before an overview asks for it.
        const saved = own(store.state.frames, stills.frames.at(-1)!);
        if (saved) await Promise.all([160, 320].map(width => imageFile(store, saved.image.hash, width, { top: 0, height: Math.min(saved.image.height, recipe.viewport.height * WEB_CAPTURE_SCALE), priority: 20, signal })));
        delete failures[webSubjectKey(screen.id,state.id,appearance)]; saveFailures();
      } catch (error) {
        signal?.throwIfAborted(); await assertCaptureTree(lane.repoRoot, tree);
        if (await second(error)) continue;
        failed(error);
      }
      finally { clearTimeout(deadline); if (!kept) await context.close().catch(() => {}); }
      } finally { clearTimeout(stuck); clearTimeout(deadline); }
      break;
      }
      } finally { if (lifted) for (const pid of browserProcesses(used)) await lowerTree(pid).catch(() => 0); }
      signal?.throwIfAborted();
      await assertCaptureTree(lane.repoRoot, tree);
      progress?.(++done, total);
    }
    await assertCaptureTree(lane.repoRoot, tree);
    await stills.done();
    problems.push(...Object.values(failures).map(f => `${f.title}: ${f.message}`));
    return { frames: stills.frames.length, problems, seconds: (Date.now() - started) / 1000 };
  } finally { signal?.removeEventListener('abort', abort); await closeBrowser(browser); }
}

/** Bound infinite feeds and lazy-load waits independently from the page's overall deadline. */
export const MAX_WEB_HEIGHT = 16_000;
export async function captureWebPage(page: Page, requests?: ReturnType<typeof trackRequests>) {
  const start = Date.now();
  for (let y = 0; y < MAX_WEB_HEIGHT && Date.now() - start < 3_000; y += Math.max(240, page.viewportSize()!.height * 0.8)) {
    const height = await page.evaluate('document.documentElement.scrollHeight') as number;
    if (y >= height) break;
    await page.evaluate(`window.scrollTo(0, ${y})`);
    await page.waitForTimeout(80);
  }
  await page.evaluate('window.scrollTo(0, 0)');
  await page.waitForTimeout(80);
  // Scrolling through wakes what loads when it comes into view: wait for that too, a little less long.
  if (requests) await waitForQuiet(page, requests, { maxMs: 4_000 });
  const height = await page.evaluate('Math.max(innerHeight, document.documentElement.scrollHeight, document.body.scrollHeight)') as number;
  const capturedHeight = Math.min(height, MAX_WEB_HEIGHT);
  const regions = await webElements(page, capturedHeight);
  // Screenshot-only CSS pierces Next's shadow root. Keep error dialogs visible and
  // leave the live page, its preferences and the project's configuration untouched.
  const png = await page.screenshot({ style: '[data-nextjs-toast], .dev-tools-indicator-menu { visibility: hidden !important; }', type: 'png', animations: 'disabled', caret: 'hide', clip: { x: 0, y: 0, width: page.viewportSize()!.width, height: capturedHeight }, fullPage: true });
  return { png, regions, truncated: height > capturedHeight };
}
