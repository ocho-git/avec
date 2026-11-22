// Spike 5: pull a prebuilt simulator app and run it, from a link. Throwaway code.
// One process plays both Macs:
//   GET /build.zip                 the host Mac serving its build
//   GET /open?device=<udid>        the second Mac: download, unzip, install, launch. No build.
// Localhost only. The device must be a booted simulator.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createReadStream, mkdtempSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 4521;
const zip = new URL('./out/Zwaailicht-sim.zip', import.meta.url).pathname;
const BUNDLE = 'com.ocho.zwaailicht';
const timed = async (steps, name, fn) => { const t0 = performance.now(); const r = await fn(); steps[name] = Math.round(performance.now() - t0); return r; };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (url.pathname === '/build.zip') {
    res.writeHead(200, { 'content-type': 'application/zip', 'content-length': statSync(zip).size });
    return createReadStream(zip).pipe(res);
  }
  if (url.pathname === '/open') {
    const device = url.searchParams.get('device');
    if (!/^[0-9A-F-]{36}$/.test(device ?? '')) return res.writeHead(400).end('device must be a simulator UDID');
    const ms = {}, dir = mkdtempSync(join(tmpdir(), 'avec-pull-'));
    try {
      const bytes = await timed(ms, 'download', async () => {
        const buf = Buffer.from(await (await fetch(`http://127.0.0.1:${PORT}/build.zip`)).arrayBuffer());
        writeFileSync(join(dir, 'build.zip'), buf); return buf.length;
      });
      await timed(ms, 'unzip', () => execFileSync('ditto', ['-x', '-k', join(dir, 'build.zip'), dir]));
      const app = join(dir, readdirSync(dir).find((f) => f.endsWith('.app')));
      await timed(ms, 'install', () => execFileSync('xcrun', ['simctl', 'install', device, app]));
      await timed(ms, 'terminate', () => { try { execFileSync('xcrun', ['simctl', 'terminate', device, BUNDLE], { stdio: 'ignore' }); } catch {} });
      const pid = await timed(ms, 'launch', () => execFileSync('xcrun', ['simctl', 'launch', device, BUNDLE], { encoding: 'utf8' }).trim());
      ms.total = Object.values(ms).reduce((a, b) => a + b, 0);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, bytes, launched: pid, ms }, null, 1));
    } catch (err) {
      res.writeHead(500).end(String(err.stderr || err.message));
    }
    return;
  }
  res.writeHead(404).end();
}).listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}/open?device=<udid>`));
