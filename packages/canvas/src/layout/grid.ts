// Grid: every current frame, grouped by screen in the order of the map. Pure.
// Within a screen: its states in map order, then the flow steps that land on it, in flow order.
import type { Frame, ScreenMap } from '@avec/protocol';
import { SIZE_ORDER, sizeOf, subjectKey, screenSections } from '@avec/protocol';
import { frameSize, placeKey, type Layout, type LayoutFn, type PlacedFrame, type PlacedGroup } from './types.ts';

export const GRID = {
  /** Between frames of one screen. */
  frameGap: 88,
  /** Between the viewports of one web page (desktop, mobile), which share a card: the card's own room round them. */
  webGap: 28,
  /** Between one web page's viewports and the next state's (a different row): clearly apart, so they are not read as one screen. */
  webRowGap: 120,
  /** Between screens on a row. */
  groupGap: 264,
  /** Between rows. Holds the screen name and the frame's own lines. */
  rowGap: 380,
  /** Between rows of screens inside one group (picture to picture): room for the next row's card head and the last row's card foot. */
  stackGap: 160,
  /** The band above a section's first row of groups, for its heading and the first containers' tops. */
  sectionHead: 340,
  /** Between the left edges of two flows side by side, less their widths: room for both outlines (two gaps each) and a gap between. */
  sectionColGap: 728,
  /** Between one section and the next. */
  sectionGap: 460,
  /** Width over height the whole grid aims for. */
  aspect: 2,
} as const;

export const OTHER_GROUP = '~other';

interface Group {
  id: string;
  title: string;
  frames: Frame[];
}

/** Sort key of a frame inside its screen. */
function orderInScreen(frame: Frame, map: ScreenMap | undefined): [number, number, number, string] {
  const s = frame.subject;
  if (s.flowId !== undefined) {
    const flow = map?.flows.findIndex((f) => f.id === s.flowId) ?? -1;
    return [1, flow < 0 ? Number.MAX_SAFE_INTEGER : flow, s.stepIndex ?? 0, `${s.appearance === 'dark' ? 1 : 0}:${subjectKey(s)}`];
  }
  const states = map?.screens.find((screen) => screen.id === s.screenId)?.states ?? [];
  const state = states.findIndex((st) => st.id === s.stateId);
  return [0, state < 0 ? Number.MAX_SAFE_INTEGER : state, s.appearance === 'dark' ? 1 : 0, subjectKey(s)];
}

function compare(a: readonly (number | string)[], b: readonly (number | string)[]): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** Frames per screen, screens in map order, then screens the map does not know, by id. */
export function groupByScreen(frames: readonly Frame[], map: ScreenMap | undefined): Group[] {
  const byScreen = new Map<string, Frame[]>();
  for (const frame of frames) {
    const list = byScreen.get(frame.subject.screenId);
    if (list) list.push(frame);
    else byScreen.set(frame.subject.screenId, [frame]);
  }
  const groups: Group[] = [];
  for (const screen of map ? screenSections(map).flatMap(section=>section.screens) : []) {
    const list = byScreen.get(screen.id);
    if (!list) continue;
    groups.push({ id: screen.id, title: screen.title, frames: list });
    byScreen.delete(screen.id);
  }
  for (const id of [...byScreen.keys()].sort()) {
    groups.push({ id, title: id, frames: byScreen.get(id)! });
  }
  for (const group of groups) {
    const keyed = group.frames.map((frame) => ({ frame, key: orderInScreen(frame, map) }));
    keyed.sort((a, b) => compare(a.key, b.key));
    group.frames = keyed.map((k) => k.frame);
  }
  return groups;
}

const legacyGrid: LayoutFn = ({ frames, map }) => {
  const groups = groupByScreen(frames, map);
  const layout: Layout = { view: 'grid', frames: [], groups: [], connectors: [], missing: [], bounds: { x: 0, y: 0, width: 0, height: 0 }, headroom: GRID.rowGap };
  if (groups.length === 0) return layout;

  // Measure each screen's group as one unbreakable run of frames.
  const sized = groups.map((group) => {
    const sizes = group.frames.map(frameSize);
    const width = sizes.reduce((sum, s) => sum + s.width, 0) + GRID.frameGap * (sizes.length - 1);
    const height = Math.max(...sizes.map((s) => s.height));
    return { group, sizes, width, height };
  });

  // Pick a row width that makes the whole grid roughly `aspect` wide for its height.
  const area = sized.reduce((sum, g) => sum + (g.width + GRID.groupGap) * (g.height + GRID.rowGap), 0);
  const widest = Math.max(...sized.map((g) => g.width));
  const rowWidth = Math.max(widest, Math.sqrt(area * GRID.aspect));

  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let right = 0;
  for (const g of sized) {
    if (x > 0 && x + g.width > rowWidth) {
      x = 0;
      y += rowHeight + GRID.rowGap;
      rowHeight = 0;
    }
    const placed: PlacedGroup = { id: g.group.id, title: g.group.title, x, y, width: g.width, height: g.height, frameIds: [] };
    let fx = x;
    g.group.frames.forEach((frame, i) => {
      const size = g.sizes[i]!;
      const pf: PlacedFrame = { key: placeKey(frame), frame, groupId: g.group.id, x: fx, y, width: size.width, height: size.height };
      layout.frames.push(pf);
      placed.frameIds.push(frame.id);
      fx += size.width + GRID.frameGap;
    });
    layout.groups.push(placed);
    right = Math.max(right, x + g.width);
    rowHeight = Math.max(rowHeight, g.height);
    x += g.width + GRID.groupGap;
  }
  layout.bounds = { x: 0, y: 0, width: right, height: y + rowHeight };
  return layout;
};

/** A screen's web states form a viewport matrix; native states wrap in a bounded three-column grid. */
function screenCells(group: Group, map: ScreenMap): { frame:Frame; x:number; y:number; width:number; height:number }[] {
  const screen=map.screens.find(s=>s.id===group.id);
  const web=group.frames.some(f=>f.web || screen?.states.find(s=>s.id===f.subject.stateId)?.web);
  const cells:ReturnType<typeof screenCells>=[];
  if(!web && group.frames.some(f=>f.subject.size)) return sizeCells(group);
  if(!web) {
    const columns=Math.min(3,group.frames.length), widths=Array.from({length:columns},(_,i)=>Math.max(...group.frames.filter((_,j)=>j%columns===i).map(f=>frameSize(f).width)));
    let y=0;
    for(let row=0;row<group.frames.length;row+=columns) {
      let x=0, height=0;
      for(let c=0;c<columns;c++) {const frame=group.frames[row+c];if(!frame)break;const size=frameSize(frame);cells.push({frame,x,y,...size});x+=widths[c]!+GRID.frameGap;height=Math.max(height,size.height);}
      y+=height+GRID.stackGap;
    }
    return cells;
  }
  const recipe=(f:Frame)=>f.web ?? screen?.states.find(s=>s.id===f.subject.stateId)?.web;
  const dimensions=[...new Set(group.frames.map(f=>{const v=recipe(f)?.viewport ?? frameSize(f);return `${v.width}x${v.height}`;}))].sort((a,b)=>Number(b.split('x')[0])-Number(a.split('x')[0])||Number(b.split('x')[1])-Number(a.split('x')[1]));
  const rows=new Map<string,Frame[]>();
  for(const f of group.frames) {const r=recipe(f);const key=r ? JSON.stringify([r.path,r.ready,r.steps]) : subjectKey(f.subject);const row=rows.get(key)??[];row.push(f);rows.set(key,row);}
  let y=0;
  for(const row of rows.values()) for(let start=0;start<dimensions.length;start+=3) {
    const keys=dimensions.slice(start,start+3), pending=[...row];
    // Duplicate recipes at the same viewport remain separate states, never overlapping.
    while(keys.some(key=>pending.some(f=>{const v=recipe(f)?.viewport??frameSize(f);return key===`${v.width}x${v.height}`;}))) {
      let x=0,height=0;
      for(const key of keys) {
        const index=pending.findIndex(f=>{const v=recipe(f)?.viewport??frameSize(f);return key===`${v.width}x${v.height}`;});
        const columnWidth=Math.max(Number(key.split('x')[0]),...group.frames.filter(f=>{const v=recipe(f)?.viewport??frameSize(f);return key===`${v.width}x${v.height}`;}).map(f=>frameSize(f).width));
        if(index>=0) {const f=pending.splice(index,1)[0]!,size=frameSize(f);cells.push({frame:f,x,y,...size});height=Math.max(height,size.height);}
        x+=columnWidth+GRID.webGap;
      }
      y+=height+GRID.stackGap;
    }
  }
  return cells;
}

/**
 * A screen shown at several iPhone sizes: one row per state (and appearance), its sizes side by side from the
 * smallest, as a web page's viewports are. A size missing from a row leaves its column empty, so sizes line up.
 */
function sizeCells(group: Group): { frame:Frame; x:number; y:number; width:number; height:number }[] {
  const order=(f:Frame)=>{const name=sizeOf(f);const i=name?SIZE_ORDER.indexOf(name):-1;return i<0?SIZE_ORDER.length:i;};
  const columns=[...new Set(group.frames.map(order))].sort((a,b)=>a-b);
  const widths=columns.map(c=>Math.max(...group.frames.filter(f=>order(f)===c).map(f=>frameSize(f).width)));
  const rows=new Map<string,Frame[]>();
  for(const f of group.frames){const key=subjectKey({...f.subject,size:undefined});rows.set(key,[...(rows.get(key)??[]),f]);}
  const cells:ReturnType<typeof sizeCells>=[];
  let y=0;
  for(const row of rows.values()){
    let x=0,height=0;
    columns.forEach((c,i)=>{const f=row.find(r=>order(r)===c);if(f){const size=frameSize(f);cells.push({frame:f,x,y,...size});height=Math.max(height,size.height);}x+=widths[i]!+GRID.webGap;});
    y+=height+GRID.stackGap;
  }
  return cells;
}

export const gridLayout: LayoutFn = ({frames,map,known}) => {
  if(!map) return legacyGrid({frames,map});
  if(!frames.length) return {view:'grid',frames:[],groups:[],sections:[],connectors:[],missing:[],bounds:{x:0,y:0,width:0,height:0},headroom:GRID.rowGap};
  // Measure the complete catalog so filtering and asynchronous captures do not repack unrelated screens.
  const universe=[...(known ?? frames)];const have=new Set(universe.map(f=>f.id));for(const f of frames)if(!have.has(f.id))universe.push(f);
  const groups=groupByScreen(universe,map), byId=new Map(groups.map(g=>[g.id,g]));
  const sections=screenSections(map).map(section=>({...section,groups:section.screens.flatMap(s=>byId.has(s.id)?[byId.get(s.id)!]:[])}));
  const mapped=new Set(map.screens.map(s=>s.id)),other=groups.filter(g=>!mapped.has(g.id));
  if(other.length)sections.push({id:'other',title:'Other screens',screens:[],groups:other});
  const measured=sections.filter(s=>s.groups.length).map(section=>{
    const groups = section.groups.map(group => {
      const cells = screenCells(group, map);
      return { group, cells, x: 0, y: 0,
        width: Math.max(...cells.map(c => c.x + c.width)),
        height: Math.max(...cells.map(c => c.y + c.height)) };
    });
    const widths = [0, 0];
    groups.forEach((g, i) => { widths[i % 2] = Math.max(widths[i % 2]!, g.width); });
    // Screen chrome stays readable as zoom changes; leave a separate band for the section heading.
    let y = GRID.sectionHead;
    for (let i = 0; i < groups.length; i += 2) {
      const row = groups.slice(i, i + 2);
      row.forEach((g, col) => { g.x = col ? widths[0]! + GRID.groupGap : 0; g.y = y; });
      y += Math.max(...row.map(g => g.height)) + GRID.rowGap;
    }
    return {section, groups, width: Math.max(...groups.map(g => g.x + g.width)), height: y - GRID.rowGap};
  });
  const area = measured.reduce((sum, s) => sum + (s.width + GRID.sectionColGap) * (s.height + GRID.sectionGap), 0);
  const widest = Math.max(...measured.map(s => s.width));
  const columns = Math.max(1, Math.min(4, measured.length, Math.round(Math.sqrt(area * GRID.aspect) / (widest + GRID.sectionColGap))));
  const colWidths = Array<number>(columns).fill(0);
  measured.forEach((s,i)=>{colWidths[i%columns]=Math.max(colWidths[i%columns]!,s.width);});
  const ys=Array<number>(columns).fill(0),visible=new Set(frames.map(f=>f.id));
  const layout:Layout={view:'grid',frames:[],groups:[],sections:[],connectors:[],missing:[],bounds:{x:0,y:0,width:0,height:0},headroom:GRID.rowGap};
  measured.forEach((s,i)=>{
    const col=i%columns,x=colWidths.slice(0,col).reduce((sum,w)=>sum+w+GRID.sectionColGap,0),y=ys[col]!;
    const sectionFrames=s.groups.flatMap(g=>g.group.frames).filter(f=>visible.has(f.id));
    if(sectionFrames.length)layout.sections!.push({id:s.section.id,title:s.section.title,x,y,width:s.width,height:s.height});
    for(const g of s.groups) {
      const shown=g.cells.filter(c=>visible.has(c.frame.id));if(!shown.length)continue;
      layout.groups.push({id:g.group.id,title:g.group.title,x:x+g.x,y:y+g.y,width:g.width,height:g.height,frameIds:shown.map(c=>c.frame.id)});
      for(const c of shown)layout.frames.push({key:placeKey(c.frame),frame:c.frame,groupId:g.group.id,x:x+g.x+c.x,y:y+g.y+c.y,width:c.width,height:c.height});
    }
    ys[col]=y+s.height+GRID.sectionGap;
  });
  layout.bounds={x:0,y:0,width:Math.max(...layout.frames.map(f=>f.x+f.width)),height:Math.max(...layout.frames.map(f=>f.y+f.height))};
  return layout;
};
