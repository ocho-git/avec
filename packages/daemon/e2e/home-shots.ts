// Renders a Mac's own home page in a few states to PNGs, for the design pass: no projects yet, several projects (one
// with stills, one on two branches), the same with something waiting, and a narrow window. A throwaway daemon on its
// own port and folder, scratch projects, the built canvas in headless Chromium as the owner. Build the canvas first.
//
//   node packages/daemon/e2e/home-shots.ts --out docs/design/home/before
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { chromium } from 'playwright';
import { startDaemon } from '../src/server.ts';

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1]! : fallback; };
const OUT = arg('out', new URL('../../../docs/design/home/', import.meta.url).pathname);

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'avec-home-')));
const home = join(scratch, 'home');
mkdirSync(home);
const git = (root: string, ...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
const project = (name: string) => {
  const root = join(scratch, name);
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'README.md'), `${name}\n`);
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'one');
  return root;
};

const own = await startDaemon({ port: 0, home, tidyStills: false });
const base = `http://127.0.0.1:${own.port}`;
const system = { kind: 'system' } as const;

/** A plain phone-sized still in a calm colour, kept as the daemon keeps pictures. */
const still = async (hex: string) => {
  const png = await sharp({ create: { width: 1206, height: 2622, channels: 3, background: hex } }).png().toBuffer();
  return own.store.putStill(png);
};

const browser = await chromium.launch();
const shoot = async (name: string, width: number, height: number) => {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2, colorScheme: 'light' });
  const code = ((await (await fetch(`${base}/open/code`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-avec-owner': own.ownerKey }, body: '{}' })).json()) as { code: string }).code;
  await page.goto(`${base}/open?code=${code}&to=${encodeURIComponent('/?local')}`);
  await page.locator('.home').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
  console.log(name);
  await page.close();
};
try {
  mkdirSync(OUT, { recursive: true });
  await shoot('01-no-projects', 1180, 760);
  const names = ['Zwaailicht', 'Sudoku', 'Checkout'];
  const lanes = names.map((name) => own.lanes.register(project(name), own.me.id));
  for (const lane of lanes) {
    const first = own.store.state.runs?.[lane.id];
    if (first) own.store.append(own.me, { type: 'run.allowed', laneId: lane.id, versionId: first.versionId } as never);
  }
  await own.runs.answered();
  // Zwaailicht has a screen; Sudoku is also open on a second branch, as a worktree.
  const z = lanes[0]!;
  const version = own.store.state.laneVersions[z.id]?.at(-1);
  if (version) {
    const image = await still('#f2c94c');
    own.store.append(system, { type: 'frame.captured', frame: { id: 'f_home', laneId: z.id, versionId: version, subject: { screenId: 'Home', stateId: 'default' }, source: 'flow', title: 'Home', image: { ...image, scale: 3 }, regions: [], capturedAt: Date.now() } } as never);
  }
  const sudokuRoot = join(scratch, 'Sudoku');
  git(sudokuRoot, 'worktree', 'add', '-q', '-b', 'dark-mode', join(scratch, 'Sudoku-dark-mode'));
  own.lanes.register(join(scratch, 'Sudoku-dark-mode'), own.me.id);
  for (const run of Object.values(own.store.state.runs ?? {})) if (run.by.id === 'new-checkout') own.store.append(own.me, { type: 'run.allowed', laneId: run.laneId, versionId: run.versionId } as never);
  await own.runs.answered();
  await shoot('02-projects', 1180, 900);
  own.store.append(system, { type: 'run.waiting', laneId: z.id, versionId: version ?? 'v_fixture', by: { id: 'p_anna', name: 'Anna' }, since: Date.now() - 40 * 60_000, closes: true } as never);
  await shoot('03-projects-with-something-waiting', 1180, 900);
  await shoot('04-narrow', 390, 900);
} finally {
  await browser.close();
  await own.close();
  rmSync(scratch, { recursive: true, force: true });
}
