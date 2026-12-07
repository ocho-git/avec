// The guard on a simulator (build.ts `guardedLaunch`) and what an installed app is compared by (simulator.ts `appDigest`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Lane } from '@avec/protocol';
import { guardedDerived, guardedLaunch } from '../src/capture/build.ts';
import { appDigest, codeFiles } from '../src/capture/simulator.ts';

const lane = (id: string, title: string): Lane => ({ id, title, platform: 'ios', repoRoot: `/r/${id}`, branch: 'main', owner: 'p', createdAt: 1 });
const home = '/h';
const A = lane('lane_a', 'Alpha'), A2 = lane('lane_a2', 'Alpha · port');
const bundles = (l: Lane) => new Set(l.id === 'lane_b' ? ['com.x.Beta'] : ['com.x.Alpha']);

test('a guarded lane’s app starts only as built in its own -guarded folder, and no link opens on its simulator or the Duo', () => {
  const base = { home, bundles, guarded: [A, A2], duo: false };
  const ofA = join(guardedDerived(home, A.id), 'Alpha.app'), ofA2 = join(guardedDerived(home, A2.id), 'Alpha.app');
  // The simulator is A's: A's own build starts, its sibling's build of the same bundle does not.
  const onA = { ...base, on: (l: Lane) => l.id === A.id };
  assert.equal(guardedLaunch({ ...onA, bundleId: 'com.x.Alpha', app: ofA }), ofA);
  assert.throws(() => guardedLaunch({ ...onA, bundleId: 'com.x.Alpha', app: ofA2 }), /Alpha is guarded/);
  assert.throws(() => guardedLaunch({ ...onA, bundleId: 'com.x.Alpha', app: '/Users/x/DerivedData/Alpha.app' }), /Alpha is guarded/);
  // Another project's app, and Apple's, start as ever.
  assert.equal(guardedLaunch({ ...onA, bundleId: 'com.x.Beta', app: undefined }), undefined);
  assert.equal(guardedLaunch({ ...onA, bundleId: 'com.apple.mobilesafari', app: undefined }), undefined);
  // Links: refused on a guarded lane's simulator, and on the Duo while a guarded lane looks at it.
  assert.throws(() => guardedLaunch({ ...onA, bundleId: null, app: undefined }), /Alpha is guarded: Avec opens no links on its simulator\./);
  assert.throws(() => guardedLaunch({ ...base, duo: true, on: (l) => l.id === A2.id, bundleId: null, app: undefined }), /Alpha · port is guarded: .*\(the Duo\)/);
  assert.equal(guardedLaunch({ ...base, on: () => false, bundleId: null, app: undefined }), undefined, 'a simulator no guarded lane uses');
});

test('an app’s digest covers its frameworks, plug-ins and JavaScript bundles, and a build’s is kept until it changes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-digest-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, 'Alpha.app');
  mkdirSync(join(app, 'Frameworks', 'App.framework', '_CodeSignature'), { recursive: true });
  mkdirSync(join(app, 'PlugIns', 'Widget.appex'), { recursive: true });
  writeFileSync(join(app, 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Alpha</string></dict></plist>');
  writeFileSync(join(app, 'Alpha'), 'exe');
  writeFileSync(join(app, 'Alpha.debug.dylib'), 'debug');
  writeFileSync(join(app, 'main.jsbundle'), 'js');
  writeFileSync(join(app, 'Frameworks', 'App.framework', 'App'), 'dart');
  writeFileSync(join(app, 'Frameworks', 'App.framework', '_CodeSignature', 'CodeResources'), 'sig');
  writeFileSync(join(app, 'PlugIns', 'Widget.appex', 'Widget'), 'widget');
  writeFileSync(join(app, 'Assets.car'), 'pictures');
  assert.deepEqual(codeFiles(app), ['Alpha.debug.dylib', 'Frameworks/App.framework/App', 'PlugIns/Widget.appex/Widget', 'main.jsbundle']);
  const first = await appDigest(app);
  for (const [file, what] of [['Frameworks/App.framework/App', 'a framework'], ['PlugIns/Widget.appex/Widget', 'a plug-in'], ['main.jsbundle', 'a JavaScript bundle']] as const) {
    writeFileSync(join(app, file), 'changed');
    assert.notEqual(await appDigest(app), first, what);
  }
  // Kept for a build: hashed once, until the executable changes.
  const kept = await appDigest(app, true);
  writeFileSync(join(app, 'main.jsbundle'), 'changed again');
  assert.equal(await appDigest(app, true), kept, 'the same build is not hashed again');
  writeFileSync(join(app, 'Alpha'), 'rebuilt');
  assert.notEqual(await appDigest(app, true), kept, 'a new build is');
});
