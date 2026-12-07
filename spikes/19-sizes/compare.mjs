// Pixel comparison of two pictures of the same size, or of a smaller picture against the same area of a larger one.
//   node compare.mjs <a.png> <b.png> [diff-out.png] [bands: top,bottom[,right] in pixels]
// Prints how many pixels differ and where: the status bar band, the home indicator band, and the rest.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sharp = require('../../node_modules/sharp');
const [a, b, out, bandsArg] = process.argv.slice(2);
const [top, bottom, right = 0] = (bandsArg ?? '0,0').split(',').map(Number);
const A = await sharp(a).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const B = await sharp(b).removeAlpha().raw().toBuffer({ resolveWithObject: true });
if (A.info.width !== B.info.width || A.info.height !== B.info.height) { console.log(JSON.stringify({ error: 'size', a: [A.info.width, A.info.height], b: [B.info.width, B.info.height] })); process.exit(0); }
const { width: w, height: h } = A.info;
const mask = Buffer.alloc(w * h * 3);
let total = 0, inTop = 0, inBottom = 0, inRight = 0;
const rows = new Array(h).fill(0);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const i = (y * w + x) * 3;
  const d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]);
  const gray = Math.round((A.data[i] + A.data[i + 1] + A.data[i + 2]) / 3 * 0.35 + 160);
  if (d > 24) { total++; rows[y]++; if (y < top) inTop++; else if (y >= h - bottom) inBottom++; else if (x >= w - right) inRight++; mask[i] = 230; mask[i + 1] = 30; mask[i + 2] = 30; }
  else { mask[i] = mask[i + 1] = mask[i + 2] = Math.min(255, gray); }
}
// Bands of rows with differences, to say where.
const bands = []; let start = -1;
for (let y = 0; y <= h; y++) { const on = y < h && rows[y] > 0; if (on && start < 0) start = y; if (!on && start >= 0) { bands.push([start, y - 1, rows.slice(start, y).reduce((s, n) => s + n, 0)]); start = -1; } }
if (out) await sharp(mask, { raw: { width: w, height: h, channels: 3 } }).png().toFile(out);
console.log(JSON.stringify({ size: [w, h], differ: total, percent: +(100 * total / (w * h)).toFixed(2), statusBar: inTop, homeIndicator: inBottom, ...(right ? { rightColumn: inRight } : {}), rest: total - inTop - inBottom - inRight, bands: bands.filter((b) => b[2] > 20).slice(0, 12) }));
