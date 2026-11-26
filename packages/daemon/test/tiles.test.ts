import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import sharp from 'sharp';
import { Tiles, type Pixels } from '../src/tiles.ts';

const home = (): string => mkdtempSync(join(tmpdir(), 'avec-tiles-'));

test('region decoding matches exact crops across tile boundaries and ignores unrelated corrupt tiles', async () => {
  const dir = home(), tiles = new Tiles(dir);
  try {
    for (const channels of [3, 4] as const) {
      const p = picture(150, 210, channels);
      const { hash } = await tiles.putPixels(p);
      for (const rect of [{left:13,top:61,width:132,height:85},{left:128,top:192,width:22,height:18}]) {
        const expected = await sharp(p.data,{raw:{width:p.width,height:p.height,channels}}).extract(rect).raw().toBuffer();
        assert.deepEqual(tiles.region(hash,rect)!.data,expected);
      }
      assert.deepEqual(tiles.metadata(hash),{width:150,height:210});
      assert.throws(()=>tiles.region(hash,{left:149,top:0,width:2,height:1}));
      const db = new DatabaseSync(join(dir,'tiles.sqlite'));
      const row = db.prepare('select tiles from still where hash = ?').get(hash) as {tiles:Uint8Array};
      db.prepare('delete from tile where name = ?').run(row.tiles.subarray(row.tiles.length-12));
      assert.equal(tiles.region(hash,{left:0,top:0,width:64,height:64})!.data.length,64*64*channels);
      assert.throws(()=>tiles.pixels(hash));
      db.close();
    }
  } finally {tiles.close();rmSync(dir,{recursive:true,force:true});}
});

/** A picture with flat areas, a gradient and noise, at a size that leaves part-tiles on both edges. */
function picture(width = 150, height = 210, channels: 3 | 4 = 3, seed = 1): Pixels {
  const data = Buffer.alloc(width * height * channels);
  let n = seed;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels;
      n = (n * 1103515245 + 12345) & 0x7fffffff;
      const noisy = y > 140;
      data[i] = noisy ? n & 255 : x < 70 ? 240 : x;
      data[i + 1] = noisy ? (n >> 8) & 255 : y;
      data[i + 2] = noisy ? (n >> 16) & 255 : 30;
      if (channels === 4) data[i + 3] = x % 7 === 0 ? 128 : 255;
    }
  }
  return { data, width, height, channels };
}

test('a still comes back bit for bit, with and without alpha', async () => {
  const dir = home();
  const tiles = new Tiles(dir);
  for (const channels of [3, 4] as const) {
    const p = picture(150, 210, channels);
    const { hash } = await tiles.putPixels(p);
    const back = tiles.pixels(hash)!;
    assert.equal(back.width, 150);
    assert.equal(back.height, 210);
    assert.equal(back.channels, channels);
    assert.ok(back.data.equals(p.data));
  }
  tiles.close();
  rmSync(dir, { recursive: true });
});

test('the same picture twice stores nothing new, and has the same name', async () => {
  const dir = home();
  const tiles = new Tiles(dir);
  const first = await tiles.putPixels(picture());
  const before = tiles.stats();
  const again = await tiles.putPixels(picture());
  assert.equal(again.hash, first.hash);
  assert.equal(again.added, 0);
  assert.deepEqual(tiles.stats(), before);
  tiles.close();
  rmSync(dir, { recursive: true });
});

test('a changed corner stores only the tiles it touches', async () => {
  const dir = home();
  const tiles = new Tiles(dir);
  const p = picture(256, 256);
  await tiles.putPixels(p);
  const changed = { ...p, data: Buffer.from(p.data) };
  changed.data[(10 * 256 + 10) * 3]! ^= 1; // One pixel, in the first tile.
  const second = await tiles.putPixels(changed);
  assert.equal(second.added, 1);
  assert.ok(tiles.pixels(second.hash)!.data.equals(changed.data));
  tiles.close();
  rmSync(dir, { recursive: true });
});

test('a PNG goes in and the same pixels come out, as pixels and as a file', async () => {
  const dir = home();
  const tiles = new Tiles(dir);
  const p = picture(150, 210, 4);
  const png = await sharp(p.data, { raw: { width: p.width, height: p.height, channels: 4 } }).png().toBuffer();
  assert.equal(await Tiles.fits(png), true);
  const { hash, width, height } = await tiles.put(png);
  assert.deepEqual([width, height], [150, 210]);
  assert.ok(tiles.pixels(hash)!.data.equals(p.data));
  const file = (await tiles.file(hash))!;
  const read = await sharp(file).raw().toBuffer();
  assert.ok(read.equals(p.data));
  assert.equal(await tiles.file('0'.repeat(32)), undefined);
  tiles.close();
  rmSync(dir, { recursive: true });
});

test('a damaged or missing tile is reported, never drawn', async () => {
  const dir = home();
  const tiles = new Tiles(dir);
  const { hash } = await tiles.putPixels(picture());
  tiles.close();
  const db = new DatabaseSync(join(dir, 'tiles.sqlite'));
  const one = db.prepare('select name from tile limit 1').get() as { name: Uint8Array };
  db.prepare('update tile set data = ? where name = ?').run(Buffer.from([0, 1, 2, 3]), one.name);
  db.close();
  const damaged = new Tiles(dir);
  assert.throws(() => damaged.pixels(hash));
  damaged.close();
  const db2 = new DatabaseSync(join(dir, 'tiles.sqlite'));
  db2.prepare('delete from tile where name = ?').run(one.name);
  db2.close();
  const missing = new Tiles(dir);
  assert.throws(() => missing.pixels(hash), /missing a tile/);
  missing.close();
  rmSync(dir, { recursive: true });
});

test('removing a still frees only the tiles nothing else uses', async () => {
  const dir = home();
  const tiles = new Tiles(dir);
  const p = picture(256, 256);
  const first = await tiles.putPixels(p);
  const changed = { ...p, data: Buffer.from(p.data) };
  changed.data[0]! ^= 1;
  const second = await tiles.putPixels(changed);
  const would = tiles.wouldFree([second.hash]);
  assert.equal(would.tiles, 1);
  assert.equal(tiles.stats().stills, 2);
  const freed = tiles.remove([second.hash]);
  assert.deepEqual(freed, would);
  assert.equal(tiles.has(second.hash), false);
  assert.ok(tiles.pixels(first.hash)!.data.equals(p.data));
  tiles.close();
  rmSync(dir, { recursive: true });
});

test('stills kept as files move into the tile store with their names, and only when identical', async () => {
  const { convertStills } = await import('../src/keep.ts');
  const { Store } = await import('../src/store.ts');
  const dir = home();
  const store = new Store(dir);
  const p = picture(150, 210, 4);
  const png = await sharp(p.data, { raw: { width: 150, height: 210, channels: 4 } }).png().toBuffer();
  const webp = await sharp(picture(150, 210, 3, 7).data, { raw: { width: 150, height: 210, channels: 3 } }).webp({ lossless: true }).toBuffer();
  const a = store.putImage(png, 'png'), b = store.putImage(webp, 'webp');
  const frames = Object.fromEntries([a, b].map((hash, i) => [`f${i}`, { id: `f${i}`, image: { hash } }]));
  (store.state as { frames: unknown }).frames = frames;
  const result = await convertStills(store);
  assert.deepEqual({ converted: result.converted, left: result.left, failed: result.failed }, { converted: 2, left: 0, failed: 0 });
  assert.equal(result.bytes, png.length + webp.length);
  assert.equal(store.filePath(a), undefined);
  assert.ok(store.hasImage(a) && store.hasImage(b));
  assert.ok((await store.image(a)!.raw().toBuffer()).equals(p.data), 'the same pixels under the same name');
  assert.deepEqual(await convertStills(store), { converted: 0, left: 0, failed: 0, bytes: 0 }, 'nothing left to do the second time');
  store.close();
  rmSync(dir, { recursive: true });
});

test('old stills: the current one of each screen and what it is compared with stay, whatever their age', async () => {
  const { oldStills } = await import('../src/keep.ts');
  const day = 86_400_000, now = 100 * day;
  const frame = (id: string, hash: string, age: number, from?: string) => ({ id, image: { hash }, capturedAt: now - age * day, ...(from ? { change: { fromFrameId: from } } : {}) });
  const state = {
    frames: { f1: frame('f1', 'h1', 90), f2: frame('f2', 'h2', 60), f3: frame('f3', 'h3', 40, 'f2'), f4: frame('f4', 'h4', 3), f5: frame('f5', 'h3', 80) },
    current: { lane: { 'Menu': 'f3', 'Map': 'f4' } },
    media: {},
  };
  // h1 is old and shown nowhere. h2 is old but the current Menu is compared with it. h3 is current. h4 is recent.
  assert.deepEqual(oldStills(state as never, now, 30), ['h1']);
  assert.deepEqual(oldStills(state as never, now, 365), []);
});
