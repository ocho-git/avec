import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { quietScript, trackRequests, waitForQuiet } from '../src/capture/web-quiet.ts';

// A page like the Sudoku site's leaderboard: it loads, shows a pulsing placeholder, fetches its rows after a
// while, and only then draws them. A socket-like request stays open the whole time, as a dev server's does.
const page = `<!doctype html><body><ol id="board"><li class="animate-pulse">loading</li></ol><script>
setTimeout(async () => {
  const rows = await (await fetch('/rows')).json();
  document.getElementById('board').innerHTML = rows.map((r) => '<li>' + r + '</li>').join('');
}, 600);
fetch('/stream');
</script></body>`;

test('a still waits for data fetched after load, ignores open streams, and gives up in time', { skip: !existsSync(chromium.executablePath()) }, async () => {
  const server = createServer((req, res) => {
    if (req.url === '/rows') return void setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(['snowfox', 'Nicjurado'])), 400);
    if (req.url === '/stream') return void res.writeHead(200, { 'content-type': 'text/event-stream' }); // Never ends.
    res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.addInitScript({ content: quietScript });
    const p = await context.newPage();
    const requests = trackRequests(p);
    await p.goto(origin + '/', { waitUntil: 'load' });
    assert.match(await p.locator("#board").innerText(), /loading/, 'at "load" the placeholder is still there');
    const quiet = await waitForQuiet(p, requests);
    assert.equal(quiet.gaveUp, undefined, 'the open stream does not hold it up for good');
    assert.equal(await p.locator('#board').innerText(), 'snowfox\nNicjurado');
    assert.ok(quiet.waited >= 900 && quiet.waited < 6_000, `waited ${quiet.waited} ms`);

    // A placeholder that never goes away: it gives up at the limit and says why.
    await p.evaluate(`document.body.insertAdjacentHTML('beforeend', '<div class="skeleton" style="width:10px;height:10px"></div>')`);
    const stuck = await waitForQuiet(p, requests, { maxMs: 800 });
    assert.match(stuck.gaveUp ?? '', /loading indicator/);
    requests.stop();
  } finally {
    await browser.close();
    server.close();
  }
});
