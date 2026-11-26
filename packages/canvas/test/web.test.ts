import test from 'node:test';
import assert from 'node:assert/strict';
import type { Frame, Lane, ScreenMap } from '@avec/protocol';
import { withWebFrames, activateWebFrame, LIVE_WEB_LIMIT } from '../src/model/web.ts';
import { describeAnchor } from '../src/model/inbox.ts';
import { gridLayout } from '../src/layout/grid.ts';
import { frame } from './helpers.ts';
const lane: Lane = { id: 'lane_web', title: 'Mixed', owner: 'local', repoRoot: '/project', branch: 'main', platform: 'ios', platforms: ['ios','web'], createdAt: 1 };
const map: ScreenMap = { version: 1, app: { name: 'Mixed', web: { origin: 'http://127.0.0.1:3100' } }, screens: [{ id: 'Home', title: 'Home', source: 'app/page.tsx', states: [{ id: 'mobile', title: 'Mobile', web: { path: '/', viewport: { width: 390, height: 844 } } }] }], flows: [], transitions: [] };
test('browsing hundreds of pages never retains more than the live budget; revisiting refreshes priority', () => {
  let active: string[] = [];
  for(let i=0;i<1000;i++) { active=activateWebFrame(active,`page-${i}`);assert.ok(active.length<=LIVE_WEB_LIMIT); }
  assert.deepEqual(active,['page-997','page-998','page-999']);
  active=activateWebFrame(active,'page-997');active=activateWebFrame(active,'next');
  assert.deepEqual(active,['page-999','page-997','next']);
});
test('live web placements survive new stills and versions, preserve native frames and exact viewport dimensions', () => {
  const native = frame('native', { screenId: 'Native' }, { laneId: lane.id });
  const first = withWebFrames([native], map, lane, 'v1');
  const snapshot: Frame = { ...frame('webstill', { screenId: 'Home', stateId: 'mobile' }, { laneId: lane.id }), source: 'web', image: { hash: 'image', width: 390, height: 844, scale: 1 } };
  const second = withWebFrames([native, snapshot], map, lane, 'v2');
  assert.equal(first[0], native); assert.equal(second[0], native); assert.equal(first[1]!.id, second[1]!.id); assert.equal(second[1]!.image.hash, 'image');
  const layout = gridLayout({ frames: second, map });
  const web = layout.frames.find(f => f.frame.web)!; assert.equal(web.width, 390); assert.equal(web.height, 844);
});
test('web thread summaries show useful page context rather than a raw selector', () => {
  const result = describeAnchor({ laneId: lane.id, screenId: 'Home', stateId: 'mobile', element: 'body > div:nth-child(4)', web: { path: '/lesson#first', label: 'Start lesson', viewport: { width: 390, height: 844 }, scroll: { x: 0, y: 20 }, rect: { x: 0, y: 0, width: 100, height: 40 } } }, map);
  assert.match(result.what, /Start lesson/); assert.match(result.what, /390 × 844/); assert.doesNotMatch(result.what, /nth-child/);
});

test('live recipes preserve tall image geometry and the immutable reference frame',()=>{
 const snapshot:Frame={...frame('fullpage',{screenId:'Home',stateId:'mobile'},{laneId:lane.id}),source:'web',viewport:{width:390,height:844},pinned:{top:0,bottom:0},image:{hash:'full',width:390,height:5000,scale:1},webCapture:{truncated:false}};
 const live=withWebFrames([snapshot],map,lane,'v2')[0]!;
 assert.equal(live.image.height,5000);assert.equal(live.referenceFrameId,snapshot.id);
 const placed=gridLayout({frames:[live],map}).frames[0]!;assert.equal(placed.height,844);assert.equal(placed.width,390);
});
test('Retina preview bands follow only the visible scroll window with a bounded buffer',async()=>{
 const {webPreviewTiles}=await import('../src/model/web.ts');
 assert.deepEqual(webPreviewTiles(32000,2,0,0,800),[0,1,2]);
 assert.deepEqual(webPreviewTiles(32000,2,5000,200,700),[9,10,11,12]);
 assert.deepEqual(webPreviewTiles(32000,2,0,0,0),[]);
 assert.deepEqual(webPreviewTiles(32000,2,15500,0,800),[29,30,31]);
});
