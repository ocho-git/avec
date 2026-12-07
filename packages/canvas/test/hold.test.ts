import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeLists, holdView, type HoldInput } from '../src/model/hold.ts';

const base: HoldInput = { kind: 'waiting', whose: 'Anna’s', where: 'Checkout', mac: 'this Mac', asked: '2:05 PM' };

test('a waiting card says what is ready, when it was asked, and offers both answers', () => {
  const view = holdView(base);
  assert.equal(view.title, 'Anna’s change is ready in Checkout');
  assert.equal(view.meta, 'Asked 2:05 PM');
  assert.deepEqual(view.notes, []);
  assert.deepEqual(view.actions, ['decline', 'build']);
  assert.equal(view.quiet, false);
});

test('your own edits are a fact on the one line; a first build is a note with an answer of its own', () => {
  const view = holdView({ ...base, mine: true, firstBuild: true });
  assert.equal(view.meta, 'Asked 2:05 PM · With your edits since');
  assert.deepEqual(view.notes, [{ tone: 'wait', text: 'Its build commands haven’t run on this Mac yet. You can allow just the first build.' }]);
  assert.deepEqual(view.actions, ['firstBuild', 'decline', 'build']);
});

test('a chat still working is a note; a yes waits until it stops, a no does not', () => {
  const view = holdView({ ...base, working: true });
  assert.deepEqual(view.notes, [{ tone: 'wait', text: 'A chat is still working in this project. You can answer when it stops.' }]);
  assert.deepEqual(view.actions, ['decline']);
  assert.match(view.title, /^.+ in .+$/);
  assert.doesNotMatch(view.title, /is ready/);
});

test('a change Avec could not read says why in plain words, and what to do if it stays that way', () => {
  const read = holdView({ ...base, unread: 'Checkout: The project’s git folder is damaged.' }).notes[0]!;
  assert.equal(read.tone, 'warn');
  assert.equal(read.text, 'Avec can’t read the change. Checkout’s git folder is damaged. Nothing builds until it can. If it stays that way, choose Don’t build, check it by hand, then Back to normal.');
  const moved = holdView({ ...base, unread: 'Checkout: The project’s git folder changed.' }).notes[0]!;
  assert.match(moved.text, /^Avec can’t read the change\. Checkout’s git folder changed\./);
  assert.match(holdView({ ...base, kind: 'declined', unread: 'Checkout: x' }).notes[1]!.text, /check it by hand, then Back to normal\.$/);
});

test('said no to: a quiet card with Back to normal and Build it after all', () => {
  const view = holdView({ ...base, kind: 'declined', declinedBy: 'You' });
  assert.equal(view.title, 'You said no to Anna’s change');
  assert.equal(view.meta, 'In Checkout');
  assert.equal(view.quiet, true);
  assert.deepEqual(view.actions, ['back', 'buildAfter']);
});

test('a take cannot be said no to; a browser the Mac does not trust gets no answers, only why', () => {
  assert.deepEqual(holdView({ ...base, take: 'B' }).actions, ['build']);
  assert.equal(holdView({ ...base, take: 'B' }).title, 'Anna’s take B is ready in Checkout');
  const untrusted = holdView({ ...base, untrusted: 'Trust this browser on your Mac to answer.' });
  assert.deepEqual(untrusted.actions, []);
  assert.equal(untrusted.notes.at(-1)!.text, 'Trust this browser on your Mac to answer.');
});

test('a new worktree, a queued yes and a yes not taken', () => {
  assert.equal(holdView({ ...base, newCheckout: 'Checkout' }).title, 'Checkout is new to Avec');
  assert.deepEqual(holdView({ ...base, newCheckout: 'Checkout' }).actions, ['build']);
  const queued = holdView({ ...base, kind: 'queued', agent: 'codex' });
  assert.equal(queued.title, 'Building when Codex finishes');
  assert.deepEqual(queued.actions, []);
  assert.equal(holdView({ ...base, kind: 'notTaken', mac: 'Bo’s Mac' }).title, 'Bo’s Mac hasn’t taken your yes');
});

test('asked again after a yes says so, before anything else', () => {
  const view = holdView({ ...base, again: true, working: true });
  assert.deepEqual(view.notes.map((n) => n.text), ['Changed since you said yes, so it asks again.', 'A chat is still working in this project. You can answer when it stops.']);
  assert.deepEqual(view.actions, ['decline']);
});

test('a change Avec cannot read offers no build: Don’t build and Try again (on the Mac’s own page)', () => {
  const unread = { ...base, unread: 'Checkout: The project’s git folder is damaged.' };
  assert.deepEqual(holdView({ ...unread, mayRecheck: true }).actions, ['decline', 'recheck']);
  assert.deepEqual(holdView(unread).actions, ['decline'], 'the shared canvas cannot ask a Mac to read again');
  assert.deepEqual(holdView({ ...unread, mayRecheck: true, firstBuild: true }).actions, ['decline', 'recheck']);
  assert.deepEqual(holdView({ ...unread, mayRecheck: true, kind: 'declined' }).actions, ['back', 'recheck']);
  assert.match(holdView(unread).title, /^Avec can’t read .* in /, 'not called ready while it cannot be read');
  assert.ok(!holdView({ ...unread, kind: 'declined' }).notes[0]!.text.includes('Build it after all'), 'no button by that name there');
});

test('said no to while a chat still works: only the first build alone, until it stops', () => {
  const view = holdView({ ...base, kind: 'declined', working: true, firstBuild: true });
  assert.deepEqual(view.actions, ['firstBuild']);
  assert.ok(view.notes.some((n) => /still working/.test(n.text)));
  assert.deepEqual(holdView({ ...base, kind: 'declined', working: true }).actions, []);
  assert.deepEqual(holdView({ ...base, kind: 'declined' }).actions, ['back', 'buildAfter']);
});

test('a guarded card asks about the tree as it is now: who asked, since when, what changed, and the way back', () => {
  const view = holdView({ ...base, guarded: true, changed: ['ios/App/ContentView.swift', 'Podfile', 'node_modules/x/index.js', 'a.txt'], changedMore: 2 });
  assert.equal(view.title, 'Build Checkout as it is now?');
  assert.equal(view.meta, 'Guarded since Anna’s request · 2:05 PM');
  assert.deepEqual(view.notes, [{ tone: 'wait', text: 'Changed: ContentView.swift, Podfile, index.js and 3 more' }, { tone: 'wait', text: 'Back to normal doesn’t make chats that already read the request forget it.' }]);
  assert.deepEqual(view.actions, ['decline', 'back', 'buildThis']);
});

test('a friend sees no file names; a no keeps Build it after all and Back to normal', () => {
  assert.deepEqual(holdView({ ...base, guarded: true }).notes.filter((n) => /Changed|change/.test(n.text)), []);
  const no = holdView({ ...base, kind: 'declined', guarded: true });
  assert.equal(no.title, 'You said no to Checkout as it is now');
  assert.deepEqual(no.actions, ['back', 'buildAfter']);
  assert.equal(no.quiet, true);
});

test('a guarded project Avec cannot read offers no build, only Don’t build and Back to normal', () => {
  const view = holdView({ ...base, guarded: true, unread: 'a link leads outside the project' });
  assert.equal(view.title, 'Avec can’t read Checkout');
  assert.ok(!view.actions.includes('buildThis'));
  assert.ok(view.actions.includes('back'));
});

test('a guarded card lists every change, grouped, with what decides what runs first and marked', () => {
  const lists = changeLists([
    { path: 'Sources/A.swift', how: 'changed' },
    { path: 'scripts/run.sh', how: 'mode' },
    { path: '.avec/map.json', how: 'changed' },
    { path: 'Info.plist', how: 'changed' },
    { path: 'node_modules/left-pad/index.js', how: 'added' },
    { path: 'Assets', how: 'removed' },
    { path: 'App.xcodeproj/project.pbxproj', how: 'changed' },
  ], 9)!;
  assert.deepEqual(lists.groups.map((g) => [g.label, g.count, g.runs]), [['Configuration', 4, 3], ['Source', 1, 0], ['Packages', 1, 1], ['Other files', 1, 0]]);
  assert.deepEqual(lists.groups[0]!.items.map((i) => i.path), ['.avec/map.json', 'App.xcodeproj/project.pbxproj', 'scripts/run.sh', 'Info.plist']);
  assert.equal(lists.total, 9);
  assert.equal(lists.more, 2);
  const view = holdView({ kind: 'waiting', guarded: true, where: 'Kitchen', mac: 'this Mac', whose: 'Anna’s', changes: [{ path: 'package.json', how: 'changed' }] } as HoldInput);
  assert.ok(view.changes);
  assert.ok(view.notes.some((n) => n.tone === 'warn' && /decide what runs/.test(n.text)));
});
