import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, type Frame, type ScreenMap, type Lane } from '@avec/protocol';
import { withWebFrames } from '../src/model/web.ts';
import { anchorFor, matchFrame } from '../src/model/threads.ts';
import { linkHash, parseLink, frameMatches } from '../src/model/link.ts';
import { flowsLayout } from '../src/layout/flows.ts';
import { gridLayout } from '../src/layout/grid.ts';
import { outline } from '../src/model/outline.ts';
const lane:Lane={id:'lane_test',title:'Test',repoRoot:'/tmp/test',branch:'main',platform:'web',owner:'p_test',createdAt:0};
const map:ScreenMap={version:1,app:{name:'Test',web:{origin:'http://127.0.0.1:3000'}},screens:[{id:'Home',title:'Home',states:[{id:'desktop',title:'Desktop',web:{path:'/',viewport:{width:800,height:600}}}]}],transitions:[],flows:[]};
const frame:Frame={id:'f_light',laneId:lane.id,versionId:'v_test',subject:{screenId:'Home',stateId:'desktop'},source:'web',title:'Home',image:{hash:'abc',width:1600,height:2400,scale:2},regions:[],capturedAt:0};
test('both appearances keep separate pixels, comments, links, outline rows and placements',()=>{
 const dark:Frame={...frame,id:'f_dark',subject:{...frame.subject,appearance:'dark'},image:{...frame.image,hash:'def'}};
 const frames=withWebFrames([frame,dark],map,lane,'v_test');
 assert.equal(frames.length,2);assert.notEqual(frames[0]!.id,frames[1]!.id);assert.equal(frames[1]!.referenceFrameId,'f_dark');assert.equal(frames[1]!.image.hash,'def');
 const anchor=anchorFor(dark,'#cell');assert.equal(anchor.appearance,'dark');assert.equal(matchFrame(anchor,frame),null);assert.equal(matchFrame(anchor,dark),'exact');
 const link={kind:'screen' as const,subject:dark.subject};assert.deepEqual(parseLink(linkHash(link)),link);assert(!frameMatches(dark.subject,frame));
 const rows=outline(emptyState(),map,frames,[]).screens.filter(r=>r.kind==='state');assert.deepEqual(rows.map(r=>r.title),['Desktop · Light','Desktop · Dark']);assert.notEqual(rows[0]!.frameId,rows[1]!.frameId);
 const grid=gridLayout({frames,map});assert.equal(grid.frames.length,2);assert.notEqual(grid.frames[0]!.y,grid.frames[1]!.y);
});
test('flow layout keeps both captured walks and compares matching appearances',()=>{
 const nativeMap={...map,flows:[{id:'walk',title:'Walk',steps:[{screen:'Home',state:'desktop'}]}]};
 const light={...frame,source:'flow' as const,subject:{...frame.subject,flowId:'walk',stepIndex:0}};
 const dark={...light,id:'f_dark',subject:{...light.subject,appearance:'dark' as const}};
 const layout=flowsLayout({frames:[light,dark],map:nativeMap});assert.equal(layout.frames.length,2);assert.notEqual(layout.frames[0]!.key,layout.frames[1]!.key);assert.notEqual(layout.frames[0]!.y,layout.frames[1]!.y);
});
