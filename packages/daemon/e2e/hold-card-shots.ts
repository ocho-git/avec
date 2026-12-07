// Renders the hold card in each of its states to PNGs, so it can be looked at without setting anything up: a
// throwaway daemon on its own port and folder, a scratch project, the built canvas in headless Chromium as the owner,
// and each state written as the Mac would write it. Build the canvas first (npm run build -w @avec/canvas).
//
//   node packages/daemon/e2e/hold-card-shots.ts [--out docs/design/hold-card]
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startDaemon } from '../src/server.ts';

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback; };
const OUT = arg('out', new URL('../../../docs/design/hold-card/', import.meta.url).pathname);

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-hold-')));
const home = join(scratch, 'home');
const root = join(scratch, 'Checkout');
mkdirSync(home); mkdirSync(root);
const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
git('init', '-q', '-b', 'main');
writeFileSync(join(root, 'README.md'), 'Checkout\n');
git('add', '-A'); git('commit', '-qm', 'one');

const own = await startDaemon({ port: 0, home, tidyStills: false });
const base = `http://127.0.0.1:${own.port}`;
const system = { kind: 'system' } as const;
const lane = own.lanes.register(root, own.me.id);
const versionId = own.store.state.runs?.[lane.id]?.versionId ?? 'v_fixture';
// Its first build allowed, as on a Mac that has run it before: the Mac does not ask it again between states.
const first = own.store.state.runs?.[lane.id];
if (first) own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: first.versionId } as never);
await own.runs.answered();
const anna = { id: 'p_anna', name: 'Anna' };
const bo = { id: 'p_bo', name: 'Bo' };
const since = Date.now() - 40 * 60_000;

type Step = { type: string; [k: string]: unknown };
/** Each state: what the Mac (and its owner) wrote, from a closed card. */
const states: [name: string, steps: { actor: 'mac' | 'owner' | 'claude'; op: Step }[]][] = [
  ['01-waiting', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, closes: true } }]],
  ['02-waiting-with-your-edits', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, others: [bo], mine: true, since, closes: true } }]],
  ['03-chat-still-working', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, working: true, closes: true } }]],
  // Once the chat stops, the Mac asks again: the same card, without the note.
  ['04-asks-again', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, closes: true } }]],
  ['05-could-not-read', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, unread: 'Checkout: fatal: index file corrupt', closes: true } }]],
  ['06-git-folder-changed', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, unread: 'Checkout: The project’s git folder changed.', closes: true } }]],
  ['07-first-build', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, firstBuild: true, closes: true } }]],
  ['08-new-to-avec', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: { id: 'new-checkout', name: 'Checkout' }, firstBuild: true, closes: true } }]],
  ['09-declined', [
    { actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, closes: true } },
    { actor: 'owner', op: { type: 'run.declined', laneId: lane.id, versionId } },
  ]],
  ['10-queued', [
    { actor: 'claude', op: { type: 'turn.started', turnId: 't_fixture', laneId: lane.id, sessionId: 's_fixture' } },
    { actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, closes: true } },
    { actor: 'owner', op: { type: 'run.allowed', laneId: lane.id, versionId } },
    { actor: 'mac', op: { type: 'run.queued', laneId: lane.id, versionId, turnId: 't_fixture' } },
  ]],
];

// The queued card stays while its chat runs. This Mac would build at once (no chat of its own runs here) and close
// it: for that one picture, its close is left out.
const append = own.store.append.bind(own.store);
let keepCard = false;
own.store.append = ((actor: never, op: { type: string }) => (keepCard && op.type === 'run.closed' ? undefined : append(actor, op as never))) as typeof own.store.append;

const browser = await chromium.launch();
try {
  mkdirSync(OUT, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 760, height: 420 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const code = ((await (await fetch(`${base}/open/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: '{}' })).json()) as { code: string }).code;
  await page.goto(`${base}/open?code=${code}&to=${encodeURIComponent(`/?project=${lane.id}&local=`)}`);
  for (const [name, steps] of states) {
    keepCard = false;
    if (own.store.state.runs?.[lane.id]) own.store.append(system, { type: 'run.closed', laneId: lane.id } as never);
    keepCard = name === '10-queued';
    for (const { actor, op } of steps) own.store.append(actor === 'mac' ? system : actor === 'claude' ? { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's_fixture' } : own.me, op as never);
    await new Promise((r) => setTimeout(r, 300));
    const card = page.locator('.hold-card').first();
    await card.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(400); // Its arrival animation.
    const box = (await card.boundingBox())!;
    const pad = 24;
    await page.screenshot({ path: join(OUT, `${name}.png`), clip: { x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2 } });
    console.log(`${name}: ${(await card.innerText()).replace(/\n+/g, ' | ')}`);
  }
} finally {
  await browser.close();
  await own.close();
  rmSync(scratch, { recursive: true, force: true });
}
