// Makes the canvas on avec.dev's front page from Kova, the made-up money app in examples/demo-app.
// Run with `npm run demo -w @avec/canvas`. It needs nothing but this repo: no daemon, no testbed.
//
// It takes every screen of Kova at each version of three branches (capture.ts), keeps a still only where the
// picture changed, and writes the log a real canvas would have: two made-up people, Mira and Teo, commenting on the
// screens, and Claude answering the comments it is tagged in with one line and a new version.
//
//   main            Kova as it stands: Freeze as a button under the card (v2), a bigger balance (v3)
//   send-redesign   Teo's branch: recent people above a dark amount card
//   activity-list   Mira's branch: each day in its own card, with what it adds up to
//
// Writes public/demo/log.json, public/demo/images/<hash> (WebP stills named by the hash of their bytes), and
// src/ui/account/demo-story.ts, the change the landing page shows. Everything in public/demo is replaced.
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  parseMentions, replay, subjectKey, validateMap,
  type Actor, type Comment, type Frame, type FrameChange, type Lane, type LogEntry, type Op, type ScreenMap, type Version,
} from '@avec/protocol';
import { capture, DEVICES, type Captured, type Device } from '../../../examples/demo-app/capture.ts';
import { hashOf } from './store.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', 'public', 'demo');
const STORY = join(HERE, '..', 'src', 'ui', 'account', 'demo-story.ts');

/** The first entry's time: Monday 30 November 2026, 09:00 in Amsterdam. */
const START = Date.UTC(2026, 10, 30, 8, 0);

const MIRA: Actor = { kind: 'person', id: 'p_mira', name: 'Mira' };
const TEO: Actor = { kind: 'person', id: 'p_teo', name: 'Teo' };

/** Every still Kova has: its screen and state on the canvas, and how to open it in the app. */
const SUBJECTS: { screenId: string; stateId: string; screen: string; state: string; device: Device }[] = [
  { screenId: 'Home', stateId: 'balance', screen: 'home', state: 'default', device: 'phone' },
  { screenId: 'Home', stateId: 'new', screen: 'home', state: 'new', device: 'phone' },
  { screenId: 'Home', stateId: 'tablet', screen: 'home', state: 'default', device: 'tablet' },
  { screenId: 'Send', stateId: 'amount', screen: 'send', state: 'amount', device: 'phone' },
  { screenId: 'Send', stateId: 'sent', screen: 'send', state: 'sent', device: 'phone' },
  { screenId: 'Request', stateId: 'amount', screen: 'request', state: 'default', device: 'phone' },
  { screenId: 'Activity', stateId: 'all', screen: 'activity', state: 'default', device: 'phone' },
  { screenId: 'Activity', stateId: 'tablet', screen: 'activity', state: 'default', device: 'tablet' },
  { screenId: 'Card', stateId: 'card', screen: 'card', state: 'default', device: 'phone' },
  { screenId: 'Card', stateId: 'frozen', screen: 'card', state: 'frozen', device: 'phone' },
  { screenId: 'Profile', stateId: 'profile', screen: 'profile', state: 'default', device: 'phone' },
];

const map: ScreenMap = {
  version: 1,
  app: { name: 'Kova', appearances: ['light'] },
  screens: [
    { id: 'Home', title: 'Home', source: 'app.js', layout: { section: 'Money', sectionOrder: 0, order: 0 }, states: [{ id: 'balance', title: 'Balance and recent' }, { id: 'new', title: 'New account' }, { id: 'tablet', title: 'Tablet' }] },
    { id: 'Send', title: 'Send', source: 'app.js', layout: { section: 'Money', sectionOrder: 0, order: 1 }, states: [{ id: 'amount', title: 'Amount' }, { id: 'sent', title: 'Sent' }] },
    { id: 'Request', title: 'Request', source: 'app.js', layout: { section: 'Money', sectionOrder: 0, order: 2 }, states: [{ id: 'amount', title: 'Amount' }] },
    { id: 'Activity', title: 'Activity', source: 'app.js', layout: { section: 'Activity', sectionOrder: 1, order: 0 }, states: [{ id: 'all', title: 'All' }, { id: 'tablet', title: 'Tablet' }] },
    { id: 'Card', title: 'Card', source: 'app.js', layout: { section: 'Card and you', sectionOrder: 2, order: 0 }, states: [{ id: 'card', title: 'Card' }, { id: 'frozen', title: 'Frozen' }] },
    { id: 'Profile', title: 'You', source: 'app.js', layout: { section: 'Card and you', sectionOrder: 2, order: 1 }, states: [{ id: 'profile', title: 'Profile' }] },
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

/** The three branches, and the app's version behind each of their versions (see examples/demo-app/app.js). */
const LANES: { lane: Lane; versions: { v: number; summary: string; turn: boolean }[] }[] = [
  {
    lane: { id: 'lane_kova_main', title: 'Kova', platform: 'web', repoRoot: '~/Developer/kova', branch: 'main', owner: 'p_mira', agent: 'claude', createdAt: START },
    versions: [
      { v: 1, summary: 'Home, send, request, activity, card and profile', turn: false },
      { v: 2, summary: 'Freeze and Details as buttons under the card', turn: true },
      { v: 3, summary: 'Balance at 76pt, Send and Request bigger right under it', turn: true },
    ],
  },
  {
    lane: { id: 'lane_kova_send', title: 'Kova', platform: 'web', repoRoot: '~/Developer/kova-send-redesign', branch: 'send-redesign', owner: 'p_teo', agent: 'claude', createdAt: START, project: 'lane_kova_main' },
    versions: [
      { v: 1, summary: 'Branched from main', turn: false },
      { v: 2, summary: 'Recent people above a dark amount card', turn: true },
    ],
  },
  {
    lane: { id: 'lane_kova_activity', title: 'Kova', platform: 'web', repoRoot: '~/Developer/kova-activity-list', branch: 'activity-list', owner: 'p_mira', agent: 'claude', createdAt: START, project: 'lane_kova_main' },
    versions: [
      { v: 1, summary: 'Branched from main', turn: false },
      { v: 2, summary: 'Each day in its own card, with its total; chips for filters', turn: true },
    ],
  },
];
const LANE_KEY: Record<string, string> = { lane_kova_main: 'main', lane_kova_send: 'send-redesign', lane_kova_activity: 'activity-list' };

// Take every still at every version. The app is the same from one version to the next except where it changed.
console.log('Taking stills of Kova…');
const shots = LANES.flatMap(({ lane, versions }) => versions.flatMap(({ v }) => SUBJECTS.map((s) => ({ screen: s.screen, state: s.state, device: s.device, lane: LANE_KEY[lane.id]!, v }))));
const captured = await capture(shots);
const find = (laneId: string, v: number, s: (typeof SUBJECTS)[number]): Captured =>
  captured.find((c) => c.lane === LANE_KEY[laneId] && c.v === v && c.screen === s.screen && c.state === s.state && c.device === s.device)!;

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
    const key = `${laneId}/${s.screenId}/${s.stateId}`;
    const before = current.get(key);
    if (before && before.shot.png.equals(shot.png)) continue;
    const change = before ? await changeOf(before.shot, shot) : null;
    const frame: Frame = {
      id: `f_${short(`${id}/${s.screenId}/${s.stateId}`)}`,
      laneId,
      versionId: id,
      subject: { screenId: s.screenId, stateId: s.stateId },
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

function say(threadId: string, author: Actor, text: string) {
  push(author, { type: 'comment.added', comment: comment(threadId, author, text) });
}

/** Claude reads the request, changes the app, and answers in one line with the new version attached. */
async function claude(threadId: string, asked: Comment, laneId: string, versionIndex: number, text: string) {
  const session = `ses_${short(`${laneId}/${versionIndex}`)}`;
  const agent: Actor = { kind: 'agent', agent: 'claude', laneId, sessionId: session };
  at(0.4);
  push({ kind: 'agent', agent: 'claude', laneId }, { type: 'comment.delivered', commentId: asked.id, sessionId: session });
  at(2.5);
  const versionId = await addVersion(laneId, versionIndex, session);
  at(0.2);
  push(agent, { type: 'comment.added', comment: comment(threadId, agent, text, { status: 'done', commentIds: [asked.id], versionId }) });
  return versionId;
}

const main = LANES[0]!.lane, send = LANES[1]!.lane, activity = LANES[2]!.lane;

push(SYSTEM, { type: 'lane.registered', lane: main });
await addVersion(main.id, 0);

// Teo: freezing a card.
at(41);
const FREEZE = 'th_kovaFreeze001';
const freezeAsk = open(FREEZE, TEO, main.id, 'Card', 'card', 'Card.freeze', 'If I lose my card, Freeze shouldn’t be the fourth row down @claude');
await claude(FREEZE, freezeAsk, main.id, 1, 'Freeze is now a full button under the card, beside Details; the toggle row is gone.');


// Mira: the balance. The thread the landing page opens on.
at(26);
const BALANCE = 'th_kovaBalance01';
const balanceAsk = open(BALANCE, MIRA, main.id, 'Home', 'balance', 'Home.balance', 'The balance should be the first thing you see. Bigger, with the buttons right under it @claude');
const balanceReply = 'Balance is now 76pt with the cents raised; Send and Request sit right under it, 64pt tall.';
await claude(BALANCE, balanceAsk, main.id, 2, balanceReply);

// People talking to each other: no agent tagged.
at(18);
const DAYS = 'th_kovaDays00001';
open(DAYS, MIRA, main.id, 'Activity', 'all', 'Activity.day.today', 'Could each day show what it adds up to? I never know where a day went.');
at(6);
say(DAYS, TEO, 'Agreed. It’s a bigger change, so try it on its own branch?');
at(2);
say(DAYS, MIRA, 'On it: activity-list.');

at(9);
const PICK = 'th_kovaPick00001';
open(PICK, TEO, main.id, 'Send', 'amount', 'Send.to', 'Choosing who to pay is one tap too many. I’ll try recent people on send-redesign.');

// Teo's branch.
at(14);
push(SYSTEM, { type: 'lane.registered', lane: { ...send, createdAt: clock } });
await addVersion(send.id, 0);
at(7);
const PEOPLE = 'th_kovaPeople001';
const peopleAsk = open(PEOPLE, TEO, send.id, 'Send', 'amount', 'Send.to', 'Put the people I pay most above the amount, and make the amount the hero @claude');
await claude(PEOPLE, peopleAsk, send.id, 1, 'Recent people now sit in a row above a dark amount card, and the button says who gets the money.');

// Mira's branch.
at(22);
push(SYSTEM, { type: 'lane.registered', lane: { ...activity, createdAt: clock } });
await addVersion(activity.id, 0);
at(6);
const CARDS = 'th_kovaDayCards1';
const cardsAsk = open(CARDS, MIRA, activity.id, 'Activity', 'all', 'Activity.day.today', 'Give each day its own card with its total on the right, and swap the tabs for chips @claude');
await claude(CARDS, cardsAsk, activity.id, 1, 'Each day is a card with its total in the header; All, Sent, Received and Card are chips now.');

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

// The change the landing page tells: the balance, before and after.
const balanceFrames = Object.values(state.frames).filter((f) => f.laneId === main.id && subjectKey(f.subject) === 'screen:Home/balance').sort((a, b) => a.capturedAt - b.capturedAt);
await writeFile(
  STORY,
  `// Written by fixtures/demo.ts: the change on the demo canvas that the landing page tells. Do not edit by hand.
export const STORY = ${JSON.stringify(
    {
      thread: BALANCE,
      who: 'Mira',
      screen: 'Home',
      ask: balanceAsk.text,
      reply: balanceReply,
      before: `/demo/images/${balanceFrames[0]!.image.hash}`,
      after: `/demo/images/${balanceFrames.at(-1)!.image.hash}`,
    },
    null,
    2,
  )} as const;
`,
);
console.log(`The landing page's change: ${STORY}`);
