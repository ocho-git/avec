import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { discoverWebPages,normalizePage,pageLinks,publicPage,localCatalog } from '../src/web-catalog.ts';
import { syncWebRoutes,routeInventory } from '../src/routes.ts';
import { prepareWeb } from '../src/project.ts';
import { validateMap } from '@avec/protocol';

test('normalizes concrete URLs without fragments, rejects placeholders and unsafe paths',()=>{
  assert.equal(normalizePage('/leaderboards/?kind=fastest&country=NL#table'),'/leaderboards?country=NL&kind=fastest');
  for(const p of ['//elsewhere','/a\\b','/blog/[slug]','/blog/%5Bslug%5D','/a\nb','https://outside/a']) assert.equal(normalizePage(p),undefined,p);
  for(const p of ['/email/confirm/abc','/admin/preview/1','/logout','/page?token=abc','/page?cursor=abc']) assert.equal(publicPage(p),false,p);
  assert.equal(publicPage('/leaderboards?kind=rating'),true);
  assert.deepEqual(pageLinks('<a href="/strategies/x-wing">x</a><a href="https://outside/u/person">outside</a>','http://localhost:3000'),['/strategies/x-wing']);
  assert.deepEqual(pageLinks('<a href="guide">Guide</a>','http://localhost:3000/docs/'),['/docs/guide']);
  assert.deepEqual(pageLinks('<loc>https://deployed.site/leaderboards?kind=fastest&amp;country=NL</loc>','http://localhost:3000',true),['/leaderboards?country=NL&kind=fastest']);
});

test('discovers sitemap content, query views and built routes without evaluating application code; preserves recipes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'avec-catalog-'));
 const put=(path:string,value:string)=>{mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),value);};
 const visited:string[]=[];
 const server=createServer((req,res)=>{visited.push(req.url!);res.setHeader('Content-Type','text/html');
  const pages:Record<string,string>={
   '/sitemap.xml':'<sitemapindex><sitemap><loc>https://public.test/content.xml</loc></sitemap></sitemapindex>',
   '/content.xml':'<urlset><url><loc>https://public.test/strategies/x-wing</loc></url><url><loc>https://public.test/email/confirm/real-token</loc></url></urlset>',
   '/':'<header><nav><a href="/strategies">Strategies</a><a href="/leaderboards?kind=fastest">Fastest</a></nav></header><a href="/logout">Logout</a><a href="/excluded/a">Hidden</a>',
   '/strategies':'<a href="/strategies/naked-pairs">Pairs</a>',
   '/leaderboards':'<main>Players loaded<a href="/u/person">Profile</a></main>',
  };res.statusCode=pages[req.url!]?200:404;res.end(pages[req.url!]??'not found');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try {
  put('package.json',JSON.stringify({dependencies:{next:'16'},scripts:{dev:'next dev'}}));
  for(const path of ['','strategies','strategies/[slug]','leaderboards','u/[username]','email/confirm/[token]','logout','excluded/[id]'])put(`app/${path?path+'/':''}page.tsx`,'throw new Error("never execute this")');
  prepareWeb(root);const file=join(root,'.avec/map.json');const map=JSON.parse(readFileSync(file,'utf8'));
  map.app.web.origin=`http://127.0.0.1:${(server.address() as any).port}`;map.app.web.exclude=['/excluded/*'];
  const home=map.screens.find((s:any)=>s.states[0].web.path==='/');home.title='My Home';home.states[0].web.ready='#custom';
  writeFileSync(file,JSON.stringify(map));
  put('.next/prerender-manifest.json',JSON.stringify({routes:{'/strategies/from-build':{}}}));
  put('.avec/pages.json',JSON.stringify({version:1,pages:[{path:'/leaderboards?kind=average',state:'Average time'},{path:'/strategies/from-catalog',title:'A guide'}],checks:[{path:'/leaderboards',title:'Leaderboard data',contains:'Players loaded'},{path:'/',title:'Puzzle data',contains:'Puzzle loaded'}]}));
  const result=await discoverWebPages(root,map);
  assert(result.pages.some(p=>p.path==='/strategies/x-wing'));
  assert(result.pages.some(p=>p.path==='/strategies/naked-pairs'));
  assert(result.pages.some(p=>p.path==='/u/person'));
  assert.equal(result.checks[0]?.ok,true);assert.equal(result.checks[1]?.ok,false);
  assert(!visited.some(p=>p.includes('real-token')||p==='/logout'||p==='/excluded/a'));
  assert.deepEqual(result.navigation?.primary,['/strategies','/leaderboards']);
  assert.equal(result.navigation?.parents?.['/u/person'],'/leaderboards');
  assert(syncWebRoutes(root,result.pages,result.navigation)>0);
  const updated=JSON.parse(readFileSync(file,'utf8'));
  assert.deepEqual(validateMap(updated),[]);
  assert.deepEqual(updated.navigation,result.navigation);
  assert.deepEqual(updated.screens.find((s:any)=>s.id===home.id),home);
  const board=updated.screens.find((s:any)=>s.states[0].web.path==='/leaderboards');
  assert(board.states.some((s:any)=>s.title==='Average time · Desktop'));
  const paths=updated.screens.flatMap((s:any)=>s.states.map((t:any)=>t.web.path));
  assert(paths.includes('/strategies/from-catalog'));
  assert(!paths.includes('/strategies/from-build'));assert(!paths.includes('/strategies/x-wing')); // Existing explicit representative wins over crawled duplicates.
  assert.equal(updated.screens.find((s:any)=>s.title==='A guide').webTemplate,'/strategies/[slug]');
  const saved = readFileSync(file,'utf8');
  assert.equal(syncWebRoutes(root,result.pages,result.navigation),0);
  assert.equal(readFileSync(file,'utf8'),saved);
  assert.deepEqual(routeInventory(root,updated).needsExamples.map(r=>r.path),['/email/confirm/[token]']);
  put('.avec/pages.json','{invalid');assert(localCatalog(root).problems.length);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(root,{recursive:true,force:true});}
});

test('bounded scans reject external redirects, report failed data and stop on cancellation',async()=>{
 const root=mkdtempSync(join(tmpdir(),'avec-catalog-limit-'));
 const put=(p:string,s='')=>{mkdirSync(join(root,p,'..'),{recursive:true});writeFileSync(join(root,p),s);};
 let requests=0;
 const server=createServer((req,res)=>{requests++; if(req.url==='/sitemap.xml'){res.writeHead(302,{location:'http://127.0.0.1:1/private'}).end();return;}
  res.setHeader('content-type','text/html');res.end('<a href="/email/unsubscribe/test">Do not visit</a>');
 });
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try {
  put('package.json',JSON.stringify({dependencies:{next:'16'},scripts:{dev:'next dev'}}));
  for(let i=0;i<100;i++)put(`app/page-${i}/page.tsx`);
  prepareWeb(root);const map=JSON.parse(readFileSync(join(root,'.avec/map.json'),'utf8'));
  map.app.web.origin=`http://127.0.0.1:${(server.address() as any).port}`;
  const result=await discoverWebPages(root,map);assert.equal(result.limited,true);assert.equal(requests,25);assert.equal(result.pages.length,0);
  const abort=new AbortController();abort.abort(Error('stopped'));
  await assert.rejects(discoverWebPages(root,map,abort.signal),/stopped/);
  const count=requests;map.app.web.discover=false;await discoverWebPages(root,map);assert.equal(requests,count);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(root,{recursive:true,force:true});}
});

test('navigation evidence distinguishes header order, footer links and breadcrumbs from content navigation',async()=>{
 const {navigationLinks}=await import('../src/web-catalog.ts');
 const html='<header><nav><a href="/">Home</a><a href="/learn">Learn</a><a href="https://outside.test/x">Outside</a></nav></header><main><nav aria-label="Breadcrumb"><a href="/">Home</a><a href="/learn">Learn</a></nav><nav><a href="/content-only">Content</a></nav></main><footer><a href="/privacy">Privacy</a><a href="/email/unsubscribe/token">No</a></footer>';
 assert.deepEqual(navigationLinks(html,'http://localhost:3000'),{primary:['/','/learn'],secondary:['/privacy'],breadcrumb:['/','/learn']});
});
