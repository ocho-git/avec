// Makes the canvas on avec.dev's front page from Coin, the made-up money app in examples/coin.
// Run with `npm run demo -w @avec/canvas`. It needs nothing but this repo: no daemon, no testbed.
//
// It takes every screen of Coin, dark and light, at each version of three branches (capture.ts), keeps a still only where the
// picture changed, and writes the log a real canvas would have: three people, Jip with two friends, Michel and Teo, commenting on the
// screens, and Claude answering the comments it is tagged in with one line and a new version.
//
//   main            Coin as it stands: Freeze as a round button under the card (v2), the balance as the headline (v3)
//   send-redesign   Teo's branch: recent people above the amount, a button that says who gets it
//   activity-list   Michel's branch: each day in its own card with its total, and this week's spending as bars
//
// Writes public/demo/log.json, public/demo/images/<hash> (WebP stills named by the hash of their bytes), and
// src/ui/account/demo-story.ts, the change the landing page shows and the drawn canvas in its window. Everything in public/demo is replaced.
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  parseMentions, replay, subjectKey, validateMap,
  type Actor, type Comment, type Frame, type FrameChange, type Lane, type LogEntry, type Op, type ScreenMap, type Version,
} from '@avec/protocol';
import { capture, DEVICES, type Captured, type Device } from '../../../examples/coin/capture.ts';
import { hashOf } from './store.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'public', 'demo');
const STORY = join(HERE, '..', 'src', 'ui', 'account', 'demo-story.ts');

/** The first entry's time: Monday 30 November 2026, 09:00 in Amsterdam. */
const START = Date.UTC(2026, 10, 30, 8, 0);

const MICHEL: Actor = { kind: 'person', id: 'p_michel', name: 'Michel' };
const JIP: Actor = { kind: 'person', id: 'p_jip', name: 'Jip' };
const TEO: Actor = { kind: 'person', id: 'p_teo', name: 'Teo' };

/** Every still Coin has: its screen and state on the canvas, and how to open it in the app. */
const SCREENS: { screenId: string; stateId: string; screen: string; state: string; device: Device }[] = [
  { screenId: 'Home', stateId: 'balance', screen: 'home', state: 'default', device: 'phone' },
  { screenId: 'Home', stateId: 'new', screen: 'home', state: 'new', device: 'phone' },
  { screenId: 'Home', stateId: 'tablet', screen: 'home', state: 'default', device: 'tablet' },
  { screenId: 'Send', stateId: 'people', screen: 'send', state: 'people', device: 'phone' },
  { screenId: 'Send', stateId: 'amount', screen: 'send', state: 'amount', device: 'phone' },
  { screenId: 'Send', stateId: 'check', screen: 'send', state: 'confirm', device: 'phone' },
  { screenId: 'Send', stateId: 'sent', screen: 'send', state: 'sent', device: 'phone' },
  { screenId: 'Request', stateId: 'amount', screen: 'request', state: 'default', device: 'phone' },
  { screenId: 'Activity', stateId: 'all', screen: 'activity', state: 'default', device: 'phone' },
  { screenId: 'Activity', stateId: 'payment', screen: 'activity', state: 'detail', device: 'phone' },
  { screenId: 'Activity', stateId: 'tablet', screen: 'activity', state: 'default', device: 'tablet' },
  { screenId: 'Card', stateId: 'card', screen: 'card', state: 'default', device: 'phone' },
  { screenId: 'Card', stateId: 'frozen', screen: 'card', state: 'frozen', device: 'phone' },
  { screenId: 'Pots', stateId: 'pots', screen: 'pots', state: 'default', device: 'phone' },
  { screenId: 'Profile', stateId: 'profile', screen: 'profile', state: 'default', device: 'phone' },
];
/** Coin is light first; every screen is taken in dark too. */
const APPEARANCES = ['light', 'dark'] as const;
const SUBJECTS = SCREENS.flatMap((s) => APPEARANCES.map((appearance) => ({ ...s, appearance })));

const map: ScreenMap = {
  version: 1,
  app: { name: 'Coin', appearances: [...APPEARANCES] },
  screens: [
    { id: 'Home', title: 'Home', source: 'app.js', layout: { section: 'Money', sectionOrder: 0, order: 0 }, states: [{ id: 'balance', title: 'Balance and recent' }, { id: 'new', title: 'First run' }, { id: 'tablet', title: 'Tablet' }] },
    { id: 'Send', title: 'Send', source: 'app.js', layout: { section: 'Money', sectionOrder: 0, order: 1 }, states: [{ id: 'people', title: 'Who' }, { id: 'amount', title: 'Amount' }, { id: 'check', title: 'Check' }, { id: 'sent', title: 'Sent' }] },
    { id: 'Request', title: 'Request', source: 'app.js', layout: { section: 'Money', sectionOrder: 0, order: 2 }, states: [{ id: 'amount', title: 'Amount' }] },
    { id: 'Activity', title: 'Activity', source: 'app.js', layout: { section: 'Activity', sectionOrder: 1, order: 0 }, states: [{ id: 'all', title: 'All' }, { id: 'payment', title: 'A payment' }, { id: 'tablet', title: 'Tablet' }] },
    { id: 'Card', title: 'Card', source: 'app.js', layout: { section: 'Card, pots and you', sectionOrder: 2, order: 0 }, states: [{ id: 'card', title: 'Card' }, { id: 'frozen', title: 'Frozen' }] },
    { id: 'Pots', title: 'Pots', source: 'app.js', layout: { section: 'Card, pots and you', sectionOrder: 2, order: 1 }, states: [{ id: 'pots', title: 'Pots' }] },
    { id: 'Profile', title: 'You', source: 'app.js', layout: { section: 'Card, pots and you', sectionOrder: 2, order: 2 }, states: [{ id: 'profile', title: 'Profile and tag' }] },
  ],
  transitions: [
    { from: 'Home', element: 'Home.send', to: 'Send' },
    { from: 'Home', element: 'Home.request', to: 'Request' },
    { from: 'Home', element: 'Home.seeAll', to: 'Activity' },
    { from: 'Send', element: 'Send.button', to: 'Send' },
  ],
  flows: [],
};
const problems = validateMap(map);
if (problems.length) throw new Error(`The demo map is not valid: ${problems.join(' ')}`);

/** The three branches, and the app's version behind each of their versions (see examples/coin/app.js). */
const LANES: { lane: Lane; versions: { v: number; summary: string; turn: boolean }[] }[] = [
  {
    lane: { id: 'lane_coin_main', title: 'Coin', platform: 'web', repoRoot: '~/Developer/coin', branch: 'main', owner: 'p_jip', agent: 'claude', createdAt: START },
    versions: [
      { v: 1, summary: 'Home, send, request, activity, card, pots and you', turn: false },
      { v: 2, summary: 'Freeze as the first round button under the card', turn: true },
      { v: 3, summary: 'The balance as the headline, a month’s line under it, Send and Request right below', turn: true },
    ],
  },
  {
    lane: { id: 'lane_coin_send', title: 'Coin', platform: 'web', repoRoot: '~/Developer/coin-send-redesign', branch: 'send-redesign', owner: 'p_teo', agent: 'claude', createdAt: START, project: 'lane_coin_main' },
    versions: [
      { v: 1, summary: 'Branched from main', turn: false },
      { v: 2, summary: 'Recent people above the amount, a button that says who gets it', turn: true },
    ],
  },
  {
    lane: { id: 'lane_coin_activity', title: 'Coin', platform: 'web', repoRoot: '~/Developer/coin-activity-list', branch: 'activity-list', owner: 'p_jip', agent: 'claude', createdAt: START, project: 'lane_coin_main' },
    versions: [
      { v: 1, summary: 'Branched from main', turn: false },
      { v: 2, summary: 'Each day in its own card with its total; this week as bars', turn: true },
    ],
  },
];
const LANE_KEY: Record<string, string> = { lane_coin_main: 'main', lane_coin_send: 'send-redesign', lane_coin_activity: 'activity-list' };

// Take every still at every version. The app is the same from one version to the next except where it changed.
console.log('Taking stills of Coin…');
const shots = LANES.flatMap(({ lane, versions }) => versions.flatMap(({ v }) => SUBJECTS.map((s) => ({ screen: s.screen, state: s.state, device: s.device, appearance: s.appearance, lane: LANE_KEY[lane.id]!, v }))));
const captured = await capture(shots);
const find = (laneId: string, v: number, s: (typeof SUBJECTS)[number]): Captured =>
  captured.find((c) => c.lane === LANE_KEY[laneId] && c.v === v && c.screen === s.screen && c.state === s.state && c.device === s.device && c.appearance === s.appearance)!;

// Stills, stored once each as WebP, named by the hash of their bytes.
const images = new Map<string, Buffer>();
async function store(c: Captured) {
  const size = DEVICES[c.device];
  // Phones at two pixels a point; tablets at one and a half, which is plenty at the sizes the canvas shows them.
  const scale = c.device === 'phone' ? 2 : 1.5;
  const width = Math.round(size.width * scale);
  const bytes = await sharp(c.png).resize({ width }).webp({ quality: 86 }).toBuffer();
  const meta = await sharp(bytes).metadata();
  const image = { hash: hashOf(bytes), width: meta.width!, height: meta.height!, scale };
  images.set(image.hash, bytes);
  return image;
}

/** Where two stills of one screen differ, in points, and how much: the boxes the canvas draws round a change. */
async function changeOf(before: Captured, after: Captured): Promise<Omit<FrameChange, 'fromFrameId'> | null> {
  const { width, height } = DEVICES[after.device];
  const read = (png: Buffer) => sharp(png).resize({ width, height, fit: 'fill' }).removeAlpha().raw().toBuffer();
  const [a, b] = await Promise.all([read(before.png), read(after.png)]);
  let changed = 0, minX: number = width, minY: number = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) < 24) continue;
      changed++;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!changed) return null;
  return { boxes: [{ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }], ratio: Math.round((changed / (width * height)) * 1000) / 1000 };
}

// The log.
const out: LogEntry[] = [];
let clock = START;
const at = (minutes: number) => (clock += minutes * 60_000);
const push = (actor: Actor, op: Op) => out.push({ seq: out.length + 1, at: clock, actor, op });
const SYSTEM: Actor = { kind: 'system' };
const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

const versionIds = new Map<string, string>();
/** The lane's frame per subject, and the capture behind it, for telling what changed. */
const current = new Map<string, { frame: Frame; shot: Captured }>();

async function addVersion(laneId: string, index: number, session?: string) {
  const spec = LANES.find((l) => l.lane.id === laneId)!;
  const { v, summary, turn } = spec.versions[index]!;
  const id = `v_${short(`${laneId}/${index + 1}`)}`;
  versionIds.set(`${laneId}/${index + 1}`, id);
  const version: Version = {
    id,
    laneId,
    n: index + 1,
    kind: turn ? 'turn' : 'commit',
    tree: createHash('sha1').update(id).digest('hex'),
    ref: `refs/avec/${laneId}/${index + 1}`,
    files: turn ? [{ path: 'app.js', status: 'M', source: 'tool' }, { path: 'styles.css', status: 'M', source: 'tool' }] : [],
    summary,
    createdAt: clock,
    ...(turn && session ? { sessionId: session, turnId: `turn_${short(id)}` } : {}),
  };
  push(SYSTEM, { type: 'version.created', version });
  if (index === 0) push(SYSTEM, { type: 'map.updated', laneId, versionId: id, map });
  for (const s of SUBJECTS) {
    at(0.05);
    const shot = find(laneId, v, s);
    const key = `${laneId}/${s.screenId}/${s.stateId}/${s.appearance}`;
    const before = current.get(key);
    if (before && before.shot.png.equals(shot.png)) continue;
    const change = before ? await changeOf(before.shot, shot) : null;
    const frame: Frame = {
      id: `f_${short(`${id}/${s.screenId}/${s.stateId}/${s.appearance}`)}`,
      laneId,
      versionId: id,
      subject: { screenId: s.screenId, stateId: s.stateId, ...(s.appearance === 'dark' ? { appearance: 'dark' as const } : {}) },
      source: 'preview',
      title: `${map.screens.find((m) => m.id === s.screenId)!.title}: ${map.screens.find((m) => m.id === s.screenId)!.states.find((st) => st.id === s.stateId)!.title}`,
      image: await store(shot),
      regions: shot.regions,
      sourceFile: 'app.js',
      capturedAt: clock,
      ...(change && before ? { change: { fromFrameId: before.frame.id, ...change } } : {}),
    };
    push(SYSTEM, { type: 'frame.captured', frame });
    current.set(key, { frame, shot });
  }
  return id;
}

let commentCount = 0;
function comment(threadId: string, author: Actor, text: string, reply?: Comment['reply']): Comment {
  return { id: `cm_${short(`${threadId}/${++commentCount}`)}`, threadId, author, text, mentions: parseMentions(text), ...(reply ? { reply } : {}), createdAt: clock };
}

/** Someone opens a thread on an element. */
function open(threadId: string, author: Actor, laneId: string, screenId: string, stateId: string, element: string, text: string): Comment {
  const first = comment(threadId, author, text);
  push(author, { type: 'thread.opened', thread: { id: threadId, anchor: { laneId, screenId, stateId, element }, status: 'open', versionId: [...versionIds.entries()].filter(([k]) => k.startsWith(`${laneId}/`)).at(-1)![1], createdAt: clock }, comment: first });
  return first;
}

function say(threadId: string, author: Actor, text: string): Comment {
  const c = comment(threadId, author, text);
  push(author, { type: 'comment.added', comment: c });
  return c;
}

/** Claude reads the request, changes the app, and answers in one line with the new version attached. */
async function claude(threadId: string, asked: Comment | Comment[], laneId: string, versionIndex: number, text: string) {
  const session = `ses_${short(`${laneId}/${versionIndex}`)}`;
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId, sessionId: session };
  at(0.4);
  push({ kind: 'agent', agent: 'claude', laneId }, { type: 'comment.delivered', commentId: [asked].flat().at(-1)!.id, sessionId: session });
  at(2.5);
  const versionId = await addVersion(laneId, versionIndex, session);
  at(0.2);
  push(agent, { type: 'comment.added', comment: comment(threadId, agent, text, { status: 'done', commentIds: [asked].flat().map((c) => c.id), versionId }) });
  return versionId;
}

const main = LANES[0]!.lane, send = LANES[1]!.lane, activity = LANES[2]!.lane;

push(SYSTEM, { type: 'lane.registered', lane: main });
await addVersion(main.id, 0);

// Teo: freezing a card.
at(41);
const FREEZE = 'th_coinFreeze001';
const freezeAsk = open(FREEZE, TEO, main.id, 'Card', 'card', 'Card.freeze', 'If I lose my card, Freeze shouldn’t be a switch at the bottom @claude');
const freezeReply = 'Freeze is now the first of three round buttons under the card, beside Details and PIN; the switch is gone.';
await claude(FREEZE, freezeAsk, main.id, 1, freezeReply);


// Michel: the balance, and Jip hands it to Claude. The thread the landing page opens on.
at(26);
const BALANCE = 'th_coinBalance01';
const balanceAsk = open(BALANCE, MICHEL, main.id, 'Home', 'balance', 'Home.balance', 'Make the balance the whole top of Home: bigger, with how it moved this month, and Send and Request right under it. The tiles can go');
at(3);
const balanceTag = say(BALANCE, JIP, '@claude please update');
const balanceReply = 'The balance now fills the top with this month’s line under it, Send and Request right below, and the tiles are gone.';
await claude(BALANCE, [balanceAsk, balanceTag], main.id, 2, balanceReply);

// People talking to each other: no agent tagged.
at(18);
const DAYS = 'th_coinDays00001';
open(DAYS, MICHEL, main.id, 'Activity', 'all', 'Activity.day.today', 'Could each day show what it adds up to? I never know where a day went.');
at(6);
say(DAYS, TEO, 'Agreed. It’s a bigger change, so try it on its own branch?');
at(2);
say(DAYS, MICHEL, 'On it: activity-list.');

at(9);
const PICK = 'th_coinPick00001';
open(PICK, TEO, main.id, 'Send', 'amount', 'Send.to', 'Choosing who to pay is one tap too many. I’ll try recent people on send-redesign.');

// Teo's branch.
at(14);
push(SYSTEM, { type: 'lane.registered', lane: { ...send, createdAt: clock } });
await addVersion(send.id, 0);
at(7);
const PEOPLE = 'th_coinPeople001';
const peopleAsk = open(PEOPLE, TEO, send.id, 'Send', 'amount', 'Send.to', 'Put the people I pay most above the amount, and say on the button who gets it @claude');
const peopleReply = 'Recent people sit above the amount with Lena ticked, and the button says “Send €24 to Lena”.';
await claude(PEOPLE, peopleAsk, send.id, 1, peopleReply);

// Michel's branch.
at(22);
push(SYSTEM, { type: 'lane.registered', lane: { ...activity, createdAt: clock } });
await addVersion(activity.id, 0);
at(6);
const CARDS = 'th_coinDayCards1';
const cardsAsk = open(CARDS, MICHEL, activity.id, 'Activity', 'all', 'Activity.day.today', 'Give each day its own card with its total, and show me what this week cost');
at(2);
const cardsTag = say(CARDS, JIP, '@claude please update');
const cardsReply = 'Each day is a card with its total; this week’s spending sits on top as bars, today lit.';
await claude(CARDS, [cardsAsk, cardsTag], activity.id, 1, cardsReply);

// It must replay as a canvas.
const state = replay(out);
console.log(`${out.length} entries, ${Object.keys(state.lanes).length} lanes, ${Object.keys(state.versions).length} versions, ${Object.keys(state.frames).length} stills, ${Object.keys(state.threads).length} threads`);

await rm(OUT, { recursive: true, force: true });
await mkdir(join(OUT, 'images'), { recursive: true });
await writeFile(join(OUT, 'log.json'), JSON.stringify(out));
let bytes = 0;
for (const [hash, data] of images) {
  bytes += data.byteLength;
  await writeFile(join(OUT, 'images', hash), data);
}
console.log(`${images.size} images, ${(bytes / 1e6).toFixed(1)} MB, in ${OUT}`);

// The change the landing page tells: Michel's day cards on activity-list, before and after (the pane opens on the balance).
const framesOf = (laneId: string, key: string) => Object.values(state.frames).filter((f) => f.laneId === laneId && subjectKey(f.subject) === key).sort((a, b) => a.capturedAt - b.capturedAt);
const dayFrames = framesOf(activity.id, 'screen:Activity/all');
const src = (f: Frame) => `/demo/images/${f.image.hash}`;

// The drawn canvas in the landing page's window: per branch, three screens in light, and the one thread asked there,
// with its still before and after and where on the screen it was asked (a fraction of the still's width and height).
const PANE_SCREENS = [['Home', 'screen:Home/balance'], ['Send', 'screen:Send/amount'], ['Activity', 'screen:Activity/all']] as const;
const paneThread = (laneId: string, who: string, ask: Comment, tag: Comment | null, reply: string, screen: number, element: string) => {
  const frames = framesOf(laneId, PANE_SCREENS[screen]![1]);
  const box = frames[0]!.regions?.find((r) => r.identifier === element)?.frame;
  if (!box) throw new Error(`No ${element} on the first still of ${PANE_SCREENS[screen]![0]}`);
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return { id: ask.threadId, who, ask: ask.text, tag: tag && tag.author.kind === 'person' ? { who: tag.author.name, text: tag.text } : null, reply, screen, before: src(frames[0]!), after: src(frames.at(-1)!), pin: { x: round((box.x + box.width) / 390), y: round(box.y / 844) } };
};
const pane = [
  { branch: 'main', laneId: main.id, thread: paneThread(main.id, 'Michel', balanceAsk, balanceTag, balanceReply, 0, 'Home.balance') },
  { branch: 'send-redesign', laneId: send.id, thread: paneThread(send.id, 'Teo', peopleAsk, null, peopleReply, 1, 'Send.to') },
  { branch: 'activity-list', laneId: activity.id, thread: paneThread(activity.id, 'Michel', cardsAsk, cardsTag, cardsReply, 2, 'Activity.day.today') },
].map(({ branch, laneId, thread }) => ({ branch, screens: PANE_SCREENS.map(([title, key]) => ({ title, src: src(framesOf(laneId, key).at(-1)!) })), thread }));
await writeFile(
  STORY,
  `// Written by fixtures/demo.ts: the change on the demo canvas that the landing page tells. Do not edit by hand.
export const STORY = ${JSON.stringify(
    {
      thread: CARDS,
      who: 'Michel',
      screen: 'Activity',
      ask: cardsAsk.text,
      tag: { who: 'Jip', text: cardsTag.text },
      reply: cardsReply,
      before: `/demo/images/${dayFrames[0]!.image.hash}`,
      after: `/demo/images/${dayFrames.at(-1)!.image.hash}`,
    },
    null,
    2,
  )} as const;

/** The drawn canvas in the landing page's window: each branch's screens and its one thread. */
export const PANE = ${JSON.stringify(pane, null, 2)} as const;
`,
);
console.log(`The landing page's change: ${STORY}`);
