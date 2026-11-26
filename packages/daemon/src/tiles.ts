// Stills, stored as shared tiles.
//
// Screens of one app look alike: the same bars, the same backgrounds, the same rows. A still is cut into
// squares and each distinct square is kept once, so the next still of the same screen costs only what changed.
// Every pixel comes back exactly as it went in. Measured on 179 real stills: 143 MB as one lossless WebP each,
// 65 MB this way, and a still is put back together in about 26 ms.
//
// A tile is kept as one byte saying how its bytes were prepared (see `filters`), then those bytes packed
// with zstd. Lossless WebP per tile is a sixth smaller again but takes 0.4 s to put a still back together.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import zlib from 'node:zlib';
import sharp, { type Sharp } from 'sharp';

/** Side of a tile in pixels. 64 keeps a fifth of all tiles; 128 a quarter more bytes. */
const TILE = 64;
/** Bytes of a tile's name: the start of the SHA-256 of its pixels and shape. */
const NAME = 12;

export interface Pixels {
  data: Buffer;
  width: number;
  height: number;
  channels: 3 | 4;
}

// Before packing, each byte may be replaced by its difference from a neighbour, as PNG does: smooth areas
// become runs of zeros. Which neighbour works best differs per tile, so each tile says which was used.
// 0: as is. 1: the pixel to the left. 2: the pixel above. 3: Paeth's pick of left, above and above-left.
const FILTERS = 4;

function filter(kind: number, raw: Buffer, row: number, step: number): Buffer {
  if (kind === 0) return raw;
  const out = Buffer.allocUnsafe(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = (raw[i]! - predict(kind, raw, i, row, step)) & 255;
  return out;
}

function unfilter(kind: number, bytes: Buffer, row: number, step: number): Buffer {
  if (kind === 0) return bytes;
  // In place: each byte's neighbours are already back to what they were.
  for (let i = 0; i < bytes.length; i++) bytes[i] = (bytes[i]! + predict(kind, bytes, i, row, step)) & 255;
  return bytes;
}

function predict(kind: number, raw: Buffer, i: number, row: number, step: number): number {
  const left = i % row < step ? 0 : raw[i - step]!;
  if (kind === 1) return left;
  const up = i < row ? 0 : raw[i - row]!;
  if (kind === 2) return up;
  const corner = i % row < step || i < row ? 0 : raw[i - row - step]!;
  const p = left + up - corner;
  const a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

const pack = (bytes: Buffer, level: number): Buffer => zlib.zstdCompressSync(bytes, { params: { [zlib.constants.ZSTD_c_compressionLevel]: level } });

/** One tile, ready to store: the filter that packs smallest, then the packed bytes. */
function encodeTile(raw: Buffer, width: number, channels: number): Buffer {
  let best = 0, bestSize = Infinity, bestBytes = raw;
  for (let kind = 0; kind < FILTERS; kind++) {
    const bytes = filter(kind, raw, width * channels, channels);
    // A quick pack is enough to tell the filters apart; the slow, small one is done once, for the winner.
    const size = pack(bytes, 1).length;
    if (size < bestSize) [best, bestSize, bestBytes] = [kind, size, bytes];
  }
  return Buffer.concat([Buffer.from([best]), pack(bestBytes, 19)]);
}

function decodeTile(stored: Uint8Array, width: number, channels: number): Buffer {
  const kind = stored[0]!;
  if (kind >= FILTERS) throw new Error('A tile in a form this version does not know.');
  return unfilter(kind, zlib.zstdDecompressSync(stored.subarray(1)), width * channels, channels);
}

const sha = (...parts: (string | Uint8Array)[]): Buffer => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest();
};

/** Cuts `tw` × `th` pixels out of a picture at `x`, `y`. */
function cut(p: Pixels, x: number, y: number, tw: number, th: number): Buffer {
  const out = Buffer.allocUnsafe(tw * th * p.channels);
  for (let r = 0; r < th; r++) p.data.copy(out, r * tw * p.channels, ((y + r) * p.width + x) * p.channels, ((y + r) * p.width + x + tw) * p.channels);
  return out;
}

interface StillRow {
  width: number;
  height: number;
  channels: number;
  tile: number;
  tiles: Uint8Array;
}

export class Tiles {
  readonly dir: string;
  #db: DatabaseSync;
  #getTile: StatementSync;
  #putTile: StatementSync;
  #getStill: StatementSync;
  #putStill: StatementSync;
  /** Exact copies handed out as files, for the few who need a file. Remade when missing; safe to delete. */
  #rebuilt: string;

  constructor(dir: string) {
    this.dir = dir;
    this.#rebuilt = join(dir, 'images', 'rebuilt');
    mkdirSync(this.#rebuilt, { recursive: true });
    this.#db = new DatabaseSync(join(dir, 'tiles.sqlite'));
    // Large pages and an ordinary table: tiles are a kilobyte or two each, and this is the layout that wastes
    // least around them (measured: 65 MB for 62 MB of tiles; small pages or a table keyed by name, 78 to 112 MB).
    this.#db.exec('pragma page_size = 65536');
    this.#db.exec('pragma journal_mode = wal');
    this.#db.exec('create table if not exists tile (name blob not null unique, data blob not null)');
    // `tiles`: the names of this still's tiles, row by row, 12 bytes each. `tile`: the side they were cut at.
    this.#db.exec('create table if not exists still (hash text primary key, width integer not null, height integer not null, channels integer not null, tile integer not null, tiles blob not null, at integer not null) without rowid');
    this.#getTile = this.#db.prepare('select data from tile where name = ?');
    this.#putTile = this.#db.prepare('insert into tile (name, data) values (?, ?)');
    this.#getStill = this.#db.prepare('select width, height, channels, tile, tiles from still where hash = ?');
    this.#putStill = this.#db.prepare('insert or ignore into still (hash, width, height, channels, tile, tiles, at) values (?, ?, ?, ?, ?, ?, ?)');
  }

  close(): void {
    this.#db.close();
  }

  has(hash: string): boolean {
    return this.#getStill.get(hash) !== undefined;
  }

  /** Dimensions without decoding any pixels. */
  metadata(hash: string): { width: number; height: number } | undefined {
    const row = this.#getStill.get(hash) as StillRow | undefined;
    return row && { width: row.width, height: row.height };
  }

  /** Decode only the storage tiles intersecting a requested rectangle. */
  region(hash: string, rect: { left: number; top: number; width: number; height: number }): Pixels | undefined {
    const row = this.#getStill.get(hash) as StillRow | undefined;
    if (!row) return undefined;
    const { left, top, width, height } = rect;
    if (![left, top, width, height].every(Number.isInteger) || left < 0 || top < 0 || width <= 0 || height <= 0 || left + width > row.width || top + height > row.height) throw Error('Invalid image region');
    const out = Buffer.allocUnsafe(width * height * row.channels);
    const columns = Math.ceil(row.width / row.tile);
    for (let y = Math.floor(top / row.tile) * row.tile; y < top + height; y += row.tile) {
      for (let x = Math.floor(left / row.tile) * row.tile; x < left + width; x += row.tile) {
        const tw = Math.min(row.tile, row.width - x), th = Math.min(row.tile, row.height - y);
        const at = ((y / row.tile) * columns + x / row.tile) * NAME;
        const stored = this.#getTile.get(row.tiles.subarray(at, at + NAME)) as { data: Uint8Array } | undefined;
        if (!stored) throw Error(`Still ${hash} is missing a tile.`);
        const raw = decodeTile(stored.data, tw, row.channels);
        if (raw.length !== tw * th * row.channels) throw Error(`Still ${hash} has a damaged tile.`);
        const x0 = Math.max(left, x), x1 = Math.min(left + width, x + tw);
        for (let py = Math.max(top, y); py < Math.min(top + height, y + th); py++) {
          raw.copy(out, ((py - top) * width + x0 - left) * row.channels, ((py - y) * tw + x0 - x) * row.channels, ((py - y) * tw + x1 - x) * row.channels);
        }
      }
    }
    return { data: out, width, height, channels: row.channels as 3 | 4 };
  }

  /**
   * Whether a picture can be kept this way with nothing lost: 8 bits a channel and no colour profile.
   * Anything else (a pasted photo, say) stays the file it was.
   */
  static async fits(image: Uint8Array | string): Promise<boolean> {
    try {
      const m = await sharp(image).metadata();
      return m.depth === 'uchar' && !m.icc && (m.channels === 3 || m.channels === 4) && (m.pages ?? 1) === 1;
    } catch {
      return false;
    }
  }

  /**
   * Stores a picture (PNG or WebP bytes, or a file) and returns its name. The same pixels always get the same
   * name, so an unchanged still is stored once. `hash`: keep the name a still already has (stills from before).
   */
  async put(image: Uint8Array | string, hash?: string): Promise<{ hash: string; width: number; height: number; added: number }> {
    const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
    if (info.channels !== 3 && info.channels !== 4) throw new Error('Not a picture this store keeps.');
    return this.putPixels({ data, width: info.width, height: info.height, channels: info.channels }, hash);
  }

  /** One still goes in at a time. */
  #turn: Promise<unknown> = Promise.resolve();

  putPixels(p: Pixels, hash?: string): Promise<{ hash: string; width: number; height: number; added: number }> {
    const mine = this.#turn.then(() => this.#store(p, hash));
    this.#turn = mine.catch(() => undefined);
    return mine;
  }

  async #store(p: Pixels, hash?: string): Promise<{ hash: string; width: number; height: number; added: number }> {
    const name = hash ?? sha(`${p.width}x${p.height}x${p.channels}:`, p.data).toString('hex').slice(0, 32);
    if (this.has(name)) return { hash: name, width: p.width, height: p.height, added: 0 };
    // Packing a brand-new tall still takes up to a second. The new tiles are worked out first, a row of tiles
    // at a time with a breath in between, so the daemon keeps answering (a live stream is passing through it).
    const names: Buffer[] = [];
    const fresh = new Map<string, { tile: Buffer; data: Buffer }>();
    for (let y = 0; y < p.height; y += TILE) {
      for (let x = 0; x < p.width; x += TILE) {
        const tw = Math.min(TILE, p.width - x), th = Math.min(TILE, p.height - y);
        const raw = cut(p, x, y, tw, th);
        const tile = sha(`${tw}x${th}x${p.channels}:`, raw).subarray(0, NAME);
        names.push(tile);
        const key = tile.toString('hex');
        if (fresh.has(key)) continue;
        const known = this.#getTile.get(tile) as { data: Uint8Array } | undefined;
        if (!known) fresh.set(key, { tile, data: encodeTile(raw, tw, p.channels) });
        // Two different tiles with one name: never seen, and never to be papered over.
        else if (!decodeTile(known.data, tw, p.channels).equals(raw)) throw new Error('Two different tiles share a name. The still was not stored.');
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    this.#db.exec('begin');
    try {
      for (const { tile, data } of fresh.values()) this.#putTile.run(tile, data);
      this.#putStill.run(name, p.width, p.height, p.channels, TILE, Buffer.concat(names), Date.now());
      this.#db.exec('commit');
    } catch (error) {
      this.#db.exec('rollback');
      throw error;
    }
    return { hash: name, width: p.width, height: p.height, added: fresh.size };
  }

  /** A still's pixels, exactly as they went in. Undefined when there is no such still. */
  pixels(hash: string): Pixels | undefined {
    const row = this.#getStill.get(hash) as StillRow | undefined;
    if (!row) return undefined;
    const p: Pixels = { data: Buffer.allocUnsafe(row.width * row.height * row.channels), width: row.width, height: row.height, channels: row.channels as 3 | 4 };
    let at = 0;
    for (let y = 0; y < p.height; y += row.tile) {
      for (let x = 0; x < p.width; x += row.tile) {
        const tw = Math.min(row.tile, p.width - x), th = Math.min(row.tile, p.height - y);
        const stored = this.#getTile.get(row.tiles.subarray(at, at + NAME)) as { data: Uint8Array } | undefined;
        at += NAME;
        if (!stored) throw new Error(`Still ${hash} is missing a tile.`);
        const raw = decodeTile(stored.data, tw, p.channels);
        if (raw.length !== tw * th * p.channels) throw new Error(`Still ${hash} has a damaged tile.`);
        for (let r = 0; r < th; r++) raw.copy(p.data, ((y + r) * p.width + x) * p.channels, r * tw * p.channels, (r + 1) * tw * p.channels);
      }
    }
    return p;
  }

  /** The still for sharp to read: for a thumbnail, a crop, a lighter copy. */
  image(hash: string): Sharp | undefined {
    const p = this.pixels(hash);
    return p && sharp(p.data, { raw: { width: p.width, height: p.height, channels: p.channels } });
  }

  /**
   * The exact still as a PNG file, for sending as it is. Made when first asked for and kept for a while; only
   * the last few stay, since keeping them all would undo the saving.
   */
  async file(hash: string): Promise<string | undefined> {
    if (!/^[0-9a-f]{32}$/.test(hash)) return undefined;
    const path = join(this.#rebuilt, `${hash}.png`);
    if (existsSync(path)) {
      const now = new Date();
      utimesSync(path, now, now);
      return path;
    }
    const image = this.image(hash);
    if (!image) return undefined;
    const making = `${path}.${process.pid}.${Date.now()}.making`;
    await image.png({ compressionLevel: 3 }).toFile(making);
    renameSync(making, path);
    this.#trim(24);
    return path;
  }

  #trim(keep: number): void {
    const files = readdirSync(this.#rebuilt).map((name) => ({ name, at: statSync(join(this.#rebuilt, name)).mtimeMs })).sort((a, b) => b.at - a.at);
    for (const old of files.slice(keep)) rmSync(join(this.#rebuilt, old.name), { force: true });
  }

  /** How much is stored. */
  stats(): { stills: number; tiles: number; bytes: number } {
    const stills = (this.#db.prepare('select count(*) as n from still').get() as { n: number }).n;
    const tiles = this.#db.prepare('select count(*) as n, coalesce(sum(length(data)), 0) as bytes from tile').get() as { n: number; bytes: number };
    return { stills, tiles: tiles.n, bytes: tiles.bytes };
  }

  /** Names of every still stored. */
  hashes(): string[] {
    return (this.#db.prepare('select hash from still').all() as { hash: string }[]).map((r) => r.hash);
  }

  /**
   * Removes stills, then every tile no remaining still uses. Returns the bytes freed (before SQLite gives
   * the space back to the disk, which `compact` does).
   */
  remove(hashes: string[]): { stills: number; tiles: number; bytes: number } {
    const used = new Set<string>();
    const going = new Set(hashes);
    let stills = 0;
    for (const row of this.#db.prepare('select hash, tiles from still').all() as { hash: string; tiles: Uint8Array }[]) {
      if (going.has(row.hash)) continue;
      for (let at = 0; at < row.tiles.length; at += NAME) used.add(Buffer.from(row.tiles.subarray(at, at + NAME)).toString('hex'));
    }
    let tiles = 0, bytes = 0;
    this.#db.exec('begin');
    try {
      const drop = this.#db.prepare('delete from still where hash = ?');
      for (const hash of going) stills += Number(drop.run(hash).changes);
      const dropTile = this.#db.prepare('delete from tile where name = ?');
      for (const row of this.#db.prepare('select name, length(data) as size from tile').all() as { name: Uint8Array; size: number }[]) {
        if (used.has(Buffer.from(row.name).toString('hex'))) continue;
        dropTile.run(row.name);
        tiles++;
        bytes += row.size;
      }
      this.#db.exec('commit');
    } catch (error) {
      this.#db.exec('rollback');
      throw error;
    }
    for (const hash of going) rmSync(join(this.#rebuilt, `${hash}.png`), { force: true });
    return { stills, tiles, bytes };
  }

  /** What `remove` would free, without removing anything. */
  wouldFree(hashes: string[]): { stills: number; tiles: number; bytes: number } {
    const going = new Set(hashes);
    const used = new Set<string>(), maybe = new Set<string>();
    let stills = 0;
    for (const row of this.#db.prepare('select hash, tiles from still').all() as { hash: string; tiles: Uint8Array }[]) {
      const into = going.has(row.hash) ? maybe : used;
      if (going.has(row.hash)) stills++;
      for (let at = 0; at < row.tiles.length; at += NAME) into.add(Buffer.from(row.tiles.subarray(at, at + NAME)).toString('hex'));
    }
    let tiles = 0, bytes = 0;
    const size = this.#db.prepare('select length(data) as size from tile where name = ?');
    for (const name of maybe) {
      if (used.has(name)) continue;
      tiles++;
      bytes += (size.get(Buffer.from(name, 'hex')) as { size: number } | undefined)?.size ?? 0;
    }
    return { stills, tiles, bytes };
  }

  /** Gives freed space back to the disk. */
  compact(): void {
    this.#db.exec('vacuum');
  }
}
