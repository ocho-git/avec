import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState, type Lane } from '@avec/protocol';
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
