import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ScreenMap } from '@avec/protocol';
import { functionsOf, narrowTo, parseDiff, previewBlocks, Records, retakeReason, retakes, stillsThatRan, subjectsOf, type FileChange, type Ranges, type Sources } from '../src/capture/coverage.ts';

// One view file as it was when the stills were drawn. Line numbers matter below.
const detail = `import SwiftUI

struct Detail: View {
    let title: String
    var spacing: CGFloat = 8
    var body: some View {
        VStack(spacing: spacing) {
            Text(title)
            Badge()
        }
    }
    func unused() -> Int {
        42
    }
}

// The badge.
struct Badge: View {
    var body: some View { Text("!") }
}

#Preview("Detail") {
    Detail(title: "One")
}

#Preview("Detail, long") {
    Detail(title: "A much longer title")
}
`;
const all: Ranges = { 'App/Detail.swift': [[6, 11], [12, 14], [19, 19]], 'App/List.swift': [[3, 9]] };
const ranDetail: Ranges = { 'App/Detail.swift': [[6, 11], [19, 19]] }; // body and the badge; never `unused`
const ranList: Ranges = { 'App/List.swift': [[3, 9]], 'App/Detail.swift': [[19, 19]] }; // the list draws the badge too
const sources = (after = detail): Sources => ({ all, before: (path) => (path === 'App/Detail.swift' ? detail : undefined), after: (path) => (path === 'App/Detail.swift' ? after : undefined) });
const change = (lines: number[], inserts: FileChange['inserts'] = [], path = 'App/Detail.swift', status: FileChange['status'] = 'M'): FileChange[] => [{ path, status, lines, inserts }];
const detailStill = { record: { tree: 't1', ran: ranDetail }, preview: { file: 'App/Detail.swift', name: 'Detail' } };
const listStill = { record: { tree: 't1', ran: ranList }, preview: { file: 'App/List.swift', name: 'List' } };

test('a change inside a function retakes the stills that ran it, and no others', () => {
  assert.match(retakeReason(detailStill, change([8]), sources())!, /it ran App\/Detail\.swift:6/);
  assert.equal(retakeReason(listStill, change([8]), sources()), undefined, 'the list never drew the detail body');
  assert.match(retakeReason(listStill, change([19]), sources())!, /it ran/, 'but it does draw the badge');
  assert.equal(retakeReason(detailStill, change([13]), sources()), undefined, 'a function nobody ran changes no still');
  assert.match(retakeReason(detailStill, change([], [{ after: 8, added: [9, 9] }]), sources())!, /it ran/, 'a line put inside a function that ran');
});

test('a change the counters cannot see retakes every still', () => {
  assert.match(retakeReason(listStill, change([5]), sources())!, /outside any function/, 'a stored property');
  assert.match(retakeReason(listStill, change([], [], 'App/Assets.xcassets/Brand.colorset/Contents.json'), sources())!, /not Swift source/);
  assert.match(retakeReason(listStill, change([2], [], 'App/Theme.swift'), { ...sources(), before: () => 'enum Theme {\n    static let s: CGFloat = 8\n}\n' })!, /outside any function/, 'a constant in a file with no functions');
  assert.match(retakeReason(listStill, change([2], [], 'App/Gone.swift'), sources())!, /could not be read/);
  assert.match(retakeReason({ record: undefined }, [], sources())!, /nothing is known/);
});

test('comments, notes, new files and other previews retake nothing', () => {
  assert.equal(retakeReason(detailStill, change([17]), sources()), undefined, 'a comment line');
  assert.equal(retakeReason(detailStill, change([16]), sources()), undefined, 'an empty line');
  assert.equal(retakeReason(detailStill, change([1], [], 'docs/NOTES.md'), sources()), undefined);
  assert.equal(retakeReason(detailStill, change([], [{ after: 0, added: [1, 40] }], 'App/New.swift', 'A'), sources()), undefined);
  const commented = detail.replace('            Text(title)\n', '            // The title.\n            Text(title)\n');
  assert.equal(retakeReason(detailStill, change([], [{ after: 7, added: [8, 8] }]), sources(commented)), undefined, 'a comment put inside a function that ran');
  assert.match(retakeReason(detailStill, change([23]), sources())!, /its preview changed/);
  assert.equal(retakeReason(detailStill, change([27]), sources()), undefined, 'another state\'s preview');
  assert.equal(retakeReason(listStill, change([23]), sources()), undefined);
});

test('something new between declarations: a preview touches nothing, anything else touches all', () => {
  const withPreview = `${detail}\n#Preview("Detail, empty") {\n    Detail(title: "")\n}\n`;
  const at = detail.split('\n').length;
  assert.equal(retakeReason(listStill, change([], [{ after: at - 1, added: [at, at + 3] }]), sources(withPreview)), undefined);
  const withType = `${detail}\nstruct Extra {}\n`;
  assert.match(retakeReason(listStill, change([], [{ after: at - 1, added: [at, at + 1] }]), sources(withType))!, /something new was declared/);
});

test('reading a diff, preview blocks and the coverage export', () => {
  const diff = ['diff --git a/App/Detail.swift b/App/Detail.swift', 'index 1..2 100644', '--- a/App/Detail.swift', '+++ b/App/Detail.swift', '@@ -8 +8 @@ struct Detail', '-x', '+y', '@@ -10,2 +10,3 @@', '@@ -20,0 +22,4 @@',
    'diff --git a/App/New.swift b/App/New.swift', 'new file mode 100644', '@@ -0,0 +1,3 @@', 'diff --git a/App/Old.swift b/App/Old.swift', 'deleted file mode 100644', '@@ -1,2 +0,0 @@'].join('\n');
  assert.deepEqual(parseDiff(diff), [
    { path: 'App/Detail.swift', status: 'M', lines: [8, 10, 11], inserts: [{ after: 20, added: [22, 25] }], replaced: [{ old: [8, 8], added: [8, 8] }, { old: [10, 11], added: [10, 12] }] },
    { path: 'App/New.swift', status: 'A', lines: [], inserts: [{ after: 0, added: [1, 3] }] },
    { path: 'App/Old.swift', status: 'D', lines: [1, 2], inserts: [] },
  ]);
  assert.deepEqual(previewBlocks(detail), [{ name: 'Detail', range: [22, 24] }, { name: 'Detail, long', range: [26, 28] }]);
  const exported = { data: [{ functions: [
    { count: 3, filenames: ['/repo/App/Detail.swift'], regions: [[6, 30, 11, 6, 3, 0, 0, 0]] },
    { count: 0, filenames: ['/repo/App/Detail.swift'], regions: [[12, 26, 14, 6, 0, 0, 0, 0]] },
    { count: 9, filenames: ['/elsewhere/Package/Lib.swift'], regions: [[1, 1, 5, 2, 9, 0, 0, 0]] },
  ] }] };
  assert.deepEqual(functionsOf(exported, '/repo'), { all: { 'App/Detail.swift': [[6, 11], [12, 14]] }, ran: { 'App/Detail.swift': [[6, 11]] } });
});

const map: ScreenMap = {
  version: 1, app: { name: 'App', appearances: ['light'] },
  screens: [
    { id: 'Detail', title: 'Detail', states: [{ id: 'one', title: 'One', preview: { file: 'App/Detail.swift', name: 'Detail' } }, { id: 'long', title: 'Long', preview: { file: 'App/Detail.swift', name: 'Detail, long' } }] },
    { id: 'List', title: 'List', states: [{ id: 'list', title: 'List', preview: { file: 'App/List.swift', name: 'List' } }] },
  ],
  transitions: [],
  flows: [{ id: 'open', title: 'Open', steps: [{ screen: 'List' }, { screen: 'Detail', tap: 'List.row.*' }] }],
};

test('the map is narrowed to the stills to retake; a flow is walked whole when any step needs it', () => {
  assert.deepEqual(subjectsOf(map).map((s) => s.key), ['screen:Detail/one', 'screen:Detail/long', 'screen:List/list', 'flow:open#0', 'flow:open#1']);
  const part = narrowTo(map, new Set(['screen:Detail/long', 'flow:open#1']));
  assert.deepEqual(part.screens.map((s) => [s.id, s.states.map((st) => st.id)]), [['Detail', ['long']]]);
  assert.deepEqual(part.flows.map((f) => f.id), ['open']);
  assert.deepEqual(narrowTo(map, new Set()).screens, []);
});

test('against real git trees: each still is compared with the source it was drawn from', () => {
  const repo = mkdtempSync(join(tmpdir(), 'avec-cov-')), home = mkdtempSync(join(tmpdir(), 'avec-cov-home-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    execFileSync('mkdir', ['-p', join(repo, 'App')]);
    const commit = (text: string) => {
      writeFileSync(join(repo, 'App/Detail.swift'), text);
      git('add', '-A');
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x');
      return git('rev-parse', 'HEAD^{tree}');
    };
    const t1 = commit(detail);
    const t2 = commit(detail.replace('Text(title)', 'Text(title).bold()')); // inside Detail.body
    const t3 = commit(detail.replace('Text(title)', 'Text(title).bold()').replace('CGFloat = 8', 'CGFloat = 12')); // and a stored property
    const records = new Records(home, 'lane_1');
    records.put('screen:Detail/one', t1, { all, ran: ranDetail });
    records.put('screen:List/list', t1, { all, ran: ranList });
    const subjects = subjectsOf(map).filter((s) => s.key.startsWith('screen:'));
    const at2 = retakes(repo, records, t2, subjects);
    assert.match(at2.get('screen:Detail/one')!, /it ran/);
    assert.equal(at2.get('screen:List/list'), undefined);
    assert.match(at2.get('screen:Detail/long')!, /nothing is known/, 'a state that was never recorded');
    // The list was not retaken at t2, so at t3 it is still compared with t1.
    records.put('screen:Detail/one', t2, { all, ran: ranDetail });
    const at3 = retakes(repo, records, t3, subjects);
    assert.match(at3.get('screen:List/list')!, /outside any function/);
    assert.equal(retakes(repo, records, t1, subjects).get('screen:List/list'), undefined, 'nothing changed since it was drawn');
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('a version a round skipped still has its screens retaken in the next round: each still is compared with its own tree, not with the version before', () => {
  const repo = mkdtempSync(join(tmpdir(), 'avec-cov-')), home = mkdtempSync(join(tmpdir(), 'avec-cov-home-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const list = 'import SwiftUI\n\nstruct List: View {\n    var body: some View {\n        VStack {\n            Text("a")\n        }\n    }\n}\n';
  try {
    git('init', '-q');
    execFileSync('mkdir', ['-p', join(repo, 'App')]);
    const commit = (d: string, l: string) => {
      writeFileSync(join(repo, 'App/Detail.swift'), d);
      writeFileSync(join(repo, 'App/List.swift'), l);
      git('add', '-A');
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x');
      return git('rev-parse', 'HEAD^{tree}');
    };
    const t1 = commit(detail, list);
    commit(detail.replace('Text(title)', 'Text(title).bold()'), list); // v2: the detail only; its round is skipped
    const t3 = commit(detail.replace('Text(title)', 'Text(title).bold()'), list.replace('Text("a")', 'Text("b")')); // v3: the list only
    const records = new Records(home, 'lane_1');
    records.put('screen:Detail/one', t1, { all, ran: ranDetail });
    records.put('screen:List/list', t1, { all, ran: ranList });
    const subjects = subjectsOf(map).filter((s) => s.key !== 'screen:Detail/long' && s.key.startsWith('screen:'));
    const next = retakes(repo, records, t3, subjects);
    assert.match(next.get('screen:Detail/one')!, /it ran App\/Detail\.swift/, 'the skipped version\'s change is retaken');
    assert.match(next.get('screen:List/list')!, /it ran App\/List\.swift/, 'and the newest one\'s');
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('an edit shows in the stills that ran code in its file, and only those', () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-cov-home-'));
  try {
    const records = new Records(home, 'lane_1');
    records.put('screen:Detail/one', 't', { all, ran: ranDetail });
    records.put('screen:List/list', 't', { all, ran: ranList });
    const subjects = ['screen:Detail/one', 'screen:List/list', 'screen:Detail/long'];
    // The list draws the detail's badge, so an edit to the detail's file shows on the list too.
    assert.deepEqual(stillsThatRan(records, subjects, 'App/Detail.swift'), ['screen:Detail/one', 'screen:List/list']);
    assert.deepEqual(stillsThatRan(records, subjects, 'App/List.swift'), ['screen:List/list']);
    assert.deepEqual(stillsThatRan(records, subjects, 'App/Nowhere.swift'), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('code taken out of a comment is a change: the stills that ran its function are taken again', () => {
  const commented = detail.replace('            Badge()\n', '            // Badge()\n');
  const uncommenting: Sources = { all, before: () => commented, after: () => detail };
  const changes: FileChange[] = [{ path: 'App/Detail.swift', status: 'M', lines: [9], inserts: [], replaced: [{ old: [9, 9], added: [9, 9] }] }];
  assert.match(retakeReason(detailStill, changes, uncommenting)!, /it ran App\/Detail.swift:6/);
  // A comment reworded stays a comment: nothing to take again.
  const reworded: Sources = { all, before: () => commented, after: () => commented.replace('// Badge()', '// The badge, later.') };
  assert.equal(retakeReason(detailStill, changes, reworded), undefined);
});
