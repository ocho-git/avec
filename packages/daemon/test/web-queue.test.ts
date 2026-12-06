import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { chromium } from 'playwright';
import { representativeWebScreens, webTemplateGroups, type ScreenMap } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';
import { pendingWebSnapshots, webSnapshotSubjects, webSubjectKey } from '../src/capture/web-budget.ts';
const mapFor = (origin:string):ScreenMap => ({version:1,app:{appearances:['light'],name:'Queue test',web:{origin,discover:false}},screens:Array.from({length:17},(_,i)=>({id:`Screen${i}`,title:`Page ${i}`,states:[{id:'desktop',title:'Desktop',web:{path:`/page${i}`,viewport:{width:400,height:300}}}]})),flows:[],transitions:[]});

test('template choices retain anchors, opt-outs and named states; background batches eventually drain',()=>{
 const map=mapFor('http://127.0.0.1:3000');
 map.screens[0]!.webTemplate='/u/[name]';map.screens[1]!.webTemplate='/u/[name]';map.screens[2]!.webTemplate=false;
 const original=JSON.stringify(map);
 assert.equal(webTemplateGroups(map).get('/u/[name]')!.length,2);
 assert(!representativeWebScreens(map).has('Screen1'));
 assert(representativeWebScreens(map,{'/u/[name]':'Screen1'}).has('Screen1'));
 assert(!representativeWebScreens(map,{'/u/[name]':'Screen1'}).has('Screen0'));
 assert(representativeWebScreens(map,{},new Set(['Screen1'])).has('Screen1'));
 assert(representativeWebScreens(map).has('Screen2'));
 assert.equal(JSON.stringify(map),original);
 const completed=new Set<string>(),failed=new Set([webSubjectKey('Screen3','desktop')]);
 const priority=[webSubjectKey('Screen1','desktop')];
 assert.equal([...pendingWebSnapshots(map,priority,completed,failed)][0],priority[0]);
 let passes=0;
 for(;;){const batch=pendingWebSnapshots(map,priority,completed,failed);if(!batch.size)break;assert(batch.size<=4);for(const k of batch){assert(!completed.has(k));completed.add(k);}assert(++passes<20);}
 assert(passes>1);assert.equal(completed.size,16);assert.equal(webSnapshotSubjects(map).length,16);assert.equal(webSnapshotSubjects(map,[],true).length,17);
});

test('daemon fills more than one batch automatically, skips failures, retries explicitly and resumes after restart', {skip:!existsSync(chromium.executablePath()),timeout:120_000},async()=>{
 const root=mkdtempSync(join(tmpdir(),'avec-queue-root-')),home=mkdtempSync(join(tmpdir(),'avec-queue-home-'));
 let fail=true, hold=false; let release!:()=>void, reached!:()=>void; const gate=new Promise<void>(r=>{release=r;}), atGate=new Promise<void>(r=>{reached=r;}); const hits=new Map<string,number>();
 const site=createServer(async(req,res)=>{const path=req.url!;hits.set(path,(hits.get(path)??0)+1);if(path==='/page10'&&hold){reached();await gate;}res.setHeader('content-type','text/html');res.statusCode=path==='/page5'&&fail?500:200;res.end(`<html><body style="${path==='/page0' ? 'height:2500px' : ''}"><h1>${path}</h1></body></html>`);});
 await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 const origin=`http://127.0.0.1:${(site.address() as any).port}`;
 execFileSync('git',['init','-q','-b','main',root]);mkdirSync(join(root,'.avec'));
 const map=mapFor(origin);map.screens[0]!.webTemplate='/record/[id]';map.screens.push({...structuredClone(map.screens[0]!),id:'Alternative',title:'Other record',states:[{id:'desktop',title:'Desktop',web:{path:'/alternative',viewport:{width:400,height:300}}}]});
 writeFileSync(join(root,'.avec/map.json'),JSON.stringify(map));writeFileSync(join(root,'index.html'),'test');
 let daemon=await startDaemon({port:0,home,tidyStills:false});
 const fetch=(url:string,init:RequestInit={})=>globalThis.fetch(url,{...init,headers:{...(init.headers as Record<string,string>|undefined),'x-avec-owner':daemon.ownerKey}});
 const lane=daemon.lanes.register(root,'p_local'); daemon.lanes.checkoutAllowed(lane.id); // The owner's yes on the canvas.
 const post=async(action:string,body:object={})=>(await fetch(`http://127.0.0.1:${daemon.port}/projects/${lane.id}/web/${action}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));
 const status=async()=>await(await fetch(`http://127.0.0.1:${daemon.port}/projects/${lane.id}/web`)).json() as any;
 const wait=async(predicate:(s:any)=>boolean)=>{const end=Date.now()+60_000;while(Date.now()<end){const s=await status();if(predicate(s))return s;await new Promise(r=>setTimeout(r,100));}throw Error('Queue did not finish');};
 try{
  assert.equal((await post('start')).status,200);
  await wait(s=>s.snapshots.current>=4);
  await post('snapshots',{subjects:[{screenId:'Alternative',stateId:'desktop'}]});
  await post('interest',{subjects:Array.from({length:12},(_,i)=>({screenId:`Screen${i}`,stateId:'desktop'}))});
  await post('stop');await daemon.close();
  const before=new Map(hits);hold=true;daemon=await startDaemon({port:0,home,tidyStills:false});
  await post('start');
  await atGate;const result=await status();
  assert.equal(result.snapshots.failures.length,1);assert.equal(result.snapshots.total,18);assert.equal(hits.get('/page0'),before.get('/page0')); // Persisted success was not repeated.
  const failedHits=hits.get('/page5');
  await post('interest',{subjects:[{screenId:'Screen5',stateId:'desktop'}]});
  await new Promise(r=>setTimeout(r,300));assert.equal(hits.get('/page5'),failedHits);
  fail=false;await post('snapshots',{subjects:[{screenId:'Screen5',stateId:'desktop'}]});release();
  const ready=await wait(s=>s.snapshots.current===18&&s.capture.phase==='ready');assert.deepEqual(ready.snapshots.failures,[]);assert(hits.has('/alternative'));assert.equal(hits.get('/page5'),failedHits!+1);
  const frame=Object.values(daemon.store.state.frames).find(f=>f.subject.screenId==='Screen0')!;
  const imageUrl=`http://127.0.0.1:${daemon.port}/images/${frame.image.hash}`;
  const lastTile = Math.floor((frame.image.height-1)/1024);
  const tiles=await Promise.all([0,1,lastTile,1].map(async i=>{const res=await fetch(`${imageUrl}?tile=${i}&w=320`);assert.equal(res.status,200);return sharp(Buffer.from(await res.arrayBuffer())).metadata();}));
  assert.equal(frame.image.scale,2);
  assert.equal(tiles[0]!.width,320);assert.equal(tiles[1]!.height,Math.round(1024*320/frame.image.width));assert(tiles[2]!.height!<tiles[1]!.height!);assert.deepEqual(tiles[1],tiles[3]);
  assert.equal((await fetch(`${imageUrl}?tile=-1`)).status,400);assert.equal((await fetch(`${imageUrl}?tile=999`)).status,404);

 }finally{release();await daemon.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));rmSync(root,{recursive:true,force:true});rmSync(home,{recursive:true,force:true});}
});
