import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ALL_ROOTS, MAX_REPO_ROOTS, joinRoots, related, parseRepoClaim, parseRepoHeader, parseRoots, provable, repoHeader, repoVerdict } from '../src/repo.ts';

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
  for (const claim of [{ roots: [h('a'), h('c')] }, { roots: [] }, { roots: [], shallow: true as const }, { roots: [], unknown: true as const }]) assert.deepEqual(parseRepoHeader(repoHeader(claim)), claim);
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

test('a history its Mac could not read is said as unknown: never another repository, never an older Mac', () => {
  assert.deepEqual(parseRepoClaim({ roots: [], unknown: true }), { roots: [], unknown: true });
  assert.deepEqual(parseRepoClaim({ roots: [h('a')], unknown: true }), { roots: [], unknown: true }, 'unknown wins over roots it cannot vouch for');
  assert.equal(parseRepoClaim({ roots: [], unknown: 'yes' }), undefined);
  assert.equal(provable({ roots: [], unknown: true }), false);
  assert.equal(repoVerdict([h('a')], { roots: [], unknown: true }), 'unproven');
});

test('past the cap, a canvas keeps the roots it was made from: new ones join only while there is room', () => {
  const many = Array.from({ length: MAX_REPO_ROOTS }, (_, i) => (i + 1).toString(16).padStart(64, '0'));
  // The canvas's own root sorts last of all: a sort-and-slice would have evicted it.
  const original = 'f'.repeat(64);
  const kept = joinRoots([original], { roots: many });
  assert.equal(kept.length, MAX_REPO_ROOTS);
  assert.equal(kept[0], original);
  assert.equal(repoVerdict(kept, { roots: [original] }), 'same');
  // Full: nothing more joins, nothing kept leaves, the order stays.
  assert.deepEqual(joinRoots(kept, { roots: ['e'.repeat(64)] }), kept);
  // Stored roots read back in their own order.
  assert.deepEqual(parseRoots([h('c'), h('a')]), [h('c'), h('a')]);
  assert.equal(parseRoots([h('a'), 'x']), undefined);
});

test('a project is related to a canvas when any of its branches or tags shares a root with it, proven only', () => {
  assert.equal(related([h('a')], { roots: [h('a'), h('e')] }), true);
  assert.equal(related([h('a')], { roots: [h('b')] }), false);
  assert.equal(related(undefined, { roots: [h('a')] }), false);
  assert.equal(related([h('a')], { roots: [], shallow: true }), false);
  assert.equal(related([h('a')], { roots: [], unknown: true }), false);
  assert.equal(related([h('a')], undefined), false);
  // The branches' claim takes up to its own cap in a header.
  const many = Array.from({ length: MAX_ALL_ROOTS }, (_, i) => i.toString(16).padStart(64, '0'));
  assert.equal(parseRepoHeader(many.join(','), MAX_ALL_ROOTS)?.roots.length, MAX_ALL_ROOTS);
  assert.equal(parseRepoHeader(many.join(',')), undefined, 'not as a HEAD claim');
});
