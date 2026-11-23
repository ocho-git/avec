import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gridLayout } from '../src/layout/grid.ts';
import { frameSize } from '../src/layout/types.ts';
import { anchorStroke } from '../src/model/ink.ts';
import { placePins } from '../src/model/threads.ts';
import { bandOf, bandOfRect, pictureBox, scrollToShow, tallOf, toFrame, toPicture, visibleRows, whereIs } from '../src/model/tall.ts';
import { frame, region } from './helpers.ts';

// The real one: a 402 x 2390 pt picture, a 402 x 874 screen, 141.7 pt pinned at the top, nothing at the bottom.
const incident = frame('tall', { screenId: 'IncidentDetail', stateId: 'live' }, {
  image: { hash: 'h', width: 1206, height: 7170, scale: 3 },
  viewport: { width: 402, height: 874 },
  pinned: { top: 141.7, bottom: 0 },
});
const t = tallOf(incident)!;
// One with a bottom band too.
const both = tallOf(frame('b', { screenId: 'S' }, { image: { hash: 'h', width: 1206, height: 6000, scale: 3 }, viewport: { width: 402, height: 874 }, pinned: { top: 100, bottom: 80 } }))!;

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test('a tall still measures its bands, its content, the window and how far it scrolls', () => {
  assert.equal(t.imageHeight, 2390);
  near(t.content, 2390 - 141.7);
  near(t.window, 874 - 141.7);
  near(t.max, 2390 - 874);
  assert.equal(tallOf(frame('one', { screenId: 'S' })), null, 'one screen');
  assert.equal(tallOf(frame('no', { screenId: 'S' }, { viewport: { width: 402, height: 874 } })), null, 'both fields or neither');
});

test('on the canvas a tall still is the size of the screen', () => {
  assert.deepEqual(frameSize(incident), { width: 402, height: 874 });
});

test('which rows show at a scroll: the top band, the content window, the bottom band', () => {
  assert.deepEqual(visibleRows(both, 0), [
    { from: 0, to: 100, at: 0 },
    { from: 100, to: 794, at: 100 },
    { from: 1920, to: 2000, at: 794 },
  ]);
  assert.deepEqual(visibleRows(both, 300)[1], { from: 400, to: 1094, at: 100 });
  assert.deepEqual(visibleRows(both, 99999)[1], { from: 1226, to: 1920, at: 100 }, 'the last of the content, never past it');
  assert.equal(visibleRows(t, 0).length, 2, 'no bottom band');
});

test('a point in the frame to the picture, by band', () => {
  assert.equal(toPicture(both, 50, 300), 50);
  assert.equal(toPicture(both, 200, 300), 500);
  assert.equal(toPicture(both, 850, 300), 850 + 1126);
  assert.equal(bandOf(both, 1950), 'bottom');
});

test('regions are moved with the content and clipped under the bands', () => {
  // A button at y 600 in the picture, scrolled 300: at 300 in the frame.
  assert.deepEqual(toFrame(both, { x: 10, y: 600, width: 100, height: 40 }, 300), { x: 10, y: 300, width: 100, height: 40 });
  // Half under the top band: clipped.
  assert.deepEqual(toFrame(both, { x: 10, y: 380, width: 100, height: 40 }, 300), { x: 10, y: 100, width: 100, height: 20 });
  // Scrolled out: none.
  assert.equal(toFrame(both, { x: 10, y: 200, width: 100, height: 40 }, 300), null);
  // A top band element stays put; a bottom band element sits at the bottom of the screen.
  assert.deepEqual(toFrame(both, { x: 0, y: 20, width: 402, height: 40 }, 300), { x: 0, y: 20, width: 402, height: 40 });
  assert.deepEqual(toFrame(both, { x: 0, y: 1930, width: 402, height: 60 }, 300), { x: 0, y: 804, width: 402, height: 60 });
});

test('where something is relative to the window, and the scroll that brings it in', () => {
  const below = { x: 0, y: 1500, width: 100, height: 60 };
  assert.equal(whereIs(both, below, 0), 'below');
  const s = scrollToShow(both, below, 0);
  assert.equal(whereIs(both, below, s), 'in');
  assert.equal(s, 1500 + 60 - 100 - 694 + 12, 'just enough, with a little room');
  const above = { x: 0, y: 150, width: 100, height: 30 };
  assert.equal(whereIs(both, above, 400), 'above');
  assert.equal(scrollToShow(both, above, 400), 150 - 100 - 12);
  assert.equal(scrollToShow(both, { x: 0, y: 20, width: 10, height: 10 }, 400), 400, 'a band element needs no scroll');
  assert.equal(scrollToShow(both, { x: 0, y: 700, width: 10, height: 10 }, 400), 400, 'already in view');
});

test('a placement of a tall still has the picture\'s height for regions, and a band for what is drawn on it', () => {
  const placed = gridLayout({ frames: [incident], map: undefined }).frames[0]!;
  assert.equal(placed.height, 874);
  assert.deepEqual(pictureBox(placed), { width: 402, height: 2390 });
  assert.equal(bandOfRect(both, { x: 0, y: 10, width: 10, height: 50 }), 'top');
  assert.equal(bandOfRect(both, { x: 0, y: 90, width: 10, height: 50 }), 'content', 'reaching into the content: it scrolls');
  assert.equal(bandOfRect(both, { x: 0, y: 1950, width: 10, height: 20 }), 'bottom');
});

test('a pin on an element below the first screen is placed in the picture, not dropped', () => {
  const tall = frame('tall', { screenId: 'IncidentDetail', stateId: 'live' }, {
    image: { hash: 'h', width: 1206, height: 7170, scale: 3 },
    viewport: { width: 402, height: 874 },
    pinned: { top: 141.7, bottom: 0 },
    regions: [region('button', 20, 1800, 360, 44, { identifier: 'Incident.share' })],
  });
  const placed = gridLayout({ frames: [tall], map: undefined }).frames[0]!;
  const thread = { id: 't', anchor: { laneId: 'lane', screenId: 'IncidentDetail', stateId: 'live', element: 'Incident.share' } } as never;
  const [pin] = placePins([thread], [placed]);
  assert.equal(pin?.detached, false);
  assert.equal(pin!.y - placed.y, 1800);
});

test('a stroke drawn low on a tall still belongs to it, in the picture\'s points', () => {
  const placed = gridLayout({ frames: [incident], map: undefined }).frames[0]!;
  // Drawn at a scroll and handed over in picture points: far below the frame's own height.
  const world: [number, number, number][] = [[placed.x + 50, placed.y + 1500, 0.5], [placed.x + 80, placed.y + 1520, 0.5]];
  const { anchor, points } = anchorStroke(world, [placed], 'lane', 'grid');
  assert.equal(anchor.screenId, 'IncidentDetail');
  assert.deepEqual(points[0], [50, 1500, 0.5]);
});
