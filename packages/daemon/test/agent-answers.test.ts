import test from 'node:test';
import assert from 'node:assert/strict';
import { OncePerTree, RoundWaits } from '../src/agent-answers.ts';

const later = <T>(value: T, ms = 20) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

test('build_app: chats with the same tree share one build; the next ask with nothing changed is answered at once', async () => {
  const once = new OncePerTree<{ ok: boolean; tree?: string }>();
  let builds = 0;
  const build = (started: (tree: string) => void) => { builds++; started('t1'); return later({ ok: true, tree: 't1' }); };
  const answers = await Promise.all([once.run('lane', 't1', build), once.run('lane', 't1', build), once.run('lane', 't1', build)]);
  assert.equal(builds, 1);
  assert.deepEqual(answers.map((a) => a.reused ?? false), [false, true, true]);
  assert.equal((await once.run('lane', 't1', build)).reused, true);
  assert.equal(builds, 1);
});

test('build_app: an edit mid-turn (no new version) builds again, and never gets the old answer', async () => {
  const once = new OncePerTree<{ ok: boolean; tree?: string; errors?: string }>();
  assert.equal((await once.run('lane', 't1', (s) => { s('t1'); return later({ ok: true, tree: 't1' }); })).ok, true);
  // The agent edits and breaks it; the version is the same, the tree is not.
  const broken = await once.run('lane', 't2', (s) => { s('t2'); return later({ ok: false, tree: 't2', errors: 'error: x' }); });
  assert.equal(broken.ok, false);
  assert.equal(broken.reused, undefined);
  // A failed build is built again on the next ask, even of the same tree.
  let again = 0;
  await once.run('lane', 't2', (s) => { again++; s('t2'); return later({ ok: false, tree: 't2' }); });
  assert.equal(again, 1);
});

test('build_app: chat B, whose tree differs from the build A started, does not join it', async () => {
  const once = new OncePerTree<{ ok: boolean; tree?: string }>();
  let builds = 0;
  const a = once.run('lane', 'tA', (s) => { builds++; s('tA'); return later({ ok: true, tree: 'tA' }, 40); });
  await later(undefined, 5);
  const b = once.run('lane', 'tAB', (s) => { builds++; s('tAB'); return later({ ok: true, tree: 'tAB' }); });
  assert.deepEqual([(await a).reused, (await b).reused], [undefined, undefined]);
  assert.equal(builds, 2);
  // A build that, when its turn came, read a newer tree than asked says so.
  const c = await once.run('other', 'old', (s) => { s('newer'); return later({ ok: true, tree: 'newer' }); });
  assert.equal(c.newer, true);
  // And one asking with that newer tree joins its answer.
  assert.equal((await once.run('other', 'newer', () => { throw new Error('not built again'); })).reused, true);
  // A thrown build is not kept.
  await assert.rejects(once.run('x', 't', () => Promise.reject(new Error('boom'))));
  assert.equal((await once.run('x', 't', (s) => { s('t'); return later({ ok: true, tree: 't' }); })).reused, undefined);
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
