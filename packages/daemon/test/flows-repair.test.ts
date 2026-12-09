// A tap that changed nothing because the Device Hub had cut input: after the repair, serve-sim is attached again before
// the flow is replayed, so the replay never reads the screen through a server that is gone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ScreenMap } from '@avec/protocol';
import { walkFlow } from '../src/capture/flows.ts';
import type { Simulator } from '../src/capture/simulator.ts';

test('a flow replayed after an input repair reattaches serve-sim first', async () => {
  const calls: string[] = [];
  let port = 4000, cut = true, screen = 'home';
  const region = (id: string) => ({ identifier: id, label: id, frame: { x: 0, y: 0, width: 100, height: 40 } });
  const sim = {
    get port() { return port; },
    async launch() { calls.push('launch'); screen = 'home'; },
    async capture() {
      if (!port) throw new Error('read through port 0');
      calls.push(`capture:${screen}`);
      return { png: Buffer.alloc(0), screen: { width: 400, height: 800 }, regions: [region(screen === 'home' ? 'go' : 'done')] };
    },
    async tap() { calls.push('tap'); if (!cut) screen = 'next'; },
    async repairInput() { if (!cut) return false; cut = false; port = 0; calls.push('repair'); return true; },
    async ready() { calls.push('ready'); port = 4001; },
    mine: () => true,
  } as unknown as Simulator;
  const map = { app: { bundleId: 'com.example.app' }, screens: [{ id: 'Home', title: 'Home', states: [] }, { id: 'Next', title: 'Next', states: [] }] } as unknown as ScreenMap;
  const steps = await walkFlow(sim, map, { id: 'f', title: 'Flow', steps: [{ screen: 'Home' }, { screen: 'Next', tap: 'go' }] } as never);
  assert.equal(steps.at(-1)?.problem, undefined, 'the replay reached the next screen');
  assert.deepEqual(calls.slice(calls.indexOf('repair'), calls.indexOf('repair') + 3), ['repair', 'ready', 'launch'], 'attached again before the replay');
});

test('input is never repaired on a simulator that is not Avec’s own (the person’s is left alone)', async () => {
  let repaired = false;
  const region = (id: string) => ({ identifier: id, label: id, frame: { x: 0, y: 0, width: 100, height: 40 } });
  const sim = {
    port: 4000,
    async launch() {},
    async capture() { return { png: Buffer.alloc(0), screen: { width: 400, height: 800 }, regions: [region('go')] }; },
    async tap() {},
    async repairInput() { repaired = true; return true; },
    async ready() {},
    mine: () => false,
  } as unknown as Simulator;
  const map = { app: { bundleId: 'com.example.app' }, screens: [{ id: 'Home', title: 'Home', states: [] }, { id: 'Next', title: 'Next', states: [] }] } as unknown as ScreenMap;
  await walkFlow(sim, map, { id: 'f', title: 'Flow', steps: [{ screen: 'Home' }, { screen: 'Next', tap: 'go' }] } as never);
  assert.equal(repaired, false);
});
