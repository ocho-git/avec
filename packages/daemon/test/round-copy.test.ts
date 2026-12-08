import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, symlinkSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ScreenMap } from '@avec/protocol';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';
import { RoundCopies, isRoundCopy, roundsDir } from '../src/round-copy.ts';
import { buildAndInstall } from '../src/capture/build.ts';
import { assertCaptureTree } from '../src/refresh.ts';
import { HotHosts } from '../src/capture/hot.ts';

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `avec-round-${name}-`)));

function project() {
  const root = temp('live'), home = temp('home');
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  writeFileSync(join(root, '.gitignore'), 'Secrets.xcconfig\nbuild/\n.env\nnode_modules/\nLink/Local.swift\n');
  mkdirSync(join(root, 'App'), { recursive: true });
  writeFileSync(join(root, 'App/A.swift'), 'let a = 1\n');
  writeFileSync(join(root, 'App/B.swift'), 'let b = 1\n');
  writeFileSync(join(root, 'Secrets.xcconfig'), 'KEY = local\n');
  const store = new Store(home), lanes = new Lanes(store);
  const lane = lanes.register(root, 'p_local');
  const version = () => { lanes.syncVersion(lane); const id = store.state.laneVersions[lane.id]!.at(-1)!; return { id, tree: store.state.versions[id]!.tree }; };
  return { root, home, store, lanes, lane, version, close: () => { store.close(); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); } };
}

test('a round copy holds its version\'s tree, moves to the next by writing only what changed, and copies what the project ignores', async () => {
  const p = project();
  try {
    const rounds = new RoundCopies(p.home);
    const v1 = p.version();
    const dir = await rounds.at(p.lane, v1.tree);
    assert.ok(isRoundCopy(p.home, dir));
    assert.equal(readFileSync(join(dir, 'App/A.swift'), 'utf8'), 'let a = 1\n');
    assert.equal(rounds.tree(p.lane.id), v1.tree);
    assert.ok(lstatSync(join(dir, 'Secrets.xcconfig')).isFile(), 'an ignored file a build may read is copied from the live folder, not linked');
    assert.equal(readFileSync(join(dir, 'Secrets.xcconfig'), 'utf8'), 'KEY = local\n');
    assert.equal((statSync(dir).mode & 0o777), 0o700);
    const bWas = statSync(join(dir, 'App/B.swift')).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(join(p.root, 'App/A.swift'), 'let a = 2\n');
    rmSync(join(p.root, 'App/B.swift'));
    writeFileSync(join(p.root, 'App/C.swift'), 'let c = 1\n');
    const v2 = p.version();
    await rounds.at(p.lane, v2.tree);
    assert.equal(readFileSync(join(dir, 'App/A.swift'), 'utf8'), 'let a = 2\n');
    assert.ok(!existsSync(join(dir, 'App/B.swift')), 'a file the version removed is gone');
    assert.ok(existsSync(join(dir, 'App/C.swift')));
    writeFileSync(join(p.root, 'App/B.swift'), 'let b = 1\n');
    const v3 = p.version();
    await rounds.at(p.lane, v3.tree);
    assert.notEqual(statSync(join(dir, 'App/B.swift')).mtimeMs, bWas, 'written again: it came back');
    const cWas = statSync(join(dir, 'App/C.swift')).mtimeMs;
    writeFileSync(join(p.root, 'App/A.swift'), 'let a = 3\n');
    await rounds.at(p.lane, p.version().tree);
    assert.equal(statSync(join(dir, 'App/C.swift')).mtimeMs, cWas, 'an unchanged file keeps its time: builds in the copy stay incremental');
    assert.ok(!existsSync(join(p.root, '.git', 'avec')) && execFileSync('git', ['status', '--porcelain'], { cwd: p.root, encoding: 'utf8' }).split('\n').every((l) => !l.includes('rounds')), 'nothing written into the project');
    // A retired project's copy goes.
    assert.equal(rounds.tidy([]), 1);
    assert.ok(!existsSync(dir) && rounds.tree(p.lane.id) === undefined);
  } finally { p.close(); }
});

test('a running round finishes under its own version while the live folder keeps changing: it builds from the copy, and its check reads the copy', async (t) => {
  const p = project();
  const bin = temp('bin'), log = join(bin, 'builds');
  // An xcodebuild that, while it builds, sees the chat save again in the live folder.
  writeFileSync(join(bin, 'xcodebuild'), `#!${process.execPath}
const { mkdirSync, writeFileSync, appendFileSync, readFileSync } = require('node:fs');
const a = process.argv.slice(2), at = (f) => a[a.indexOf(f) + 1];
const project = at('-project'), src = project.replace(/\\/P\\.xcodeproj$/, '') + '/App/A.swift';
writeFileSync(${JSON.stringify(join(p.root, 'App/A.swift'))}, 'let a = 99 // saved during the build\\n');
// A build phase that generates an ignored file (SwiftGen, a secrets generator) next to the project it builds.
writeFileSync(project.replace(/\\/P\\.xcodeproj$/, '') + '/Secrets.xcconfig', 'KEY = generated from an older tree\\n');
const app = at('-derivedDataPath') + '/Build/Products/Debug-iphonesimulator/P.app';
mkdirSync(app, { recursive: true });
writeFileSync(app + '/Info.plist', '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.P</string></dict></plist>');
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ project, source: readFileSync(src, 'utf8') }) + '\\n');
`);
  chmodSync(join(bin, 'xcodebuild'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; });
  try {
    const map: ScreenMap = { version: 1, app: { name: 'P', appearances: ['light'], project: 'P.xcodeproj', scheme: 'P', bundleId: 'com.example.P' }, screens: [], transitions: [], flows: [] };
    mkdirSync(join(p.root, '.avec'), { recursive: true });
    writeFileSync(join(p.root, '.avec/map.json'), JSON.stringify(map));
    const v1 = p.version();
    const rounds = new RoundCopies(p.home);
    const copy = await rounds.at(p.lane, v1.tree);
    const hot = new HotHosts({ home: p.home, mayRun: () => true, roundRoot: () => rounds.ready(p.lane.id) });
    const installed: string[] = [];
    const sim = { udid: 'U', install: async (app: string) => { installed.push(app); } };
    const built = await buildAndInstall(p.home, p.lane, map, sim as never, undefined, undefined, hot.buildExec);
    const seen = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)!) as { project: string; source: string };
    assert.equal(seen.project, join(copy, 'P.xcodeproj'), 'built from the copy');
    assert.equal(seen.source, 'let a = 1\n', 'which held the version, whatever the live folder had meanwhile');
    assert.equal(built?.root, copy);
    assert.equal(built?.derived, join(p.home, 'derived', `${p.lane.id}-round`), 'into the rounds\' own build folder: not the live folder\'s, not a guarded one');
    assert.equal(installed.length, 1);
    assert.equal(readFileSync(join(p.root, 'Secrets.xcconfig'), 'utf8'), 'KEY = local\n', 'a build step that writes an ignored file writes the copy\'s, never the live project\'s');
    // The live folder moved on, so the old check would end the round; the copy's check holds.
    await assert.rejects(assertCaptureTree(p.root, v1.tree), /Source changed/);
    await assert.doesNotReject(rounds.assert(p.lane, v1.tree));
    // Reloads compile the copy's file, never the live one.
    assert.equal(hot.sourceRoot(p.lane), copy);
  } finally { p.close(); rmSync(bin, { recursive: true, force: true }); }
});

test('a still is never filed under a version its copy no longer holds: once the copy moved on, the older round\'s check fails', async () => {
  const p = project();
  try {
    const rounds = new RoundCopies(p.home);
    const v1 = p.version();
    await rounds.at(p.lane, v1.tree);
    writeFileSync(join(p.root, 'App/A.swift'), 'let a = 2\n');
    const v2 = p.version();
    await rounds.at(p.lane, v2.tree);
    await assert.rejects(rounds.assert(p.lane, v1.tree), /moved on/);
    await assert.rejects(rounds.assert(p.lane, undefined), /moved on/);
    await assert.doesNotReject(rounds.assert(p.lane, v2.tree));
  } finally { p.close(); }
});

test('a lock file left by a git that was killed does not stop the project\'s rounds, and tidy counts the project once', async () => {
  const p = project();
  try {
    const rounds = new RoundCopies(p.home);
    const v1 = p.version();
    await rounds.at(p.lane, v1.tree);
    const lock = join(roundsDir(p.home), `${p.lane.id}.index.lock`);
    writeFileSync(lock, '');
    await assert.doesNotReject(rounds.assert(p.lane, v1.tree), 'the check runs');
    writeFileSync(lock, '');
    writeFileSync(join(p.root, 'App/A.swift'), 'let a = 2\n');
    const v2 = p.version();
    await rounds.at(p.lane, v2.tree);
    assert.equal(readFileSync(join(rounds.dir(p.lane.id), 'App/A.swift'), 'utf8'), 'let a = 2\n', 'the copy moved on');
    writeFileSync(lock, '');
    assert.equal(rounds.tidy([p.lane.id]), 0, 'a kept project\'s lock file is not a project of its own');
    assert.equal(rounds.tidy([]), 1, 'one project, whatever is left of it');
    assert.deepEqual(readdirSync(roundsDir(p.home)), []);
  } finally { p.close(); }
});

test('the copy follows the live folder\'s ignored files even when the tree is the same, and a tracked file a build changed is seen and written back', async () => {
  const p = project();
  try {
    const rounds = new RoundCopies(p.home);
    const v1 = p.version();
    const dir = await rounds.at(p.lane, v1.tree);
    writeFileSync(join(p.root, '.env'), 'TOKEN=new\n');
    await rounds.at(p.lane, v1.tree);
    assert.equal(readFileSync(join(dir, '.env'), 'utf8'), 'TOKEN=new\n', 'a new .env is seen by the next round of the same version');
    rmSync(join(p.root, '.env'));
    await rounds.at(p.lane, v1.tree);
    assert.ok(!existsSync(join(dir, '.env')), 'and goes once the live folder no longer has it');
    // A build step rewrote a tracked file in the copy: the round's check sees it, the next round starts from the tree.
    writeFileSync(join(dir, 'App/A.swift'), 'let a = 1 // written by a build\n');
    await assert.rejects(rounds.assert(p.lane, v1.tree), /changed in the round's copy/);
    await rounds.at(p.lane, v1.tree);
    assert.equal(readFileSync(join(dir, 'App/A.swift'), 'utf8'), 'let a = 1\n');
    await assert.doesNotReject(rounds.assert(p.lane, v1.tree));
  } finally { p.close(); }
});

test('nothing is written outside the copy through a folder of it that is a link, and removing the copy never follows a link', async () => {
  const p = project();
  const outside = temp('outside');
  try {
    // The version tracks `Link` as a link to a folder elsewhere; the live folder has since made it a real folder holding an ignored file.
    symlinkSync(outside, join(p.root, 'Link'));
    mkdirSync(join(p.root, 'node_modules/dep'), { recursive: true });
    writeFileSync(join(p.root, 'node_modules/dep/index.js'), 'module.exports = 1\n');
    const v1 = p.version();
    rmSync(join(p.root, 'Link'));
    mkdirSync(join(p.root, 'Link'));
    writeFileSync(join(p.root, 'Link/Local.swift'), 'let local = 1\n');
    writeFileSync(join(p.root, 'Link/Other.swift'), 'let other = 1\n');
    const rounds = new RoundCopies(p.home);
    const dir = await rounds.at(p.lane, v1.tree);
    assert.ok(lstatSync(join(dir, 'Link')).isSymbolicLink(), 'the copy holds the version: Link is a link');
    assert.deepEqual(readdirSync(outside), [], 'the ignored file was not written through it');
    assert.ok(lstatSync(join(dir, 'node_modules')).isSymbolicLink(), 'a dependency folder is linked, not copied');
    assert.equal(rounds.tidy([]), 1);
    assert.ok(existsSync(join(p.root, 'node_modules/dep/index.js')), 'removing the copy left the live dependencies alone');
    assert.ok(existsSync(outside));
  } finally { p.close(); rmSync(outside, { recursive: true, force: true }); }
});

test('a round compiles from the copy only when it holds the tree asked for, and never for a guarded project', async () => {
  const p = project();
  try {
    const rounds = new RoundCopies(p.home);
    const v1 = p.version();
    const copy = await rounds.at(p.lane, v1.tree);
    writeFileSync(join(p.root, 'App/A.swift'), 'let a = 2\n');
    const v2 = p.version();
    let guarded = false;
    const hot = new HotHosts({ home: p.home, mayRun: () => true, guarded: () => guarded, roundRoot: (lane, tree) => rounds.rootFor(lane.id, guarded, tree) });
    assert.equal(hot.sourceRoot(p.lane, v1.tree), copy);
    // The Duo asks for the newest version while the copy is still at the older one: it reads and compiles the live folder.
    assert.equal(hot.sourceRoot(p.lane, v2.tree), p.root);
    assert.equal(await hot.buildExec(p.lane, async (r) => r), copy, 'a build of the live folder is redirected to the copy');
    // A guard that starts mid-round: from then on nothing compiles from the copy.
    guarded = true;
    assert.equal(hot.sourceRoot(p.lane), p.root);
    assert.equal(rounds.rootFor(p.lane.id, true), undefined);
    const approved = join(p.home, 'copies', p.lane.id);
    const guardedHot = new HotHosts({ home: p.home, mayRun: () => true, exec: (_lane, start) => start(approved, () => undefined), roundRoot: (lane, tree) => rounds.rootFor(lane.id, true, tree) });
    assert.equal(await guardedHot.buildExec(p.lane, async (r) => r), approved, 'a guarded project builds from its approved copy');
    const unguardedRoundOverApproved = new HotHosts({ home: p.home, mayRun: () => true, exec: (_lane, start) => start(approved, () => undefined), roundRoot: () => copy });
    assert.equal(await unguardedRoundOverApproved.buildExec(p.lane, async (r) => r), approved, 'the round copy never stands in for an approved copy');
  } finally { p.close(); }
});
