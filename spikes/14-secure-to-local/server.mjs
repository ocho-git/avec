// Spike 14: a stand-in for the daemon that answers any origin, to see what a secure page may reach on 127.0.0.1.
// Binds 127.0.0.1 only. Logs every request with its Origin and the private-network preflight headers. Throwaway.
import { createServer } from 'node:http';
const port = Number(process.env.PORT ?? 4798);
createServer((req, res) => {
  const h = req.headers;
  console.log(new Date().toISOString(), req.method, req.url, 'origin=' + (h.origin ?? '-'), 'pna=' + (h['access-control-request-private-network'] ?? '-'), 'lna=' + (h['access-control-request-local-network'] ?? '-'), 'cookie=' + (h.cookie ? 'yes' : 'no'));
  if (h.origin) {
    res.setHeader('access-control-allow-origin', h.origin);
    res.setHeader('access-control-allow-credentials', 'true');
    res.setHeader('vary', 'origin');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('access-control-allow-private-network', 'true');
    res.setHeader('access-control-allow-local-network', 'true');
    res.setHeader('access-control-allow-headers', h['access-control-request-headers'] ?? '');
    res.setHeader('access-control-allow-methods', 'GET, POST');
    return void res.writeHead(204).end();
  }
  if (req.url === '/set') {
    res.setHeader('set-cookie', 'spike=1; Path=/; HttpOnly; SameSite=None; Secure');
  }
  if (req.url === '/ws') return void res.writeHead(426).end();
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, at: Date.now() }));
}).listen(port, '127.0.0.1', () => console.log('spike 14 on', port));
