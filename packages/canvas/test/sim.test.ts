import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ScreenMap } from '@avec/protocol';
import { parsePlace } from '../src/model/place.ts';
import { canOpenLive, firstSimPlace, fitSimPlace, MoveGate, parseSimPlace, SIM_MIN, simPanelSize, touchAt } from '../src/model/sim.ts';

const screen = { left: 100, top: 50, width: 200, height: 400 };

test('a point on the picture is a touch as a share of the screen', () => {
  assert.deepEqual(touchAt('begin', { x: 150, y: 150 }, screen), { type: 'begin', x: 0.25, y: 0.25 });
  assert.equal(touchAt('begin', { x: 90, y: 150 }, screen), null, 'a press must start on the screen');
  assert.deepEqual(touchAt('move', { x: 400, y: -20 }, screen), { type: 'move', x: 1, y: 0 }, 'a drag off the screen is held at its edge');
  assert.equal(touchAt('begin', { x: 1, y: 1 }, { left: 0, top: 0, width: 0, height: 0 }), null);
});

test('moves go out no faster than the stream shows them, and the last one before the end', () => {
  const gate = new MoveGate(16);
  const m = (x: number) => ({ type: 'move' as const, x, y: 0.5 });
  assert.equal(gate.offer({ type: 'begin', x: 0, y: 0.5 }, 0).length, 1);
  assert.deepEqual(gate.offer(m(0.1), 5), [], 'too soon: waits');
  assert.deepEqual(gate.offer(m(0.2), 10), [], 'replaces the one waiting');
  assert.equal(gate.due(12), null, 'not yet');
  assert.deepEqual(gate.due(16), m(0.2), 'the newest waiting one, once its time has come');
  assert.deepEqual(gate.offer(m(0.3), 40), [m(0.3)]);
  gate.offer(m(0.4), 45);
  assert.deepEqual(gate.offer({ type: 'end', x: 0.4, y: 0.5 }, 46), [m(0.4), { type: 'end', x: 0.4, y: 0.5 }], 'a drag ends where the finger lifted');
});

test('the panel stays on the page, its head reachable, its screen in proportion', () => {
  const phone = { width: 402, height: 874 };
  const room = { left: 8, top: 52, width: 1424, height: 840 };
  const size = simPanelSize({ width: 200 }, phone);
  assert.equal(size.width, 220);
  assert.ok(Math.abs(size.height - (40 + 200 * (874 / 402) + 20)) < 1e-9);
  // Dragged off the right and the bottom: back on the page.
  const off = fitSimPlace({ open: true, x: 5000, y: 5000, width: 200 }, phone, room);
  const offSize = simPanelSize(off, phone);
  assert.equal(off.x + offSize.width <= room.left + room.width + 0.5, true);
  assert.equal(off.y + offSize.height <= room.top + room.height + 0.5, true);
  // Too large for the window: as tall as the room, no taller; never smaller than the least.
  const big = fitSimPlace({ open: true, x: 0, y: 0, width: 5000 }, phone, room);
  assert.ok(simPanelSize(big, phone).height <= room.height + 1);
  assert.equal(fitSimPlace({ open: true, x: 0, y: 0, width: 10 }, phone, room).width, SIM_MIN);
  // Its first place: on the right, below the bar.
  const first = firstSimPlace(phone, room);
  assert.equal(first.open, true);
  assert.ok(first.x > room.width / 2 && first.y >= room.top);
});

test('the panel\'s place is kept per viewer, and a broken one is dropped', () => {
  assert.deepEqual(parseSimPlace({ open: true, x: 10, y: 20, width: 240 }), { open: true, x: 10, y: 20, width: 240 });
  assert.equal(parseSimPlace({ x: 'a', y: 0, width: 1 }), undefined);
  assert.equal(parseSimPlace({ x: 0, y: 0, width: -3 }), undefined);
  const place = parsePlace(JSON.stringify({ view: 'grid', viewports: {}, sim: { open: false, x: 1, y: 2, width: 300 } }), ['grid', 'flows']);
  assert.deepEqual(place.sim, { open: false, x: 1, y: 2, width: 300 });
});

test('a state can be opened live when it has a preview and the app has a host for it', () => {
  const map = {
    version: 1,
    app: { name: 'T', previewHost: { scheme: 'Host', bundleId: 'b' } },
    screens: [{ id: 'Menu', title: 'Menu', states: [{ id: 'default', title: 'Default', preview: { file: 'M.swift', name: 'Default' } }, { id: 'none', title: 'None' }] }],
    transitions: [],
    flows: [],
  } as unknown as ScreenMap;
  assert.equal(canOpenLive(map, 'Menu', 'default'), true);
  assert.equal(canOpenLive(map, 'Menu', 'none'), false, 'no preview');
  assert.equal(canOpenLive(map, 'Menu', undefined), true, 'no state named: the first');
  assert.equal(canOpenLive({ ...map, app: { name: 'T' } } as ScreenMap, 'Menu', 'default'), false, 'no host');
  assert.equal(canOpenLive(undefined, 'Menu', 'default'), false);
});

test('keys go to the simulator by their code, never with Cmd or Ctrl, and Escape lets go instead', async () => {
  const { keyFor, HeldKeys } = await import('../src/model/sim.ts');
  const k = (code: string, more: Partial<{ metaKey: boolean; ctrlKey: boolean }> = {}) => ({ code, metaKey: false, ctrlKey: false, ...more });
  assert.deepEqual(keyFor(k('KeyA'), 'down'), { type: 'key', phase: 'down', code: 'KeyA' });
  assert.equal(keyFor(k('KeyC', { metaKey: true }), 'down'), null);
  assert.equal(keyFor(k('KeyV', { ctrlKey: true }), 'down'), null);
  assert.equal(keyFor(k('Escape'), 'down'), null);
  assert.equal(keyFor(k(''), 'down'), null);
  // A key held when focus leaves comes up there.
  const held = new HeldKeys();
  held.down('ShiftLeft');
  held.down('KeyA');
  assert.equal(held.up('KeyA'), true);
  assert.equal(held.up('KeyB'), false, 'never went down there: no up');
  assert.deepEqual(held.release(), [{ type: 'key', phase: 'up', code: 'ShiftLeft' }]);
  assert.deepEqual(held.release(), []);
});
