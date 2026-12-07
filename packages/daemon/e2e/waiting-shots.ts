// Renders the home page's "Waiting for you" list in each of its states to PNGs: a throwaway daemon on its own port
// and folder, scratch projects, the built canvas in headless Chromium as the owner. Held changes are written as the
// Mac writes them; a chat's approval and a chat not reporting are added to what the page's socket receives, in the
// daemon's own message shapes. Build the canvas first (npm run build -w @avec/canvas).
//
//   node packages/daemon/e2e/waiting-shots.ts [--out docs/design/waiting]
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startDaemon } from '../src/server.ts';

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback; };
const OUT = arg('out', new URL('../../../docs/design/waiting/', import.meta.url).pathname);

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-waiting-')));
const home = join(scratch, 'home');
mkdirSync(home);
const project = (name: string) => {
  const root = join(scratch, name);
  mkdirSync(root);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(root, 'README.md'), `${name}\n`);
  git('add', '-A'); git('commit', '-qm', 'one');
  return root;
};

const own = await startDaemon({ port: 0, home, tidyStills: false });
const base = `http://127.0.0.1:${own.port}`;
const system = { kind: 'system' } as const;
const lanes = ['Zwaailicht', 'Sudoku', 'Checkout'].map((name) => own.lanes.register(project(name), own.me.id));
const [zwaai, sudoku, checkout] = lanes as [typeof lanes[number], typeof lanes[number], typeof lanes[number]];
// Their first builds allowed, as on a Mac that has run them before.
for (const lane of lanes) {
  const first = own.store.state.runs?.[lane.id];
  if (first) own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: first.versionId } as never);
}
await own.runs.answered();
const versionOf = (laneId: string) => own.store.state.laneVersions[laneId]?.at(-1) ?? 'v_fixture';
const anna = { id: 'p_anna', name: 'Anna' };
const bo = { id: 'p_bo', name: 'Bo' };
const since = Date.now() - 40 * 60_000;

type Extra = { reporting?: string[]; approvals?: { laneId: string; title: string }[] };
type Step = { actor: 'mac' | 'owner'; op: { type: string; [k: string]: unknown } };
const states: [name: string, steps: Step[], extra: Extra][] = [
  ['01-nothing-waiting', [], {}],
  ['02-one-change', [{ actor: 'mac', op: { type: 'run.waiting', laneId: zwaai.id, versionId: versionOf(zwaai.id), by: anna, since, closes: true } }], {}],
  ['03-first-build', [{ actor: 'mac', op: { type: 'run.waiting', laneId: checkout.id, versionId: versionOf(checkout.id), by: { id: 'new-checkout', name: 'Checkout' }, firstBuild: true, closes: true } }], {}],
  ['04-tool-approval', [], { approvals: [{ laneId: sudoku.id, title: 'Run npm install in Sudoku?' }] }],
  ['05-chat-not-reporting', [], { reporting: [zwaai.id] }],
  ['06-everything', [
    { actor: 'mac', op: { type: 'run.waiting', laneId: zwaai.id, versionId: versionOf(zwaai.id), by: anna, others: [bo], since, closes: true } },
    { actor: 'mac', op: { type: 'run.waiting', laneId: checkout.id, versionId: versionOf(checkout.id), by: { id: 'new-checkout', name: 'Checkout' }, firstBuild: true, closes: true } },
    { actor: 'mac', op: { type: 'run.waiting', laneId: sudoku.id, versionId: versionOf(sudoku.id), by: bo, since, closes: true } },
    { actor: 'owner', op: { type: 'run.declined', laneId: sudoku.id, versionId: versionOf(sudoku.id) } },
  ], { approvals: [{ laneId: sudoku.id, title: 'Run npm install in Sudoku?' }], reporting: [zwaai.id] }],
  ['07-everything-390-wide', [], { approvals: [{ laneId: sudoku.id, title: 'Run npm install in Sudoku?' }], reporting: [zwaai.id] }],
];

const browser = await chromium.launch();
try {
  mkdirSync(OUT, { recursive: true });
  for (const [name, steps, extra] of states) {
    // Each state from a closed card, except the narrow one, which keeps what the one before it showed.
    if (!name.includes('390')) for (const lane of lanes) if (own.store.state.runs?.[lane.id]) own.store.append(system, { type: 'run.closed', laneId: lane.id } as never);
    for (const { actor, op } of steps) own.store.append(actor === 'mac' ? system : own.me, op as never);
    const page = await browser.newPage({ viewport: name.includes('390') ? { width: 390, height: 1100 } : { width: 1180, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
    // What the daemon would send for a chat waiting on an approval, and for a chat not reporting.
    await page.routeWebSocket(/\/sync/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((m) => ws.send(m));
      ws.onMessage((m) => server.send(m));
      setTimeout(() => {
        for (const laneId of extra.reporting ?? []) ws.send(JSON.stringify({ t: 'reporting', laneId, state: 'silent' }));
        for (const a of extra.approvals ?? []) ws.send(JSON.stringify({ t: 'conversation', update: { target: { laneId: a.laneId, agent: 'codex' }, items: [], status: { phase: 'waiting', mode: 'managed', requests: [{ id: 'r_fixture', kind: 'approval', title: a.title }] } } }));
      }, 600);
    });
    const code = ((await (await fetch(`${base}/open/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: '{}' })).json()) as { code: string }).code;
    await page.goto(`${base}/open?code=${code}&to=${encodeURIComponent('/?local')}`);
    await page.locator('.cards').waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(1500);
    const list = page.locator('.waiting');
    const shown = await list.count();
    await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: false });
    console.log(`${name}: ${shown ? (await list.innerText()).replace(/\n+/g, ' | ') : '(nothing above the projects)'}`);
    await page.close();
  }
} finally {
  await browser.close();
  await own.close();
  rmSync(scratch, { recursive: true, force: true });
}
