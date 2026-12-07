// Element regions read inside the app (off-screen render, spike 19's host) against the simulator's accessibility
// tree for the same preview shown on screen, both put through the daemon's own regions.ts.
//   node compare.mjs <sim> <port> <insideDir> <previews.json> <width> <height>
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { namedElements, regionsWithin, isOurs } from '../../packages/daemon/src/capture/regions.ts';
const [sim, port, insideDir, previewsPath, w, h] = process.argv.slice(2);
const screen = { width: Number(w), height: Number(h) };
const slug = (s) => s.replace(/[^A-Za-z0-9]+/g, '-');
const iou = (a, b) => {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.width, b.x + b.width), t = Math.min(a.y + a.height, b.y + b.height);
  const i = Math.max(0, r - x) * Math.max(0, t - y);
  return i / (a.width * a.height + b.width * b.height - i);
};
const key = (r) => r.identifier ?? `label:${r.label}`;
const out = [];
for (const p of JSON.parse(readFileSync(previewsPath, 'utf8'))) {
  execFileSync('xcrun', ['simctl', 'launch', '--terminate-running-process', sim, 'com.ocho.zwaailicht.previewhost', '-previewFile', p.file, '-previewName', p.name, '-avecNow', '2026-01-15T09:41:00+01:00']);
  await new Promise((s) => setTimeout(s, 4000));
  const t0 = Date.now();
  const tree = await (await fetch(`http://127.0.0.1:${port}/helper/${sim}/ax`)).json();
  const axMs = Date.now() - t0;
  // The clock in the status bar is system chrome; the regions code has no rule for it yet.
  const simRegions = regionsWithin(namedElements(tree).elements, screen).filter((r) => !/^\d{1,2}:\d{2}$/.test(r.label ?? "") || r.identifier);
  const inside = JSON.parse(readFileSync(`${insideDir}/${slug(p.name)}@${process.env.DEVICE ?? "iPhone-18-Pro"}.json`, 'utf8'));
  const insideElements = inside.regions.map((r) => ({
    ...(r.identifier && isOurs(r.identifier) ? { identifier: r.identifier } : {}),
    ...(r.label ? { label: r.label } : {}), kind: 'Element',
    frame: { x: r.frame[0], y: r.frame[1], width: r.frame[2], height: r.frame[3] },
  })).filter((r) => r.identifier || r.label);
  const insideRegions = regionsWithin(insideElements, screen);
  const byKey = (list) => { const m = new Map(); for (const r of list) { const k = key(r); m.set(k, [...(m.get(k) ?? []), r]); } return m; };
  const S = byKey(simRegions), I = byKey(insideRegions);
  let matched = 0, sameFrame = 0; const onlySim = [], onlyInside = [], moved = [];
  for (const [k, rs] of S) {
    const is = I.get(k);
    if (!is) { onlySim.push(k); continue; }
    matched++;
    const best = Math.max(...is.map((i) => iou(rs[0].frame, i.frame)));
    if (best > 0.9) sameFrame++; else moved.push(`${k} (overlap ${best.toFixed(2)})`);
  }
  for (const k of I.keys()) if (!S.has(k)) onlyInside.push(k);
  const row = { preview: p.name, sim: S.size, inside: I.size, matched, sameFrame, simWithId: simRegions.filter((r) => r.identifier).length, insideWithId: insideRegions.filter((r) => r.identifier).length, axMs, onlySim, onlyInside, moved };
  console.log(JSON.stringify(row));
  out.push({ row, simRegions, insideRegions });
}
writeFileSync(new URL('./out.json', import.meta.url), JSON.stringify(out, null, 1));
