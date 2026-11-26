// Repeatable local browser benchmark. No application checkout or credentials required.
// AVEC_SCALE_PAGES=200 node packages/daemon/test/browser-web-scale.ts
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { startDaemon } from '../src/server.ts';
const count = Math.min(1000, Math.max(1, Number(process.env.AVEC_SCALE_PAGES) || 200));
const root = mkdtempSync(join(tmpdir(), 'avec-scale-project-'));
execFileSync('git', ['init', '-q', '-b', 'main', root]);
mkdirSync(join(root, '.avec'));
writeFileSync(join(root, 'index.html'), 'Scale fixture');
writeFileSync(join(root, '.avec/map.json'), JSON.stringify({ version: 1, app: { name: `${count} page benchmark`, web: { origin: 'http://127.0.0.1:3051' } }, screens: Array.from({length:count}, (_, i) => ({id:`Page${i+1}`,title:`Page ${String(i+1).padStart(3,'0')}`,states:[{id:'desktop',title:'Desktop',web:{path:`/page-${i+1}`,viewport:{width:1280,height:800}}}]})), transitions:[], flows:[] }));
const pages = createServer((req,res) => { res.setHeader('content-type','text/html'); res.end(`<html><head><style>body{font:20px system-ui;background:#f5f4f0;padding:40px}button{padding:12px}</style></head><body><h1>${req.url}</h1><button onclick="this.textContent=Number(this.textContent)+1">0</button>${'<p>A representative content row for the page benchmark.</p>'.repeat(80)}</body></html>`); });
await new Promise<void>(ok => pages.listen(3051, '127.0.0.1', ok));
const home = mkdtempSync(join(tmpdir(), 'avec-scale-home-'));
const daemon = await startDaemon({port:4763, home, tidyStills:false});
const lane = daemon.lanes.register(root,daemon.me.id,'codex');
console.log(JSON.stringify({url:`http://127.0.0.1:4763/?local&project=${lane.id}`,count,root,home}));
const captureStart=Date.now(); let firstFrame=false;
daemon.store.subscribe(entry => { if(entry.op.type==='frame.captured' && !firstFrame) { firstFrame=true; console.log(JSON.stringify({firstSnapshotMs:Date.now()-captureStart})); } if(entry.op.type==='capture.updated' && entry.op.phase==='ready') console.log(JSON.stringify({passFinishedMs:Date.now()-captureStart,frames:Object.keys(daemon.store.state.frames).length})); });
console.log(await (await fetch(`http://127.0.0.1:4763/projects/${lane.id}/web/start`,{method:'POST'})).text());
if (process.env.AVEC_SCALE_CAPTURE_ALL === '1') console.log(await (await fetch(`http://127.0.0.1:4763/projects/${lane.id}/web/snapshots`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).text());
for (const signal of ['SIGINT','SIGTERM'] as const) process.on(signal, () => void daemon.close().then(() => { pages.closeAllConnections(); pages.close(() => process.exit()); }));
