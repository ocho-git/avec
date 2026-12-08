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
import { execFileSync as run } from 'node:child_process';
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
    assert.equal(await rounds.tidy([]), 1);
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
    assert.equal(await rounds.tidy([p.lane.id]), 0, 'a kept project\'s lock file is not a project of its own');
    assert.equal(await rounds.tidy([]), 1, 'one project, whatever is left of it');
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
    assert.ok(lstatSync(join(dir, 'node_modules')).isDirectory() && lstatSync(join(dir, 'node_modules/dep')).isSymbolicLink(), 'a dependency folder is a folder of links, not a copy');
    assert.equal(await rounds.tidy([]), 1);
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

test('inside ignored folders: other repositories, other projects, caches, sockets and links that leave the project are left out; dependency folders are folders of links, so a development pod resolves into the copy', async () => {
  const p = project();
  const outside = temp('outside');
  try {
    writeFileSync(join(p.root, '.gitignore'), 'Secrets.xcconfig\nTools/\nPods/\nLocalPod/Gen/\n');
    const tools = join(p.root, 'Tools');
    mkdirSync(join(tools, 'wt'), { recursive: true });
    writeFileSync(join(tools, 'wt/.git'), `gitdir: ${p.root}/.git/worktrees/wt\n`);
    writeFileSync(join(tools, 'wt/Code.swift'), 'let wt = 1\n');
    mkdirSync(join(tools, 'other'), { recursive: true });
    writeFileSync(join(tools, 'other/Other.swift'), 'let other = 1\n');
    mkdirSync(join(tools, 'js/node_modules/dep'), { recursive: true });
    writeFileSync(join(tools, 'js/node_modules/dep/index.js'), '1\n');
    mkdirSync(join(tools, '.venv/lib'), { recursive: true });
    writeFileSync(join(tools, '.venv/lib/big'), 'x');
    mkdirSync(join(tools, 'nested/.git'), { recursive: true });
    writeFileSync(join(tools, 'config.json'), '{}\n');
    run('mkfifo', [join(tools, 'pipe')]);
    symlinkSync('config.json', join(tools, 'near'));
    symlinkSync(join(p.root, 'App/A.swift'), join(tools, 'absolute'));
    symlinkSync(join(outside, 'secret'), join(tools, 'away'));
    symlinkSync('../../..', join(tools, 'up'));
    mkdirSync(join(p.root, 'Pods/Local'), { recursive: true });
    writeFileSync(join(p.root, 'Pods/Local/x.h'), '\n');
    mkdirSync(join(p.root, 'LocalPod'), { recursive: true });
    writeFileSync(join(p.root, 'LocalPod/Pod.swift'), 'let pod = 1\n');
    const v1 = p.version();
    const rounds = new RoundCopies(p.home, { lanes: () => [join(tools, 'other')] });
    const dir = await rounds.at(p.lane, v1.tree);
    const has = (rel: string) => { try { lstatSync(join(dir, rel)); return true; } catch { return false; } };
    assert.ok(has('Tools/config.json'));
    assert.ok(!has('Tools/wt'), 'a nested worktree (its .git leads to the live repository) is not copied');
    assert.ok(!has('Tools/nested'), 'nor a nested repository');
    assert.ok(!has('Tools/other'), 'nor another project');
    assert.ok(!has('Tools/.venv'), 'nor a cache');
    assert.ok(!has('Tools/pipe'), 'nor a FIFO');
    assert.ok(lstatSync(join(dir, 'Tools/js/node_modules')).isDirectory() && lstatSync(join(dir, 'Tools/js/node_modules/dep')).isSymbolicLink(), 'a nested dependency folder is a folder of links');
    assert.equal(readFileSync(join(dir, 'Tools/near'), 'utf8'), '{}\n', 'a link within the project leads to the copy\'s entry');
    assert.equal(realpathSync(join(dir, 'Tools/absolute')), realpathSync(join(dir, 'App/A.swift')), 'an absolute link into the project leads to the copy, not the live folder');
    assert.ok(!has('Tools/away'), 'a link that leaves the project is left out');
    assert.ok(!has('Tools/up'), 'and one that climbs out of it');
    assert.equal(realpathSync(join(dir, 'Pods', '..', 'LocalPod')), realpathSync(join(dir, 'LocalPod')), 'Pods/../LocalPod (a development pod) is the copy\'s');
  } finally { p.close(); rmSync(outside, { recursive: true, force: true }); }
});

test('past the cap small files go first, so the bulk is left out and named, never a config; the manifest is kept; a file that cannot be read is left out and named', async () => {
  const p = project();
  try {
    // An old archive sorts before Config/ and alone is over the byte cap.
    writeFileSync(join(p.root, '.gitignore'), 'Archives/\nConfig/\nLocal/\nSecrets.xcconfig\n');
    mkdirSync(join(p.root, 'Archives/Old.xcarchive'), { recursive: true });
    writeFileSync(join(p.root, 'Archives/Old.xcarchive/blob'), Buffer.alloc(4096, 1));
    mkdirSync(join(p.root, 'Config'), { recursive: true });
    writeFileSync(join(p.root, 'Config/Secrets.xcconfig'), 'KEY = config\n');
    mkdirSync(join(p.root, 'Local'), { recursive: true });
    for (let i = 0; i < 3; i++) writeFileSync(join(p.root, `Local/f${i}`), `${i}\n`);
    const v1 = p.version();
    const rounds = new RoundCopies(p.home, { maxBytes: 1024 });
    const dir = await rounds.at(p.lane, v1.tree);
    assert.equal(readFileSync(join(dir, 'Config/Secrets.xcconfig'), 'utf8'), 'KEY = config\n', 'the config is copied');
    assert.ok(!existsSync(join(dir, 'Archives/Old.xcarchive/blob')), 'the archive is left out');
    assert.match(rounds.note(p.lane.id) ?? '', /left out of the round's copy, largest first: Archives\/Old\.xcarchive/);
    assert.equal(rounds.note(p.lane.id), undefined, 'said once');
    await rounds.at(p.lane, v1.tree);
    assert.equal(rounds.note(p.lane.id), undefined, 'and not again while nothing changed');
    assert.match(rounds.leftOut(p.lane.id) ?? '', /Archives/, 'but still known, to say again with a build that failed');
    const manifest = JSON.parse(readFileSync(join(roundsDir(p.home), `${p.lane.id}.ignored.json`), 'utf8')) as string[];
    assert.ok(manifest.includes('Config/Secrets.xcconfig') && manifest.includes('Local/f0'), 'the manifest names what was put, capped or not');
    // The next version keeps what was put: nothing is removed and put again.
    const was = statSync(join(dir, 'Local/f0')).ino;
    writeFileSync(join(p.root, 'App/A.swift'), 'let a = 2\n');
    await rounds.at(p.lane, p.version().tree);
    assert.equal(statSync(join(dir, 'Local/f0')).ino, was);
    // A file it cannot read: left out and named; the round runs.
    chmodSync(join(p.root, 'Secrets.xcconfig'), 0o000);
    rmSync(join(dir, 'Secrets.xcconfig'), { force: true });
    await assert.doesNotReject(rounds.at(p.lane, p.version().tree));
    assert.match(rounds.note(p.lane.id) ?? '', /could not read an ignored file, left out of the round's copy: Secrets\.xcconfig/);
    chmodSync(join(p.root, 'Secrets.xcconfig'), 0o644);
    await rounds.at(p.lane, p.version().tree);
    assert.equal(readFileSync(join(dir, 'Secrets.xcconfig'), 'utf8'), 'KEY = local\n');
  } finally { chmodSync(join(p.root, 'Secrets.xcconfig'), 0o644); p.close(); }
});

test('a read-only folder in the live project is made writable in the copy, and the copy can always be removed', async () => {
  const p = project();
  try {
    writeFileSync(join(p.root, '.gitignore'), 'Secrets.xcconfig\nFrozen/\n');
    mkdirSync(join(p.root, 'Frozen/inner'), { recursive: true });
    writeFileSync(join(p.root, 'Frozen/inner/x.txt'), 'x\n');
    chmodSync(join(p.root, 'Frozen/inner'), 0o555);
    chmodSync(join(p.root, 'Frozen'), 0o555);
    const v1 = p.version();
    const rounds = new RoundCopies(p.home);
    const dir = await rounds.at(p.lane, v1.tree);
    assert.equal(readFileSync(join(dir, 'Frozen/inner/x.txt'), 'utf8'), 'x\n');
    assert.equal(statSync(join(dir, 'Frozen')).mode & 0o777, 0o700);
    // A build made a folder of the copy read-only: removing the copy still works, and never throws.
    mkdirSync(join(dir, 'Built/deep'), { recursive: true });
    writeFileSync(join(dir, 'Built/deep/f'), '');
    chmodSync(join(dir, 'Built/deep'), 0o555);
    chmodSync(join(dir, 'Built'), 0o555);
    assert.equal(await rounds.tidy([]), 1);
    assert.ok(!existsSync(dir));
  } finally { chmodSync(join(p.root, 'Frozen'), 0o755); chmodSync(join(p.root, 'Frozen/inner'), 0o755); p.close(); }
});

test('a nested repository a build made in the copy goes when the copy moves on; a tracked file in a dependency folder is never linked to the live one', async () => {
  const p = project();
  try {
    mkdirSync(join(p.root, 'Libs/vendor'), { recursive: true });
    writeFileSync(join(p.root, 'Libs/vendor/X.swift'), 'let x = 1\n');
    const v1 = p.version();
    // Since then the live folder ignores vendor/ and has more in it.
    writeFileSync(join(p.root, '.gitignore'), 'Secrets.xcconfig\nvendor/\n');
    writeFileSync(join(p.root, 'Libs/vendor/Y.swift'), 'let y = 1\n');
    const rounds = new RoundCopies(p.home);
    const dir = await rounds.at(p.lane, v1.tree);
    assert.ok(lstatSync(join(dir, 'Libs/vendor/X.swift')).isFile(), 'the version\'s own file, not a link to the live one');
    assert.equal(readFileSync(join(dir, 'Libs/vendor/X.swift'), 'utf8'), 'let x = 1\n');
    await assert.doesNotReject(rounds.assert(p.lane, v1.tree));
    // A package resolve in the copy made a repository of its own.
    mkdirSync(join(dir, '.build/checkouts/Pkg/.git'), { recursive: true });
    writeFileSync(join(dir, '.build/checkouts/Pkg/Package.swift'), '');
    writeFileSync(join(p.root, 'App/A.swift'), 'let a = 2\n');
    await rounds.at(p.lane, p.version().tree);
    assert.ok(!existsSync(join(dir, '.build')), 'removed whole');
  } finally { p.close(); }
});

test('a copy removed while it is made waits for it, and no marker is left for a folder that is gone', async () => {
  const p = project();
  try {
    const rounds = new RoundCopies(p.home);
    const v1 = p.version();
    const making = rounds.at(p.lane, v1.tree);
    const removing = rounds.remove(p.lane.id);
    await making;
    await removing;
    assert.ok(!existsSync(rounds.dir(p.lane.id)));
    assert.equal(rounds.tree(p.lane.id), undefined);
  } finally { p.close(); }
});

test('a file a build added to the copy goes when the copy moves to the next version; an ignored file never replaces a tracked one that differs only in case', async () => {
  const p = project();
  try {
    writeFileSync(join(p.root, 'App/Gen.swift'), 'let gen = 1\n');
    const v1 = p.version();
    const rounds = new RoundCopies(p.home);
    const dir = await rounds.at(p.lane, v1.tree);
    writeFileSync(join(dir, 'App/Leftover.swift'), 'let leftover = 1\n');
    writeFileSync(join(p.root, 'App/A.swift'), 'let a = 2\n');
    const v2 = p.version();
    await rounds.at(p.lane, v2.tree);
    assert.ok(!existsSync(join(dir, 'App/Leftover.swift')), 'a build\'s leftover is not compiled into the next version');
    assert.equal(readFileSync(join(dir, 'Secrets.xcconfig'), 'utf8'), 'KEY = local\n', 'what came from the live folder stays');
    if (process.platform === 'darwin') {
      // The live folder now has an ignored gen.swift where the version tracks Gen.swift: one file on this volume.
      rmSync(join(p.root, 'App/Gen.swift'));
      writeFileSync(join(p.root, 'App/gen.swift'), 'let gen = 99\n');
      writeFileSync(join(p.root, '.gitignore'), 'Secrets.xcconfig\nbuild/\n.env\nnode_modules/\nLink/Local.swift\nApp/gen.swift\n');
      await rounds.at(p.lane, v2.tree);
      assert.equal(readFileSync(join(dir, 'App/Gen.swift'), 'utf8'), 'let gen = 1\n');
      await assert.doesNotReject(rounds.assert(p.lane, v2.tree));
    }
  } finally { p.close(); }
});
