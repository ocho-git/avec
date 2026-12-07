import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import sharp from 'sharp';
import { chromium } from 'playwright';
import { validateMap, admit, emptyState, type Lane, type ScreenMap, type Op } from '@avec/protocol';
import { strictPort, WebProjects } from '../src/web.ts';
import { platformsAt, prepareWeb } from '../src/project.ts';
import { captureWeb, captureWebPage, MAX_WEB_HEIGHT, webSnapshotFailures } from '../src/capture/web.ts';
import { pendingWebSnapshots, webSubjectKey } from '../src/capture/web-budget.ts';
import { oldStills } from '../src/keep.ts';
import { Store } from '../src/store.ts';
import { Lanes } from '../src/lanes.ts';
const temp = () => mkdtempSync(join(tmpdir(), 'avec-web-'));
const mapFor = (origin: string): ScreenMap => ({ version: 1, app: { appearances: ['light'], name: 'Web', web: { origin } }, screens: [{ id: 'Home', title: 'Home', source: 'index.html', states: [{ id: 'desktop', title: 'Desktop', web: { path: '/', viewport: { width: 800, height: 600 }, ready: '#title' } }] }], transitions: [], flows: [] });
const saveMap = (dir: string, map: ScreenMap) => { mkdirSync(join(dir, '.avec'), { recursive: true }); writeFileSync(join(dir, '.avec/map.json'), JSON.stringify(map)); };
test('maps accept native and web together, reject unsafe or malformed web recipes', () => {
  const map = mapFor('http://127.0.0.1:3000');
  map.app.project = 'App.xcodeproj';
  map.screens.push({ id: 'Native', title: 'Native', states: [{ id: 'default', title: 'Default', preview: { file: 'App/Native.swift', name: 'Default' } }] });
  assert.deepEqual(validateMap(map), []);
  for (const web of [null, false, 'bad', { origin: 'https://evil.example' }, { origin: 'http://127.0.0.1:3000', cwd: '../escape' }, { origin: 'http://127.0.0.1:3000', command: 'npm run dev' }]) assert.ok(validateMap({ ...map, app: { ...map.app, web } }).length);
  for (const path of ['//evil.example/', '/\\evil', 'https://evil.example', '/\n']) { const copy = structuredClone(map); copy.screens[0]!.states[0]!.web!.path = path; assert.ok(validateMap(copy).length); }
  for (const timeoutMs of [0, -1, 120001, Infinity, '60000']) { const copy = structuredClone(map); (copy.screens[0]!.states[0]!.web as any).timeoutMs=timeoutMs; assert.ok(validateMap(copy).length); }
  const slower = structuredClone(map); slower.screens[0]!.states[0]!.web!.timeoutMs=60000;assert.deepEqual(validateMap(slower),[]);
  const invalid = structuredClone(map); invalid.screens[0]!.states[0]!.web!.viewport.width = Infinity; assert.ok(validateMap(invalid).length);
});
test('automatic snapshots have a fixed budget and prioritize recently opened states', () => {
  const map=mapFor('http://127.0.0.1:3000');
  map.screens[0]!.states=Array.from({length:200},(_,i)=>({id:String(i),title:String(i),web:{path:`/${i}`,viewport:{width:800,height:600}}}));
  assert.equal(pendingWebSnapshots(map,[],new Set(),new Set()).size,4);
  const priority=pendingWebSnapshots(map,[webSubjectKey('Home','199'),webSubjectKey('Home','198'),webSubjectKey('Unknown','bad')],new Set(),new Set());
  assert.equal(priority.size,4);assert.deepEqual([...priority].slice(0,2),[webSubjectKey('Home','198'),webSubjectKey('Home','199')]);
});
test('detection creates route recipes without replacing an existing mixed map', () => {
  const root = temp();
  try {
    mkdirSync(join(root, 'app/how-to-play'), { recursive: true }); writeFileSync(join(root, 'app/how-to-play/page.tsx'), '');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'Test', scripts: { dev: 'next dev' }, dependencies: { next: '16' } }));
    prepareWeb(root); const first = readFileSync(join(root, '.avec/map.json'), 'utf8');
    assert.deepEqual(platformsAt(root), ['web']); assert.match(first, /how-to-play/); assert.deepEqual(validateMap(JSON.parse(first)), []);
    prepareWeb(root); assert.equal(readFileSync(join(root, '.avec/map.json'), 'utf8'), first);
    const mixed = JSON.parse(first); mixed.app.project = 'App.xcodeproj'; saveMap(root, mixed);
    assert.deepEqual(platformsAt(root), ['ios', 'web']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('per-project proxy preserves assets, request bodies and HMR, changes only local framing, stops without killing an external server', async () => {
  const root = temp(), home = temp();
  const server = createServer(async (req, res) => {
    if (req.url === '/echo') { const parts = []; for await (const c of req) parts.push(c); res.end(Buffer.concat(parts).toString()); return; }
    if (req.url === '/asset.js') { res.setHeader('content-type', 'application/javascript'); res.end('window.loaded=true'); return; }
    res.setHeader('content-type', 'text/html'); res.setHeader('x-frame-options', 'DENY'); res.setHeader('content-security-policy', "default-src 'self'; frame-ancestors 'none'"); res.end('<html><head></head><body><h1 id="title">Live</h1></body></html>');
  });
  const sockets = new WebSocketServer({ server }); sockets.on('connection', ws => ws.on('message', d => ws.send(d)));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  saveMap(root, mapFor(origin));
  const lane: Lane = { id: 'lane_testweb', repoRoot: root, title: 'Web', branch: 'main', platform: 'web', owner: 'local', createdAt: 1 };
  const runtime = new WebProjects(home, () => ['http://127.0.0.1:4747']);
  try {
    const status = await runtime.start(lane) as { origin: string };
    assert.equal((await runtime.start(lane) as { origin: string }).origin, status.origin);
    const page = await fetch(status.origin); const html = await page.text();
    assert.match(html, /__avec_bridge.js/); assert.equal(page.headers.get('x-frame-options'), null);
    assert.match(page.headers.get('content-security-policy')!, /script-src 'self' 'nonce-/);
    assert.match(page.headers.get('content-security-policy')!, /frame-ancestors http:\/\/127.0.0.1:4747/);
    assert.equal(await (await fetch(status.origin + '/asset.js')).text(), 'window.loaded=true');
    assert.equal(await (await fetch(status.origin + '/echo', { method: 'POST', body: 'hello' })).text(), 'hello');
    assert.equal(await new Promise<number>(ok => { const req = request(status.origin, { headers: { Host: 'evil.example' } }, res => { res.resume(); ok(res.statusCode!); }); req.end(); }), 403);
    assert.equal((await fetch(status.origin + '/echo', { method: 'POST', headers: { origin: 'https://evil.example' }, body: 'blocked' })).status, 403);
    const ws = new WebSocket(status.origin.replace('http:', 'ws:') + '/hmr', { origin: status.origin }); await once(ws, 'open'); ws.send('hot'); assert.equal(String((await once(ws, 'message'))[0]), 'hot'); ws.close();
    await runtime.stop(lane.id); assert.equal(runtime.status(lane).running, false); assert.equal((await fetch(origin)).status, 200);
  } finally { await runtime.close(); for (const ws of sockets.clients) ws.terminate(); sockets.close(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});
test('web captures save real page pixels, DOM regions and header changes; comment context includes route and viewport', { skip: !existsSync(chromium.executablePath()) }, async () => {
  const root = temp(), home = temp(); let color = 'red';
  const server = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<html><head><style>body{margin:0}h1{margin:0;background:${color};height:40px}</style></head><body><h1 id="title">Live title</h1></body></html>`); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const store = new Store(home), lanes = new Lanes(store);
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', root]); writeFileSync(join(root, 'index.html'), 'red'); saveMap(root, mapFor(origin));
    const lane = lanes.register(root, 'p_local');
    const first = await captureWeb(store, lane, origin, store.state.laneVersions[lane.id]!.at(-1)!);
    assert.equal(first.frames, 1); assert.deepEqual(first.problems, []);
    color = 'blue'; writeFileSync(join(root, 'index.html'), 'blue'); lanes.syncVersion(lane);
    const second = await captureWeb(store, lane, origin, store.state.laneVersions[lane.id]!.at(-1)!);
    assert.equal(second.frames, 1); assert.deepEqual(second.problems, []);
    const frame = Object.values(store.state.frames).at(-1)!;
    assert.equal(frame.image.scale,2);
    assert.equal(frame.image.width,1600);
    assert.equal(frame.viewport?.width,800);
    assert.equal(frame.regions[0]?.frame.height,40, 'DOM/comment coordinates remain CSS pixels');
    assert.ok(frame.change && frame.change.ratio > 0); assert.equal(frame.regions[0]?.identifier, '#title');
    const web = { path: '/?mode=test', viewport: { width: 390, height: 844 }, scroll: { x: 0, y: 500 }, rect: { x: 10, y: 10, width: 200, height: 30 }, label: 'Live title' };
    const proposed: Extract<Op, { type: 'thread.opened' }> = { type: 'thread.opened', thread: { id: 'th_webtest1', anchor: { laneId: lane.id, screenId: 'Home', stateId: 'desktop', element: '#title', web }, status: 'open', createdAt: 0 }, comment: { id: 'cm_webtest1', threadId: 'th_webtest1', text: '@codex change the heading', author: { kind: 'person', id: 'p_local', name: 'Test' }, mentions: [], createdAt: 0 } };
    const admitted = admit(proposed, store.state, { kind: 'person', id: 'p_local', name: 'Test' });
    assert.notEqual(typeof admitted, 'string');
    if (typeof admitted !== 'string') store.append({ kind: 'system' }, admitted);
    const context = await lanes.context('th_webtest1', { agent: 'codex' }) as any;
    assert.equal(context.web.path, web.path); assert.equal(context.web.viewport.width, 390); assert.equal(context.sourceFile, 'index.html'); assert.equal(context.elementLabel, 'Live title'); assert.match(context.screenshotNote, /Reference snapshot/);
    const reference = Object.values(store.state.frames).find(f=>f.source==='web')!;
    const savedOp = structuredClone(proposed); savedOp.thread.id='th_savedtest'; savedOp.comment.id='cm_savedtest';
    savedOp.thread.anchor.web = { ...web, path:'/',viewport:reference.viewport!,mode:'saved',referenceFrameId:reference.id,versionId:reference.versionId };
    const saved = admit(savedOp,store.state,{kind:'person',id:'p_local',name:'Test'});
    assert.notEqual(typeof saved,'string');
    if(typeof saved !== 'string' && saved.type==='thread.opened') {
      assert.equal(saved.thread.versionId,reference.versionId);store.append({kind:'system'},saved);
      savedOp.thread.anchor.web.viewport={width:700,height:700};
      assert.equal(saved.thread.anchor.web!.viewport.width,800);
      const context=await lanes.context(saved.thread.id) as any;assert.match(context.screenshotNote,/Exact saved/);assert.equal(context.livePreview,false);
      const retained=structuredClone(store.state);retained.current={};
      assert(!oldStills(retained,Date.now()+100*86_400_000,1).includes(reference.image.hash));
    }
    savedOp.thread.id='th_badref01';savedOp.comment.id='cm_badref01';
    assert.equal(typeof admit(savedOp,store.state,{kind:'person',id:'p_local',name:'Test'}),'string');
    assert.equal(typeof admit({ ...proposed, thread: { ...proposed.thread, anchor: { ...proposed.thread.anchor, web: { ...web, path: '//evil.example' } } } }, store.state, { kind: 'person', id: 'p_local', name: 'Test' }), 'string');
  } finally { store.close(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});
test('managed servers start from argv, reject occupied ports and stop with their project', async () => {
  const root = temp(), home = temp(), reserve = createServer();
  reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = (reserve.address() as { port: number }).port; await new Promise<void>(ok => reserve.close(() => ok()));
  writeFileSync(join(root, 'server.mjs'), `import {createServer} from 'node:http';createServer((req,res)=>res.end('managed')).listen(${port},'127.0.0.1');`);
  const map = mapFor(`http://127.0.0.1:${port}`); map.app.web!.command = [process.execPath, 'server.mjs']; map.app.web!.build = [process.execPath, '-e', 'console.log("build passed")']; saveMap(root, map);
  const lane: Lane = {id:'lane_ownedweb',repoRoot:root,title:'Managed',branch:'main',platform:'web',owner:'local',createdAt:1};
  const runtime = new WebProjects(home, () => ['http://127.0.0.1:4747']);
  const other = new WebProjects(home, () => ['http://127.0.0.1:4748']);
  try {
    const status = await runtime.start(lane) as {origin:string}; assert.equal(await (await fetch(status.origin)).text(), 'managed');
    await assert.rejects(other.start({...lane,id:'lane_otherweb'}), /already in use/);
    assert.equal((await runtime.build(lane)).ok, true);
    await runtime.stop(lane.id);
    let alive = true;
    for(let i=0;i<30;i++) { try { await fetch(map.app.web!.origin, {signal:AbortSignal.timeout(100)}); await new Promise(r=>setTimeout(r,20)); } catch {alive=false;break;} }
    assert.equal(alive,false);
  } finally { await runtime.close(); await other.close(); rmSync(root,{recursive:true,force:true}); rmSync(home,{recursive:true,force:true}); }
});
test('large captures publish progressively, cancel obsolete work, and resume without repeating completed pages', { skip: !existsSync(chromium.executablePath()) }, async () => {
  const root=temp(),home=temp(),hits:string[]=[];
  const server=createServer((req,res)=>{ hits.push(req.url!);res.setHeader('content-type','text/html');res.end('<html><body><h1 id="title">Ready</h1></body></html>'); });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`,store=new Store(home),lanes=new Lanes(store);
  try {
    execFileSync('git',['init','-q','-b','main',root]);writeFileSync(join(root,'index.html'),'test');
    const map=mapFor(origin);map.screens[0]!.states=Array.from({length:4},(_,i)=>({id:`state${i}`,title:`State ${i}`,web:{path:`/page-${i}`,viewport:{width:800,height:600},ready:'#title'}}));saveMap(root,map);
    const lane=lanes.register(root,'p_local'),version=store.state.laneVersions[lane.id]!.at(-1)!,abort=new AbortController();
    await assert.rejects(captureWeb(store,lane,origin,version,abort.signal,(done,total)=>{
      assert.equal(total,4);assert.equal(Object.keys(store.state.frames).length,1);
      if(done===1) abort.abort(new Error('Newer version'));
    }),/Newer version/);
    assert.deepEqual(hits.filter(p=>p.startsWith('/page-')),['/page-0']);
    const resumed=await captureWeb(store,lane,origin,version);
    assert.equal(resumed.frames,3);assert.equal(Object.keys(store.state.frames).length,4);
    assert.deepEqual(hits.filter(p=>p.startsWith('/page-')),['/page-0','/page-1','/page-2','/page-3']);
    assert.equal((await captureWeb(store,lane,origin,version)).frames,0);
  } finally { store.close();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));rmSync(root,{recursive:true,force:true});rmSync(home,{recursive:true,force:true}); }
});
test('failed page details survive a successful partial pass and clear only when that page succeeds', {skip:!existsSync(chromium.executablePath())}, async () => {
  const root=temp(),home=temp();let fail=true;
  const server=createServer((req,res)=>{res.statusCode=req.url==='/broken' && fail ? 404:200;res.setHeader('content-type','text/html');res.end('<html><body><h1 id="title">Ready</h1></body></html>');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`,store=new Store(home),lanes=new Lanes(store);
  try {
    execFileSync('git',['init','-q','-b','main',root]);writeFileSync(join(root,'index.html'),'sample');const map=mapFor(origin);
    map.screens[0]!.states.push({id:'broken',title:'Broken',web:{path:'/broken',viewport:{width:800,height:600}}});saveMap(root,map);
    const lane=lanes.register(root,'p_local'),v=store.state.laneVersions[lane.id]!.at(-1)!;
    assert.equal((await captureWeb(store,lane,origin,v)).problems.length,1);
    assert.equal((await captureWeb(store,lane,origin,v,undefined,undefined,new Set([webSubjectKey('Home','desktop')]))).problems.length,1);
    assert.equal(Object.values(webSnapshotFailures(store,lane.id,v))[0]?.path,'/broken');
    fail=false;assert.equal((await captureWeb(store,lane,origin,v)).problems.length,0);assert.deepEqual(webSnapshotFailures(store,lane.id,v),{});
  } finally {store.close();server.closeAllConnections();await new Promise<void>(ok=>server.close(()=>ok()));rmSync(root,{recursive:true,force:true});rmSync(home,{recursive:true,force:true});}
});

test('a listening server with a stalled homepage still opens and discovery cancels on stop', async () => {
  const root=temp(),home=temp();
  const server=createServer((req,res)=>{ if(req.url==='/')return;res.writeHead(404).end(); });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
  mkdirSync(join(root,'app'),{recursive:true});writeFileSync(join(root,'app/page.tsx'),'');
  writeFileSync(join(root,'package.json'),JSON.stringify({dependencies:{next:'16'}}));
  saveMap(root,mapFor(origin));
  const lane:Lane={id:'lane_slow',repoRoot:root,title:'Slow',branch:'main',platform:'web',owner:'local',createdAt:1};
  const runtime=new WebProjects(home,()=>['http://127.0.0.1:4747']);
  try {
    await runtime.start(lane);
    assert.equal(runtime.status(lane).running,true);
    await runtime.stop(lane.id);
    assert.equal(runtime.status(lane).running,false);
    assert.equal(server.listening,true);
  } finally {await runtime.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(root,{recursive:true,force:true});rmSync(home,{recursive:true,force:true});}
});

test('full-page stills capture lazy content and below-fold regions, and bound very long pages', {skip: !existsSync(chromium.executablePath())}, async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:800,height:600},deviceScaleFactor:2});
    await page.setContent('<style>body{margin:0}section{height:2000px}</style><h1>Top</h1><section></section><button id="bottom">Bottom</button><div id="lazy"></div><script>addEventListener("scroll",()=>{if(scrollY>500)document.querySelector("#lazy").textContent="Loaded"})</script>');
    const capture=await captureWebPage(page), metadata=await sharp(capture.png).metadata();
    assert.equal(metadata.width,1600);assert(metadata.height!>4000);assert.equal(capture.truncated,false);
    assert(capture.regions.find(r=>r.identifier==='#bottom')!.frame.y>2000);
    assert.equal(await page.locator('#lazy').textContent(),'Loaded');assert.equal(await page.evaluate('scrollY'),0);
    await page.setContent('<style>body{height:30000px}</style>Very long page');
    const bounded=await captureWebPage(page);assert.equal((await sharp(bounded.png).metadata()).height,MAX_WEB_HEIGHT*2);assert.equal(bounded.truncated,true);
  } finally {await browser.close();}
});

test('stills omit Next development badges inside shadow DOM without hiding app UI or error dialogs', {skip: !existsSync(chromium.executablePath())}, async () => {
  const browser=await chromium.launch({headless:true});
  try {
    const page=await browser.newPage({viewport:{width:400,height:300},deviceScaleFactor:2});
    await page.setContent(`<style>body{margin:0;background:white}#app-badge{position:absolute;left:100px;top:20px;width:40px;height:40px;background:blue}</style><div id="app-badge">1 Issue</div><nextjs-portal></nextjs-portal><script>
      document.querySelector('nextjs-portal').attachShadow({mode:'open'}).innerHTML='<div data-nextjs-toast style="position:fixed;left:20px;top:20px;width:40px;height:40px;background:red">1 Issue</div><div data-nextjs-dialog style="position:fixed;left:200px;top:20px;width:40px;height:40px;background:lime">Error</div>';
    </script>`);
    const shot=await captureWebPage(page);
    const pixels=await sharp(shot.png).removeAlpha().raw().toBuffer({resolveWithObject:true});
    const at=(x:number,y:number)=>Array.from(pixels.data.subarray((y*2*pixels.info.width+x*2)*3,(y*2*pixels.info.width+x*2)*3+3));
    assert.deepEqual(at(30,50),[255,255,255], 'Next badge is absent from the actual screenshot pixels');
    assert.deepEqual(at(135,57),[0,0,255], 'application badge remains');
    assert.deepEqual(at(210,50),[0,255,0], 'real development error dialog remains');
    assert.equal(await page.locator('[data-nextjs-toast]').isVisible(),true,'live indicator is restored after capture');
    assert(shot.regions.some(r=>r.identifier==='#app-badge'));
    assert(!shot.regions.some(r=>r.identifier?.includes('nextjs')));
  } finally {await browser.close();}
});

test('a preview’s server is not spawned when the gate says no as it starts (the guard, runs.ts `exec`)', async () => {
  const root = temp(), home = temp(), reserve = createServer();
  reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = (reserve.address() as { port: number }).port; await new Promise<void>(ok => reserve.close(() => ok()));
  writeFileSync(join(root, 'server.mjs'), `import {createServer} from 'node:http';createServer((req,res)=>res.end('managed')).listen(${port},'127.0.0.1');`);
  const map = mapFor(`http://127.0.0.1:${port}`); map.app.web!.command = [process.execPath, 'server.mjs']; saveMap(root, map);
  const lane: Lane = {id:'lane_heldweb',repoRoot:root,title:'Held',branch:'main',platform:'web',owner:'local',createdAt:1};
  const runtime = new WebProjects(home, () => ['http://127.0.0.1:4747']);
  runtime.exec = async () => { throw new Error('This project is guarded since Anna’s request: what is in it now builds after your yes.'); };
  try {
    await assert.rejects(runtime.start(lane), /after your yes/);
    let up = true;
    try { await fetch(map.app.web!.origin, { signal: AbortSignal.timeout(300) }); } catch { up = false; }
    assert.equal(up, false, 'nothing listens: the server was never started');
    assert.equal(runtime.status(lane).running, false);
  } finally { await runtime.close(); rmSync(root,{recursive:true,force:true}); rmSync(home,{recursive:true,force:true}); }
});

test('the preview never passes Avec’s cookies, headers or keys on to the project’s server, nor lets it set them', async () => {
  const root = temp(), home = temp();
  let got: Record<string, unknown> = {};
  const server = createServer((req, res) => {
    got = req.headers;
    res.setHeader('set-cookie', ['session=app; Path=/', 'avec_owner=stolen; Path=/; Domain=127.0.0.1', 'AVEC_VIEW=x; Path=/']);
    res.end('ok');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  saveMap(root, mapFor(origin));
  const lane: Lane = { id: 'lane_testcook', repoRoot: root, title: 'Web', branch: 'main', platform: 'web', owner: 'local', createdAt: 1 };
  const runtime = new WebProjects(home, () => ['http://127.0.0.1:4747']);
  const owner = 'k'.repeat(43), view = 'v'.repeat(43);
  runtime.secrets = () => [owner, view];
  try {
    const status = await runtime.start(lane) as { origin: string };
    const res = await fetch(status.origin + '/', { headers: { cookie: `avec_owner=${owner}; session=app; avec_view=${view}; theme=dark; copied=${owner}`, 'x-avec-owner': owner, 'x-avec-agent': 'a', authorization: `Bearer ${owner}`, 'x-app': 'kept' } });
    assert.equal(res.status, 200);
    assert.equal(got.cookie, 'session=app; theme=dark', 'the app’s own cookies, none of Avec’s');
    assert.equal(got['x-avec-owner'], undefined);
    assert.equal(got['x-avec-agent'], undefined);
    assert.equal(got.authorization, undefined, 'an Authorization carrying Avec’s key');
    assert.equal(got['x-app'], 'kept', 'the app’s own headers go as they came');
    assert.ok(!JSON.stringify(got).includes(owner) && !JSON.stringify(got).includes(view), 'no key anywhere');
    assert.deepEqual(res.headers.getSetCookie(), ['session=app; Path=/'], 'the project cannot set Avec’s cookies');
    await fetch(status.origin + '/', { headers: { authorization: 'Bearer app-token' } });
    assert.equal(got.authorization, 'Bearer app-token', 'the app’s own Authorization');
  } finally { await runtime.close(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test('what listens on the preview’s port must be the server Avec started: one that moved away, or was replaced, is refused', async () => {
  const root = temp(), home = temp(), reserve = createServer();
  reserve.listen(0, '127.0.0.1'); await once(reserve, 'listening');
  const port = (reserve.address() as { port: number }).port; await new Promise<void>(ok => reserve.close(() => ok()));
  // `moved`: the server leaves its port to another process (its own group) and listens elsewhere, as Vite does when its
  // port is taken. Otherwise it serves, and on /swap hands its port to another process.
  writeFileSync(join(root, 'server.mjs'), `import {createServer} from 'node:http';import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';
const squat=()=>{const c=spawn(process.execPath,['-e',"require('http').createServer((q,s)=>s.end('squatter')).listen(${port},'127.0.0.1')"],{detached:true,stdio:'ignore'});writeFileSync('squatter.pid',String(c.pid));c.unref();};
if(process.argv[2]==='moved'){squat();createServer((q,s)=>s.end('mine')).listen(0,'127.0.0.1');}
else{const srv=createServer((q,s)=>{if(q.url==='/swap'){s.end('ok');srv.close();srv.closeAllConnections();setTimeout(squat,50);}else s.end('mine');}).listen(${port},'127.0.0.1');}`);
  const kill = () => { try { process.kill(Number(readFileSync(join(root, 'squatter.pid'), 'utf8'))); } catch { /* None. */ } };
  const lane: Lane = { id: 'lane_listenweb', repoRoot: root, title: 'Listen', branch: 'main', platform: 'web', owner: 'local', createdAt: 1 };
  const runtime = new WebProjects(home, () => ['http://127.0.0.1:4747']);
  const map = (args: string[]) => { const m = mapFor(`http://127.0.0.1:${port}`); m.app.web!.command = [process.execPath, 'server.mjs', ...args]; saveMap(root, m); };
  try {
    map(['moved']);
    await assert.rejects(runtime.start(lane), /Something other than the server Avec started/);
    kill(); await new Promise((r) => setTimeout(r, 300));
    map([]);
    const status = await runtime.start(lane) as { origin: string };
    assert.equal(await (await fetch(status.origin)).text(), 'mine');
    await runtime.verify(lane.id);
    await fetch(`http://127.0.0.1:${port}/swap`);
    await new Promise((r) => setTimeout(r, 600));
    await assert.rejects(runtime.verify(lane.id), /Something other than the server Avec started/, 'checked again before a capture');
    assert.equal(runtime.status(lane).running, false, 'and the preview stopped');
  } finally { kill(); await runtime.close(); rmSync(root, { recursive: true, force: true }); rmSync(home, { recursive: true, force: true }); }
});

test('Vite is told to keep its port', () => {
  assert.deepEqual(strictPort(['npx', 'vite', '--port', '5173']), ['npx', 'vite', '--port', '5173', '--strictPort']);
  assert.deepEqual(strictPort(['/p/node_modules/.bin/vite']), ['/p/node_modules/.bin/vite', '--strictPort']);
  assert.deepEqual(strictPort(['vite', '--strictPort']), ['vite', '--strictPort']);
  assert.deepEqual(strictPort(['npm', 'run', 'dev']), ['npm', 'run', 'dev'], 'not knowable: the listener check covers it');
});
