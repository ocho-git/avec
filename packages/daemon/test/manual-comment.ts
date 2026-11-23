// Not a test: a helper for trying the daemon by hand, until the canvas can post comments itself.
// Posts one comment the way a canvas would, then prints the log as it grows for a while.
//   node packages/daemon/test/manual-comment.ts "@claude what framework is this?" [screenId] [element]
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import type { LogEntry, Op, ServerMessage } from '@avec/protocol';

const [text = '@claude say hello', screenId, element] = process.argv.slice(2);
const port = Number(process.env.AVEC_PORT) || 4747;
const seconds = Number(process.env.WATCH_SECONDS) || 40;
const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
const ws = new WebSocket(`ws://127.0.0.1:${port}/sync`);
let sentAt = 0, laneId: string | undefined;

const show = (e: LogEntry) => {
  const op = e.op;
  const detail =
    op.type === 'thread.opened' || op.type === 'comment.added' ? `${op.comment.author.kind}: ${op.comment.text}${op.comment.reply ? ` [${op.comment.reply.status}]` : ''}`
    : op.type === 'version.created' ? `v${op.version.n} ${op.version.files.map((f) => `${f.status} ${f.path}`).join(', ')}`
    : op.type === 'file.changed' ? op.path
    : op.type === 'turn.ended' ? op.summary
    : '';
  console.log(`${String(e.seq).padStart(3)} ${sentAt ? `+${String(e.at - sentAt).padStart(5)}ms` : '        '} ${op.type.padEnd(18)} ${detail}`);
};

ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', canvasId: 'local', since: 0 })));
ws.on('message', (raw) => {
  const m = JSON.parse(String(raw)) as ServerMessage;
  if (m.t === 'reject') console.log(`rejected: ${m.reason}`);
  if (m.t !== 'entries') return;
  for (const e of m.entries) {
    if (e.op.type === 'lane.registered') laneId = e.op.lane.id;
    if (sentAt) show(e);
  }
  if (!sentAt && laneId) {
    const threadId = id('th');
    const op: Op = {
      type: 'thread.opened',
      thread: { id: threadId, anchor: { laneId, ...(screenId ? { screenId } : {}), ...(element ? { element } : {}) }, status: 'open', createdAt: 0 },
      comment: { id: id('c'), threadId, author: { kind: 'system' }, text, mentions: [], createdAt: 0 },
    };
    sentAt = Date.now();
    ws.send(JSON.stringify({ t: 'propose', id: 'p1', op }));
  }
});
setTimeout(() => ws.close(), seconds * 1000);
