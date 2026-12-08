import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { Lanes } from '../src/lanes.ts';
import { Store } from '../src/store.ts';
import { Broadcast } from '../src/stream.ts';

const until = async (check: () => boolean, message: string) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(check(), message);
};

test('the stream starts again after a stop, and the stopped line’s close touches nothing of the new one', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'avec-broadcast-'));
  const store = new Store(home);
  const server = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  const open: WebSocket[] = [];
  let dials = 0;
  server.on('upgrade', (req, socket, head) => {
    dials++;
    if (req.url !== '/c/c1/stream/host') return void socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => { open.push(ws); ws.on('close', () => open.splice(open.indexOf(ws), 1)); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const broadcast = new Broadcast(store, new Lanes(store), { url, canvasId: 'c1', host: 'host_mac', token: 'secret' }, () => undefined);
  t.after(async () => {
    broadcast.stop(); for (const ws of sockets.clients) ws.terminate(); sockets.close(); server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r())); store.close(); rmSync(home, { recursive: true, force: true });
  });
  broadcast.start();
  await until(() => broadcast.status.connected, 'connected');
  broadcast.start();
  assert.equal(dials, 1, 'starting a running stream does nothing');
  // Stopped and started again at once: the old line's close comes after the new one opened.
  broadcast.stop();
  broadcast.start();
  await until(() => dials === 2 && open.length === 1 && broadcast.status.connected, 'connected again, once');
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(broadcast.status.connected, true, 'the old line’s close did not mark the new one down');
  assert.equal(dials, 2, 'nor dial a third');
  // Stopped: no redial.
  broadcast.stop();
  await until(() => open.length === 0 && !broadcast.status.connected, 'closed');
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(dials, 2);
});
