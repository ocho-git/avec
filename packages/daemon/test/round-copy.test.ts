import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ScreenMap } from '@avec/protocol';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';
import { RoundCopies, isRoundCopy } from '../src/round-copy.ts';
import { buildAndInstall } from '../src/capture/build.ts';
import { assertCaptureTree } from '../src/refresh.ts';
import { HotHosts } from '../src/capture/hot.ts';

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `avec-round-${name}-`)));

function project() {
  const root = temp('live'), home = temp('home');
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  writeFileSync(join(root, '.gitignore'), 'Secrets.xcconfig\nbuild/\n');
  mkdirSync(join(root, 'App'), { recursive: true });
  writeFileSync(join(root, 'App/A.swift'), 'let a = 1\n');
  writeFileSync(join(root, 'App/B.swift'), 'let b = 1\n');
  writeFileSync(join(root, 'Secrets.xcconfig'), 'KEY = local\n');
  const store = new Store(home), lanes = new Lanes(store);
  const lane = lanes.register(root, 'p_local');
  const version = () => { lanes.syncVersion(lane); const id = store.state.laneVersions[lane.id]!.at(-1)!; return { id, tree: store.state.versions[id]!.tree }; };
  return { root, home, store, lanes, lane, version, close: () => { store.close(); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); } };
}

test('a round copy holds its version\'s tree, moves to the next by writing only what changed, and links what the project ignores', async () => {
  const p = project();
  try {
    const rounds = new RoundCopies(p.home);
    const v1 = p.version();
    const dir = await rounds.at(p.lane, v1.tree);
    assert.ok(isRoundCopy(p.home, dir));
    assert.equal(readFileSync(join(dir, 'App/A.swift'), 'utf8'), 'let a = 1\n');
    assert.equal(rounds.tree(p.lane.id), v1.tree);
    assert.ok(lstatSync(join(dir, 'Secrets.xcconfig')).isSymbolicLink(), 'an ignored file a build may read is linked from the live folder');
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
    assert.equal(built?.derived, join(p.home, 'derived', p.lane.id), 'into the project\'s own build folder, not a guarded one');
    assert.equal(installed.length, 1);
    // The live folder moved on, so the old check would end the round; the copy's check holds.
    await assert.rejects(assertCaptureTree(p.root, v1.tree), /Source changed/);
    assert.doesNotThrow(() => rounds.assert(p.lane.id, v1.tree));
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
    assert.throws(() => rounds.assert(p.lane.id, v1.tree), /moved on/);
    assert.throws(() => rounds.assert(p.lane.id, undefined), /moved on/);
    assert.doesNotThrow(() => rounds.assert(p.lane.id, v2.tree));
  } finally { p.close(); }
});
