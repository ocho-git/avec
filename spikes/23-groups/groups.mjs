// Spike 23: what a capture group (one simulator) costs, idle and with the host running, and how long a cold one takes to bring up.
//   node groups.mjs usage <label> <udid>...        memory and CPU of each named simulator, plus the whole machine
//   node groups.mjs cold <label> <udid> <runs>     shut down, boot, launch the host on a preview, first settled picture
//   node groups.mjs launch <udid>                  launch the host on the nearby list (already installed)
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const here = new URL('.', import.meta.url).pathname;
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const host = 'com.ocho.zwaailicht.previewhost';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', ...opts });
const now = () => performance.now();

/** Every process that belongs to a simulator: launchd_sim for that device and all below it. */
function processes() {
  return sh('ps', ['-axo', 'pid=,ppid=,rss=,time=,command=']).trim().split('\n').map((l) => {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    const parts = m[4].split(':').map(Number);
    const secs = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
    return { pid: +m[1], ppid: +m[2], rssKB: +m[3], cpuS: secs, command: m[5] };
  });
}
function ofSim(all, udid) {
  const root = all.find((p) => p.command.startsWith('launchd_sim') && p.command.includes(udid));
  if (!root) return [];
  const mine = new Set([root.pid]);
  let grew = true;
  while (grew) { grew = false; for (const p of all) if (!mine.has(p.pid) && mine.has(p.ppid)) { mine.add(p.pid); grew = true; } }
  return all.filter((p) => mine.has(p.pid));
}
/** Memory the machine has in use (app + wired + compressed), as Activity Monitor counts it. */
function machineMB() {
  const v = sh('vm_stat');
  const page = +v.match(/page size of (\d+)/)[1];
  const n = (k) => +(v.match(new RegExp(`${k}:\\s+(\\d+)`)) || [0, 0])[1];
  const app = n('Anonymous pages') - n('Pages purgeable');
  return Math.round(((app + n('Pages wired down') + n('Pages occupied by compressor')) * page) / 1048576);
}
/** Physical footprint per process (private dirty plus compressed; shared system pages not counted), as top shows it. */
function footprints() {
  const unit = { B: 1 / 1024, K: 1, M: 1024, G: 1048576 };
  const map = new Map();
  for (const l of sh('top', ['-l', '1', '-stats', 'pid,mem', '-n', '5000'], { maxBuffer: 1 << 26 }).split('\n')) {
    const m = l.trim().match(/^(\d+)\s+([\d.]+)([BKMG])/);
    if (m) map.set(+m[1], +m[2] * unit[m[3]]);
  }
  return map;
}
const state = (udid) => (sh('xcrun', ['simctl', 'list', 'devices']).match(new RegExp(`${udid}\\) \\((\\w+)\\)`)) || [])[1];

export function launch(udid, preview = { file: 'Zwaailicht/NearbySheet.swift', name: 'Nearby list' }) {
  const map = JSON.parse(readFileSync(join(here, '../18-hot-reload/testbed/.avec/map.json'), 'utf8'));
  sh('xcrun', ['simctl', 'launch', '--terminate-running-process', udid, host, '-previewFile', preview.file, '-previewName', preview.name, '-avecNow', map.app.clock]);
}

const [mode, label, ...rest] = process.argv.slice(2);

if (mode === 'usage') {
  // 10 s window: CPU is the cputime used in it, memory the resident size at its end (shared pages counted once per process, so an upper bound).
  const udids = rest;
  const a = processes();
  await sleep(10000);
  const b = processes();
  const fp = footprints();
  const row = { label, at: new Date().toISOString(), machineMB: machineMB(), sims: {} };
  for (const u of udids) {
    const before = new Map(ofSim(a, u).map((p) => [p.pid, p.cpuS]));
    const after = ofSim(b, u);
    const cpu = after.reduce((s, p) => s + (p.cpuS - (before.get(p.pid) ?? 0)), 0);
    row.sims[u.slice(0, 8)] = { processes: after.length, rssMB: Math.round(after.reduce((s, p) => s + p.rssKB, 0) / 1024), cpuPercent: +((cpu / 10) * 100).toFixed(1), footprintMB: Math.round(after.reduce((s, p) => s + (fp.get(p.pid) ?? 0), 0) / 1024), hostRssMB: Math.round((after.find((p) => p.command.includes('ZwaailichtPreviewHost'))?.rssKB ?? 0) / 1024) };
  }
  appendFileSync(join(out, 'usage.jsonl'), JSON.stringify(row) + '\n');
  console.log(JSON.stringify(row));
} else if (mode === 'cold') {
  const [udid, runs] = rest;
  for (let i = 0; i < +runs; i++) {
    if (state(udid) !== 'Shutdown') sh('xcrun', ['simctl', 'shutdown', udid]);
    while (state(udid) !== 'Shutdown') await sleep(200);
    await sleep(3000);
    const t0 = now();
    sh('xcrun', ['simctl', 'boot', udid]);
    sh('xcrun', ['simctl', 'bootstatus', udid, '-b'], { stdio: 'ignore' });
    const t1 = now();
    launch(udid);
    const t2 = now();
    // First picture that equals the next one, 0.3 s apart or more (screenshots themselves take 0.2 to 0.5 s).
    let prev, settled;
    while (now() - t2 < 30000) {
      execFileSync('xcrun', ['simctl', 'io', udid, 'screenshot', '--type=png', join(out, 'cold-shot.png')], { stdio: 'ignore' });
      const shot = readFileSync(join(out, 'cold-shot.png'));
      if (prev && prev.equals(shot) && now() - t2 > 1000) { settled = now(); break; }
      prev = shot;
      await sleep(300);
    }
    const row = { label, run: i + 1, bootS: +((t1 - t0) / 1000).toFixed(2), launchS: +((t2 - t1) / 1000).toFixed(2), pictureS: settled ? +((settled - t0) / 1000).toFixed(2) : null };
    appendFileSync(join(out, 'cold.jsonl'), JSON.stringify(row) + '\n');
    console.log(JSON.stringify(row));
  }
} else if (mode === 'launch') {
  launch(label);
}
