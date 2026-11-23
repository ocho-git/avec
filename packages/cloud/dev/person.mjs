// A person's browser, stood in for: connects to the room with the development cookie and reports what it gets.
import { WebSocket } from 'ws';
const [name, action, text] = process.argv.slice(2);
const login = await fetch(`http://127.0.0.1:8787/dev/login?name=${encodeURIComponent(name)}`, { redirect: 'manual' });
const cookie = login.headers.get('set-cookie').split(';')[0];
const ws = new WebSocket('ws://127.0.0.1:8787/c/zwaailicht/sync', { headers: { cookie, origin: 'http://127.0.0.1:8787' } });
const entries = [];
let listening;
const t0 = Date.now();
let firstAt;
ws.on('message', (raw) => {
  const m = JSON.parse(String(raw));
  if (m.t === 'entries') { firstAt ??= Date.now() - t0; entries.push(...m.entries); for (const e of m.entries) if (process.env.WATCH) console.log(`  + ${e.seq} ${e.op.type} ${e.actor.kind}${e.op.comment ? ': ' + e.op.comment.text : ''}`); }
  if (m.t === 'listening') listening = m.lanes;
  if (m.t === 'ack' || m.t === 'reject') console.log('answer:', JSON.stringify(m));
});
await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); ws.once('unexpected-response', (_q, res) => j(new Error('refused ' + res.statusCode))); });
ws.send(JSON.stringify({ t: 'hello', canvasId: 'zwaailicht', since: 0 }));
await new Promise((r) => setTimeout(r, 2500));
const types = {};
for (const e of entries) types[e.op.type] = (types[e.op.type] ?? 0) + 1;
const gaps = entries.some((e, i) => e.seq !== i + 1);
console.log(`${name}: ${entries.length} entries in the room, first after ${firstAt} ms, gaps: ${gaps}, listening: ${JSON.stringify(listening)}`);
console.log(' ', JSON.stringify(types));
const lane = entries.find((e) => e.op.type === 'lane.registered')?.op.lane;
console.log('  lane:', JSON.stringify(lane));
const frames = entries.filter((e) => e.op.type === 'frame.captured');
const last = frames.at(-1)?.op.frame;
if (last) for (const w of [0, 320]) {
  const res = await fetch(`http://127.0.0.1:8787/c/zwaailicht/images/${last.image.hash}${w ? `?w=${w}` : ''}`, { headers: { cookie } });
  console.log(`  still "${last.title}" ${w || 'full'}: ${res.status} ${res.headers.get('content-type')} ${(await res.arrayBuffer()).byteLength} bytes`);
}
if (action === 'comment') {
  const id = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
  const frame = frames.find((e) => e.op.frame.subject.screenId === 'Menu')?.op.frame;
  ws.send(JSON.stringify({ t: 'propose', id: 'p1', op: { type: 'thread.opened', thread: { id: `th_room${id}`, anchor: { laneId: lane.id, screenId: frame.subject.screenId, stateId: frame.subject.stateId }, status: 'open', createdAt: 0 }, comment: { id: `c_room${id}`, threadId: `th_room${id}`, author: { kind: 'system' }, text, mentions: [], createdAt: 0 } } }));
  process.env.WATCH = '1';
  console.log('watching for 75 s…');
  await new Promise((r) => setTimeout(r, 75_000));
}
ws.close();
