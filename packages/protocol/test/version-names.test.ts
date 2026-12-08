// A version's name is worked out from the log alone: the same on every Mac and in the room, for old logs too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, badShape, emptyState, versionName, versionNames, type LogEntry, type Op, type Version } from '../src/index.ts';

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
const v = (n: number, more: Partial<Version> = {}): Version => ({ id: `v_${String(n).padStart(8, '0')}`, laneId: 'lane_onelane', n, kind: 'turn', tree: `t${n}`, files: [{ path: 'x', status: 'M', source: 'tool' }], summary: '', createdAt: n, ...more });
const log = (versions: Version[]): LogEntry[] => versions.map((version, i) => ({ seq: i + 1, at: i, actor: { kind: 'system' }, op: { type: 'version.created', version } }));
const replay = (entries: LogEntry[]) => { const s = emptyState(); for (const e of entries) apply(s, e); return s; };
const named = (versions: Version[]) => { const s = replay(log(versions)); return versions.map((x) => versionName(s, x.id)); };

test('X steps up when the commit moves, however far; y counts the changes since; vX.0 is the commit', () => {
  assert.deepEqual(named([v(1, { head: A, files: [] }), v(2, { head: A }), v(3, { head: A }), v(4, { head: B }), v(5, { head: B }), v(6, { head: C })]), ['v1.0', 'v1.1', 'v1.2', 'v2.0', 'v2.1', 'v3.0']);
});

test('a commit of what a version showed names that version, whose pictures it shows', () => {
  const s = replay(log([v(1, { head: A }), v(2, { head: A, tree: 'same' }), v(3, { head: B, tree: 'same', files: [] })]));
  assert.deepEqual(versionNames(s, 'lane_onelane').get('v_00000003'), { major: 2, minor: 0, text: 'v2.0', sameAs: 'v_00000002' });
});

test('a version made later never renames the ones before, and an amend back to an older commit is still a step up', () => {
  const first = [v(1, { head: A }), v(2, { head: A }), v(3, { head: B })];
  const s = replay(log(first));
  const before = first.map((x) => versionName(s, x.id));
  apply(s, { seq: 4, at: 4, actor: { kind: 'system' }, op: { type: 'version.created', version: v(4, { head: A }) } });
  assert.deepEqual(first.map((x) => versionName(s, x.id)), before);
  assert.equal(versionName(s, 'v_00000004'), 'v3.0');
});

test('an old log, without the commit on its versions, reads fine: what was measured guesses it, and nothing at all counts as changes', () => {
  // Avec 0.5.2: no `head`. Some versions measured (base.head), some not.
  const base = (head: string) => ({ base: { branch: 'main', commit: head, head, ahead: 0, behind: 0, files: 0 } });
  assert.deepEqual(named([v(1, base(A)), v(2), v(3, base(A)), v(4, base(B)), v(5)]), ['v1.0', 'v1.1', 'v1.2', 'v2.0', 'v2.1']);
  assert.deepEqual(named([v(1), v(2), v(3)]), ['v1.0', 'v1.1', 'v1.2'], 'nothing known: one commit, counted changes');
  // A new Mac carries on from an old log: its first version with a commit steps up only if the commit moved.
  assert.deepEqual(named([v(1, base(A)), v(2), v(3, { head: A }), v(4, { head: B })]), ['v1.0', 'v1.1', 'v1.2', 'v2.0']);
});

test('two Macs and the room reading the same log say the same names, whatever order the lane’s entries came in', () => {
  const versions = [v(1, { head: A }), v(2, { head: A }), v(3, { head: B }), v(4, { head: B }), v(5, { head: C })];
  const entries = log(versions);
  const mine = replay(entries), theirs = replay([...entries].reverse().map((e, i) => ({ ...e, seq: i + 1 })));
  assert.deepEqual(versions.map((x) => versionName(mine, x.id)), versions.map((x) => versionName(theirs, x.id)));
});

test('a version’s commit is a commit id or nothing: anything else is refused before it counts', () => {
  const op = (head: unknown): Op => ({ type: 'version.created', version: { ...v(1), head } as unknown as Version });
  assert.equal(badShape(op(A)), undefined);
  assert.ok(badShape(op('main')));
  assert.ok(badShape(op(42)));
  assert.equal(badShape({ type: 'version.created', version: v(1) }), undefined, 'and an old daemon’s, without one, is fine');
});

test('a Mac that sends one n twice gets the same names everywhere, whatever order they arrived in', () => {
  const twice = [v(1, { head: A }), v(2, { head: A, id: 'v_zzzzzzzz' }), v(2, { head: B, id: 'v_aaaaaaaa' })];
  const one = replay(log(twice)), other = replay(log([...twice].reverse()));
  assert.deepEqual(twice.map((x) => versionName(one, x.id)), twice.map((x) => versionName(other, x.id)));
});
