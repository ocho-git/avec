import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, emptyState } from '../src/state.ts';
import { repairFrameScale } from '../src/frame-geometry.ts';
import type { Frame } from '../src/records.ts';
const frame: Frame = {id:'before',laneId:'lane',versionId:'v',subject:{screenId:'IncidentDetail',stateId:'live'},source:'preview',title:'Incident',image:{hash:'a'.repeat(32),width:1206,height:2622,scale:3},regions:[],capturedAt:0};

test('incremental history repairs the old null scale without mutating the log or losing the image', () => {
  const state=emptyState();
  apply(state,{seq:1,at:0,actor:{kind:'system'},op:{type:'frame.captured',frame}});
  const broken = {...frame,id:'broken',image:{...frame.image,scale:null as unknown as number},change:{fromFrameId:'before',ratio:1,boxes:[{x:0,y:0,width:0,height:0}]}};
  apply(state,{seq:2,at:0,actor:{kind:'system'},op:{type:'frame.captured',frame:broken}});
  assert.equal(state.frames.broken!.image.scale,3);
  assert.equal(state.frames.broken!.image.hash,broken.image.hash);
  assert.equal(state.frames.broken!.change,undefined);
  assert.equal(broken.image.scale,null);
  assert.equal(state.seq,2);
});

test('invalid scales use viewport geometry, then compatible history, then safe pixel size', () => {
  for(const scale of [0,NaN,Infinity,-1,null,undefined]) {
    const bad={...frame,image:{...frame.image,scale:scale as number}};
    assert.equal(repairFrameScale(bad).image.scale,1);
    assert.equal(repairFrameScale({...bad,viewport:{width:603,height:1311}},frame).image.scale,2);
    assert.equal(repairFrameScale(bad,{...frame,laneId:'other'}).image.scale,1);
  }
  assert.equal(repairFrameScale(frame),frame,'valid captures stay unchanged');
});
