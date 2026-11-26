import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { captureAppearances, subjectKey, type ScreenMap } from '@avec/protocol';
import { withAppearance } from '../src/capture/appearance.ts';
import { captureWebPage } from '../src/capture/web.ts';
import { pendingWebSnapshots, webSubjectKey } from '../src/capture/web-budget.ts';
import { subjectsOf, narrowTo } from '../src/capture/coverage.ts';
import sharp from 'sharp';

const map: ScreenMap = { version:1,app:{name:'Both',web:{origin:'http://127.0.0.1:3000'}},screens:[{id:'Home',title:'Home',states:[{id:'desktop',title:'Desktop',web:{path:'/',viewport:{width:800,height:600}},preview:{file:'App/Home.swift',name:'Home'}}]}],flows:[],transitions:[] };
test('appearance identities preserve old light keys, queue dark independently, and include native dark coverage', () => {
  assert.deepEqual(captureAppearances(map),['light','dark']);
  assert.equal(subjectKey({screenId:'Home',stateId:'desktop',appearance:'light'}),subjectKey({screenId:'Home',stateId:'desktop'}));
  assert.notEqual(subjectKey({screenId:'Home',appearance:'dark'}),subjectKey({screenId:'Home'}));
  const dark=webSubjectKey('Home','desktop','dark');
  assert.deepEqual([...pendingWebSnapshots(map,[dark],new Set([webSubjectKey('Home','desktop')]),new Set())],[dark]);
  const key=subjectKey({screenId:'Home',stateId:'desktop',appearance:'dark'});
  assert(subjectsOf(map).some(s=>s.key===key));
  assert.equal(narrowTo(map,new Set([key])).screens.length,1);
});
test('native capture changes appearance and restores it when capture fails', async () => {
  let current='dark'; const seen:string[]=[];
  const sim={udid:'fake',simctl:async(...args:string[])=>{if(args.length===4){current=args[3]!;seen.push(current);}return {stdout:current+'\n',stderr:''};}};
  await assert.rejects(withAppearance(sim,'light',async()=>{assert.equal(current,'light');throw Error('capture failed');}),/capture failed/);
  assert.deepEqual(seen,['light','dark']);assert.equal(current,'dark');
});
test('saved screenshots capture both actual themes and DOM parent/component geometry without hidden data', {skip:!existsSync(chromium.executablePath())}, async () => {
  const browser=await chromium.launch({headless:true});
  const script=readFileSync(new URL('../src/web-appearance.js',import.meta.url),'utf8');
  const html=`<html><head><style>body{margin:0;background:white;color:black} @media(prefers-color-scheme:dark){body{background:rgb(10,20,30);color:white}} td{height:60px;width:180px} .hidden{visibility:hidden}</style></head><body><main data-avec-component="Scores" data-avec-source="components/Scores.tsx"><table><tbody><tr id="row"><td><span id="name">Alice</span></td><td id="score">42</td></tr></tbody></table><div style="height:900px"></div><button id="bottom">Below the fold</button><p class="hidden">private hidden text</p><input value="secret-value" placeholder="Name"></main></body></html>`;
  try {
    const captures=[];
    for(const appearance of ['light','dark']) {
      const context=await browser.newContext({viewport:{width:800,height:600},deviceScaleFactor:2,colorScheme:'light'});
      await context.addInitScript({content:`window.name='avec:${appearance}';`+script});
      const page=await context.newPage();
      await page.route('http://preview.test/**',route=>route.fulfill({contentType:'text/html',body:html}));
      await page.goto('http://preview.test/');
      assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),appearance==='dark'?'rgb(10, 20, 30)':'rgb(255, 255, 255)');
      assert.equal(await page.evaluate(()=>matchMedia('(prefers-color-scheme: dark)').matches),appearance==='dark');
      await page.evaluate(()=>{localStorage.setItem('theme','system');});
      assert.equal(await page.evaluate(()=>localStorage.getItem('theme')),appearance);
      const shot=await captureWebPage(page); captures.push(shot.png);
      const name=shot.regions.find(r=>r.identifier==='#name')!, cell=shot.regions.find(r=>r.identifier===name.parent)!;
      assert.equal(name.component,'Scores');assert.equal(name.source,'components/Scores.tsx');
      assert.equal(cell.kind,'td');assert.equal(cell.parent,'#row');
      assert(shot.regions.find(r=>r.identifier==='#bottom')!.frame.y>900);
      assert(!JSON.stringify(shot.regions).includes('secret-value'));assert(!JSON.stringify(shot.regions).includes('private hidden text'));
      assert.equal((await sharp(shot.png).metadata()).width,1600);
      await context.close();
    }
    assert.notDeepEqual(captures[0],captures[1]);
  } finally {await browser.close();}
});

test('native preview and flow pipelines publish both variants without touching a real simulator', async () => {
  const {mkdtempSync,rmSync}=await import('node:fs'), {tmpdir}=await import('node:os'), {join}=await import('node:path');
  const {Store}=await import('../src/store.ts'), {capturePreviews}=await import('../src/capture/previews.ts'), {captureFlows}=await import('../src/capture/flows.ts');
  const home=mkdtempSync(join(tmpdir(),'avec-native-appearance-')), store=new Store(home);
  let appearance='light';const launches:string[]=[];
  const regions=[{identifier:'Home.title',kind:'StaticText',label:'Hello',frame:{x:10,y:70,width:80,height:20}}];
  const pngs={light:await sharp({create:{width:100,height:200,channels:3,background:'#fff'}}).png().toBuffer(),dark:await sharp({create:{width:100,height:200,channels:3,background:'#111'}}).png().toBuffer()};
  const sim={udid:'fake',queue:{run:async(fn:()=>Promise<unknown>)=>fn()},ready:async()=>{},simctl:async(...args:string[])=>{if(args[0]==='ui'&&args.length===4)appearance=args[3]!;return {stdout:appearance,stderr:''};},simctlWith:async()=>{launches.push(appearance);},launch:async()=>{launches.push(appearance);},tree:async()=>({regions}),capture:async()=>({png:pngs[appearance as 'light'|'dark'],screen:{width:100,height:200},regions,elements:regions})};
  const lane={id:'lane_native',title:'Native',platform:'ios' as const,repoRoot:home,branch:'main',owner:'p_local',createdAt:0};
  const version={id:'v_native',laneId:lane.id,n:1,kind:'turn' as const,tree:'tree',files:[],summary:'Test',createdAt:0};
  store.append({kind:'system'},{type:'lane.registered',lane});store.append({kind:'system'},{type:'version.created',version});
  const native=structuredClone(map); native.app.previewHost={scheme:'Host',bundleId:'test.host'};native.app.bundleId='test.app';native.flows=[{id:'open',title:'Open',steps:[{screen:'Home',state:'desktop'}]}];
  try {
    const previews=await capturePreviews(store,lane,native,sim as any);
    const flows=await captureFlows(store,lane,native,sim as any);
    assert.equal(previews.frames.length,2);assert.equal(flows.frames.length,2);assert.deepEqual(launches,['light','dark','light','dark']);assert.equal(appearance,'light');
    assert.equal(Object.keys(store.state.current[lane.id]!).length,4);
    const frames=Object.values(store.state.frames);assert.notEqual(frames[0]!.image.hash,frames[1]!.image.hash);
  } finally {store.close();rmSync(home,{recursive:true,force:true});}
});
