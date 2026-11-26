import {test} from 'node:test';
import assert from 'node:assert/strict';
import {screenSections,validateMap,type ScreenMap} from '../src/index.ts';
const native=(id:string,source?:string)=>({id,title:id,source,states:[{id:'default',title:'Default'}]});
const web=(id:string,path:string)=>({...native(id),states:[{id:'desktop',title:'Desktop',web:{path,viewport:{width:1280,height:800}}}]});
test('web navigation overrides discovery order; parents precede details and utility pages come last',()=>{
 const map:ScreenMap={version:1,app:{name:'Test',web:{origin:'http://localhost:3000'}},screens:[web('Article','/blog/article'),web('Admin','/admin'),web('Learn','/learn'),web('Home','/'),web('Blog','/blog'),web('Person','/u/test')],flows:[],transitions:[],navigation:{primary:['/','/learn'],secondary:['/blog'],parents:{'/u/test':'/blog'}}};
 const before=JSON.stringify(map), sections=screenSections(map);
 assert.deepEqual(sections.map(s=>s.title),['Home','Learn','Blog','Admin']);assert.deepEqual(sections[2]!.screens.map(s=>s.id),['Blog','Article','Person']);assert.equal(JSON.stringify(map),before);
 map.screens[2]!.layout={section:'First',sectionOrder:-1};assert.equal(screenSections(map)[0]!.title,'First');
 assert.deepEqual(validateMap(map),[]);
});
test('native flows and forward transitions group related screens without following return edges or cycles',()=>{
 const map:ScreenMap={version:1,app:{name:'Native'},screens:[native('Settings'),native('Home'),native('Detail'),native('Privacy'),native('ControlA','App/Controls.swift'),native('ControlB','App/Controls.swift')],flows:[{id:'home',title:'Open',steps:[{screen:'Home'},{screen:'Detail',tap:'Home.open'},{screen:'Home',tap:'Detail.back'}]},{id:'settings',title:'Settings',steps:[{screen:'Home'},{screen:'Settings',tap:'Home.settings'}]}],transitions:[{from:'Settings',to:'Privacy',element:'Settings.privacy'},{from:'Privacy',to:'Home',element:'Privacy.back'},{from:'Detail',to:'Home',element:'Detail.open'}]};
 const sections=screenSections(map);assert.deepEqual(sections.map(s=>s.title),['Home','Settings','Controls']);assert.deepEqual(sections[0]!.screens.map(s=>s.id),['Home','Detail']);assert.deepEqual(sections[1]!.screens.map(s=>s.id),['Settings','Privacy']);assert.equal(new Set(sections.flatMap(s=>s.screens.map(s=>s.id))).size,6);
 map.screens[3]!.layout={section:'Settings',parent:'Settings',order:-5};map.screens[0]!.layout={section:'Settings'};assert.deepEqual(screenSections(map).find(s=>s.title==='Settings')!.screens.map(s=>s.id),['Settings','Privacy']);
});
test('layout and navigation metadata reject malformed values and unknown parents',()=>{
 const map:ScreenMap={version:1,app:{name:'Test'},screens:[native('Home')],flows:[],transitions:[]};
 for(const layout of [null,{order:Infinity},{section:''},{parent:'missing'}])assert(validateMap({...map,screens:[{...map.screens[0]!,layout}]}).length);
 for(const navigation of [null,{primary:['https://other'],secondary:[]},{primary:[],secondary:[],parents:{'/':'//evil'}}])assert(validateMap({...map,navigation}).length);
});

test('native transition-only maps still find an entry screen and keep its destination beside it',()=>{
 const map:ScreenMap={version:1,app:{name:'Native'},screens:[native('Detail'),native('Home'),native('Settings')],flows:[],transitions:[{from:'Home',to:'Detail',element:'Home.open'},{from:'Detail',to:'Home',element:'Detail.back'}]};
 assert.deepEqual(screenSections(map)[0]!.screens.map(s=>s.id),['Home','Detail']);
});
