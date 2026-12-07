import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Stroke } from '@avec/protocol';
import { flowsLayout } from '../src/layout/flows.ts';
import { gridLayout } from '../src/layout/grid.ts';
import { placeKey } from '../src/layout/types.ts';
import {
  anchorStroke, placeStrokes, polygonPath, pressureFactor, sameDrawing, smoothStroke, strokeBox, strokeOutline, strokesToShow, type InkPoint,
} from '../src/model/ink.ts';
import { parsePlace } from '../src/model/place.ts';
import { pictureProblem, pictureWidth, placePicture } from '../src/model/pictures.ts';
import { frame, map } from './helpers.ts';

const line = (n: number, f: (i: number) => [number, number], p = 0.5): InkPoint[] => Array.from({ length: n }, (_, i) => [...f(i), p] as InkPoint);

test('smoothing keeps where the pen went down and came up', () => {
  const raw = line(50, (i) => [i * 2 + (i % 2 ? 1 : -1), i % 3]);
  const out = smoothStroke(raw, 1);
  assert.deepEqual(out[0], raw[0]);
  assert.deepEqual(out.at(-1), raw.at(-1));
});

test('smoothing drops points closer together than the minimum', () => {
  const raw = line(100, (i) => [i * 0.1, 0]);
  const out = smoothStroke(raw, 1);
  assert.ok(out.length <= 11 && out.length >= 10, `${out.length} points`);
});

test('smoothing takes the jitter out of a line but keeps its shape', () => {
  const raw = line(40, (i) => [i * 3, i % 2 ? 1.5 : -1.5]);
  const out = smoothStroke(raw, 0.5);
  const inner = out.slice(1, -1);
  assert.ok(inner.every(([, y]) => Math.abs(y) <= 0.76), 'zig-zag of ±1.5 is halved or better');
  // A smooth curve is left where it was, within a fraction of a point.
  const arc = line(30, (i) => [Math.cos(i / 10) * 100, Math.sin(i / 10) * 100]);
  for (const [x, y] of smoothStroke(arc, 0.5)) assert.ok(Math.abs(Math.hypot(x, y) - 100) < 0.3);
});

test('a tap is a dot, and two points stay two', () => {
  assert.equal(smoothStroke(line(1, () => [5, 5]), 1).length, 1);
  assert.equal(smoothStroke([[0, 0, 0.5], [0.1, 0, 0.5]], 1).length, 2);
  assert.deepEqual(smoothStroke([], 1), []);
});

test('pressure makes the line thinner or wider; a steady hand gives the stroke\'s width', () => {
  assert.equal(pressureFactor(0.5), 1);
  assert.equal(pressureFactor(0), 0.5);
  assert.equal(pressureFactor(1), 1.5);
  assert.equal(pressureFactor(4), 1.5);
});

test('the outline of a straight stroke is as wide as the stroke, closed by round caps', () => {
  const outline = strokeOutline(line(5, (i) => [i * 10, 0]), 4);
  const ys = outline.map(([, y]) => y);
  assert.ok(Math.abs(Math.max(...ys) - 2) < 1e-9 && Math.abs(Math.min(...ys) + 2) < 1e-9);
  const xs = outline.map(([x]) => x);
  assert.ok(Math.min(...xs) < 0 && Math.max(...xs) > 40, 'caps reach past the ends');
  assert.match(polygonPath(outline), /^M[-\d. L]+Z$/);
  assert.equal(strokeOutline([[1, 1, 0.5]], 4).length, 12);
});

const list = frame('list', { screenId: 'List', stateId: 'default' });
const step = frame('step', { screenId: 'List', stateId: 'default', flowId: 'open', stepIndex: 0 });
const detail = frame('detail', { screenId: 'Detail', stateId: 'default' });

test('a stroke mostly on a still anchors to its screen and state, in its points', () => {
  const layout = gridLayout({ frames: [list, detail], map });
  const d = layout.frames.find((p) => p.frame.id === 'detail')!;
  const world = line(10, (i) => [d.x + 50 + i * 5, d.y + 100]);
  const { anchor, points } = anchorStroke(world, layout.frames, 'lane', 'grid');
  assert.deepEqual(anchor, { laneId: 'lane', screenId: 'Detail', stateId: 'default' });
  assert.deepEqual(points[0], [50, 100, 0.5]);
});

test('a stroke in empty space belongs to that view only, in layout units', () => {
  const layout = gridLayout({ frames: [list], map });
  const world = line(5, (i) => [-500 - i, -300]);
  const { anchor, points } = anchorStroke(world, layout.frames, 'lane', 'flows');
  assert.deepEqual(anchor, { laneId: 'lane', place: { view: 'flows', x: -500, y: -300 } });
  assert.deepEqual(points, world);
});

test('a stroke that only grazes a still stays in empty space', () => {
  const layout = gridLayout({ frames: [list], map });
  const p = layout.frames[0]!;
  const world = line(10, (i) => [p.x + p.width - 2 + i * 10, p.y + 10]);
  assert.ok(anchorStroke(world, layout.frames, 'lane', 'grid').anchor.place);
});

const stroke = (id: string, anchor: Stroke['anchor'], points: InkPoint[] = [[0, 0, 0.5], [10, 0, 0.5]]): Stroke => ({ id, anchor, points, color: '#f2423a', width: 3, author: { kind: 'system' }, createdAt: 0 });

test('a stroke on a still shows on every placement of that still, in every view', () => {
  const s = stroke('s1', { laneId: 'lane', screenId: 'List', stateId: 'default' });
  const grid = gridLayout({ frames: [list, step, detail], map });
  const inGrid = placeStrokes([s], grid.frames, 'grid');
  // Not on the flow step of the same screen and state: that is a different picture.
  assert.deepEqual(inGrid.map((p) => p.key), [`s1@${placeKey(list)}`]);
  const flows = flowsLayout({ frames: [list, step, detail], map });
  const inFlows = placeStrokes([s], flows.frames, 'flows');
  assert.equal(inFlows.length, flows.frames.filter((p) => p.frame.id === 'list').length);
  const p = inFlows[0]!;
  const placed = flows.frames.find((f) => `s1@${f.key}` === p.key)!;
  assert.deepEqual([p.dx, p.dy], [placed.x, placed.y]);
});

test('a stroke in empty space shows in its own view only', () => {
  const s = stroke('s2', { laneId: 'lane', place: { view: 'grid', x: 0, y: 0 } });
  assert.equal(placeStrokes([s], [], 'grid').length, 1);
  assert.equal(placeStrokes([s], [], 'flows').length, 0);
});

test('a drawing is the strokes of one still, or of empty space in one view', () => {
  const still = { laneId: 'lane', screenId: 'List', stateId: 'default' };
  assert.ok(sameDrawing(still, { ...still }));
  assert.ok(!sameDrawing(still, { ...still, stateId: 'empty' }));
  assert.ok(!sameDrawing(still, { ...still, flowId: 'open', stepIndex: 0 }));
  const space = { laneId: 'lane', place: { view: 'grid' as const, x: 0, y: 0 } };
  assert.ok(sameDrawing(space, { laneId: 'lane', place: { view: 'grid', x: 500, y: 90 } }));
  assert.ok(!sameDrawing(space, { laneId: 'lane', place: { view: 'flows', x: 0, y: 0 } }));
  assert.ok(!sameDrawing(space, still));
});

test('the box round a drawing', () => {
  assert.deepEqual(strokeBox([{ points: [[10, 20, 0.5], [30, 5, 0.5]] }, { points: [[0, 40, 0.5]] }]), { x: 0, y: 5, width: 30, height: 35 });
  assert.equal(strokeBox([]), null);
});

test('a drawing shows while its thread is open, hides once resolved, and shows when the resolved thread is opened', () => {
  const a = stroke('a', { laneId: 'lane', screenId: 'List' });
  const b = stroke('b', { laneId: 'lane', screenId: 'List' });
  const loose = stroke('loose', { laneId: 'lane', screenId: 'List' });
  const open = [{ id: 't1', status: 'open' as const, strokes: ['a'] }, { id: 't2', status: 'resolved' as const, strokes: ['b'] }];
  assert.deepEqual(strokesToShow([a, b, loose], open).map((s) => s.id), ['a', 'loose']);
  assert.deepEqual(strokesToShow([a, b, loose], open, 't2').map((s) => s.id), ['a', 'b', 'loose']);
});

test('pictures come in at a sensible width', () => {
  assert.equal(pictureWidth(1206, 2622), 402, 'a phone screenshot matches the stills');
  assert.equal(pictureWidth(2400, 1600), 640);
  assert.equal(pictureWidth(800, 600), 400);
  assert.equal(pictureWidth(300, 200), 240);
  assert.equal(pictureWidth(120, 80), 120, 'never wider than it is');
  const { place, image } = placePicture({ x: 1000, y: 500 }, { hash: 'h', width: 1206, height: 2622 });
  assert.deepEqual(place, { x: 799, y: 63, width: 402 });
  assert.equal(image.scale, 3);
  // An answer from the daemon (an upload, or a still of the simulator) brings more than the image: only the image is kept.
  const kept = placePicture({ x: 0, y: 0 }, { ok: true, hash: 'h', width: 1206, height: 2622, scale: 3 } as { hash: string; width: number; height: number });
  assert.deepEqual(kept.image, { hash: 'h', width: 1206, height: 2622, scale: 3 });
  assert.equal(pictureProblem({ type: 'image/gif', size: 10 }), 'Only PNG and JPEG pictures can be added.');
  assert.equal(pictureProblem({ type: 'image/png', size: 21_000_000 }), 'A picture can be at most 20 MB.');
  assert.equal(pictureProblem({ type: 'image/jpeg', size: 10 }), null);
});

test('the saved place keeps only what still makes sense', () => {
  const views = ['grid', 'flows'];
  assert.deepEqual(parsePlace(null, views), { view: 'grid', viewports: {} });
  assert.deepEqual(parsePlace('not json', views), { view: 'grid', viewports: {} });
  const place = parsePlace(JSON.stringify({ view: 'flows', ink: '#1a7cf5', viewports: { 'l:grid': { x: 1, y: 2, k: 0.5 }, 'l:flows': { x: 'a', y: 0, k: 1 }, 'l:map': { x: 0, y: 0, k: 0 } } }), views);
  assert.deepEqual(place, { view: 'flows', ink: '#1a7cf5', viewports: { 'l:grid': { x: 1, y: 2, k: 0.5 } } });
  assert.equal(parsePlace(JSON.stringify({ view: 'play' }), views).view, 'grid');
});

test('a stroke drawn on a flow step names the step, and shows only there', () => {
  const layout = gridLayout({ frames: [list, step], map });
  const s = layout.frames.find((p) => p.frame.id === 'step')!;
  const { anchor } = anchorStroke(line(4, (i) => [s.x + 10 + i, s.y + 10]), layout.frames, 'lane', 'grid');
  assert.deepEqual(anchor, { laneId: 'lane', screenId: 'List', stateId: 'default', flowId: 'open', stepIndex: 0 });
  const placed = placeStrokes([stroke('s9', anchor)], layout.frames, 'grid');
  assert.deepEqual(placed.map((p) => p.key), [`s9@${placeKey(step)}`]);
});

test('the panel floats 20 px right of its still, lines up with its top, and stays in view', async () => {
  const { panelPlace, PANEL_GAP } = await import('../src/ui/anchor-place.ts');
  const target = { rect: { x: 100, y: 50, width: 402, height: 874 }, focus: { x: 150, y: 600, width: 40, height: 40 }, key: 'k' };
  const view = { width: 1440, height: 900 };
  const panel = { width: 336, height: 300 };
  const p = panelPlace(target, { x: 0, y: 0, k: 1 }, view, panel, 56);
  assert.equal(p.left, 502 + PANEL_GAP);
  assert.equal(p.top, 56, 'the still\'s top (50) is under the bar, so the panel sits just below the bar');
  assert.equal(p.overflow, 0);
  // Zoomed out and panned: the gap stays 20 px on the page.
  const q = panelPlace(target, { x: 300, y: 200, k: 0.25 }, view, panel, 56);
  assert.equal(q.left, 300 + 502 * 0.25 + PANEL_GAP);
  assert.equal(q.top, 200 + 50 * 0.25);
  // A tall still whose top is above the view: the panel lines up with what it is about.
  const r = panelPlace(target, { x: 0, y: -400, k: 1 }, view, panel, 56);
  assert.equal(r.top, 600 - 400 - 24);
  // No room to the right: how far the canvas must move.
  assert.equal(panelPlace(target, { x: 900, y: 0, k: 1 }, view, panel, 56).overflow, 900 + 502 + PANEL_GAP + 336 + 16 - 1440);
});

test('a panel beside a screen in its card lines up with the card: its top and its right edge', async () => {
  const { panelPlace, CARD_GAP } = await import('../src/ui/anchor-place.ts');
  const target = { rect: { x: 100, y: 300, width: 402, height: 874 }, focus: { x: 150, y: 600, width: 40, height: 40 }, key: 'k', card: true };
  const view = { width: 1440, height: 900 };
  const panel = { width: 336, height: 300 };
  const p = panelPlace(target, { x: 0, y: 0, k: 1 }, view, panel, 56);
  assert.equal(p.left, 502 + 16 + CARD_GAP, 'past the card\'s side room, a little tighter than beside a bare picture');
  assert.equal(p.top, 300 - 16 - 28, 'the card\'s top: its room and its lines above the picture');
  // Zoomed out the card's room shrinks with the screen (28 units at most), not the lines (page pixels).
  const q = panelPlace(target, { x: 0, y: 0, k: 0.25 }, view, panel, 56);
  assert.equal(q.left, 502 * 0.25 + 7 + CARD_GAP);
  assert.equal(q.top, 300 * 0.25 - 7 - 28 < 56 ? 56 : 300 * 0.25 - 7 - 28);
});
