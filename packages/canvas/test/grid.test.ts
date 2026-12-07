import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GRID, gridLayout, groupByScreen } from '../src/layout/grid.ts';
import { layouts } from '../src/layout/index.ts';
import { firstLook, latestChange, MIN_FIRST_LOOK } from '../src/layout/view.ts';
import { intersects } from '../src/viewport/math.ts';
import { frame, map } from './helpers.ts';

const frames = [
  frame('menu', { screenId: 'Menu', stateId: 'default' }),
  frame('open-2', { screenId: 'List', flowId: 'open', stepIndex: 2 }),
  frame('detail', { screenId: 'Detail', stateId: 'default' }, { image: { hash: 'b'.repeat(64), width: 1206, height: 3862, scale: 3 } }),
  frame('list-empty', { screenId: 'List', stateId: 'empty' }),
  frame('open-1', { screenId: 'Detail', flowId: 'open', stepIndex: 1 }),
  frame('open-0', { screenId: 'List', flowId: 'open', stepIndex: 0 }),
  frame('list', { screenId: 'List', stateId: 'default' }),
];

test('frames are grouped by screen, in the order of the map', () => {
  const groups = groupByScreen(frames, map);
  assert.deepEqual(groups.map((g) => g.id), ['List', 'Detail', 'Menu']);
  assert.deepEqual(groups.map((g) => g.title), ['List', 'Detail', 'Menu']);
});

test('inside a screen: states in map order, then flow steps in order', () => {
  const groups = groupByScreen(frames, map);
  assert.deepEqual(groups[0]?.frames.map((f) => f.id), ['list', 'list-empty', 'open-0', 'open-2']);
  assert.deepEqual(groups[1]?.frames.map((f) => f.id), ['detail', 'open-1']);
});

test('screens the map does not know come last, by id', () => {
  const extra = [...frames, frame('z', { screenId: 'Zed' }), frame('a', { screenId: 'Alpha' })];
  assert.deepEqual(groupByScreen(extra, map).map((g) => g.id), ['List', 'Detail', 'Menu', 'Alpha', 'Zed']);
  assert.deepEqual(groupByScreen(extra, undefined).map((g) => g.id), ['Alpha', 'Detail', 'List', 'Menu', 'Zed']);
});

test('the grid places every frame once, at its size in points, without overlap', () => {
  const layout = gridLayout({ frames, map });
  assert.equal(layout.view, 'grid');
  assert.equal(layout.frames.length, frames.length);
  for (const p of layout.frames) {
    assert.equal(p.width, 402);
    assert.equal(p.height, p.frame.id === 'detail' ? 3862 / 3 : 874);
  }
  for (const a of layout.frames) {
    for (const b of layout.frames) {
      if (a !== b) assert.ok(!intersects(a, b), `${a.frame.id} overlaps ${b.frame.id}`);
    }
  }
});

test('the grid leaves its gaps: between frames, between screens, and above every row', () => {
  const layout = gridLayout({ frames, map });
  const at = (id: string) => layout.frames.find((p) => p.frame.id === id)!;
  assert.equal(at('list-empty').x - (at('list').x + at('list').width), GRID.frameGap);
  for (const group of layout.groups) {
    const cells = layout.frames.filter(p => p.groupId === group.id);
    const rows = [...new Set(cells.map(p => p.y))].sort((a, b) => a - b);
    for (let i = 1; i < rows.length; i++) {
      const bottom = Math.max(...cells.filter(p => p.y === rows[i - 1]).map(p => p.y + p.height));
      assert.equal(rows[i]! - bottom, GRID.stackGap, 'rows of screens inside one group');
    }
  }
  assert.equal(layout.headroom, GRID.rowGap);
  const [first, second] = layout.groups;
  if (first && second && first.y === second.y) assert.equal(second.x - (first.x + first.width), GRID.groupGap);
});

test('large native sections wrap screens in pairs and filtering retains their positions', () => {
  const screens = Array.from({length:20}, (_,i) => ({id:`S${i}`,title:`Screen ${i}`,layout:{section:i<10?'Browse':'Settings'},states:[{id:'default',title:'Default'}]}));
  const map = {version:1 as const,app:{name:'Native'},screens,flows:[],transitions:[]};
  const frames = screens.map(s=>frame(s.id,{screenId:s.id,stateId:'default'}));
  const layout = gridLayout({frames,map});
  assert.equal(layout.sections?.length,2);
  assert.equal(layout.frames.length,20);
  assert.equal(new Set(layout.groups.slice(0,10).map(g=>g.x)).size,2);
  for(const a of layout.groups)for(const b of layout.groups)if(a!==b)assert(!intersects(a,b));
  const filtered=gridLayout({frames:[frames[9]!],known:frames,map});
  assert.deepEqual(filtered.frames[0],layout.frames.find(p=>p.frame.id===frames[9]!.id));
});

test('bounds enclose every frame and start at the origin', () => {
  const layout = gridLayout({ frames, map });
  assert.equal(layout.bounds.x, 0);
  assert.equal(layout.bounds.y, 0);
  assert.equal(layout.bounds.width, Math.max(...layout.frames.map((p) => p.x + p.width)));
  assert.equal(layout.bounds.height, Math.max(...layout.frames.map((p) => p.y + p.height)));
});

test('groups know their frames and their box', () => {
  const layout = gridLayout({ frames, map });
  const list = layout.groups.find((g) => g.id === 'List')!;
  assert.deepEqual(list.frameIds, ['list', 'list-empty', 'open-0', 'open-2']);
  assert.equal(list.width, 402 * 3 + GRID.frameGap * 2);
  for (const p of layout.frames.filter((f) => f.groupId === 'List')) {
    assert.ok(p.x >= list.x && p.x + p.width <= list.x + list.width);
  }
});

test('the same frames in another order give the same layout', () => {
  const a = gridLayout({ frames, map });
  const b = gridLayout({ frames: [...frames].reverse(), map });
  assert.deepEqual(
    a.frames.map((p) => [p.frame.id, p.x, p.y]),
    b.frames.map((p) => [p.frame.id, p.x, p.y]),
  );
});

test('many screens wrap into rows, and a screen is never split across rows', () => {
  const many = Array.from({ length: 40 }, (_, i) => [
    frame(`s${i}-a`, { screenId: `S${String(i).padStart(2, '0')}`, stateId: 'a' }),
    frame(`s${i}-b`, { screenId: `S${String(i).padStart(2, '0')}`, stateId: 'b' }),
  ]).flat();
  const layout = gridLayout({ frames: many, map: undefined });
  const rows = new Set(layout.frames.map((p) => p.y));
  assert.ok(rows.size > 2 && rows.size < 20, `${rows.size} rows`);
  for (const group of layout.groups) {
    const ys = new Set(layout.frames.filter((p) => p.groupId === group.id).map((p) => p.y));
    assert.equal(ys.size, 1);
  }
  const ratio = layout.bounds.width / layout.bounds.height;
  assert.ok(ratio > 1 && ratio < 3.5, `aspect ${ratio}`);
});

test('no frames gives an empty layout', () => {
  const layout = gridLayout({ frames: [], map });
  assert.deepEqual(layout.frames, []);
  assert.deepEqual(layout.bounds, { x: 0, y: 0, width: 0, height: 0 });
});

test('the available layouts include full pages', () => {
  assert.deepEqual(Object.keys(layouts), ['grid', 'full', 'flows']);
});

test('a first look shows everything when the stills stay readable', () => {
  const layout = gridLayout({ frames, map });
  const insets = { top: 100, right: 40, bottom: 40, left: 40 };
  const v = firstLook(layout, { width: 2400, height: 1400 }, insets);
  assert.ok(402 * v.k >= MIN_FIRST_LOOK);
  assert.ok(layout.bounds.width * v.k <= 2400 - 80 + 1e-6);
  assert.ok(layout.bounds.height * v.k <= 1400 - 140 + 1e-6);
});

test('a first look on a phone starts at the top left with stills large enough to read', () => {
  const layout = gridLayout({ frames, map });
  const insets = { top: 100, right: 16, bottom: 24, left: 16 };
  const v = firstLook(layout, { width: 375, height: 812 }, insets);
  assert.ok(402 * v.k >= MIN_FIRST_LOOK, `frame is ${402 * v.k} px wide`);
  assert.equal(v.x, insets.left);
  assert.equal(v.y, insets.top);
});

test('a first look on a phone centres what changed last, when that is not the top left', () => {
  const versioned = frames.map((f) => ({ ...f, versionId: f.id === 'detail' ? 'v2' : 'v1' }));
  const layout = gridLayout({ frames: versioned, map });
  const latest = latestChange(layout, ['v1', 'v2']);
  assert.equal(latest?.frame.id, 'detail');
  const size = { width: 375, height: 812 }, insets = { top: 100, right: 16, bottom: 24, left: 16 };
  const v = firstLook(layout, size, insets, latest);
  const centre = (latest!.x + latest!.width / 2) * v.k + v.x;
  assert.ok(Math.abs(centre - (16 + 375 - 16) / 2) < 1e-6, 'centred across');
  assert.equal(latestChange(layout, ['v1']), layout.frames[0], 'one version: the top left');
});

test('a first look on a wide page starts left of the first section, so its outline and name show whole', () => {
  const layout = { ...gridLayout({ frames, map }), sections: [{ id: 's', title: 'Money', x: 0, y: 0, width: 2000, height: 1000 }] };
  const insets = { top: 80, right: 40, bottom: 40, left: 40 };
  const v = firstLook(layout, { width: 1440, height: 900 }, insets);
  assert.ok(Math.abs(v.x - (insets.left + 2 * GRID.frameGap * v.k)) < 1e-6);
  assert.equal(firstLook(layout, { width: 375, height: 812 }, { top: 100, right: 16, bottom: 24, left: 16 }).x, 16, 'a phone keeps its frames flush');
});

test('a first look that would cut the canvas just past its edge starts at the edge, with what changed still in view', () => {
  const versioned = frames.map((f) => ({ ...f, versionId: f.id === 'detail' ? 'v2' : 'v1' }));
  const layout = gridLayout({ frames: versioned, map });
  const latest = latestChange(layout, ['v1', 'v2'])!;
  const size = { width: 1440, height: 900 }, insets = { top: 80, right: 40, bottom: 40, left: 40 };
  const v = firstLook(layout, size, insets, latest);
  assert.ok(layout.bounds.x * v.k + v.x >= insets.left - 1e-6, 'nothing cut on the left');
  assert.ok(layout.bounds.y * v.k + v.y >= insets.top - 1e-6, 'nothing cut at the top');
  assert.ok((latest.x + latest.width) * v.k + v.x <= size.width - insets.right + 1e-6, 'what changed is in view');
});

test('web states align by viewport and wrap variants into rows without enormous horizontal strips',()=>{
 const states=Array.from({length:12},(_,i)=>[1280,390].map(width=>({id:`s${i}-${width}`,title:`State ${i}`,web:{path:`/?state=${i}`,viewport:{width,height:800}}}))).flat();
 const webMap={version:1 as const,app:{name:'Test'},screens:[{id:'Web',title:'Web',states}],flows:[],transitions:[]};
 const webFrames=states.map(s=>frame(s.id,{screenId:'Web',stateId:s.id},{source:'web',web:s.web,image:{hash:'a',...s.web.viewport,scale:1}}));
 const layout=gridLayout({frames:webFrames,map:webMap});assert.equal(layout.frames.length,24);assert.equal(layout.groups[0]!.width,1280+GRID.webGap+390);
 const desktop=layout.frames.filter(f=>f.width===1280),mobile=layout.frames.filter(f=>f.width===390);
 assert.equal(new Set(desktop.map(f=>f.x)).size,1);assert.equal(new Set(mobile.map(f=>f.x)).size,1);assert.equal(new Set(desktop.map(f=>f.y)).size,12);
 for(const a of layout.frames)for(const b of layout.frames)if(a!==b)assert(!intersects(a,b));
 const filtered=gridLayout({frames:[webFrames[20]!],known:webFrames,map:webMap});assert.deepEqual(filtered.frames[0],layout.frames.find(f=>f.frame.id===webFrames[20]!.id));
});

test('a newer picture of the same screen keeps its place’s key: an exact still after its preview, the next version', () => {
  const subject = { screenId: 'List', stateId: 'default' };
  const preview = frame('list', subject, { sizePreview: true });
  const exact = frame('exact', subject);
  const before = gridLayout({ frames: [preview], map }).frames[0]!;
  const after = gridLayout({ frames: [exact], map }).frames[0]!;
  assert.equal(before.key, after.key, 'what is selected and how far it is scrolled stay');
  assert.deepEqual([before.x, before.y, before.width, before.height], [after.x, after.y, after.width, after.height], 'nothing moves');
});
