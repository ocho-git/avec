// Local integration audit. Use a disposable checkout, never the user's working copy.
// This exercises existing plumbing; it is not a browser capture implementation.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import sharp from 'sharp';
import { admit, type Frame, type Op } from '../../packages/protocol/src/index.ts';
import { startDaemon } from '../../packages/daemon/src/server.ts';
import { Stills } from '../../packages/daemon/src/capture/stills.ts';
import { compareStills } from '../../packages/daemon/src/capture/diff.ts';

const root = resolve(process.argv[2] ?? 'spikes/8-web-project/testbed');
const out = resolve('spikes/8-web-project/out');
mkdirSync(out, { recursive: true });
if (!existsSync(join(root, '.git'))) throw new Error('Pass a disposable Git checkout.');
if (!root.includes('/tmp/') && !root.includes('/spikes/8-web-project/testbed')) throw new Error('Use a disposable testbed path.');
mkdirSync(join(root, '.avec'), { recursive: true });
writeFileSync(join(root, '.avec/map.json'), JSON.stringify({ version: 1, app: { name: 'Sudoku web audit' }, screens: [
  { id: 'Lesson', title: 'How to play', source: 'components/how-to-play/HowToPlayLabs.tsx', states: [{ id: 'desktop', title: 'Desktop' }, { id: 'mobile', title: 'Mobile' }] },
], transitions: [], flows: [] }));
const serve = process.argv.includes('--serve');
const daemon = await startDaemon({ port: serve ? 4761 : 0, home: join(out, `data-${Date.now()}`), tidyStills: false,
  wakeRun: async () => { throw new Error('No real agent may run in this audit.'); },
  codexConnect: async () => { throw new Error('No real agent may run in this audit.'); },
});
const base = `http://127.0.0.1:${daemon.port}`;
const post = async (path: string, body: unknown) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
try {
  const registered = daemon.lanes.register(root, daemon.me.id);
  const report: Record<string, unknown> = {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    registrationPlatform: registered.platform,
    webCaptureAttempt: await post('/capture', { cwd: root, url: 'http://127.0.0.1:3047/how-to-play' }),
    webBuildAttempt: await post('/tools/build', { cwd: root }),
    limits: 'Synthetic image fixtures and direct tool calls: no browser adapter, real agent delivery or automatic capture is implied.',
  };
  // Force a web lane through the protocol to test downstream compatibility independently of registration.
  const lane = { ...registered, platform: 'web' as const };
  daemon.store.append({ kind: 'system' }, { type: 'lane.registered', lane });
  const version = () => daemon.store.state.laneVersions[lane.id]!.at(-1)!;
  const v1 = version();
  const region = { identifier: '[data-testid="quick-start-lab"] button[aria-label="Choose 3"]', label: 'Choose 3', kind: 'button', frame: { x: 80, y: 200, width: 44, height: 44 } };
  const picture = (width: number, height: number, header: boolean) => sharp({ create: { width, height, channels: 3, background: '#eeeeee' } })
    .composite(header ? [{ input: Buffer.from('<svg width="100" height="20"><rect width="100" height="20" fill="red"/></svg>'), left: 10, top: 10 }] : []).png().toBuffer();
  const stills = new Stills(daemon.store, lane, v1);
  for (const [stateId, width, height] of [['desktop', 1280, 800], ['mobile', 390, 844]] as const) {
    stills.add({ subject: { screenId: 'Lesson', stateId }, source: 'web', title: `Protocol fixture: ${stateId}`, png: await picture(width, height, false), screen: { width, height }, regions: [region], sourceFile: 'components/how-to-play/HowToPlayLabs.tsx' });
  }
  await stills.done();
  assert.equal(stills.frames.length, 2);
  report.webFrameStorage = stills.frames.map(id => { const f = daemon.store.state.frames[id]!; return { source: f.source, width: f.image.width, height: f.image.height, scale: f.image.scale }; });
  report.commentTools = [];
  for (const agent of ['claude', 'codex'] as const) {
    const threadId = `th_web${agent}001`;
    const proposed: Op = { type: 'thread.opened', thread: { id: threadId, anchor: { laneId: lane.id, screenId: 'Lesson', stateId: 'desktop', element: region.identifier }, status: 'open', createdAt: Date.now() }, comment: { id: `c_web${agent}001`, threadId, author: daemon.me, text: `@${agent} Audit only: inspect the lesson's Choose 3 control. Do not edit source.`, mentions: [], createdAt: Date.now() } };
    const accepted = admit(proposed, daemon.store.state, daemon.me);
    assert.notEqual(typeof accepted, 'string');
    daemon.store.append(daemon.me, accepted as Op);
    const context = await daemon.lanes.context(threadId, { agent, sessionId: `web-audit-${agent}` }) as { receipt: string; element: string; screenshot: string; elementCrop: string; sourceFile: string };
    assert.equal(context.element, region.identifier);
    assert.equal(context.sourceFile, 'components/how-to-play/HowToPlayLabs.tsx');
    assert.ok(existsSync(context.screenshot) && existsSync(context.elementCrop));
    daemon.lanes.reply(threadId, 'Test receipt: web element context arrived.', 'done', { agent, sessionId: `web-audit-${agent}`, laneId: lane.id }, context.receipt);
    (report.commentTools as unknown[]).push({ agent, screenshot: true, elementCrop: true, selector: context.element, sourceFile: context.sourceFile, receiptedReply: true });
  }
  writeFileSync(join(root, '.avec/web-audit.css'), `/* Disposable Git snapshot probe ${Date.now()}, not loaded by the website. */\n`);
  daemon.lanes.syncVersion(lane);
  assert.notEqual(version(), v1);
  report.cssSnapshot = daemon.store.state.versions[version()]!.files.some(f => f.path === '.avec/web-audit.css');
  report.automaticWebRefresh = daemon.store.state.captures?.[lane.id] ?? null;
  const after = new Stills(daemon.store, lane, version());
  after.add({ subject: { screenId: 'Lesson', stateId: 'desktop' }, source: 'web', title: 'Header-only change fixture', png: await picture(1280, 800, true), screen: { width: 1280, height: 800 }, regions: [region] });
  await after.done();
  const changed: Frame = daemon.store.state.frames[after.frames[0]!]!;
  assert.notEqual(changed.image.hash, daemon.store.state.frames[stills.frames[0]!]!.image.hash);
  report.webHeaderOnlyChangeDetected = !!changed.change;
  const rawDiff = await compareStills(daemon.store.image(daemon.store.state.frames[stills.frames[0]!]!.image.hash)!, daemon.store.image(changed.image.hash)!, 1, 0);
  assert.ok(rawDiff.ratio > 0);
  report.webHeaderChangeDetectedWithoutIOSMask = rawDiff.ratio > 0;
  // Optional real screenshots and DOM bounds exported by the in-app browser.
  // Importing them proves the existing downstream path, not automatic browser capture.
  const imported = new Stills(daemon.store, lane, version());
  for (const stateId of ['desktop', 'mobile']) {
    const file = join(out, `lesson-${stateId}.jpg`), bounds = join(out, `lesson-${stateId}-region.json`);
    if (!existsSync(file) || !existsSync(bounds)) continue;
    const { width, height } = await sharp(file).metadata();
    assert.ok(width && height);
    const frame = JSON.parse(readFileSync(bounds, 'utf8'));
    assert.ok(frame.x >= 0 && frame.y >= 0 && frame.x + frame.width <= width && frame.y + frame.height <= height);
    imported.add({ subject: { screenId: 'Lesson', stateId }, source: 'web', title: `Browser import: lesson success (${stateId})`, png: await sharp(file).png().toBuffer(), screen: { width, height }, regions: [{ ...region, frame }], sourceFile: 'components/how-to-play/HowToPlayLabs.tsx' });
  }
  await imported.done();
  report.manualBrowserImports = imported.frames.map(id => { const f = daemon.store.state.frames[id]!; return { state: f.subject.stateId, width: f.image.width, height: f.image.height }; });
  if (imported.frames.length) {
    for (const agent of ['claude', 'codex'] as const) {
      const context = await daemon.lanes.context(`th_web${agent}001`, { agent, sessionId: `web-audit-${agent}` }) as { receipt: string; screenshot: string; elementCrop: string };
      assert.ok(existsSync(context.screenshot) && existsSync(context.elementCrop));
      daemon.lanes.reply(`th_web${agent}001`, 'Test receipt: actual browser screenshot and button crop verified.', 'done', { agent, sessionId: `web-audit-${agent}`, laneId: lane.id }, context.receipt);
    }
    report.realBrowserContextAndReplies = true;
  }
  if (serve) report.preview = `${base}/?local&project=${lane.id}`;
  writeFileSync(join(out, 'audit.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (serve) await new Promise<void>(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
} finally { await daemon.close(); }
