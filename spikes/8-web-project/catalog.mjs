// Agent-authored content adapter for the disposable Sudoku testbed. No changes to the original repo.
// Run from Avec: node spikes/8-web-project/catalog.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { normalizePage, pageLinks } from '../../packages/daemon/src/web-catalog.ts';
const root=resolve('tmp/sudokuadaycom-web-test');
const read=file=>readFileSync(join(root,file),'utf8');
const map=JSON.parse(read('.avec/map.json')), origin=map.app.web.origin;
const pages=[];
const add=(path,title,state)=>pages.push({path,...(title?{title}:{}),...(state?{state}:{})});
const slugs=[...read('content/strategy_guides.ts').match(/export const STRATEGY_GUIDE_SLUGS = \[([\s\S]*?)\] as const/)[1].matchAll(/"([a-z-]+)"/g)].map(m=>m[1]);
for(const slug of slugs)add(`/strategies/${slug}`,slug.replaceAll('-',' ').replace(/^./,c=>c.toUpperCase()));
for(const article of JSON.parse(read('content/ported_blog_articles.json')))add(`/blog/${article.slug}`,article.title);
for(const v of JSON.parse(read('content/variants.json')))add(v.slug==='mini-sudoku'?'/mini-sudoku':`/sudoku-variants/${v.slug}`,v.name);
for(const [,slug] of read('lib/leaderboards/country-hubs.ts').matchAll(/slug: "([a-z-]+)"/g))add(`/leaderboards/${slug}`,`Leaderboard · ${slug.replaceAll('-',' ')}`);
for(const [kind,label] of [['rating','Rating'],['fastest','Fastest time'],['completed','Most completed'],['average','Average time'],['puzzle','Daily puzzle']])add(`/leaderboards?kind=${kind}`,undefined,label);
add('/leaderboards?kind=rating&country=NL',undefined,'Netherlands');add('/leaderboards?kind=rating&continent=EU',undefined,'Europe');
for(let day=1;day<=7;day++)add(`/challenges/7-day-sudoku/day/${day}`,`7-day challenge · Day ${day}`);
for(const d of ['easy','medium','hard','expert','master'])add(`/printable-sudoku-puzzles/${d}`,`Printable · ${d}`);
const date=new Date().toISOString().slice(0,10);
const get=async path=> {const r=await fetch(new URL(path,origin),{signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error(`${path}: HTTP ${r.status}`);return r;};
const puzzle=await (await get(`/api/puzzle?date=${date}`)).json();
if(puzzle.puzzle_date!==date||!puzzle.solution)throw Error('Today’s Cloudflare puzzle is unavailable.');
add(`/puzzle/${date}`,`Daily puzzle · ${date}`);
const print=`/print/daily?date=${date}&difficulty=medium&paper=a4`;
for(const screen of map.screens)for(const state of screen.states)if(state.web?.path.startsWith('/print/daily')){state.web.path=print;state.web.ready='.weekly-pdf-fonts-ready .daily-print-grid';state.web.timeoutMs=60000;}
const boardHTML=await (await get('/leaderboards')).text();
const profile=pageLinks(boardHTML,origin).find(p=>/^\/u\/[^/]+$/.test(p));
if(!profile)throw Error('The leaderboard has no public profile to preview.');
add(profile,'Player profile');
const profileHTML=await(await get(profile)).text();
const replays=pageLinks(profileHTML,origin).filter(p=>/^\/u\/[^/]+\/replay\/\d{4}-\d{2}-\d{2}\/[^/]+$/.test(p));
if(!replays.length)throw Error('The public player has no replay to preview.');
for(const replay of [...new Set(replays)].slice(0,5))add(replay,`Replay · ${replay.split('/').slice(-2).join(' · ')}`);
// This route is a verified legacy redirect, not a missing page family.
map.app.web.exclude=[...new Set([...(map.app.web.exclude??[]),'/sudoku-strategies/*'])];
let previous={pages:[]};try{previous=JSON.parse(read('.avec/pages.json'))}catch{}
const byPath=new Map(previous.pages.map(p=>[normalizePage(typeof p==='string'?p:p.path),p]));
for(const p of pages)if(!byPath.has(normalizePage(p.path)))byPath.set(normalizePage(p.path),p);
const catalog={version:1,pages:[...byPath.values()],checks:[
 {title:'Today’s puzzle data',path:`/api/puzzle?date=${date}`,contains:'"solution"'},
 {title:'Leaderboard data',path:'/leaderboards',contains:'/u/'},
 {title:'Public profile and replays',path:profile,contains:'/replay/'},
]};
writeFileSync(join(root,'.avec/pages.json'),JSON.stringify(catalog,null,2)+'\n');
writeFileSync(join(root,'.avec/map.json'),JSON.stringify(map,null,2)+'\n');
console.log(JSON.stringify({catalogPages:catalog.pages.length,strategyPages:slugs.length,replayExamples:Math.min(5,new Set(replays).size),date}));
