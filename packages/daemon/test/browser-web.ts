// Real web-preview acceptance against the disposable Sudoku checkout; native lane is inert.
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startDaemon } from '../src/server.ts';
const root = resolve('tmp/sudokuadaycom-web-test');
mkdirSync(join(root, '.avec'), { recursive: true });
if (!existsSync(join(root, '.avec/map.json'))) writeFileSync(join(root, '.avec/map.json'), JSON.stringify({ version: 1, app: { name: 'Sudoku website', web: { origin: 'http://127.0.0.1:3047', build: ['npm','run','build'] } }, screens: [
  {id:'Lesson',title:'How to play',source:'app/how-to-play/page.tsx',states:[{id:'desktop',title:'Desktop',web:{path:'/how-to-play',viewport:{width:1280,height:800},ready:'main'}},{id:'mobile',title:'Mobile',web:{path:'/how-to-play',viewport:{width:390,height:844},ready:'main'}}]},
  {id:'Print',title:'Printable Sudoku',source:'app/printable-sudoku-puzzles/page.tsx',states:[{id:'desktop',title:'Desktop',web:{path:'/printable-sudoku-puzzles',viewport:{width:1280,height:800},ready:'main'}}]}
],transitions:[],flows:[]},null,2)+'\n');
const home = process.env.AVEC_HOME ?? mkdtempSync(join(tmpdir(),'avec-web-browser-'));
const daemon = await startDaemon({port:4762,home,tidyStills:false});
const lane = daemon.lanes.register(root,daemon.me.id,'codex');
console.log(JSON.stringify({url:`http://127.0.0.1:4762/?local&project=${lane.id}`,lane:lane.id,home}));
const result = await fetch(`http://127.0.0.1:4762/projects/${lane.id}/web/start`,{method:'POST'});
console.log(await result.text());
for(const signal of ['SIGINT','SIGTERM'] as const) process.on(signal,()=>void daemon.close().then(()=>process.exit()));
