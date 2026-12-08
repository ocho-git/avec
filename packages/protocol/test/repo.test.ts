import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_REPO_ROOTS, joinRoots, parseRepoClaim, parseRepoHeader, repoHeader, repoVerdict } from '../src/repo.ts';

const h = (c: string) => c.repeat(64).slice(0, 64);

test('a claim is well formed or nothing: hex hashes only, bounded, sorted, shallow only as true', () => {
  assert.deepEqual(parseRepoClaim({ roots: [h('b'), h('a'), h('a')] }), { roots: [h('a'), h('b')] });
  assert.equal(parseRepoClaim({ roots: ['xyz'] }), undefined);
  assert.equal(parseRepoClaim({ roots: Array.from({ length: MAX_REPO_ROOTS + 1 }, (_, i) => i.toString(16).padStart(64, '0')) }), undefined);
  assert.equal(parseRepoClaim({ roots: [], shallow: 'yes' }), undefined);
  assert.equal(parseRepoClaim(null), undefined);
  assert.equal(parseRepoClaim({ roots: 'a' }), undefined);
});

test('the header carries a claim both ways', () => {
  for (const claim of [{ roots: [h('a'), h('c')] }, { roots: [] }, { roots: [], shallow: true as const }]) assert.deepEqual(parseRepoHeader(repoHeader(claim)), claim);
  assert.equal(parseRepoHeader(undefined), undefined);
  assert.equal(parseRepoHeader('a,b'), undefined);
});

test('one repository: a root in common; another: none; cannot prove: no commit, shallow, an older Mac', () => {
  assert.equal(repoVerdict(undefined, { roots: [h('a')] }), 'open');
  assert.equal(repoVerdict([h('a')], { roots: [h('a')] }), 'same');
  assert.equal(repoVerdict([h('a'), h('c')], { roots: [h('b'), h('c')] }), 'same', 'merged histories');
  assert.equal(repoVerdict([h('a')], { roots: [h('b')] }), 'other');
  assert.equal(repoVerdict([h('a')], { roots: [] }), 'unproven');
  assert.equal(repoVerdict([h('a')], { roots: [], shallow: true }), 'unproven');
  assert.equal(repoVerdict([h('a')], undefined), 'unproven');
  assert.deepEqual(joinRoots([h('a')], { roots: [h('c'), h('a')] }), [h('a'), h('c')]);
});
