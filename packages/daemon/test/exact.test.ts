// The exact still is the whole preview with the status bar from one picture on screen, once the rest matches.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { joinStatusBar } from '../src/capture/exact.ts';

/** A picture `width`×`height` filled with `fill`, with bands of other colours. */
async function picture(width: number, height: number, fill: [number, number, number], bands: { top: number; height: number; colour: [number, number, number] }[] = []): Promise<Buffer> {
  const [r, g, b] = fill;
  return sharp({ create: { width, height, channels: 3, background: { r, g, b } } })
    .composite(await Promise.all(bands.map(async (band) => ({ input: await sharp({ create: { width, height: band.height, channels: 3, background: { r: band.colour[0], g: band.colour[1], b: band.colour[2] } } }).png().toBuffer(), left: 0, top: band.top }))))
    .png().toBuffer();
}

test('a matching screen lends its status bar to the whole preview', async () => {
  const bar = { top: 0, height: 20, colour: [0, 0, 0] as [number, number, number] };
  const screen = await picture(60, 100, [200, 200, 200], [bar, { top: 50, height: 10, colour: [255, 0, 0] }]);
  // The whole is taller and has no status bar: white where the bar would be.
  const whole = await picture(60, 300, [200, 200, 200], [{ top: 0, height: 20, colour: [255, 255, 255] }, { top: 50, height: 10, colour: [255, 0, 0] }, { top: 250, height: 30, colour: [0, 0, 255] }]);
  const joined = await joinStatusBar(screen, whole, 20);
  assert.ok('png' in joined, 'joined');
  const { data, info } = await sharp(joined.png).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [60, 300], 'as high as the whole');
  const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
  assert.deepEqual(at(5, 5), [0, 0, 0], 'the status bar is the screen’s');
  assert.deepEqual(at(5, 260), [0, 0, 255], 'below the first screen it is the preview’s');
});

test('a screen that shows something else keeps the preview', async () => {
  const screen = await picture(60, 100, [200, 200, 200], [{ top: 40, height: 30, colour: [0, 128, 0] }]);
  const whole = await picture(60, 100, [200, 200, 200]);
  const joined = await joinStatusBar(screen, whole, 20);
  assert.ok(!('png' in joined));
  assert.match(joined.why, /differed from its preview in 37\.5%/);
  assert.match((await joinStatusBar(await picture(50, 100, [0, 0, 0]), whole, 20) as { why: string }).why, /50×100/);
});

test('a bar pinned to the bottom of the screen is left out of the comparison', async () => {
  // On screen the tab bar is at the bottom of the first screen; in the whole it is at the bottom of everything.
  const screen = await picture(60, 100, [200, 200, 200], [{ top: 90, height: 10, colour: [10, 10, 10] }]);
  const whole = await picture(60, 300, [200, 200, 200], [{ top: 290, height: 10, colour: [10, 10, 10] }]);
  assert.ok(!('png' in await joinStatusBar(screen, whole, 20)), 'compared, it differs');
  assert.ok('png' in await joinStatusBar(screen, whole, 20, 10), 'left out, it matches');
});

test('live content is not compared, and the exact still shows it as it was on screen', async () => {
  // A map on screen with its tiles loaded; in the preview, still grey.
  const screen = await picture(60, 100, [200, 200, 200], [{ top: 30, height: 40, colour: [40, 120, 60] }]);
  const whole = await picture(60, 300, [200, 200, 200], [{ top: 30, height: 40, colour: [128, 128, 128] }]);
  assert.ok(!('png' in await joinStatusBar(screen, whole, 20)), 'compared, it differs');
  const map = { x: 0, y: 30, width: 60, height: 40 };
  const joined = await joinStatusBar(screen, whole, 20, 0, { ignore: [map], fromScreen: [map] });
  assert.ok('png' in joined, 'left out, it matches');
  const { data, info } = await sharp(joined.png).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
  assert.deepEqual(at(10, 50), [40, 120, 60], 'the map as it was on screen');
  assert.deepEqual(at(10, 80), [200, 200, 200]);
});
