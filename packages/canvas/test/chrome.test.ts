import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Version } from '@avec/protocol';
import { CHROME_HEIGHT, detailFor, frameLines, sourceLabel, stateLabel, stillName } from '../src/chrome.ts';
import { imageUrl, pickWidth } from '../src/images.ts';
import { frame, map } from './helpers.ts';

const version: Version = { id: 'v1', laneId: 'lane', n: 12, kind: 'turn', tree: 't', files: [], summary: '', createdAt: 0 };

test('a preview frame is named by its state and its source line', () => {
  const f = frame('x', { screenId: 'List', stateId: 'empty' }, { title: 'Empty list', sourceFile: 'App/Views/List.swift', sourceLine: 41 });
  assert.deepEqual(frameLines(f, map, 'v12.0', 'List'), {
    title: 'Empty list',
    state: 'Empty',
    source: 'List.swift:41',
    sourcePath: 'App/Views/List.swift:41',
    version: 'v12.0',
  });
});

test('a frame with the same name as its screen is called by its state instead', () => {
  const f = frame('x', { screenId: 'Menu', stateId: 'default' }, { title: 'Menu' });
  const lines = frameLines(f, map, undefined, 'Menu');
  assert.equal(lines.title, 'Default');
  assert.equal(lines.state, '');
  assert.equal(lines.version, '');
});

test('a flow step says which flow and which step, and how it was reached', () => {
  const f = frame('x', { screenId: 'Detail', flowId: 'open', stepIndex: 1 }, { title: 'Opened' });
  assert.equal(stateLabel(f, map), 'Open one · 2 of 3');
  assert.deepEqual(sourceLabel(f, map), { text: 'tap List.row.*', path: 'Reached by tapping List.row.*' });
  assert.equal(stateLabel(frame('y', { screenId: 'Detail', flowId: 'gone', stepIndex: 0 }), map), 'gone · step 1');
});

test('how much is said above a frame follows its width and the room above it', () => {
  assert.equal(detailFor(400), 'full');
  assert.equal(detailFor(120), 'title');
  assert.equal(detailFor(40), 'none');
  assert.equal(detailFor(400, CHROME_HEIGHT.full - 1), 'title');
  assert.equal(detailFor(400, CHROME_HEIGHT.title - 1), 'none');
});

test('the smallest copy that is not scaled up is asked for', () => {
  const image = { hash: 'h', width: 1206, height: 2622, scale: 3 };
  assert.equal(pickWidth(60, image), 160);
  assert.equal(pickWidth(160, image), 160);
  assert.equal(pickWidth(161, image), 320);
  assert.equal(pickWidth(600, image), 640);
  assert.equal(pickWidth(800, image), undefined);
  assert.equal(pickWidth(800, { ...image, width: 2560 }), 1280);
  assert.equal(pickWidth(5000, image), undefined);
  // A small image is never asked for at a size larger than it is.
  assert.equal(pickWidth(60, { ...image, width: 80 }), undefined);
  assert.equal(pickWidth(300, { ...image, width: 300 }), undefined);
});

test('image addresses match the daemon contract', () => {
  assert.equal(imageUrl('', 'abc'), '/images/abc');
  assert.equal(imageUrl('', 'abc', 320), '/images/abc?w=320');
  assert.equal(imageUrl('http://127.0.0.1:4747', 'abc', 160), 'http://127.0.0.1:4747/images/abc?w=160');
});

test('a title leaves off what its row or screen already says', () => {
  const m = {
    version: 1 as const, app: { name: 'T' }, transitions: [],
    screens: [{ id: 'Menu', title: 'Menu', states: [{ id: 'hidden', title: 'Police hidden' }] }],
    flows: [{ id: 'f', title: 'Save a place', steps: [{ screen: 'Menu' }, { screen: 'Menu', state: 'hidden', tap: 'Menu.x' }] }],
  };
  const preview = frame('p', { screenId: 'Menu', stateId: 'hidden' }, { title: 'Menu: Police hidden' });
  assert.deepEqual([frameLines(preview, m, undefined, 'Menu').title, frameLines(preview, m, undefined, 'Menu').state], ['Police hidden', '']);
  const step = frame('s', { screenId: 'Menu', stateId: 'hidden', flowId: 'f', stepIndex: 1 }, { title: 'Save a place: Menu' });
  // In Flows the row says the flow and the step: the frame says its screen and state.
  assert.deepEqual([frameLines(step, m, undefined, 'Menu', true).title, frameLines(step, m, undefined, 'Menu', true).state], ['Menu', 'Police hidden']);
  // In Grid it is under its screen, so it says which flow and step.
  assert.deepEqual([frameLines(step, m, undefined, 'Menu').title, frameLines(step, m, undefined, 'Menu').state], ['Save a place · 2 of 2', '']);
});

test('a still\'s name in a list says its screen and its state or step, once', () => {
  const m = {
    version: 1 as const, app: { name: 'T' }, transitions: [],
    screens: [{ id: 'Menu', title: 'Menu', states: [{ id: 'hidden', title: 'Police hidden' }] }, { id: 'Pins', title: 'Map pins', states: [{ id: 'all', title: 'All' }] }],
    flows: [{ id: 'f', title: 'Save a place', steps: [{ screen: 'Menu' }, { screen: 'Menu', state: 'hidden', tap: 'Menu.x' }] }],
  };
  assert.equal(stillName(frame('a', { screenId: 'Menu', stateId: 'hidden' }, { title: 'Menu: Police hidden' }), m), 'Menu · Police hidden');
  assert.equal(stillName(frame('b', { screenId: 'Pins', stateId: 'all' }, { title: 'Map pins' }), m), 'Map pins');
  assert.equal(stillName(frame('c', { screenId: 'Menu', stateId: 'hidden', flowId: 'f', stepIndex: 1 }, { title: 'Save a place: Menu' }), m), 'Menu · Save a place · 2');
});
