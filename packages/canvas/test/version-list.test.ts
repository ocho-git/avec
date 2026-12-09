import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChangedFile, Version } from '@avec/protocol';
import { authorNames, dayLabel, filesTitle, filterGroups, plainText, shortName, versionGroups, versionTitle, type VersionRow } from '../src/model/version-list.ts';

const f = (path: string, status: ChangedFile['status'] = 'M'): ChangedFile => ({ path, status, source: 'tool' });
const v = (over: Partial<Version>): Version => ({ id: 'v', laneId: 'l', n: 1, kind: 'turn', tree: 't', files: [], summary: '', createdAt: 0, ...over });

test('plain text: inline markdown back to its words, nothing read as markup', () => {
  assert.equal(plainText('**Both** shared pieces are in `Inbox`'), 'Both shared pieces are in Inbox');
  assert.equal(plainText('See [the PR](https://x.test/1) and ![shot](a.png)'), 'See the PR and shot');
  assert.equal(plainText('## Fixed *the* ~~old~~ new_thing_here'), 'Fixed the old new_thing_here');
  assert.equal(plainText('- <img src=x onerror=alert(1)> done'), '<img src=x onerror=alert(1)> done', 'tags stay text');
});

test('a version’s title: its first meaningful sentence, or what its files say when it says nothing', () => {
  assert.equal(versionTitle(v({ summary: 'The avatar stack isn’t built yet. I left a note in the thread.' })), 'The avatar stack isn’t built yet.');
  assert.equal(versionTitle(v({ summary: '**fc6667a** (pushed to `origin/main`)', files: [f('App/Inbox/A.swift'), f('App/Inbox/B.swift'), f('App/Shared/C.swift')] })), '3 files in Inbox');
  assert.equal(versionTitle(v({ summary: 'Committed and pushed as 1a2b3c4d.', files: [f('App/Inbox/InboxView.swift', 'A')] })), 'Added InboxView.swift');
  assert.equal(versionTitle(v({ summary: '', kind: 'commit' })), 'No file changes');
  assert.equal(versionTitle(v({ summary: 'fc6667a', kind: 'commit' }), [f('App/Home/A.swift'), f('App/Home/B.swift')]), '2 files in Home', 'a commit by its steps’ files');
  assert.equal(plainText('Inbox: ## Fixed it'), 'Inbox: Fixed it');
  assert.equal(versionTitle(v({ summary: 'Inbox: close the deal now (pushed to main)' })), 'Inbox: close the deal now (pushed to main)', 'a real subject keeps its note');
});

test('files title: one file by name, a shared folder when most are there, else a count', () => {
  assert.equal(filesTitle([f('a/b/One.swift', 'D')]), 'Deleted One.swift');
  assert.equal(filesTitle([f('x/A'), f('y/B'), f('z/C')]), '3 files');
});

const row = (n: number, major: number, minor: number, files: ChangedFile[] = [], title = `t${n}`): VersionRow =>
  ({ version: v({ id: `v${n}`, n, files }), name: `v${major}.${minor}`, major, minor, title });

test('versions group by commit: a step goes into the next commit; steps after the newest are the work in progress', () => {
  const rows = [row(7, 3, 1), row(6, 3, 0), row(5, 2, 2, [f('a/X')]), row(4, 2, 1, [f('a/X'), f('a/Y')]), row(3, 2, 0), row(2, 1, 1), row(1, 1, 0)].reverse();
  const groups = versionGroups(rows);
  assert.deepEqual(groups.map((g) => [g.head?.name ?? 'wip', g.steps.map((s) => s.name)]), [
    ['wip', ['v3.1']],
    ['v3.0', ['v2.2', 'v2.1']],
    ['v2.0', ['v1.1']],
    ['v1.0', []],
  ]);
  assert.equal(groups[1]!.files, 2, 'every file once');
});

test('the filter keeps a group for a matching commit or step, with only its matching steps', () => {
  const groups = versionGroups([row(1, 1, 0), row(2, 1, 1, [f('App/Inbox/Deal.swift')]), row(3, 1, 2), row(4, 2, 0)]);
  const found = filterGroups(groups, 'deal');
  assert.deepEqual(found.map((g) => [g.head?.name, g.steps.map((s) => s.name)]), [['v2.0', ['v1.1']]]);
  assert.equal(filterGroups(groups, 'v1.0').length, 1);
  assert.equal(filterGroups(groups, '  ').length, groups.length);
});

test('days, the top bar’s short name, and agents told apart by chat', () => {
  const now = new Date(2026, 11, 9, 15).getTime();
  assert.equal(dayLabel(new Date(2026, 11, 9, 1).getTime(), now), 'Today');
  assert.equal(dayLabel(new Date(2026, 11, 8, 23).getTime(), now), 'Yesterday');
  assert.equal(shortName('v111.0'), 'v111');
  assert.equal(shortName('v110.2'), 'v110.2');
  const names = authorNames([{ versionId: 'a', agent: 'Claude', session: 's1' }, { versionId: 'b', agent: 'Claude', session: 's2' }, { versionId: 'c', agent: 'Codex', session: 's3' }]);
  assert.deepEqual([...names.values()], ['Claude A', 'Claude B', 'Codex']);
});
