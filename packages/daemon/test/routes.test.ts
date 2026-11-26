import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverRoutes, routeInventory, routeMatches, syncWebRoutes } from '../src/routes.ts';
import { prepareWeb } from '../src/project.ts';
import { validateMap } from '@avec/protocol';
test('large Next catalog discovers all routes and continuously preserves agent-authored states', () => {
  const root = mkdtempSync(join(tmpdir(),'avec-routes-'));
  const put = (file: string, text='') => { mkdirSync(join(root,file,'..'),{recursive:true});writeFileSync(join(root,file),text); };
  try {
    put('package.json',JSON.stringify({dependencies:{next:'16'},scripts:{dev:'next dev'}}));
    for(let i=0;i<300;i++) put(`app/(public)/page-${i}/page.tsx`);
    put('app/blog/[slug]/page.tsx');put('app/_private/page.tsx');put('app/@modal/(.)blog/page.tsx');put('app/api/page.tsx');
    put('pages/help/index.tsx');put('pages/_app.tsx');put('pages/api/test.ts');
    assert.equal(discoverRoutes(root).length,302);
    prepareWeb(root);
    const file=join(root,'.avec/map.json'), map=JSON.parse(readFileSync(file,'utf8'));
    assert.equal(map.screens.length,301);assert.deepEqual(validateMap(map),[]);
    map.screens[0].title='My custom title';map.screens[0].states[0].web.ready='#ready';
    map.screens[0].states.push({id:'filled',title:'Filled form',web:{path:map.screens[0].states[0].web.path,viewport:{width:800,height:600},steps:[{selector:'#name',fill:'Sample'}]}});
    map.app.web.exclude=['/hidden/*'];
    writeFileSync(file,JSON.stringify(map));
    put('app/new/page.tsx');put('app/hidden/private/page.tsx');syncWebRoutes(root);
    const updated=JSON.parse(readFileSync(file,'utf8'));
    assert.equal(updated.screens.length,302);assert.deepEqual(updated.screens[0],map.screens[0]);
    const text=readFileSync(file,'utf8');syncWebRoutes(root);assert.equal(readFileSync(file,'utf8'),text);
    assert.deepEqual(routeInventory(root,updated).needsExamples.map(r=>r.path),['/blog/[slug]']);
    updated.screens.push({id:'BlogSample',title:'A blog post',states:[{id:'default',title:'Default',web:{path:'/blog/example',viewport:{width:800,height:600}}}]});
    assert.equal(routeInventory(root,updated).needsExamples.length,0);
    put('app/blog/example/page.tsx'); // A static page shadows the dynamic route; it is not its example.
    assert.equal(routeInventory(root,updated).needsExamples.length,1);
    rmSync(join(root,'app/blog/example'),{recursive:true});
    rmSync(join(root,updated.screens[0].source));assert.equal(routeInventory(root,updated).missingSources.length,1);
    updated.app.web.discover=false;writeFileSync(file,JSON.stringify(updated));put('app/later/page.tsx');syncWebRoutes(root);
    assert.equal(readFileSync(file,'utf8'),JSON.stringify(updated));
  } finally {rmSync(root,{recursive:true,force:true});}
});
test('dynamic and catch-all routes need real matching paths, never literal placeholders', () => {
  assert.equal(routeMatches('/blog/[slug]','/blog/example?preview=1'),true);
  assert.equal(routeMatches('/blog/[slug]','/blog'),false);
  assert.equal(routeMatches('/blog/[slug]','/blog/[slug]'),false);
  assert.equal(routeMatches('/docs/[...parts]','/docs/one/two'),true);
  assert.equal(routeMatches('/docs/[...parts]','/docs'),false);
  assert.equal(routeMatches('/docs/[[...parts]]','/docs'),true);
});

test('existing dynamic examples gain template metadata without losing IDs or authored recipes',()=>{
 const root=mkdtempSync(join(tmpdir(),'avec-template-migration-'));
 const put=(p:string,s:string)=>{mkdirSync(join(root,p,'..'),{recursive:true});writeFileSync(join(root,p),s);};
 try {
  put('package.json',JSON.stringify({dependencies:{next:'16'}}));put('app/u/[name]/page.tsx','');put('app/u/settings/page.tsx','');
  const screens=['alice','bob','empty','settings'].map(name=>({id:name,title:name,...(name==='empty'?{webTemplate:false as const}:{}),states:[{id:'custom',title:'Custom',web:{path:`/u/${name}`,viewport:{width:800,height:600},ready:'#profile'}}]}));
  put('.avec/map.json',JSON.stringify({version:1,app:{name:'Profiles',web:{origin:'http://127.0.0.1:3000'}},screens,flows:[],transitions:[]}));
  syncWebRoutes(root,[{path:'/u/new-record'}]);
  const map=JSON.parse(readFileSync(join(root,'.avec/map.json'),'utf8'));
  assert.equal(map.screens.length,4);assert.equal(map.screens[0].webTemplate,'/u/[name]');assert.equal(map.screens[1].webTemplate,'/u/[name]');
  assert.equal(map.screens[2].webTemplate,false);assert.equal(map.screens[3].webTemplate,undefined);
  for(let i=0;i<4;i++){assert.equal(map.screens[i].id,screens[i]!.id);assert.deepEqual(map.screens[i].states,screens[i]!.states);}
  const saved=readFileSync(join(root,'.avec/map.json'),'utf8');assert.equal(syncWebRoutes(root),0);assert.equal(readFileSync(join(root,'.avec/map.json'),'utf8'),saved);
 }finally{rmSync(root,{recursive:true,force:true});}
});
