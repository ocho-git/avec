// Spike 13: a stand-in for the daemon's held request. GET /hold?s=N answers after N seconds, or at once with work.
// Binds 127.0.0.1 only. Throwaway.
import { createServer } from 'node:http';
const port = Number(process.env.PORT ?? 4797);
createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/stream') {
    // One line per piece of work, as it comes: here every 20 s, for 70 s.
    const t0 = Date.now(); let n = 0;
    console.log(new Date().toISOString(), 'stream opened');
    res.writeHead(200, { 'content-type': 'text/plain' });
    const timer = setInterval(() => { n++; res.write(JSON.stringify({ work: n, at: Date.now() - t0 }) + '\n'); if (n === 3) { clearInterval(timer); res.end(); } }, 20000);
    req.on('close', () => { clearInterval(timer); console.log(new Date().toISOString(), 'stream closed after', Date.now() - t0, 'ms'); });
    return;
  }
  const s = Number(url.searchParams.get('s') ?? 25);
  const t0 = Date.now();
  console.log(new Date().toISOString(), 'held', s, 's');
  let done = false;
  req.on('close', () => { if (!done) console.log(new Date().toISOString(), 'client closed after', Date.now() - t0, 'ms'); });
  setTimeout(() => { done = true; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ heldMs: Date.now() - t0 })); console.log(new Date().toISOString(), 'answered after', Date.now() - t0, 'ms'); }, s * 1000);
}).listen(port, '127.0.0.1', () => console.log('spike 13 on', port));
