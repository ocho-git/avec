import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseLane, checkoutsOf, comparable, deviceIdFor, emptyState, replay, type Lane, type LogEntry, type Op } from '@avec/protocol';
import { REDUCER_VERSION, Room, SNAPSHOT_EVERY, closes, splitParts, type Person, type RoomStorage, type Snapshot } from '../src/core.ts';

const jip: Person = { kind: 'person', id: 'p_jip', name: 'Jip' };
const anna: Person = { kind: 'person', id: 'p_anna', name: 'Anna' };

/** The room's storage, as plain memory. `kept` outlives a room, the way SQLite outlives a sleeping Durable Object. */
const storage = (kept: LogEntry[] = []): RoomStorage & { kept: LogEntry[] } => ({ kept, load: () => kept, append: (entry) => void kept.push(entry), logId: () => 'log-1' });

const lane: Lane = { id: 'lane_zwaailicht', title: 'zwaailicht', platform: 'ios', repoRoot: 'zwaailicht', branch: 'main', owner: 'p_local', createdAt: 0 };
let seq = 0;
const own = (op: Op, at = 100): LogEntry => ({ seq: ++seq, at, actor: { kind: 'system' }, op });
const comment = (id: string, text: string): Op => ({
  type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: 'lane_zwaailicht', screenId: 'Menu' }, status: 'open', createdAt: 0 },
  comment: { id: `c_${id}`, threadId: `th_${id}`, author: { kind: 'system' }, text, mentions: [], createdAt: 0 },
});

test('a host forwards its lane, a person comments, and each is sent what the other did', () => {
  seq = 0;
  const room = new Room('c1', storage());
  assert.deepEqual(room.hostHello('host_mac', 0), [{ t: 'welcome', workStatus: true, canvasId: 'c1', head: 0, logId: 'log-1', yours: 0 }]);
  assert.deepEqual(room.hostHello('host_mac', 0, jip)[0], { t: 'welcome', workStatus: true, canvasId: 'c1', head: 0, logId: 'log-1', yours: 0, you: { host: 'host_mac', owner: { id: 'p_jip', name: 'Jip' } } }, 'a Mac is told who the room takes it for');
  assert.deepEqual((room.hostHello('host_mac', 0, jip, undefined, 'jip@example.com')[0] as { you?: unknown }).you, { host: 'host_mac', owner: { id: 'p_jip', name: 'Jip', email: 'jip@example.com' } }, 'and its owner’s checked email');
  assert.ok(!JSON.stringify(room.hello(0)).includes('jip@example.com'), 'which a page is not told');

  const first = [own({ type: 'lane.registered', lane }), own({ type: 'version.created', version: { id: 'v_first1', laneId: 'lane_zwaailicht', n: 1, kind: 'commit', tree: 't', files: [], summary: 'First', createdAt: 0 } })];
  assert.equal(room.hasForwarded('host_mac'), false);
  const forwarded = room.forward('host_mac', jip, first);
  assert.deepEqual(forwarded.reply, { t: 'forwarded', upTo: 2 });
  assert.equal(room.hasForwarded('host_mac'), true, 'the room knows this Mac has sent it something');
  assert.equal(room.hasForwarded('host_other'), false);
  assert.equal(forwarded.appended.length, 2);
  assert.deepEqual(forwarded.appended[0]!.origin, { host: 'host_mac', seq: 1 });
  // People get them; the host that sent them does not get them back.
  assert.equal(room.deliver({ kind: 'person', person: anna }, forwarded.appended)?.t, 'entries');
  assert.equal(room.deliver({ kind: 'host', host: 'host_mac', owner: jip }, forwarded.appended), undefined);

  const said = room.propose(anna, 'p1', comment('anna001', '@claude tighten this'), () => false, 5000);
  assert.deepEqual(said.reply, { t: 'ack', id: 'p1', seq: 3 });
  assert.deepEqual(room.state.comments['c_anna001']!.author, anna, 'the author is whoever signed in, not what was sent');
  assert.deepEqual(room.state.comments['c_anna001']!.mentions, [{ kind: 'agent', agent: 'claude' }]);
  const down = room.deliver({ kind: 'host', host: 'host_mac', owner: jip }, [said.entry!]);
  assert.equal(down?.t === 'entries' && down.entries[0]!.seq, 3, 'the comment goes down to the Mac');

  assert.equal(room.propose(anna, 'p2', comment('anna002', 'x'.repeat(5000)), () => false).reply.t, 'reject');
  assert.equal(room.propose(anna, 'p3', { type: 'lane.registered', lane }, () => false).reply.t, 'reject', 'a person cannot send what only a host may');
});

test('sending twice is harmless, and a reconnect picks up where it left off', () => {
  seq = 0;
  const kept = storage();
  const room = new Room('c1', kept);
  const entries = [own({ type: 'lane.registered', lane }), own({ type: 'turn.started', turnId: 'turn_first1', laneId: 'lane_zwaailicht', sessionId: 's1' })];
  room.forward('host_mac', jip, entries);
  assert.equal(room.forward('host_mac', jip, entries).appended.length, 0, 'the same entries again add nothing');
  assert.equal(room.head, 2);
  room.propose(anna, 'p1', comment('anna001', 'hello'), () => false);

  // The room sleeps and wakes: a new object over the same storage.
  const woke = new Room('c1', storage(kept.kept));
  assert.equal(woke.head, 3);
  assert.deepEqual(comparable(woke.state), comparable(replay(kept.kept)));
  const hello = woke.hostHello('host_mac', 0);
  assert.equal(hello[0]!.t === 'welcome' && hello[0]!.yours, 2, 'it knows how much of the host\'s log it holds');
  assert.equal(hello[1]!.t === 'entries' && hello[1]!.entries.length, 1, 'and sends only what others did');
  assert.equal(woke.hostHello('host_mac', 3).length, 1, 'nothing to send to a host that has it all');
  // A canvas that has the first two entries gets the third.
  const page = woke.hello(2);
  assert.equal(page[1]!.t === 'entries' && page[1]!.entries[0]!.seq, 3);
});

test('a host cannot write to another Mac\'s lane; the refusal does not block its other entries', () => {
  seq = 0;
  const room = new Room('c1', storage());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  let other = 0;
  const theirs = (op: Op): LogEntry => ({ seq: ++other, at: 200, actor: { kind: 'system' }, op });
  const result = room.forward('host_anna', anna, [
    theirs({ type: 'turn.started', turnId: 'turn_xxxxxx', laneId: 'lane_zwaailicht', sessionId: 'sx' }),
    theirs({ type: 'lane.registered', lane: { ...lane, id: 'lane_annaapp', title: 'her lane' } }),
  ]);
  assert.deepEqual(result.refused.map((r) => r.seq), [1]);
  assert.deepEqual(result.appended.map((e) => e.op.type), ['lane.registered']);
  assert.deepEqual(result.reply, { t: 'forwarded', upTo: 2, refused: [{ seq: 1, reason: 'Not a lane of this Mac.' }] }, 'and the Mac is told');
  assert.equal(room.state.lanes['lane_annaapp']!.host, 'host_anna');
  assert.equal(room.state.lanes['lane_annaapp']!.owner, 'p_anna');
  assert.equal(room.hostHello('host_anna', 0)[0]!.t === 'welcome' && (room.hostHello('host_anna', 0)[0] as { yours?: number }).yours, 2, 'the refused entry is not asked for again');
});

test('listening is per host, only for its own lanes, and gone when the host goes', () => {
  seq = 0;
  const room = new Room('c1', storage());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  assert.equal(room.setListening('host_mac', ['lane_zwaailicht', 'lane_not_mine']), true);
  assert.deepEqual(room.listening(), ['lane_zwaailicht']);
  assert.equal(room.setListening('host_mac', ['lane_zwaailicht']), false, 'no change, nothing to tell');
  assert.equal(room.setListening('host_mac', undefined), true);
  assert.deepEqual(room.listening(), []);
  assert.deepEqual(room.hello(0).at(-1), { t: 'listening', lanes: [] });
});

test('initial canvas history arrives in bounded ordered batches and resumes without gaps', () => {
  seq = 0;
  const entries = [own({ type: 'lane.registered', lane }), ...Array.from({ length: 100 }, (_, i) => own(comment(`batch${i}`, 'hello')))];
  const room = new Room('c1', storage(entries));
  for (const since of [0, 17, 99, 101]) {
    const messages = room.hello(since);
    assert.equal(messages[0]!.t, 'welcome');
    const batches = messages.filter(m => m.t === 'entries');
    assert.ok(batches.every(m => m.entries.length <= 32));
    assert.deepEqual(batches.flatMap(m => m.entries.map(e => e.seq)), entries.slice(since).map(e => e.seq));
    assert.equal(messages.at(-1)!.t, 'listening');
  }
});

test('taking someone off the canvas is said in the log by the room, and only the room', () => {
  seq = 0;
  const room = new Room('c1', storage());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  assert.equal(room.propose(jip, 'g1', { type: 'grant.changed', host: 'host_mac', person: 'p_anna', level: 2 }, () => false).reply.t, 'ack');
  assert.equal(room.propose(jip, 'r1', { type: 'member.removed', personId: 'p_anna' }, () => false).reply.t, 'reject', 'a person cannot write it');
  const refused = room.forward('host_mac', jip, [own({ type: 'member.removed', personId: 'p_anna' })]);
  assert.equal(refused.refused.length, 1, 'a Mac cannot write it');
  const entry = room.removeMember('p_anna', 9000);
  assert.deepEqual(entry.actor, { kind: 'system' });
  assert.equal(room.state.grants['host_mac']?.['p_anna'], undefined);
  assert.equal(room.deliver({ kind: 'host', host: 'host_mac', owner: jip }, [entry])?.t, 'entries', 'the Macs hear of it');
});

test('allowing what an agent does needs a sign-in within the last day', () => {
  seq = 0;
  const room = new Room('c1', storage());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane }), own({ type: 'approval.needed', laneId: 'lane_zwaailicht', sessionId: 's1', requestId: 'ap_000001', tool: 'Bash', summary: 'ls' })]);
  const now = 10 * 86_400_000;
  // Jip's browser, offered on the canvas and trusted on his Mac: only then does his answer stick.
  const publicKey = { kty: 'EC', crv: 'P-256', x: 'x'.repeat(43), y: 'y'.repeat(43) } as const;
  const device = deviceIdFor(publicKey, 'p_jip');
  room.propose(jip, 'd1', { type: 'device.offered', personId: 'p_jip', deviceId: device, publicKey, name: 'Safari on Mac' }, () => false, now);
  room.forward('host_mac', jip, [own({ type: 'device.trusted', deviceId: device, trusted: true })]);
  const answer: Op = { type: 'approval.answered', requestId: 'ap_000001', answer: 'allow', signed: { device, at: now, sig: 'x'.repeat(86) } };
  assert.deepEqual(room.propose(jip, 'a1', answer, () => false, now).reply, { t: 'reject', id: 'a1', reason: 'Sign in again to approve.' });
  assert.deepEqual(room.propose(jip, 'a2', answer, () => false, now, now - 25 * 3600_000).reply, { t: 'reject', id: 'a2', reason: 'Sign in again to approve.' });
  assert.equal(room.propose(jip, 'a3', answer, () => false, now, now - 3600_000).reply.t, 'ack');
  assert.equal(room.state.approvals['ap_000001']!.answer, 'allow');
});

test('a Mac whose clock runs ahead cannot win "last one wins" by it', () => {
  seq = 0;
  const room = new Room('c1', storage());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })], 1000);
  room.propose(anna, 'p1', comment('anna001', 'a note'), () => false, 2000);
  room.forward('host_mac', jip, [own({ type: 'thread.resolved', threadId: 'th_anna001' }, 9_999_999)], 3000);
  room.propose(anna, 'p2', { type: 'thread.reopened', threadId: 'th_anna001' }, () => false, 4000);
  assert.equal(room.state.threads['th_anna001']!.status, 'open', 'the reopen after it in the room’s time stands');
});

test('a room with an entry it cannot apply still wakes, and skips only that entry', () => {
  seq = 0;
  const bad = { seq: 2, at: 100, actor: { kind: 'system' }, op: { type: 'frame.captured', frame: { id: 'f_bad', laneId: 'lane_zwaailicht' } } } as unknown as LogEntry;
  const kept = [own({ type: 'lane.registered', lane }), bad, { ...own(comment('a1xxxx', 'After the bad one')), seq: 3 }];
  const room = new Room('c1', storage(kept));
  assert.equal(room.head, 3, 'every entry keeps its number');
  assert.ok(room.state.lanes['lane_zwaailicht'], 'what came before is there');
  assert.ok(room.state.threads['th_a1xxxx'], 'what came after is there');
  const sent = room.hello(0).flatMap((m) => (m.t === 'entries' ? m.entries : []));
  assert.equal(sent[1]!.op.type as string, 'entry.skipped', 'readers are sent an entry they skip, not one that throws');
  assert.doesNotThrow(() => replay(sent), 'a page or a Mac can apply what it is sent');
});

test('an entry the room cannot keep is neither stored nor applied', () => {
  seq = 0;
  const kept: LogEntry[] = [];
  let failing = false;
  const room = new Room('c1', { load: () => kept, append: (entry) => { if (failing) throw new Error('disk full'); kept.push(entry); }, logId: () => 'log-1' });
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  failing = true;
  const byJip = (id: string, text: string): LogEntry => { const e = own(comment(id, text)); const op = e.op as Extract<Op, { type: 'thread.opened' }>; return { ...e, actor: jip, op: { ...op, comment: { ...op.comment, author: jip } } }; };
  const answer = room.forward('host_mac', jip, [byJip('b1xxxx', 'Lost')]);
  assert.equal(answer.appended.length, 0);
  assert.equal(answer.refused.length, 0, 'not refused: storing failed, the entry is fine');
  assert.equal(answer.retry, true, 'the Mac is to send it again');
  assert.equal((room.hostHello('host_mac', 0)[0] as { yours?: number }).yours, 1, 'its place in the Mac’s log did not move');
  assert.equal(room.state.threads['th_b1xxxx'], undefined, 'not in the state either');
  assert.equal(room.head, 1);
  failing = false;
  const lost = byJip('b1xxxx', 'Lost');
  const next = room.forward('host_mac', jip, [{ ...lost, seq: 2 }, byJip('b2xxxx', 'Kept')]);
  assert.deepEqual(next.appended.map((e) => e.seq), [2, 3], 'sent again, it is kept, with no gap');
  assert.deepEqual(replay(kept).threads['th_b2xxxx']?.id, 'th_b2xxxx');
});

test('which connections close: a person signed out, a Mac unlinked, someone taken off', () => {
  const page = { kind: 'person', person: jip } as const, mac = { kind: 'host', host: 'host_mac', owner: jip } as const, other = { kind: 'host', host: 'host_two', owner: anna } as const;
  assert.deepEqual([page, mac, other].map((who) => closes(who, { person: 'p_jip' })), [true, false, false], 'signing out closes pages, not Macs');
  assert.deepEqual([page, mac, other].map((who) => closes(who, { host: 'host_mac' })), [false, true, false]);
  assert.deepEqual([page, mac, other].map((who) => closes(who, { removed: 'p_jip' })), [true, true, false], 'taken off: pages and Macs');
});

test('an entry refused at the end of a Mac’s log is not asked for again after the room sleeps', () => {
  seq = 0;
  const kept: LogEntry[] = [];
  const marks = new Map<string, number>();
  const store = (): RoomStorage => ({ load: () => kept, append: (e) => void kept.push(e), logId: () => 'log-1', marks: () => marks.entries(), setMark: (h, s) => void marks.set(h, s) });
  const room = new Room('c1', store());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  room.forward('host_mac', jip, [own({ type: 'turn.started', turnId: 'turn bad', laneId: 'lane_zwaailicht', sessionId: 's' })]);
  const woken = new Room('c1', store());
  assert.equal((woken.hostHello('host_mac', 0)[0] as { yours?: number }).yours, 2, 'its place is past the refused entry');
});

test('a room saves its state now and then, and wakes from it and the entries after it, telling the same story', () => {
  seq = 0;
  const kept: LogEntry[] = [];
  let saved: Snapshot | undefined;
  let loadedAfter: number | undefined;
  const store = (): RoomStorage => ({
    load: (after = 0) => { loadedAfter = after; return kept.filter((e) => e.seq > after); },
    since: (after) => kept.filter((e) => e.seq > after),
    append: (e) => void kept.push(e), logId: () => 'log-1',
    snapshot: () => saved, saveSnapshot: (s) => void (saved = s),
  });
  const room = new Room('c1', store());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  const say = (i: number): LogEntry => { const e = own(comment(`s${String(i).padStart(6, '0')}`, `comment ${i}`)); const op = e.op as Extract<Op, { type: 'thread.opened' }>; return { ...e, actor: jip, op: { ...op, comment: { ...op.comment, author: jip } } }; };
  for (let i = 0; i < SNAPSHOT_EVERY + 20; i++) room.forward('host_mac', jip, [say(i)]);
  assert.ok(saved, 'a snapshot was saved');
  assert.equal(saved.seq, SNAPSHOT_EVERY);

  const woken = new Room('c1', store());
  assert.equal(loadedAfter, SNAPSHOT_EVERY, 'only the entries after the snapshot were read');
  assert.deepEqual(comparable(woken.state), comparable(replay(kept)), 'the same state as the whole log gives');
  assert.equal((woken.hostHello('host_mac', 0)[0] as { yours?: number }).yours, SNAPSHOT_EVERY + 21, 'the Mac’s place too');
  const all = woken.hello(0).flatMap((m) => (m.t === 'entries' ? m.entries : []));
  assert.equal(all.length, kept.length, 'a page from scratch still gets every entry');
  const tail = woken.hello(kept.length - 3).flatMap((m) => (m.t === 'entries' ? m.entries : []));
  assert.deepEqual(tail.map((e) => e.seq), [kept.length - 2, kept.length - 1, kept.length]);
});

test('a snapshot from other rules, or one that cannot be read, is not used: the room wakes from its whole log', () => {
  seq = 0;
  const kept: LogEntry[] = [own({ type: 'lane.registered', lane }), own(comment('v1xxxx', 'one'))];
  const wrong = new Room('c1', { load: (after = 0) => kept.filter((e) => e.seq > after), append: () => {}, logId: () => 'l', snapshot: () => ({ version: 'other-rules', seq: 2, state: JSON.stringify(emptyState()), marks: [] }) });
  assert.ok(wrong.state.threads['th_v1xxxx'], 'from the whole log');
  const broken = new Room('c1', { load: (after = 0) => kept.filter((e) => e.seq > after), append: () => {}, logId: () => 'l', snapshot: () => { throw new Error('a corrupt pointer'); } });
  assert.ok(broken.state.threads['th_v1xxxx'], 'it wakes all the same');
  const right = new Room('c1', { load: (after = 0) => kept.filter((e) => e.seq > after), append: () => {}, logId: () => 'l', snapshot: () => ({ version: REDUCER_VERSION, seq: 2, state: JSON.stringify(replay(kept)), marks: [] }) });
  assert.equal(right.head, 2);
});

test('a stored row that cannot be applied is stored as skipped, so a page reading it from storage gets the same', () => {
  seq = 0;
  const kept: LogEntry[] = [own({ type: 'lane.registered', lane }), { seq: 2, at: 1, actor: { kind: 'system' }, op: { type: 'frame.captured', frame: { id: 'f_bad' } } } as unknown as LogEntry];
  new Room('c1', { load: () => kept, append: () => {}, logId: () => 'l', replace: (e) => { kept[e.seq - 1] = e; } });
  assert.equal(kept[1]!.op.type as string, 'entry.skipped');
});

test('snapshot parts are never cut inside a character', () => {
  const text = `a${'😀'.repeat(5)}b`;
  for (let size = 1; size <= 6; size++) {
    const parts = splitParts(text, Math.max(2, size));
    assert.equal(parts.join(''), text);
    assert.ok(parts.every((p) => !/[\uD800-\uDBFF]$/.test(p) && !/^[\uDC00-\uDFFF]/.test(p)), `whole characters at ${size}`);
  }
});

test('a snapshot that cannot be saved is not tried again on every entry', () => {
  seq = 0;
  let tries = 0;
  const room = new Room('c1', { load: () => [], append: () => {}, logId: () => 'l', saveSnapshot: () => { tries++; throw new Error('too big'); } });
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  for (let i = 0; i < SNAPSHOT_EVERY + 300; i++) room.forward('host_mac', jip, [own({ type: 'agent.message', laneId: 'lane_zwaailicht', sessionId: 's', text: `${i}` })]);
  assert.equal(tries, 1, 'tried once, then again only after as many entries more');
});

test('a room woken from a snapshot knows how far each Mac got, refused entries included', () => {
  seq = 0;
  const kept: LogEntry[] = [];
  let saved: Snapshot | undefined;
  const marks = new Map<string, number>();
  const store = (): RoomStorage => ({ load: (after = 0) => kept.filter((e) => e.seq > after), append: (e) => void kept.push(e), logId: () => 'l', snapshot: () => saved, saveSnapshot: (s) => void (saved = s), marks: () => marks.entries(), setMark: (h, s) => void marks.set(h, s) });
  const room = new Room('c1', store());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  room.forward('host_anna', anna, [{ ...own({ type: 'lane.registered', lane: { ...lane, id: 'lane_annaapp' } }) }]);
  for (let i = 0; i < SNAPSHOT_EVERY; i++) room.forward('host_mac', jip, [own({ type: 'agent.message', laneId: 'lane_zwaailicht', sessionId: 's', text: `${i}` })]);
  const refused = own({ type: 'turn.started', turnId: 'turn bad', laneId: 'lane_annaapp', sessionId: 'x' });
  room.forward('host_anna', anna, [refused]);
  assert.ok(saved, 'a snapshot was saved');
  const woken = new Room('c1', store());
  const yours = (host: string) => (woken.hostHello(host, 0)[0] as { yours?: number }).yours;
  assert.equal(yours('host_mac'), (room.hostHello('host_mac', 0)[0] as { yours?: number }).yours);
  assert.equal(yours('host_anna'), refused.seq, 'past its refused entry');
});

test('mixed versions: a v0.4.1 Mac still forwards progress as entries, and the new room takes them', () => {
  seq = 0;
  const room = new Room('c1', storage());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  const answer = room.forward('host_mac', jip, [own({ type: 'capture.updated', laneId: 'lane_zwaailicht', versionId: 'v_oldversion', phase: 'updating' }), own({ type: 'work.updated', laneId: 'lane_zwaailicht', agent: 'claude', commentIds: [], phase: 'queued' })]);
  assert.equal(answer.refused.length, 0);
  assert.equal(room.state.captures?.['lane_zwaailicht']?.phase, 'updating', 'pages read it from the log as before');
  assert.equal((room.hostHello('host_mac', 0)[0] as { workStatus?: boolean }).workStatus, true, 'the room still says it takes them');
});

test('a held change: its Mac’s owner is sent why Avec could not read it; a friend, by page or by Mac, only that it waits', () => {
  seq = 0;
  const room = new Room('c1', storage());
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane })]);
  const held = room.forward('host_mac', jip, [own({ type: 'run.waiting', laneId: 'lane_zwaailicht', versionId: 'v_000001', by: { id: 'p_anna', name: 'Anna' }, unread: 'Checkout: Avec may not open Sources/Secret.swift' })]).appended;
  const sent = (who: Parameters<Room['deliver']>[0]) => { const m = room.deliver(who, held); return m?.t === 'entries' ? m.entries[0]!.op as Extract<Op, { type: 'run.waiting' }> : undefined; };
  assert.equal(room.state.lanes['lane_zwaailicht']!.owner, 'p_jip', 'the room takes the lane for its Mac’s owner');
  assert.match(sent({ kind: 'person', person: jip })?.unread ?? '', /Secret\.swift/, 'the owner, on the shared canvas');
  const friend = sent({ kind: 'person', person: anna })!;
  assert.equal(friend.unread, undefined, 'no file of his reaches her page');
  assert.equal(friend.by.id, 'p_anna', 'whose request it holds, so she sees that it waits');
  assert.equal(sent({ kind: 'host', host: 'host_anna', owner: anna })?.unread, undefined, 'nor her Mac');
  const hello = room.hello(0, { kind: 'person', person: anna }).flatMap((m) => (m.t === 'entries' ? m.entries : []));
  assert.ok(hello.some((e) => e.op.type === 'run.waiting') && !JSON.stringify(hello).includes('Secret.swift'), 'nor what a page catches up on');
  assert.ok(JSON.stringify(room.hello(0, { kind: 'person', person: jip })).includes('Secret.swift'));
});

test('a Mac catching up sees what changed on its owner’s other Mac by name, and nobody else’s', () => {
  const room = new Room('c1', storage());
  const lane: Lane = { id: 'lane_laptop01', title: 'Kitchen', platform: 'ios', repoRoot: 'Kitchen', branch: 'main', owner: 'p_jip', createdAt: 0 };
  room.forward('host_laptop', jip, [{ seq: 1, at: 1, actor: { kind: 'system' }, op: { type: 'lane.registered', lane } }]);
  const tree = 'a'.repeat(64);
  room.forward('host_laptop', jip, [{ seq: 2, at: 2, actor: { kind: 'system' }, op: { type: 'run.waiting', laneId: lane.id, versionId: 'v_kitchen1', by: { id: 'p_anna', name: 'Anna' }, guarded: true, tree, changed: ['A.swift'] } as Op }]);
  const waiting = (hello: ReturnType<Room['hostHello']>) => hello.flatMap((m) => (m.t === 'entries' ? m.entries : [])).find((e) => e.op.type === 'run.waiting')?.op as { changed?: string[] } | undefined;
  assert.ok(waiting(room.hostHello('host_laptop', 0)) === undefined, 'its own entries are not sent back');
  assert.deepEqual(waiting(room.hostHello('host_desk', 0, jip))?.changed, ['A.swift'], 'the same owner’s other Mac');
  assert.equal(waiting(room.hostHello('host_anna', 0, anna))?.changed, undefined, 'another person’s Mac');
});

test('the room dates a checkout of its repository when it first sees it; a Mac cannot date one itself', () => {
  seq = 0;
  const room = new Room('c1', storage());
  const checkout = { ...lane, repo: 'c1' };
  const first = room.forward('host_mac', jip, [own({ type: 'lane.registered', lane: checkout })], 5000);
  assert.deepEqual(first.appended.map((e) => e.op.type), ['lane.registered', 'lane.seen']);
  assert.equal(first.appended[1]!.origin, undefined, 'the room’s own entry, so the Mac that sent the lane gets it too');
  assert.equal(room.deliver({ kind: 'host', host: 'host_mac', owner: jip }, first.appended)?.t, 'entries');
  assert.equal(room.state.seenAt?.[checkout.id], 5000, 'at the room’s time, not the lane’s createdAt of 0');
  assert.equal(room.forward('host_mac', jip, [own({ type: 'lane.registered', lane: { ...checkout, title: 'again' } })], 9000).appended.length, 1, 'once');
  let other = 0;
  const theirs = (op: Op): LogEntry => ({ seq: ++other, at: 1, actor: { kind: 'system' }, op });
  const eve = room.forward('host_eve', anna, [theirs({ type: 'lane.registered', lane: { ...checkout, id: 'lane_evemain', createdAt: -1 } }), theirs({ type: 'lane.seen', laneId: 'lane_evemain' })], 7000);
  assert.deepEqual(eve.refused.map((r) => r.seq), [2], 'only the room says when it saw a lane');
  assert.equal(room.state.seenAt?.['lane_evemain'], 7000);
});

test('a checkout is dated only while it is on a default branch; leaving or retiring takes the date away', () => {
  seq = 0;
  const room = new Room('c1', storage());
  const base = { ...lane, id: 'lane_jipmain', repo: 'c1', branch: 'main' };
  let eveSeq = 0;
  const eve = (op: Op): LogEntry => ({ seq: ++eveSeq, at: 1, actor: { kind: 'system' }, op });
  const early = { ...lane, id: 'lane_evexxxx', repo: 'c1', branch: 'feature', createdAt: -1 };
  // Eve registers early on a feature branch: no date.
  assert.deepEqual(room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: early })], 1000).appended.map((e) => e.op.type), ['lane.registered']);
  assert.equal(room.state.seenAt?.[early.id], undefined);
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane: base })], 2000);
  assert.equal(room.state.seenAt?.[base.id], 2000);
  // Then moves it to main: dated now, after the real base.
  room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: { ...early, branch: 'main' } })], 3000);
  assert.equal(room.state.seenAt?.[early.id], 3000);
  assert.equal(baseLane(room.state, 'c1')?.id, base.id, 'switching to main later does not make it the base');
  // The base retires and comes back: its date goes, and it comes back newer than Eve's.
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane: { ...base, retiredAt: 3500 } })], 4000);
  assert.equal(room.state.seenAt?.[base.id], undefined);
  assert.equal(baseLane(room.state, 'c1')?.id, early.id);
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane: base })], 5000);
  assert.equal(room.state.seenAt?.[base.id], 5000, 'un-retired: dated anew');
  assert.equal(baseLane(room.state, 'c1')?.id, early.id);
  // Eve leaves main and comes back: dated anew too, after the base.
  room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: { ...early, branch: 'feature' } }), eve({ type: 'lane.registered', lane: { ...early, branch: 'main' } })], 6000);
  assert.equal(room.state.seenAt?.[early.id], 6000);
  assert.equal(baseLane(room.state, 'c1')?.id, base.id);
});

test('a room from before dates its checkouts when it wakes, in the order the log had them on main', () => {
  // Stored by a room that did not date lanes: Jip's main first; Eve's lane made on a branch, dated 0, moved to main later.
  const at = (n: number, host: string, l: Lane): LogEntry => ({ seq: n, at: n * 10, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: { ...l, host } }, origin: { host, seq: n } });
  const jipMain = { ...lane, id: 'lane_jipmain', repo: 'c1', branch: 'main', createdAt: 50 };
  const eveLane = { ...lane, id: 'lane_evexxxx', repo: 'c1', branch: 'feature', createdAt: 0 };
  const annaMain = { ...lane, id: 'lane_annamain', repo: 'c1', branch: 'main', createdAt: 10 };
  const old = [at(1, 'host_eve', eveLane), at(2, 'host_mac', jipMain), at(3, 'host_eve', { ...eveLane, branch: 'main' }), at(4, 'host_anna', annaMain)];
  const kept = storage(old);
  const room = new Room('c1', kept);
  const dates = room.state.seenAt ?? {};
  assert.ok(dates[jipMain.id]! < dates[eveLane.id]! && dates[eveLane.id]! < dates[annaMain.id]!, JSON.stringify(dates));
  assert.equal(baseLane(room.state, 'c1')?.id, jipMain.id);
  assert.equal(kept.kept.length, 7, 'the dates are in the log, so every Mac gets them');
  // And a newcomer after that is dated later still.
  room.forward('host_new', anna, [{ seq: 1, at: 0, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: { ...lane, id: 'lane_newmain', repo: 'c1', branch: 'main', createdAt: -5 } } }]);
  assert.equal(baseLane(room.state, 'c1')?.id, jipMain.id);
  // Woken again: nothing more to date.
  assert.equal(new Room('c1', storage(kept.kept)).head, kept.kept.length);
});

test('a date the room could not store is put right when it wakes', () => {
  seq = 0;
  const kept: LogEntry[] = [];
  let failNext = false;
  const room = new Room('c1', { load: () => kept, append: (entry) => { if (failNext && entry.op.type === 'lane.seen') throw new Error('disk full'); kept.push(entry); }, logId: () => 'log-1' });
  failNext = true;
  const result = room.forward('host_mac', jip, [own({ type: 'lane.registered', lane: { ...lane, repo: 'c1' } })], 1000);
  assert.deepEqual(result.appended.map((e) => e.op.type), ['lane.registered'], 'the lane is kept; its date is not');
  assert.equal(room.state.seenAt?.[lane.id], undefined);
  failNext = false;
  const woke = new Room('c1', { load: () => kept, append: (entry) => void kept.push(entry), logId: () => 'log-1' });
  assert.ok(woke.state.seenAt?.[lane.id]);
});

test('a lane that drops its repository loses its date; one that flaps is held back; dates never tie', () => {
  seq = 0;
  const room = new Room('c1', storage());
  let eveSeq = 0;
  const eve = (op: Op): LogEntry => ({ seq: ++eveSeq, at: 1, actor: { kind: 'system' }, op });
  const early = { ...lane, id: 'lane_evexxxx', repo: 'c1', branch: 'main' };
  room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: early })], 1000);
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane: { ...lane, id: 'lane_jipmain', repo: 'c1' } })], 1000);
  assert.deepEqual([room.state.seenAt?.[early.id], room.state.seenAt?.['lane_jipmain']], [1000, 1001], 'the same millisecond: in the order the room took them');
  // Eve drops the repository: her date goes, so coming back with it is dated anew, after Jip's.
  const { repo: _, ...bare } = early;
  room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: bare })], 2000);
  assert.equal(room.state.seenAt?.[early.id], undefined);
  room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: early })], 3000);
  assert.equal(baseLane(room.state, 'c1')?.id, 'lane_jipmain');
  // She flips between main and a branch: after three dates in ten minutes she keeps the one she has, off main too.
  for (let i = 0; i < 4; i++) room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: { ...early, branch: 'x' } }), eve({ type: 'lane.registered', lane: early })], 4000 + i);
  const held = room.state.seenAt?.[early.id];
  assert.ok(held !== undefined, 'held: she keeps a date');
  const before = room.head;
  room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: { ...early, branch: 'x' } })], 5000);
  assert.equal(room.state.seenAt?.[early.id], held, 'away while held: the date stays');
  assert.notEqual(baseLane(room.state, 'c1')?.id, early.id, 'off main she is no base');
  // A newcomer on main while she is away is dated after her, so coming back she has her place, never an earlier one.
  room.forward('host_new', anna, [{ seq: 1, at: 0, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: { ...lane, id: 'lane_newmain', repo: 'c1', branch: 'main' } } }], 5001);
  room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: early })], 5002);
  assert.equal(room.state.seenAt?.[early.id], held);
  assert.ok(held! < room.state.seenAt!["lane_newmain"]!, JSON.stringify(room.state.seenAt));
  assert.equal(room.head - before, 4, 'flips while held add only their own entries (and the newcomer its own and its date)');
  // Settled: leaving takes the date as usual, and the next return dates it anew.
  room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: { ...early, branch: 'x' } })], 4000 + 11 * 60_000);
  assert.equal(room.state.seenAt?.[early.id], undefined);
  room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: early })], 4001 + 11 * 60_000);
  assert.ok(room.state.seenAt![early.id]! > room.state.seenAt!['lane_newmain']!);
});

test('a date that could not be stored does not count toward the limit', () => {
  seq = 0;
  const kept: LogEntry[] = [];
  let fail = false;
  const room = new Room('c1', { load: () => kept, append: (entry) => { if (fail && entry.op.type === 'lane.seen') throw new Error('disk full'); kept.push(entry); }, logId: () => 'log-1' });
  const main = { ...lane, repo: 'c1', branch: 'main' };
  fail = true;
  for (let i = 0; i < 5; i++) room.forward('host_mac', jip, [own({ type: 'lane.registered', lane: { ...main, branch: 'x' } }), own({ type: 'lane.registered', lane: main })], 1000 + i);
  fail = false;
  room.forward('host_mac', jip, [own({ type: 'lane.registered', lane: main })], 2000);
  assert.ok(room.state.seenAt?.[lane.id], 'none of the failed dates counted, so it is dated now');
});

test('a kept date is honoured only for a return within the window: in a quiet room, coming back later is dated anew', () => {
  for (const away of ['branch', 'retired'] as const) {
    seq = 0;
    const room = new Room('c1', storage());
    let eveSeq = 0;
    const eve = (op: Op): LogEntry => ({ seq: ++eveSeq, at: 1, actor: { kind: 'system' }, op });
    const early = { ...lane, id: 'lane_evexxxx', repo: 'c1', branch: 'main' };
    const gone = away === 'branch' ? { ...early, branch: 'x' } : { ...early, retiredAt: 1 };
    room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: early })], 1000);
    // Flapping until held back: she keeps her date while away.
    for (let i = 0; i < 4; i++) room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: gone }), eve({ type: 'lane.registered', lane: early })], 2000 + i);
    room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: gone })], 3000);
    const held = room.state.seenAt?.[early.id];
    assert.ok(held !== undefined, `${away}: held`);
    // Someone else's main is dated while she is away; then nothing at all happens for a day.
    room.forward('host_new', anna, [{ seq: 1, at: 0, actor: { kind: 'system' }, op: { type: 'lane.registered', lane: { ...lane, id: 'lane_newmain', repo: 'c1', branch: 'main' } } }], 3001);
    // Listed by her own date only while she is on a default branch: away, she comes after the lane on main.
    if (away === 'branch') assert.deepEqual(checkoutsOf(room.state, 'c1').map((l) => l.id), ['lane_newmain', early.id]);
    const day = 3000 + 24 * 3600_000;
    room.forward('host_eve', anna, [eve({ type: 'lane.registered', lane: early })], day);
    const now = room.state.seenAt?.[early.id];
    assert.ok(now !== undefined && now > room.state.seenAt!['lane_newmain']!, `${away}: dated anew, after the lane dated while she was away (${held} → ${now})`);
    assert.equal(baseLane(room.state, 'c1')?.id, 'lane_newmain');
  }
});
