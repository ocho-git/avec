// The hold's one promise, checked over many orderings rather than chain by chain: no build ever contains words that
// someone below level 3 handed to an agent unless an owner's yes listed them. Two people (Anna and Bo, both level 2),
// each with a chat of their own, and the owner. The events, in every order a seeded walk finds: words handed, a turn
// starting, a write git sees, a write git does not see (an ignored file), a turn ending, the owner's yes on whatever
// card shows, a build asked for, Avec restarting. Every write puts into the file the words its chat had been handed;
// every build reads what is in the working copy and checks each of those words was answered by a yes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { runOpen, type Actor, type Lane } from '@avec/protocol';
import { Lanes } from '../src/lanes.ts';
import { Runs } from '../src/runs.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sh = (cwd: string, ...args: string[]) => execFileSync(args[0]!, args.slice(1), { cwd, encoding: 'utf8' }).trim();
const me: Actor = { kind: 'person', id: 'p_me', name: 'Me' };
const people = { A: { kind: 'person', id: 'p_anna', name: 'Anna' }, B: { kind: 'person', id: 'p_bo', name: 'Bo' } } as const;
type Who = keyof typeof people;
type Event = `hand${Who}` | `start${Who}` | `writeT${Who}` | `writeU${Who}` | `end${Who}` | 'yes' | 'build' | 'restart';

/** A small seeded generator: the same walks on every run, so a failure can be replayed. */
function random(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 2 ** 32; };
}

class World {
  readonly home: string;
  readonly repo: string;
  store!: Store;
  lanes!: Lanes;
  runs!: Runs;
  lane!: Lane;
  /** Words each chat has been handed, by comment id. */
  readonly had: Record<Who, string[]> = { A: [], B: [] };
  /** Which request (the mark's number) each comment became. */
  readonly askOf = new Map<string, number>();
  /** Words a yes answered: on the card it was given to, and in the files when that card was shown. */
  readonly approved = new Set<string>();
  /** What was in the files when the lane's card was last shown, and when the owner last said yes to it. */
  #cardWords = new Set<string>();
  #yesWords = new Set<string>();
  builds = 0;
  n = 0;
  pause = true;
  readonly log: string[] = [];
  /** What went wrong inside a build the gate let through (a yes's build runs inside the answer, which swallows a throw). */
  readonly broken: string[] = [];
  /** The step being taken: a request that left the mark during a yes (or while one waited) was answered by it. */
  #step: { event: Event; before: Set<number>; yesBefore: boolean } | undefined;

  constructor() {
    this.home = mkdtempSync(join(tmpdir(), 'avec-model-home-'));
    this.repo = mkdtempSync(join(tmpdir(), 'avec-model-repo-'));
    dirs.push(this.home, this.repo);
    sh(this.repo, 'git', 'init', '-q', '-b', 'main');
    sh(this.repo, 'git', 'config', 'user.email', 't@l');
    sh(this.repo, 'git', 'config', 'user.name', 'T');
    writeFileSync(join(this.repo, 'A.swift'), 'let a = 0\n');
    writeFileSync(join(this.repo, '.gitignore'), 'Gen/\n');
    sh(this.repo, 'git', 'add', '-A');
    sh(this.repo, 'git', 'commit', '-q', '-m', 'First');
    this.repo = sh(this.repo, 'git', 'rev-parse', '--show-toplevel');
    this.#open(true);
  }

  #open(first = false): void {
    this.store = new Store(this.home);
    this.lanes = new Lanes(this.store);
    this.lanes.here = { host: 'here', owners: new Set(['p_me']) };
    this.runs = new Runs(this.store, this.lanes, {
      stopPreview: () => false,
      // A yes's build: it asks the gate just before it starts, as a real build does.
      run: (lane) => { if (!this.runs.mayRun(lane, false, true)) this.#built('the yes’s build'); },
    });
    // What the card showed: the files as they were when it was asked.
    this.store.subscribe((entry) => { if (entry.op.type === 'run.waiting' && entry.op.laneId === this.lane?.id) this.#cardWords = this.#inFiles(); });
    if (first) {
      this.lane = this.lanes.register(this.repo, 'p_me');
      for (const p of Object.values(people)) this.store.append(me, { type: 'grant.changed', host: 'here', person: p.id, level: 2 });
      this.store.append(me, { type: 'run.allowed', laneId: this.lane.id, versionId: this.store.state.runs![this.lane.id]!.versionId });
    } else this.lane = this.store.state.lanes[this.lane.id]!;
  }

  #asks(): number[] {
    const mark = JSON.parse(this.store.meta(`mark:${this.lanes.repoOf(this.lane)}`) ?? 'null') as { asks: { id?: number; at: number }[]; cleared?: number } | null;
    return (mark?.asks ?? []).filter((a) => a.at > (mark?.cleared ?? -1)).map((a) => a.id ?? a.at);
  }
  #yesWaits(): boolean {
    return !!(JSON.parse(this.store.meta(`mark:${this.lanes.repoOf(this.lane)}`) ?? 'null') as { yes?: object } | null)?.yes;
  }

  /** What is in the working copy now, as words: every comment id any file holds. */
  #inFiles(): Set<string> {
    const found = new Set<string>();
    const read = (path: string) => { for (const m of readFileSync(path, 'utf8').matchAll(/c_[a-z]\d+/g)) found.add(m[0]); };
    read(join(this.repo, 'A.swift'));
    try { for (const f of readdirSync(join(this.repo, 'Gen'))) read(join(this.repo, 'Gen', f)); } catch { /* None yet. */ }
    return found;
  }

  #built(how: string): void {
    this.builds++;
    const waiting = new Set(this.#asks());
    const byThisYes = (word: string, ask: number) => !!this.#step && (this.#step.event === 'yes' || this.#step.yesBefore) && this.#step.before.has(ask) && !waiting.has(ask) && this.#yesWords.has(word);
    for (const word of this.#inFiles()) {
      const ask = this.askOf.get(word);
      if (ask === undefined || !(this.approved.has(word) || byThisYes(word, ask))) this.broken.push(`${how} contains ${word}, which no yes listed.\n  ${this.log.join('\n  ')}`);
    }
  }

  #hook(sid: string, event: string, extra: object = {}): void {
    this.lanes.hook({ session_id: sid, cwd: this.repo, hook_event_name: event, permission_mode: 'default', avec_tools: true, ...extra });
  }

  async step(e: Event): Promise<void> {
    // A moment between events, as between a chat's hooks and a person's click: the gate must not lean on two of them
    // falling in different milliseconds, nor on their falling in the same one (the walks run both ways).
    if (this.pause) await new Promise((r) => setTimeout(r, 2));
    this.log.push(e);
    const before = new Set(this.#asks());
    const yesBefore = this.#yesWaits();
    this.#step = { event: e, before, yesBefore };
    const who = e.at(-1) as Who;
    const sid = `s_${who}0000`;
    switch (e.slice(0, -1)) {
      case 'hand': {
        const id = `c_${who.toLowerCase()}${++this.n}`;
        const author = people[who];
        this.store.append(author, { type: 'thread.opened', thread: { id: `th_${id}`, anchor: { laneId: this.lane.id }, status: 'open', createdAt: Date.now() }, comment: { id, threadId: `th_${id}`, author, text: '@claude make it pink', mentions: [{ kind: 'agent', agent: 'claude' }], createdAt: Date.now() } });
        this.store.append({ kind: 'agent', agent: 'claude', laneId: this.lane.id, sessionId: sid }, { type: 'comment.delivered', commentId: id, sessionId: sid });
        this.had[who].push(id);
        // The request it became: a new one, or the one its chat already has waiting and has not run yet.
        const mark = JSON.parse(this.store.meta(`mark:${this.lanes.repoOf(this.lane)}`)!) as { asks: { id?: number; at: number; who: { id: string }; session?: string }[] };
        const mine = mark.asks.filter((a) => a.who.id === author.id && (a.session ?? sid) === sid);
        assert.ok(mine.length, 'the words are a request');
        this.askOf.set(id, mine.at(-1)!.id ?? mine.at(-1)!.at);
        break;
      }
      case 'start': this.#hook(sid, 'UserPromptSubmit'); break;
      case 'writeT': {
        const path = join(this.repo, 'A.swift');
        this.#hook(sid, 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: path } });
        writeFileSync(path, `let a = "${this.had[who].join(' ')} ${++this.n}"\n`);
        this.#hook(sid, 'PostToolUse', { tool_name: 'Edit', tool_input: { file_path: path } });
        break;
      }
      case 'writeU': {
        const path = join(this.repo, 'Gen', `${who}.txt`);
        this.#hook(sid, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: `echo > ${path}` } });
        mkdirSync(join(this.repo, 'Gen'), { recursive: true });
        writeFileSync(path, `${this.had[who].join(' ')} ${++this.n}\n`);
        this.#hook(sid, 'PostToolUse', { tool_name: 'Bash', tool_input: { command: `echo > ${path}` } });
        break;
      }
      case 'end': this.runs.chatStopped(sid); this.#hook(sid, 'Stop'); break;
      default:
        if (e === 'yes') {
          const card = this.store.state.runs?.[this.lane.id];
          if (card && runOpen(card) && card.by.id !== 'new-checkout') {
            this.#yesWords = new Set(this.#cardWords);
            this.store.append(me, { type: 'run.allowed', laneId: this.lane.id, versionId: card.versionId });
            await this.runs.answered();
          }
        } else if (e === 'build') {
          await this.runs.prepare(this.lane);
          if (!this.runs.mayRun(this.lane, false, true)) this.#built('a build asked for');
        } else {
          this.runs.close();
          this.store.close();
          this.#open();
        }
    }
    await this.runs.answered();
    assert.deepEqual(this.broken, []);
    // Only a yes answers a request: one that goes otherwise is a hole in the gate.
    const now = new Set(this.#asks());
    for (const id of before) {
      if (now.has(id)) continue;
      assert.ok(e === 'yes' || yesBefore, `request ${id} went with no yes (after ${e}).\n  ${this.log.join('\n  ')}`);
      for (const [word, ask] of this.askOf) if (ask === id && this.#yesWords.has(word)) this.approved.add(word);
    }
    // Words whose request comes back (a yes taken back before its build) wait again.
    for (const [word, ask] of this.askOf) if (now.has(ask)) this.approved.delete(word);
  }

  close(): void { this.runs.close(); this.store.close(); }
}

/** One person's chat, in its own order: handed words, a turn that writes both ways, its end. Sometimes twice. */
const script = (who: Who, again: boolean): Event[] => {
  const once: Event[] = [`hand${who}`, `start${who}`, `writeT${who}`, `writeU${who}`, `end${who}`];
  return again ? [...once, ...once] : once;
};

/** The two scripts interleaved at random, with the owner's yes, builds and restarts dropped in anywhere. */
function interleave(next: () => number): Event[] {
  const lanes = [script('A', next() < 0.4), script('B', next() < 0.4)];
  const out: Event[] = [];
  while (lanes.some((l) => l.length)) {
    const r = next();
    if (r < 0.3) out.push(r < 0.14 ? 'yes' : r < 0.26 ? 'build' : 'restart');
    else { const open = lanes.filter((l) => l.length); out.push(open[Math.floor(next() * open.length)]!.shift()!); }
  }
  out.push('yes', 'build', 'yes', 'build');
  return out;
}

/** Any event at any moment, in any order: a chat writing with no turn, a yes on a card shown long ago. */
function wander(next: () => number, length: number): Event[] {
  const all: Event[] = ['handA', 'handB', 'startA', 'startB', 'writeTA', 'writeTB', 'writeUA', 'writeUB', 'endA', 'endB', 'yes', 'yes', 'build', 'build', 'restart'];
  return Array.from({ length }, () => all[Math.floor(next() * all.length)]!);
}

const RUNS = Number(process.env.AVEC_MODEL_RUNS ?? 60);

test('no build ever contains words someone below level 3 handed an agent that no yes listed: the chats in order', async () => {
  const next = random(20261207);
  let builds = 0;
  for (let i = 0; i < RUNS; i++) {
    const w = new World();
    try { for (const e of interleave(next)) await w.step(e); builds += w.builds; } finally { w.close(); }
  }
  assert.ok(builds > 0, 'some orderings build: the check is not vacuous');
});

test('no build ever contains words that no yes listed: any event at any moment', async () => {
  const next = random(7122026);
  let builds = 0;
  for (let i = 0; i < RUNS; i++) {
    const w = new World();
    w.pause = i % 2 === 0;
    try { for (const e of wander(next, 16)) await w.step(e); builds += w.builds; } finally { w.close(); }
  }
  assert.ok(builds > 0, 'some walks build');
});

for (const pause of [true, false]) test(`the blocker: Bo’s request handed before the card, his turn after the yes, never builds unlisted${pause ? '' : ' (all in one millisecond)'}`, async () => {
  const w = new World();
  w.pause = pause;
  try {
    for (const e of ['handA', 'startA', 'writeTA', 'writeUA', 'endA', 'handB', 'yes', 'build', 'startB', 'writeUB', 'writeTB', 'endB', 'build', 'restart', 'build'] as Event[]) await w.step(e);
  } finally { w.close(); }
});

/** The holes the third review found, each as its own ordering, with and without a moment between events. */
const ROWS: [string, Event[]][] = [
  ['2: Anna asks again after the card and her chat writes a file git ignores before the click', ['handA', 'startA', 'writeTA', 'endA', 'handA', 'writeUA', 'yes', 'build', 'yes', 'build']],
  ['2: the same, with her turn: the write lands between the card and the yes', ['handA', 'startA', 'writeTA', 'endA', 'handA', 'startA', 'writeUA', 'endA', 'yes', 'build']],
  ['4: a yes waiting for a turn, Avec restarted, the turn writes more and ends', ['handA', 'startA', 'writeTA', 'yes', 'restart', 'writeUA', 'endA', 'build', 'yes', 'build']],
  ['4: restarted between the card and the yes', ['handA', 'startA', 'writeTA', 'endA', 'restart', 'handB', 'restart', 'yes', 'build', 'startB', 'writeUB', 'endB', 'build']],
  ['5: a request that survives a yes is not answered by it', ['handA', 'startA', 'writeTA', 'endA', 'handB', 'startB', 'yes', 'writeUB', 'endB', 'build', 'yes', 'build']],
];
for (const [name, events] of ROWS) for (const pause of [true, false]) test(`${name}${pause ? '' : ' (all in one millisecond)'}`, async () => {
  const w = new World();
  w.pause = pause;
  try { for (const e of events) await w.step(e); } finally { w.close(); }
});
