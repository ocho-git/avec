// When a newer version waits, the running round finishes the still it is taking but walks no further: flows are
// walked only for the newest version (docs/FAST-CAPTURE.md, "Rounds from a copy").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ScreenMap } from '@avec/protocol';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { captureFlows, walkFlow } from '../src/capture/flows.ts';
import { Store } from '../src/store.ts';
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
    mine: () => true,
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
  assert.equal(steps.stopped, true, 'said to be stopped');
  assert.equal(taps.length, 0, 'no further step is walked');
});

test('a flow stopped for a newer version files none of its steps: a row never mixes two versions', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-flow-stop-')), store = new Store(home);
  const png = await sharp({ create: { width: 100, height: 200, channels: 3, background: '#fff' } }).png().toBuffer();
  let screen = 'home';
  const sim = {
    udid: 'fake', queue: { run: async (fn: () => Promise<unknown>) => fn() }, ready: async () => {},
    simctl: async () => ({ stdout: 'light', stderr: '' }), launch: async () => { screen = 'home'; },
    capture: async () => { const regions = [region(screen === 'home' ? 'go' : 'on')]; return { png, screen: { width: 100, height: 200 }, regions, elements: regions }; },
    tap: async () => { screen = screen === 'home' ? 'next' : 'last'; }, repairInput: async () => false, mine: () => true,
  };
  const lane = { id: 'lane_f', title: 'F', platform: 'ios' as const, repoRoot: home, branch: 'main', owner: 'p_local', createdAt: 0 };
  store.append({ kind: 'system' }, { type: 'lane.registered', lane });
  store.append({ kind: 'system' }, { type: 'version.created', version: { id: 'v_f', laneId: lane.id, n: 1, kind: 'turn', tree: 't', files: [], summary: '', createdAt: 0 } as never });
  const native = { ...map, version: 1, app: { name: 'F', bundleId: 'com.example.app', appearances: ['light'] }, transitions: [], flows: [flow, { ...(flow as object), id: 'g' }] } as unknown as ScreenMap;
  try {
    // A newer version comes while the first flow is on its first step.
    let asks = 0;
    const stopped = await captureFlows(store, lane, native, sim as never, undefined, 'v_f', () => ++asks > 1);
    assert.equal(stopped.frames.length, 0, 'nothing filed of the flow it was walking, and the next flow is not walked');
    // A newer version that comes after the last step of a flow: that flow is whole and filed.
    const whole = await captureFlows(store, lane, native, sim as never, undefined, 'v_f', () => false);
    assert.equal(whole.frames.length, 6);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});
