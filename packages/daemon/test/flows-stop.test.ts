// When a newer version waits, the running round finishes the still it is taking but walks no further: flows are
// walked only for the newest version (docs/FAST-CAPTURE.md, "Rounds from a copy").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ScreenMap } from '@avec/protocol';
import { walkFlow } from '../src/capture/flows.ts';
import type { Simulator } from '../src/capture/simulator.ts';

const region = (id: string) => ({ identifier: id, label: id, frame: { x: 0, y: 0, width: 100, height: 40 } });
const map = { app: { bundleId: 'com.example.app' }, screens: [{ id: 'Home', title: 'Home', states: [] }, { id: 'Next', title: 'Next', states: [] }, { id: 'Last', title: 'Last', states: [] }] } as unknown as ScreenMap;
const flow = { id: 'f', title: 'Flow', steps: [{ screen: 'Home' }, { screen: 'Next', tap: 'go' }, { screen: 'Last', tap: 'on' }] } as never;

function sim() {
  let screen = 'home';
  const taps: string[] = [];
  const s = {
    port: 4000,
    async launch() { screen = 'home'; },
    async capture() { return { png: Buffer.alloc(0), screen: { width: 400, height: 800 }, regions: [region(screen === 'home' ? 'go' : screen === 'next' ? 'on' : 'done')] }; },
    async tap() { taps.push(screen); screen = screen === 'home' ? 'next' : 'last'; },
    async repairInput() { return false; },
    async ready() {},
  } as unknown as Simulator;
  return { s, taps };
}

test('a flow walks every step while no newer version waits', async () => {
  const { s, taps } = sim();
  const steps = await walkFlow(s, map, flow, undefined, () => false);
  assert.equal(steps.length, 3);
  assert.equal(taps.length, 2);
});

test('once a newer version waits, the walk ends after the step it is on', async () => {
  const { s, taps } = sim();
  const steps = await walkFlow(s, map, flow, undefined, () => true);
  assert.equal(steps.length, 1, 'the step it was on is kept');
  assert.equal(taps.length, 0, 'no further step is walked');
});
