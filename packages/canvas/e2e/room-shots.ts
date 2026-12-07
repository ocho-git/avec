// Renders the shared canvas as a room serves it, with nothing behind it: the built page, the demo's log and stills,
// and a room socket answered here (a welcome, the log, two other people). For looking at the top-right bar and the
// comment thread at pane widths without a room, a Mac or a sign-in. Build the canvas first (npm run build -w @avec/canvas).
//
//   node packages/canvas/e2e/room-shots.ts [--out docs/design/bar] [--only bar|thread|together|rows] [--label before|after] [--status updating|failed]
//
// `together`: one repository's canvas with three checkouts (Jip's on main, Anna's on main and on a branch), as Jip, as
// Anna and as Bo, with no project in the link, and with the project switcher open (docs/design/together).
import { readFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { chromium, type Page } from 'playwright';

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback; };
const canvasDir = new URL('..', import.meta.url).pathname;
const dist = join(canvasDir, 'dist');
const demo = join(canvasDir, 'public', 'demo');
const docs = new URL('../../../docs/design/', import.meta.url).pathname;
const only = arg('only', 'all');
const label = arg('label', 'after');
const CANVAS = 'cv_shots';
const ORIGIN = 'https://room.test';

type Entry = { seq: number; at: number; actor: unknown; op: { type: string; [k: string]: unknown } };
const log = JSON.parse(readFileSync(join(demo, 'log.json'), 'utf8')) as Entry[];
const lane = (log.find((e) => e.op.type === 'lane.registered')!.op as { lane: { id: string; owner: string; host?: string } }).lane;
// On a Mac that is online, so the simulator's button shows as it does for Jip.
lane.host = 'h_shots';
const jip = { kind: 'person', id: lane.owner, name: 'Jip' } as const;
const at = log.at(-1)!.at;
const extra = (op: Entry['op'], actor: unknown = jip): Entry => ({ seq: log.length + 1, at: at + log.length * 1000, actor, op });
// A message sent from the bar's Claude button: a thread on the lane, not on a screen.
log.push(extra({ type: 'thread.opened', thread: { id: 'th_lane_shots', anchor: { laneId: lane.id }, status: 'open', createdAt: at + 1 }, comment: { id: 'cm_lane_shots', threadId: 'th_lane_shots', author: jip, text: 'Make the alert rows a little calmer @claude', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: at + 1 } }));
// A thread on a screen the map no longer has.
log.push(extra({ type: 'thread.opened', thread: { id: 'th_gone_shots', anchor: { laneId: lane.id, screenId: 'OldOnboarding', stateId: 'default' }, status: 'open', createdAt: at + 2 }, comment: { id: 'cm_gone_shots', threadId: 'th_gone_shots', author: jip, text: 'This step can go', mentions: [], createdAt: at + 2 } }));

// The stills being refreshed, or a refresh that failed: the bar's status for the screens.
const status = arg('status', '');
if (status === 'updating' || status === 'failed') {
  const version = [...log].reverse().find((e) => e.op.type === 'version.created')?.op as { version?: { id: string } } | undefined;
  log.push(extra({ type: 'capture.updated', laneId: lane.id, versionId: version?.version?.id ?? 'v_shots', phase: status, ...(status === 'failed' ? { note: 'xcodebuild failed: the scheme Zwaailicht has no simulator destination' } : {}) }, { kind: 'system' }));
}

const types: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webp': 'image/webp', '.jpg': 'image/jpeg' };

// Who the room says is looking (its /api/me), for the together shots.
let viewer: { id: string; name: string } = { id: jip.id, name: 'Jip' };

async function open(page: Page, people: string[], hash = '', at = `/c/${CANVAS}`) {
  if (process.argv.includes('--debug')) {
    page.on('console', (m) => console.log('console', m.type(), m.text().slice(0, 300)));
    page.on('pageerror', (e) => console.log('pageerror', e.message));
  }
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    let path = url.pathname;
    if (path.startsWith('/api/') && process.argv.includes('--debug')) console.log('api', path);
    if (path.startsWith('/api/')) {
      const me = viewer;
      const body = path === '/api/me'
        ? { person: me, profile: me, canvases: [{ id: CANVAS, name: 'zwaailicht' }], hosts: [] }
        : path.endsWith('/members')
          ? { members: [{ ...me, role: 'owner' }, ...['Anna', 'Bo', ...(only === 'rows' ? ['Teo'] : [])].map((name) => ({ id: `p_${name.toLowerCase()}`, name, role: 'member' }))] }
          : {};
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    }
    const images = `/c/${CANVAS}/images/`;
    if (path.startsWith(images)) path = join('/images', path.slice(images.length));
    const file = path.startsWith('/images/') ? join(demo, path) : join(dist, path);
    if (path.startsWith(`/c/${CANVAS}`) || !existsSync(file) || !statSync(file).isFile() || path === '/') return route.fulfill({ status: 200, contentType: 'text/html', body: readFileSync(join(dist, 'index.html')) });
    return route.fulfill({ status: 200, contentType: types[extname(file)] ?? 'image/png', body: readFileSync(file) });
  });
  await page.routeWebSocket(/\/sync/, (ws) => {
    ws.onMessage((m) => {
      if (m === 'ping') return ws.send('pong');
      const msg = JSON.parse(String(m)) as { t: string };
      if (msg.t !== 'hello') return;
      ws.send(JSON.stringify({ t: 'welcome', canvasId: CANVAS, head: log.length, pong: true, person: jip.id, logId: 'log_shots' }));
      ws.send(JSON.stringify({ t: 'entries', entries: log }));
      ws.send(JSON.stringify({ t: 'hosts', online: ['h_shots'] }));
      ws.send(JSON.stringify({ t: 'here', you: 'c_me', people: [{ conn: 'c_me', person: { id: jip.id, name: 'Jip' } }, ...people.map((name, i) => ({ conn: `c_${i}`, person: { id: `p_${name.toLowerCase()}`, name } }))] }));
    });
  });
  await page.goto(`${ORIGIN}${at}${hash}`);
  await page.waitForSelector('.rail-head', { timeout: 15_000 });
  await page.waitForTimeout(1200);
}

const browser = await chromium.launch();
try {
  const widths = (process.argv.includes('--widths') ? arg('widths', '') : '320,390,480,560,640,700,1280').split(',').map(Number);
  if (only === 'all' || only === 'bar') {
    const out = join(docs, 'bar');
    mkdirSync(out, { recursive: true });
    for (const width of widths) {
      const page = await browser.newPage({ viewport: { width, height: 640 }, deviceScaleFactor: 2, colorScheme: 'light' });
      await open(page, ['Anna', 'Bo']);
      const head = page.locator('.rail-right .rail-head').first();
      const box = await head.boundingBox();
      console.log(`bar ${width}: ${box ? `${Math.round(box.width)}×${Math.round(box.height)} at ${Math.round(box.x)}` : 'none'}`);
      await page.screenshot({ path: join(out, `${label}-${width}.png`), clip: { x: 0, y: 0, width, height: 120 } });
      // With the comments open: the open tab carries its name.
      await page.locator('.rail-right .bar-comments').click();
      await page.waitForTimeout(700);
      const opened = await head.boundingBox();
      console.log(`bar ${width} open: ${opened ? `${Math.round(opened.width)}×${Math.round(opened.height)}` : 'none'}`);
      await page.screenshot({ path: join(out, `${label}-open-${width}.png`), clip: { x: 0, y: 0, width, height: 120 } });
      await page.close();
    }
  }
  if (only === 'all' || only === 'thread') {
    const out = join(docs, 'thread');
    mkdirSync(out, { recursive: true });
    // Whole pages are large: a phone, a pane beside a chat, a window, at 1x.
    for (const width of process.argv.includes('--widths') ? widths : [390, 700, 1280]) {
      for (const id of ['th_lane_shots', 'th_gone_shots', 'th_jYBEFZE5gWOtD6xR']) {
        const page = await browser.newPage({ viewport: { width, height: 760 }, deviceScaleFactor: 1, colorScheme: 'light' });
        // As from a link to the comment, with the comments open beside it.
        await open(page, ['Anna'], `#thread=${id}`);
        const list = page.locator('.rail-right .bar-comments');
        if ((await list.getAttribute('aria-pressed')) !== 'true') await list.click();
        await page.waitForTimeout(900);
        const boxes = await page.evaluate(() => {
          const r = (q: string) => { const b = document.querySelector(q)?.getBoundingClientRect(); return b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } : null; };
          return { level: document.querySelector('.rail-right .rail-head')?.getAttribute('data-level'), trail: [...document.querySelectorAll('.rail-right .rail-trail > *')].map((e) => e.className + ':' + Math.round(e.getBoundingClientRect().right)), thread: r('aside[aria-label="Thread"]'), head: r('.rail-right .rail-head'), rail: r('.rail-right') };
        });
        console.log(`thread ${id} ${width}: ${JSON.stringify(boxes)}`);
        await page.screenshot({ path: join(out, `${label}-${id === 'th_lane_shots' ? 'lane' : id === 'th_gone_shots' ? 'gone' : 'pinned'}-${width}.png`) });
        await page.close();
      }
    }
  }
    // By screen (slice 3): the demo's three branches as three checkouts of one repository, on Teo's and Mira's Macs,
    // each still compared with main's as their Macs would say it. Rows show main's stills and only what differs.
  if (only === 'rows') {
    const out = join(docs, 'together');
    mkdirSync(out, { recursive: true });
    const lanes = log.filter((e) => e.op.type === 'lane.registered').map((e) => (e.op as { lane: Record<string, unknown> }).lane);
    for (const l of lanes) { l.repo = CANVAS; delete l.project; l.host = l.id === lane.id ? 'h_shots' : `h_${String(l.owner)}`; }
    const newest = new Map<string, { id: string; hash: string; laneId: string; key: string }>();
    for (const e of log) {
      if (e.op.type !== 'frame.captured') continue;
      const f = e.op.frame as { id: string; laneId: string; image: { hash: string }; subject: Record<string, unknown> };
      const key = JSON.stringify([f.subject.screenId, f.subject.stateId, f.subject.flowId, f.subject.stepIndex, f.subject.appearance, f.subject.size]);
      newest.set(`${f.laneId} ${key}`, { id: f.id, hash: f.image.hash, laneId: f.laneId, key });
    }
    for (const f of newest.values()) {
      if (f.laneId === lane.id) continue;
      const base = newest.get(`${lane.id} ${f.key}`);
      if (base) log.push(extra({ type: 'frame.compared', laneId: f.laneId, frameId: f.id, baseFrameId: base.id, ratio: base.hash === f.hash ? 0 : 0.18, boxes: base.hash === f.hash ? [] : [{ x: 24, y: 300, width: 354, height: 120 }], moved: [] }, { kind: 'system' }));
    }
    // Who and how far (slice 4): each other checkout's versions say how far it is from its Mac's main.
    const distances = [{ ahead: 3, behind: 1, files: 4 }, { ahead: 1, behind: 0, files: 2 }, { ahead: 0, behind: 2, files: 0 }];
    let d = 0;
    const others = new Map<string, (typeof distances)[number]>();
    for (const e of log) {
      if (e.op.type !== 'version.created') continue;
      const v = (e.op as { version: Record<string, unknown> }).version;
      if (v.laneId === lane.id) { v.base = { branch: 'main', commit: 'a'.repeat(40), ahead: 0, behind: 0, files: 0 }; continue; }
      if (!others.has(String(v.laneId))) others.set(String(v.laneId), distances[d++ % distances.length]!);
      v.base = { branch: 'main', commit: 'a'.repeat(40), ...others.get(String(v.laneId))! };
    }
    // Fold on merge (slice 7), with --fold: Mira's activity-list had work of its own, then is merged into main, whose
    // checkout has made the merge's version and not captured it yet.
    const fold = process.argv.includes('--fold');
    if (fold) {
      const act = 'lane_coin_activity';
      const versionId = [...log].reverse().map((e) => e.op).filter((op) => op.type === 'version.created').map((op) => (op as unknown as { version: { id: string; laneId: string } }).version).find((v) => v.laneId === act)!.id;
      const sys = { kind: 'system' };
      log.push(extra({ type: 'version.measured', laneId: act, versionId, base: { branch: 'main', commit: 'a'.repeat(40), against: 'room', head: 'd'.repeat(40), ahead: 1, behind: 0, files: 3 } }, sys));
      log.push(extra({ type: 'version.created', version: { id: 'v_main_merge', laneId: lane.id, n: 99, kind: 'commit', tree: 't', files: [], summary: 'Merge activity-list', createdAt: at + 50_000, base: { branch: 'main', commit: 'c'.repeat(40), head: 'c'.repeat(40), ahead: 0, behind: 0, files: 0 } } }, sys));
      log.push(extra({ type: 'version.measured', laneId: act, versionId, base: { branch: 'main', commit: 'c'.repeat(40), against: 'room', head: 'd'.repeat(40), ahead: 0, behind: 1, files: 0 } }, sys));
    }
    for (const [filter, file] of [['screens', 'by-screen'], ['all', 'all-checkouts']] as const) {
      for (const width of [390, 1280]) {
        const page = await browser.newPage({ viewport: { width, height: 760 }, deviceScaleFactor: 1, colorScheme: 'light' });
        await page.addInitScript((f) => { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; if (k.startsWith('checkouts:')) localStorage.removeItem(k); } localStorage.setItem(`checkouts:/c/cv_shots:lane_coin_send`, f); }, filter);
        await open(page, [], '?project=lane_coin_send');
        await page.waitForTimeout(600);
        console.log(`rows ${file} ${width}: ${JSON.stringify(await page.evaluate(() => ({ filter: document.querySelector('.bar-checkouts')?.textContent, frames: [...document.querySelectorAll('.frame-title, [data-frame-title]')].map((n) => n.textContent).slice(0, 12) })))}`);
        await page.screenshot({ path: join(out, `${label}-rows-${fold ? 'fold-' : ''}${file}-${width}.png`) });
        if (fold) console.log(`fold ${file} ${width}: ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.group-fold')].map((n) => n.textContent)))}`);
        if (width === 1280 && filter === 'screens') {
          await page.locator('.bar-checkouts').click();
          await page.waitForTimeout(400);
          await page.screenshot({ path: join(out, `${label}-rows-filter-${width}.png`), clip: { x: 0, y: 0, width, height: 240 } });
        }
        if (width === 1280 && filter === 'screens') {
          // Close in on the first row: the faces beside its name, and each variant's owner, branch and distance.
          await page.keyboard.press('Escape');
          // Closer, around the middle of the window, where the Send row's variants are.
          for (let i = 0; i < 2; i++) { await page.locator('button[aria-label="Zoom in"]').click(); await page.waitForTimeout(300); }
          await page.waitForTimeout(600);
          console.log(`who ${width}: ${JSON.stringify(await page.evaluate(() => ({ faces: [...document.querySelectorAll('.group-faces')].map((n) => n.getAttribute('title')).slice(0, 4), lines: [...document.querySelectorAll('.frame-distance')].map((n) => n.textContent).slice(0, 6) })))}`);
          await page.screenshot({ path: join(out, `${label}-who-${width}.png`) });
        }
        if (filter === 'screens') {
          // Compare (slice 5): a variant selected, its wipe against the base on the canvas, then beside the base.
          const variant = page.locator('.frame:has(.frame-who)').first();
          // The surface takes the pointer: clicked where the still's title is drawn.
          const titleAt = await variant.locator('.frame-title').boundingBox();
          if (titleAt) await page.mouse.click(titleAt.x + 4, titleAt.y + titleAt.height / 2);
          await page.waitForTimeout(400);
          // The keys, with the screen's panel open: its comment box does not take them.
          await page.keyboard.press('KeyC');
          await page.waitForTimeout(300);
          const box = await variant.locator('.frame-still').boundingBox();
          if (box) { await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5); await page.waitForTimeout(400); }
          console.log(`compare wipe ${width}: ${JSON.stringify(await page.evaluate(() => ({ focus: document.activeElement?.tagName, labels: [...document.querySelectorAll('.frame[data-comparing] .wipe-labels span')].map((n) => n.textContent), panel: document.querySelector('.panel-compare')?.textContent })))}`);
          await page.screenshot({ path: join(out, `${label}-compare-wipe-${width}.png`) });
          await page.keyboard.press('Shift+KeyC');
          await page.waitForTimeout(700);
          console.log(`compare side ${width}: ${JSON.stringify(await page.evaluate(() => ({ title: document.querySelector('.compare-sheet h2')?.textContent, sides: [...document.querySelectorAll('.compare-side figcaption')].map((n) => n.textContent), boxes: document.querySelectorAll('.compare-boxes rect').length })))}`);
          await page.screenshot({ path: join(out, `${label}-compare-side-${width}.png`) });
          await page.locator('.compare-sheet [role="radio"]', { hasText: 'Wipe' }).click();
          await page.waitForTimeout(500);
          const sheet = await page.locator('.compare-sheet .takes-wipe').boundingBox();
          if (sheet) { await page.mouse.move(sheet.x + sheet.width * 0.4, sheet.y + sheet.height * 0.5); await page.waitForTimeout(300); }
          await page.screenshot({ path: join(out, `${label}-compare-sheet-wipe-${width}.png`) });
          await page.keyboard.press('Escape');
          await page.waitForTimeout(300);
          console.log(`compare closed ${width}: ${await page.locator('.compare-sheet').count()}`);
          // Return writes on the still: then C is a letter in the comment, never a compare.
          const comparingBefore = await page.locator('.frame[data-comparing]').count();
          await page.keyboard.press('Enter');
          await page.keyboard.press('KeyC');
          await page.waitForTimeout(200);
          console.log(`compare typing ${width}: ${JSON.stringify(await page.evaluate(() => ({ focus: document.activeElement?.tagName, text: (document.activeElement as HTMLTextAreaElement | null)?.value })))} comparing ${comparingBefore} → ${await page.locator('.frame[data-comparing]').count()}`);
        }
        await page.close();
      }
    }
  }
  if (only === 'together') {
    const out = join(docs, 'together');
    mkdirSync(out, { recursive: true });
    // Two more checkouts of the same repository, on Anna's Mac: her main, and a branch of hers.
    const anna = { kind: 'person', id: 'p_anna', name: 'Anna' } as const;
    const theirs = (id: string, branch: string, n: number): Entry => ({ seq: log.length + 1, at: at + 10_000 + n, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: { ...lane, id, owner: anna.id, host: 'h_anna', branch, createdAt: at + 10_000 + n } } });
    log.push(theirs('lane_anna_main', 'main', 1));
    log.push(theirs('lane_anna_port', 'anna/port-forward', 2));
    // Her name in the log, as a comment of hers gives it.
    log.push(extra({ type: 'thread.opened', thread: { id: 'th_anna_hello', anchor: { laneId: 'lane_anna_main' }, status: 'open', createdAt: at + 10_003 }, comment: { id: 'cm_anna_hello', threadId: 'th_anna_hello', author: anna, text: 'My checkout is here too', mentions: [], createdAt: at + 10_003 } }, anna));
    for (const [who, file] of [[{ id: jip.id, name: 'Jip' }, 'jip'], [{ id: anna.id, name: 'Anna' }, 'anna'], [{ id: 'p_bo', name: 'Bo' }, 'bo']] as const) {
      viewer = who;
      for (const width of [390, 1280]) {
        const page = await browser.newPage({ viewport: { width, height: 760 }, deviceScaleFactor: 1, colorScheme: 'light' });
        await open(page, ['Anna', 'Bo'].filter((n) => n !== who.name));
        const shown = await page.evaluate(() => ({ title: document.querySelector('.bar-title')?.textContent, project: new URL(location.href).searchParams.get('project'), options: document.querySelector('.bar-project')?.textContent }));
        console.log(`together ${file} ${width}: ${JSON.stringify(shown)}`);
        await page.screenshot({ path: join(out, `${label}-opens-as-${file}-${width}.png`) });
        if (width === 1280 && file === 'anna') {
          const select = page.locator('.bar-project');
          if (await select.count()) {
            await select.click();
            await page.waitForTimeout(400);
            console.log(`together switcher: ${JSON.stringify(await page.locator('.select-option').allTextContents())}`);
            await page.screenshot({ path: join(out, `${label}-switcher-${width}.png`) });
            await page.locator('.select-option').first().click();
            await page.waitForTimeout(900);
            console.log(`together switched: ${JSON.stringify(await page.evaluate(() => ({ title: document.querySelector('.bar-title')?.textContent, project: new URL(location.href).searchParams.get('project') })))}`);
            await page.screenshot({ path: join(out, `${label}-switched-${width}.png`) });
          }
        }
        await page.close();
      }
    }
    // Ask mine instead (slice 6): the three as checkouts of one repository; as Anna, on Jip's thread about Send.
    for (const e of log) if (e.op.type === 'lane.registered') (e.op as { lane: { repo?: string } }).lane.repo = CANVAS;
    viewer = { id: anna.id, name: 'Anna' };
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 760 }, deviceScaleFactor: 1, colorScheme: 'light' });
      await open(page, ['Bo'], '#lane=lane_coin_main&thread=th_coinPick00001');
      const list = page.locator('.rail-right .bar-comments');
      if (width === 1280 && (await list.getAttribute('aria-pressed')) !== 'true') await list.click();
      await page.waitForTimeout(700);
      console.log(`ask mine ${width}: ${JSON.stringify({ button: await page.locator('.ask-mine-open').count() })}`);
      await page.screenshot({ path: join(out, `${label}-ask-mine-${width}.png`) });
      if (await page.locator('.ask-mine-open').count()) {
        await page.locator('.ask-mine-open').click();
        await page.waitForTimeout(400);
        console.log(`ask mine open ${width}: ${JSON.stringify(await page.evaluate(() => ({ head: document.querySelector('.ask-mine-head span')?.textContent, text: (document.querySelector('.ask-mine textarea') as HTMLTextAreaElement | null)?.value, hint: document.querySelector('.ask-mine .composer')?.textContent })))}`);
        await page.screenshot({ path: join(out, `${label}-ask-mine-open-${width}.png`) });
      }
      await page.close();
    }
    // Once asked: hers links back, and the original lists it.
    log.push(extra({ type: 'thread.opened', thread: { id: 'th_anna_asked', anchor: { laneId: 'lane_anna_port', screenId: 'Send' }, status: 'open', createdAt: at + 10_010, askedFrom: 'th_coinPick00001' }, comment: { id: 'cm_anna_asked', threadId: 'th_anna_asked', author: anna, text: 'Choosing who to pay is one tap too many. @claude', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: at + 10_010 } }, anna));
    for (const [id, file, laneId] of [['th_anna_asked', 'asked', 'lane_anna_port'], ['th_coinPick00001', 'original', 'lane_coin_main']] as const) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1, colorScheme: 'light' });
      await open(page, ['Bo'], `#lane=${laneId}&thread=${id}`);
      const list = page.locator('.rail-right .bar-comments');
      if ((await list.getAttribute('aria-pressed')) !== 'true') await list.click();
      await page.waitForTimeout(700);
      console.log(`ask mine ${file}: ${JSON.stringify(await page.locator('.thread-links').allTextContents())}`);
      await page.screenshot({ path: join(out, `${label}-ask-mine-${file}-1280.png`) });
      await page.close();
    }
    viewer = { id: jip.id, name: 'Jip' };
    // The demo on the front page (the fixture, no room): its three branches are opened from the same switcher.
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 760 }, deviceScaleFactor: 1, colorScheme: 'light' });
      await open(page, [], '', '/demo');
      await page.waitForTimeout(900);
      const select = page.locator('.bar-project');
      await select.click();
      await page.waitForTimeout(400);
      console.log(`together demo switcher ${width}: ${JSON.stringify(await page.locator('.select-option').allTextContents())}`);
      await page.screenshot({ path: join(out, `${label}-demo-switcher-${width}.png`) });
      await page.locator('.select-option').nth(1).click();
      await page.waitForTimeout(900);
      console.log(`together demo switched ${width}: ${JSON.stringify(await page.evaluate(() => ({ title: document.querySelector('.bar-title')?.textContent, branch: document.querySelector('.project-branch')?.textContent, project: new URL(location.href).searchParams.get('project'), frames: document.querySelectorAll('[data-frame-id]').length })))}`);
      await page.screenshot({ path: join(out, `${label}-demo-switched-${width}.png`) });
      await page.close();
    }
  }
} finally {
  await browser.close();
}
