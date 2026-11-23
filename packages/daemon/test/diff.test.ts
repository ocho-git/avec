import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { compareStills, difference, type Pixels } from '../src/capture/diff.ts';

type Patch = { x: number; y: number; width: number; height: number; rgb: [number, number, number] };

/** Raw pixels as the BMP reader returns them: top-down, three channels, one grey with patches on it. */
function pixels(width: number, height: number, patches: Patch[] = [], grey = 128): Pixels {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const data = Buffer.alloc(stride * height, grey);
  for (const p of patches) for (let y = p.y; y < p.y + p.height; y++) for (let x = p.x; x < p.x + p.width; x++) {
    data[y * stride + x * 3] = p.rgb[2]; data[y * stride + x * 3 + 1] = p.rgb[1]; data[y * stride + x * 3 + 2] = p.rgb[0];
  }
  return { width, height, channels: 3, stride, topDown: true, data };
}

/** The same picture as a PNG file, built by hand so the test needs no image library. */
function png(width: number, height: number, patches: Patch[] = [], grey = 128): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (d: Buffer) => { let c = 0xffffffff; for (const byte of d) c = table[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, d: Buffer) => { const body = Buffer.concat([Buffer.from(type), d]); const out = Buffer.alloc(12 + d.length); out.writeUInt32BE(d.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + d.length); return out; };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const raw = Buffer.alloc((1 + width * 3) * height, grey);
  for (let y = 0; y < height; y++) raw[y * (1 + width * 3)] = 0;
  for (const p of patches) for (let y = p.y; y < p.y + p.height; y++) for (let x = p.x; x < p.x + p.width; x++) raw.set(p.rgb, y * (1 + width * 3) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('identical pictures have no difference', () => {
  assert.deepEqual(difference(pixels(300, 200), pixels(300, 200)), { ratio: 0, boxes: [] });
});

test('faint noise is ignored, a real change is not', () => {
  assert.deepEqual(difference(pixels(300, 200), pixels(300, 200, [], 133)), { ratio: 0, boxes: [] }, 'five levels off is noise');
  assert.equal(difference(pixels(300, 200), pixels(300, 200, [], 160)).ratio, 1);
});

test('each changed area gets one box around it, on the grid', () => {
  const after = pixels(300, 200, [
    { x: 30, y: 30, width: 40, height: 10, rgb: [0, 0, 255] }, // a pill turned blue
    { x: 220, y: 150, width: 20, height: 20, rgb: [255, 0, 0] }, // something else, far away
  ]);
  const found = difference(pixels(300, 200), after);
  assert.deepEqual(found.boxes, [
    { x: 24, y: 24, width: 48, height: 24 },
    { x: 216, y: 144, width: 24, height: 48 },
  ]);
  assert.equal(found.ratio, (40 * 10 + 20 * 20) / (300 * 200));
});

test('a band at the top can be left out, for the status bar', () => {
  const after = pixels(300, 200, [{ x: 100, y: 10, width: 60, height: 20, rgb: [0, 0, 0] }, { x: 30, y: 120, width: 20, height: 20, rgb: [255, 0, 0] }]);
  assert.equal(difference(pixels(300, 200), after).boxes.length, 2);
  assert.deepEqual(difference(pixels(300, 200), after, 10, 24, 48).boxes, [{ x: 24, y: 120, width: 48, height: 24 }]);
});

test('a different size counts as changed everywhere', () => {
  assert.deepEqual(difference(pixels(300, 200), pixels(300, 260)), { ratio: 1, boxes: [{ x: 0, y: 0, width: 300, height: 260 }] });
});

test('stored stills are compared through real files, with boxes in points', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avec-test-diff-'));
  try {
    const before = join(dir, 'before.png'), after = join(dir, 'after.png');
    writeFileSync(before, png(300, 240));
    writeFileSync(after, png(300, 240, [{ x: 72, y: 96, width: 48, height: 24, rgb: [10, 132, 255] }]));
    const found = await compareStills(before, after, 3);
    assert.deepEqual(found.boxes, [{ x: 24, y: 32, width: 16, height: 8 }], 'pixels divided by the scale of 3');
    assert.equal(found.ratio, (48 * 24) / (300 * 240));
    assert.deepEqual(await compareStills(before, before, 3), { ratio: 0, boxes: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
