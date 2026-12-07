import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState, subjectKey, type Lane } from '@avec/protocol';
import { Stills } from '../src/capture/stills.ts';
import { compareStills } from '../src/capture/diff.ts';
import type { Store } from '../src/store.ts';
const lane: Lane={id:'lane',title:'Test',platform:'ios',repoRoot:'/test',branch:'main',owner:'me',createdAt:0};

test('invalid screen geometry fails capture before saving or replacing a still', async () => {
  for (const width of [0,NaN,Infinity,-1]) {
    let writes=0;
    const store={state:emptyState(),putStill:async()=>{writes++;return {hash:'a',width:1206,height:2622};},append:()=>writes++} as unknown as Store;
    const stills=new Stills(store,lane,'v');
    stills.add({subject:{screenId:'IncidentDetail'},source:'preview',title:'Incident',png:Buffer.alloc(0),screen:{width,height:874},regions:[]});
    await assert.rejects(stills.done(),/valid screen size/);
    assert.equal(writes,0);
    assert.deepEqual(stills.frames,[]);
  }
});

test('diff rejects an invalid scale before reading images', async () => {
  for(const scale of [0,NaN,Infinity,-1]) await assert.rejects(compareStills('/missing','/missing',scale),/positive scale/);
});

test('a web page that did not change is still logged for the new version, so a web lane counts it as taken', async () => {
  for (const source of ['web', 'preview'] as const) {
    const state = emptyState();
    const subject = { screenId: 'Home', stateId: 'default', appearance: 'light' as const };
    const old = { id: 'f_old', laneId: lane.id, versionId: 'v1', subject, source, title: 'Home', image: { hash: 'same', width: 100, height: 200, scale: 1 }, regions: [], capturedAt: 1 };
    state.frames.f_old = old as never;
    state.current[lane.id] = { [subjectKey(subject)]: 'f_old' };
    const logged: unknown[] = [];
    const store = { state, putStill: async () => ({ hash: 'same', width: 100, height: 200 }), append: (_a: unknown, op: unknown) => { logged.push(op); return { seq: 1 }; } } as unknown as Store;
    const stills = new Stills(store, lane, 'v2');
    stills.add({ subject, source, title: 'Home', png: Buffer.alloc(0), screen: { width: 100, height: 200 }, regions: [] });
    await stills.done();
    if (source === 'web') assert.equal(stills.frames.length, 1, 'a web page: logged for v2');
    else assert.equal(stills.unchanged, 1, 'a native screen: kept from the version that changed it');
  }
});
