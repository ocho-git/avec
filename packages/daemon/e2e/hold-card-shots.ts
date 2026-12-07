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
  ['04-after-the-chat-stops', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, closes: true } }]],
  ['05-could-not-read', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, unread: 'Checkout: The project’s git folder is damaged.', closes: true } }]],
  ['06-git-folder-changed', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, unread: 'Checkout: The project’s git folder changed.', closes: true } }]],
  ['07-first-build', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, firstBuild: true, closes: true } }]],
  ['08-new-to-avec', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: { id: 'new-checkout', name: 'Checkout' }, firstBuild: true, closes: true } }]],
  ['09-declined', [
    { actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, closes: true } },
    { actor: 'owner', op: { type: 'run.declined', laneId: lane.id, versionId } },
  ]],
  ['11-asked-again', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, again: true, closes: true } }]],
  // Said yes on this page; the Mac never took it (an older Avec there): after 20 seconds the card says so.
  ['12-not-taken', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, closes: true } }]],
  ['13-waiting-390-wide', [{ actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, closes: true } }]],
  ['10-queued', [
    { actor: 'claude', op: { type: 'turn.started', turnId: 't_fixture', laneId: lane.id, sessionId: 's_fixture' } },
    { actor: 'mac', op: { type: 'run.waiting', laneId: lane.id, versionId, by: anna, since, closes: true } },
    { actor: 'owner', op: { type: 'run.allowed', laneId: lane.id, versionId } },
    { actor: 'mac', op: { type: 'run.queued', laneId: lane.id, versionId, turnId: 't_fixture' } },
  ]],
];

// The queued card stays while its chat runs. This Mac would build at once (no chat of its own runs here) and close
// it: for that picture, its close is left out. For the yes it never took, everything the Mac says about cards is.
const append = own.store.append.bind(own.store);
let keep: 'close' | 'all' | undefined;
own.store.append = ((actor: { kind: string }, op: { type: string }) => (
  (keep === 'close' && op.type === 'run.closed') || (keep === 'all' && actor.kind === 'system' && op.type.startsWith('run.')) ? undefined : append(actor as never, op as never)
)) as typeof own.store.append;

const browser = await chromium.launch();
try {
  mkdirSync(OUT, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 760, height: 520 }, deviceScaleFactor: 2, colorScheme: 'light' });
  await page.clock.install();
  const code = ((await (await fetch(`${base}/open/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: '{}' })).json()) as { code: string }).code;
  await page.goto(`${base}/open?code=${code}&to=${encodeURIComponent(`/?project=${lane.id}&local=`)}`);
  for (const [name, steps] of states) {
    keep = undefined;
    if (own.store.state.runs?.[lane.id]) own.store.append(system, { type: 'run.closed', laneId: lane.id } as never);
    if (name === '10-queued') keep = 'close';
    await page.setViewportSize(name.includes('390') ? { width: 390, height: 640 } : { width: 760, height: 520 });
    for (const { actor, op } of steps) own.store.append(actor === 'mac' ? system : actor === 'claude' ? { kind: 'agent', agent: 'claude', laneId: lane.id, sessionId: 's_fixture' } : own.me, op as never);
    await new Promise((r) => setTimeout(r, 300));
    const card = page.locator('.hold-card').first();
    await card.waitFor({ state: 'visible', timeout: 10_000 });
    if (name === '12-not-taken') {
      keep = 'all';
      await card.getByRole('button', { name: 'Build and run' }).click();
      await new Promise((r) => setTimeout(r, 500));
      await page.clock.fastForward(31_000);
      await page.getByText('hasn’t taken your yes').waitFor({ timeout: 10_000 });
    }
    await page.clock.fastForward(400); // Its arrival animation.
    await page.waitForTimeout(100);
    // From the top of the page, so the rail heads show the card covers nothing.
    const box = (await card.boundingBox())!;
    const width = page.viewportSize()!.width;
    await page.screenshot({ path: join(OUT, `${name}.png`), clip: { x: 0, y: 0, width, height: Math.min(page.viewportSize()!.height, box.y + box.height + 24) } });
    console.log(`${name}: ${(await card.innerText()).replace(/\n+/g, ' | ')}`);
  }
} finally {
  await browser.close();
  await own.close();
  rmSync(scratch, { recursive: true, force: true });
}
