// Device groups in the screen map: the agent keeps them, the map's check holds them to known families and sizes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IPHONE_SIZES, mapSizes, MAX_PICTURES, parseClientMessage, subjectKey, validateMap, type ScreenMap } from '../src/index.ts';

const base = { version: 1, app: { name: 'App' }, screens: [{ id: 'Home', title: 'Home', states: [{ id: 'list', title: 'List' }] }], transitions: [], flows: [] };
const withDevices = (devices: unknown) => ({ ...base, app: { ...base.app, devices } });

test('device groups: iPhone with all or some named sizes, and the Duo; anything else is said plainly', () => {
  assert.deepEqual(validateMap(withDevices([{ family: 'iphone' }, { family: 'duo' }])), []);
  assert.deepEqual(validateMap(withDevices([{ family: 'iphone', sizes: ['iPhone SE 3', 'iPhone 18 Pro Max'] }])), []);
  assert.match(validateMap(withDevices([{ family: 'ipad' }])).join(), /device groups once each/);
  assert.match(validateMap(withDevices([{ family: 'iphone' }, { family: 'iphone' }])).join(), /once each/);
  assert.match(validateMap(withDevices([{ family: 'iphone', sizes: ['iPhone 6'] }])).join(), /named from iPhone SE 3/);
  assert.match(validateMap(withDevices([{ family: 'duo', sizes: ['x'] }])).join(), /no sizes to choose/);
});

test('the sizes a map asks for: every iPhone size when it names none, none without an iPhone group', () => {
  assert.equal(mapSizes(base as ScreenMap).length, IPHONE_SIZES.length);
  assert.deepEqual(mapSizes(withDevices([{ family: 'iphone', sizes: ['iPhone 18 Pro Max', 'iPhone SE 3'] }]) as ScreenMap).map((s) => s.name), ['iPhone SE 3', 'iPhone 18 Pro Max']);
  assert.deepEqual(mapSizes(withDevices([{ family: 'duo' }]) as ScreenMap), []);
});

test('a size is part of what a picture shows; without one the key is as before', () => {
  assert.equal(subjectKey({ screenId: 'Home', stateId: 'list' }), 'screen:Home/list');
  assert.equal(subjectKey({ screenId: 'Home', stateId: 'list', appearance: 'dark', size: 'iPhone SE 3' }), 'dark:screen:Home/list@iPhone SE 3');
});

test('what is in view reaches the daemon only as a short list of keys', () => {
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'inView', laneId: 'lane_1', keys: ['screen:Home/list'] })), { t: 'inView', laneId: 'lane_1', keys: ['screen:Home/list'] });
  assert.equal(parseClientMessage(JSON.stringify({ t: 'inView', laneId: 'lane_1', keys: [1] })), null);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'inView', laneId: 'lane_1', keys: Array(501).fill('k') })), null);
});

test('a map that asks for too many pictures per change is turned away, plainly', () => {
  const states = Array.from({ length: 160 }, (_, i) => ({ id: `s${i}`, title: `S${i}`, preview: { file: 'App/A.swift', name: `S${i}` } }));
  const big = { version: 1, app: { name: 'A', devices: [{ family: 'iphone' }, { family: 'duo' }] }, screens: [{ id: 'A', title: 'A', states }], transitions: [], flows: [] };
  const problems = validateMap(big);
  assert.ok(problems.some((p) => p.includes(`At most ${MAX_PICTURES}`)), problems.join('\n'));
  assert.deepEqual(validateMap({ ...big, screens: [{ id: 'A', title: 'A', states: states.slice(0, 10) }] }), []);
});
