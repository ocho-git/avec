import test from 'node:test';
import assert from 'node:assert/strict';
import { OncePerVersion, RoundWaits } from '../src/agent-answers.ts';

const later = <T>(value: T, ms = 20) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

test('build_app: three chats asking for one version share one build, and the next ask of it is answered at once', async () => {
  const once = new OncePerVersion<{ ok: boolean; versionId?: string }>();
  let builds = 0;
  const build = () => { builds++; return later({ ok: true, versionId: 'v1' }); };
  const answers = await Promise.all([once.run('lane', 'v1', build), once.run('lane', 'v1', build), once.run('lane', 'v1', build)]);
  assert.equal(builds, 1);
  assert.deepEqual(answers.map((a) => a.reused ?? false), [false, true, true]);
  assert.equal((await once.run('lane', 'v1', build)).reused, true);
  assert.equal(builds, 1);
  // A newer version builds.
  await once.run('lane', 'v2', () => { builds++; return later({ ok: true, versionId: 'v2' }); });
  assert.equal(builds, 2);
});

test('build_app: a failed build is built again on the next ask; a build that took a newer version answers for it', async () => {
  const once = new OncePerVersion<{ ok: boolean; versionId?: string }>();
  let builds = 0;
  assert.equal((await once.run('lane', 'v1', () => { builds++; return later({ ok: false }); })).ok, false);
  assert.equal((await once.run('lane', 'v1', () => { builds++; return later({ ok: true, versionId: 'v1' }); })).ok, true);
  assert.equal(builds, 2);
  // Asked at v2; by the time it built, v3 had come in and was built instead.
  await once.run('lane', 'v2', () => { builds++; return later({ ok: true, versionId: 'v3' }); });
  assert.equal((await once.run('lane', 'v3', () => { builds++; return later({ ok: true, versionId: 'v3' }); })).reused, true);
  assert.equal(builds, 3);
  // A thrown build is not kept.
  await assert.rejects(once.run('other', 'v1', () => Promise.reject(new Error('boom'))));
  assert.equal((await once.run('other', 'v1', () => later({ ok: true, versionId: 'v1' }))).reused, undefined);
});

test('capture_screens: answered by the round of the version asked or a newer one, and only waits so long', async () => {
  const order = ['v1', 'v2', 'v3'];
  const rounds = new RoundWaits(() => order);
  assert.equal(await rounds.wait('lane', 'v2', 30), undefined, 'nothing yet: still coming');
  const waiting = rounds.wait('lane', 'v2', 2000);
  rounds.settled('lane', { versionId: 'v1', phase: 'ready' });
  rounds.settled('other', { versionId: 'v3', phase: 'ready' });
  // An older round does not answer for v2; a newer one does.
  setTimeout(() => rounds.settled('lane', { versionId: 'v3', phase: 'failed', note: 'The app did not build' }), 20);
  assert.deepEqual(await waiting, { versionId: 'v3', phase: 'failed', note: 'The app did not build' });
  assert.equal(rounds.of('lane', 'v1')?.versionId, 'v3');
  assert.equal(rounds.of('lane', 'v9'), undefined, 'a version it does not know is never answered');
});
