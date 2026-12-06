// Taking preview stills: one state that fails, or a host that dies while drawing, costs that state only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import type { ScreenMap } from '@avec/protocol';
import { capturePreviews } from '../src/capture/previews.ts';
import { Store } from '../src/store.ts';

test('one failing preview state is said and skipped; the others are taken and the host is not left running', async () => {
  const home = mkdtempSync(join(tmpdir(), 'avec-previews-'));
  const store = new Store(home);
  try {
    const png = await sharp({ create: { width: 100, height: 200, channels: 3, background: '#fff' } }).png().toBuffer();
    const regions = [{ identifier: 'Home.title', kind: 'StaticText', label: 'Hello', frame: { x: 10, y: 70, width: 80, height: 20 } }];
    let current = '';
    const calls: string[] = [];
    const sim = {
      udid: 'fake', queue: { run: async (fn: () => Promise<unknown>) => fn() }, ready: async () => {},
      simctl: async (...args: string[]) => {
        calls.push(args.join(' '));
        // The host crashed while drawing the third state.
        if (args[0] === 'spawn') return { stdout: current === 'Crash' ? 'PID\tStatus\tLabel\n1\t0\tUIKitApplication:com.apple.springboard' : 'PID\tStatus\tLabel\n2\t0\tUIKitApplication:test.host', stderr: '' };
        return { stdout: 'light', stderr: '' };
      },
      simctlWith: async (_env: object, ...args: string[]) => {
        current = args[args.indexOf('-previewName') + 1]!;
        if (current === 'Broken') throw new Error('The preview host could not be launched.');
      },
      tree: async () => ({ regions }),
      capture: async () => ({ png, screen: { width: 100, height: 200 }, regions, elements: regions }),
    };
    const lane = { id: 'lane_previews01', title: 'App', platform: 'ios' as const, repoRoot: home, branch: 'main', owner: 'p_local', createdAt: 0 };
    store.append({ kind: 'system' }, { type: 'lane.registered', lane });
    store.append({ kind: 'system' }, { type: 'version.created', version: { id: 'v_previews01', laneId: lane.id, n: 1, kind: 'turn', tree: 't', files: [], summary: 'x', createdAt: 0 } });
    const state = (id: string) => ({ id, title: id, preview: { file: 'App/Home.swift', name: id } });
    const map: ScreenMap = { version: 1, app: { name: 'App', appearances: ['light'], previewHost: { scheme: 'Host', bundleId: 'test.host' } }, screens: [{ id: 'Home', title: 'Home', states: [state('Good'), state('Broken'), state('Crash')] }], transitions: [], flows: [] };
    const result = await capturePreviews(store, lane, map, sim as never);
    assert.equal(result.frames.length, 1, 'the good state still has its still');
    assert.equal(result.problems.length, 2);
    assert.match(result.problems[0]!, /Home\/Broken: The preview host could not be launched/);
    assert.match(result.problems[1]!, /Home\/Crash: the preview host stopped/);
    assert.ok(calls.includes('terminate fake test.host'), 'the host is stopped at the end');
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
