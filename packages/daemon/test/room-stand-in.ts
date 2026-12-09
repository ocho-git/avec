// A room that judges what Macs send as the real one does: the cloud's own core (fromHost, marks, welcome) and its
// handover rule (`mayHandOver`), behind Node's server, with the directory reduced to a token list. For tests only.
import { createServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { laneClaims, type LogEntry } from '@avec/protocol';
import { Room, mayHandOver, type Person } from '../../cloud/src/core.ts';

export type Link = { host: string; person: Person; revoked?: boolean };

export async function standInRoom(canvasId: string, links: Record<string, Link>) {
  const kept: LogEntry[] = [];
  const room = new Room(canvasId, { load: () => kept, append: (entry) => void kept.push(entry), logId: () => 'log-1' });
  const sockets = new Map<string, Set<WebSocket>>();
  const refused: { host: string; seq: number; reason: string }[] = [];
  const dialled: string[] = [];
  // `silent`: takes what comes, answers nothing. `drop`: takes so many more forwards, loses the next so many (as a line
  // that died with them on it), then drops the line.
  // `after`: counts only entries it matches toward `take`.
  const state: { unlinkFails: boolean; revokeOnUnlink: boolean; silent: boolean; drop?: { take: number; lose: number; after?: (entry: LogEntry) => boolean } } = { unlinkFails: false, revokeOnUnlink: true, silent: false };
  const record = (hostId: string) => { const link = Object.values(links).find((l) => l.host === hostId); return link && { person: link.person.id, canvas: canvasId, revoked: !!link.revoked }; };
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/host/unlink') {
      if (state.unlinkFails) return void res.writeHead(503).end();
      const link = links[String(req.headers.authorization ?? '').replace(/^Bearer /, '')];
      if (link && state.revokeOnUnlink) { link.revoked = true; for (const ws of sockets.get(link.host) ?? []) ws.close(); }
      return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true });
  const dead = new WeakSet<WebSocket>();
  server.on('upgrade', (req, socket, head) => {
    const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    const link = links[token];
    if (req.url !== `/c/${canvasId}/host` || !link || link.revoked) return void socket.destroy();
    dialled.push(token);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const set = sockets.get(link.host) ?? new Set(); set.add(ws); sockets.set(link.host, set);
      ws.on('close', () => set.delete(ws));
      ws.on('message', (raw) => {
        // A line that died: what was still on it never arrives.
        if (dead.has(ws)) return;
        if (String(raw) === 'ping') return void ws.send('pong');
        const message = JSON.parse(String(raw)) as { t: string; have?: number; entries?: LogEntry[]; lanes?: string[] };
        if (message.t === 'host') for (const answer of room.hostHello(link.host, message.have ?? 0, link.person)) ws.send(JSON.stringify(answer));
        else if (message.t === 'forward') {
          if (state.drop && state.drop.take <= 0) {
            if (--state.drop.lose <= 0) { state.drop = undefined; for (const open of sockets.get(link.host) ?? []) { dead.add(open); open.terminate(); } }
            return;
          }
          if (state.drop && (!state.drop.after || message.entries!.some(state.drop.after))) state.drop.take--;
          const handOver = new Map(laneClaims(message.entries!, room.state, link.host, link.person.id, room.markOf(link.host)).filter((c) => mayHandOver(room.state.lanes[c.laneId], record(c.from), link.person, canvasId)).map((c) => [c.laneId, c.from] as const));
          const result = room.forward(link.host, link.person, message.entries!, Date.now(), false, handOver);
          for (const no of result.refused) refused.push({ host: link.host, ...no });
          if (!state.silent) ws.send(JSON.stringify(result.reply));
        } else if (message.t === 'listening') room.setListening(link.host, message.lanes ?? []);
      });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  /** Drops every line now, losing what is on them. */
  const dropNow = () => { state.drop = undefined; for (const set of sockets.values()) for (const open of set) { dead.add(open); open.terminate(); } };
  return { room, kept, refused, dialled, state, url, dropNow, close: () => { wss.close(); server.close(); } };
}
