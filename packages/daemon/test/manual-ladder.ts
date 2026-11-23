// The stream ladder, end to end against a local room (`npx wrangler dev` in packages/cloud) and the real simulator
// stream: the daemon's own broadcaster on one side, stand-in viewers on the other. Nothing touches the simulator.
// Usage: node packages/daemon/test/manual-ladder.ts <serve-sim port> <udid> [out dir]
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { Broadcast } from '../src/stream.ts';

const [port, udid, outDir = mkdtempSync(join(tmpdir(), 'ladder-'))] = process.argv.slice(2);
if (!port || !udid) throw new Error('Usage: manual-ladder.ts <serve-sim port> <udid> [out dir]');
mkdirSync(outDir, { recursive: true });
const ROOM = 'http://127.0.0.1:8787';
const secret = /^DEV_HOST_SECRET=(.*)$/m.exec(readFileSync(new URL('../../cloud/.dev.vars', import.meta.url), 'utf8'))?.[1]?.trim().replace(/^"|"$/g, '');
if (!secret) throw new Error('No development host secret in packages/cloud/.dev.vars.');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const login = await fetch(`${ROOM}/dev/login?name=Ladder&to=/`, { redirect: 'manual' });
const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const me = (await (await fetch(`${ROOM}/api/me`, { headers: { cookie } })).json()) as { person: { id: string; name: string } };
const canvas = (await (await fetch(`${ROOM}/api/canvases`, { method: 'POST', headers: { cookie, origin: ROOM, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ladder test' }) })).json()) as { id: string };
console.log('canvas', canvas.id);

const host = 'host_ladder1';
const sim = { udid, port: Number(port), screen: { width: 402, height: 874 }, ready: async () => undefined, queue: { busy: false } };
const store = { dir: process.env.AVEC_HOME ?? join(process.env.HOME!, 'Library/Application Support/Avec'), state: { lanes: {} } };
const broadcast = new Broadcast(store as never, { here: undefined } as never, { url: ROOM, canvasId: canvas.id, host, dev: { secret, owner: me.person } } as never, () => ({ laneId: 'lane_x', sim: sim as never }));
broadcast.start();
await sleep(800);
console.log('mac connected:', broadcast.status.connected);

class Viewer {
  ws: WebSocket;
  tags: Record<number, number> = {};
  bytes = 0;
  texts: string[] = [];
  file: Buffer[] = [];
  pongs: number[] = [];
  firstKeyAt = 0;
  since = Date.now();
  name: string;
  constructor(name: string) {
    this.name = name;
    this.ws = new WebSocket(`ws://127.0.0.1:8787/c/${canvas.id}/stream/view?host=${host}`, { headers: { cookie, origin: ROOM } });
    this.ws.on('message', (raw, binary) => {
      if (!binary) {
        const m = JSON.parse(String(raw)) as { t: string; n?: number };
        if (m.t === 'pong' && typeof m.n === 'number') this.pongs.push(Date.now() - m.n);
        else this.texts.push(String(raw));
        return;
      }
      const chunk = raw as Buffer;
      const tag = chunk[4]!;
      this.tags[tag] = (this.tags[tag] ?? 0) + 1;
      this.bytes += chunk.length;
      if (tag === 2 && !this.firstKeyAt) this.firstKeyAt = Date.now() - this.since;
      this.file.push(chunk);
    });
  }
  say(message: object): void {
    this.ws.send(JSON.stringify(message));
  }
  /** What arrived since the last call, saved as a stream file. */
  take(label: string): string {
    const path = join(outDir, `${this.name}-${label}.avcc`);
    writeFileSync(path, Buffer.concat(this.file));
    const line = `${this.name} ${label}: ${JSON.stringify(this.tags)} ${(this.bytes / 1000).toFixed(0)} kB, first whole picture after ${this.firstKeyAt} ms`;
    this.tags = {};
    this.bytes = 0;
    this.file = [];
    this.firstKeyAt = 0;
    this.since = Date.now();
    console.log(line);
    return path;
  }
}

const a = new Viewer('a');
await sleep(4000);
console.log('sizes being made:', broadcast.status.rungs);
a.take('default');
a.say({ t: 'rung', want: '1x' });
await sleep(4000);
console.log('sizes being made:', broadcast.status.rungs);
a.take('1x');
a.say({ t: 'whole' });
await sleep(1500);
a.take('after-asking-whole');
const b = new Viewer('b');
await sleep(500);
b.say({ t: 'rung', want: '3x' });
a.say({ t: 'ping', n: Date.now() });
await sleep(4000);
console.log('sizes being made:', broadcast.status.rungs, 'viewers', broadcast.status.viewers);
a.take('1x-with-b');
b.take('3x');
console.log('ping answered in', a.pongs, 'ms; b was told:', b.texts.filter((t) => t.includes('rung')));
b.ws.close();
await sleep(1000);
console.log('after b left:', broadcast.status.rungs);
a.ws.close();
await sleep(1000);
console.log('after a left:', broadcast.status.rungs, 'sending', broadcast.status.sending);
broadcast.stop();
console.log('files in', outDir);
process.exit(0);
