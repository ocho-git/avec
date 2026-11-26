// Isolated three-project browser acceptance fixture. No agent process or simulator is launched.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LogEntry } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';
import { fakeCodex } from './fake-codex.ts';
const dir = mkdtempSync(join(tmpdir(), 'avec-project-browser-'));
const daemon = await startDaemon({ port: 4760, home: join(dir, 'data'), tidyStills: false, codexConnect: fakeCodex({ delay: 500 }) });
const entries: LogEntry[] = JSON.parse(readFileSync(resolve('packages/canvas/public/demo/log.json'), 'utf8'));
for (const title of ['Zwaailicht test', 'Sudoku test', 'Nachtwacht test']) {
  const root = join(dir, title);
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  writeFileSync(join(root, 'README.md'), '# Disposable multi-project test\n');
  const lane = daemon.lanes.register(root, daemon.me.id, 'codex');
  const versionId = daemon.store.state.laneVersions[lane.id]![0]!;
  // Native Claude status controls are usable without sending any message to a real agent.
  daemon.store.setMeta(`native:${lane.id}:claude`, `test-${lane.id}`);
  for (const entry of entries) {
    if (entry.op.type === 'map.updated') daemon.store.append({ kind: 'system' }, { ...entry.op, laneId: lane.id });
    if (entry.op.type === 'frame.captured') {
      const frame = entry.op.frame;
      const hash = daemon.store.putImage(readFileSync(resolve('packages/canvas/public/demo/images', frame.image.hash)), 'webp');
      daemon.store.append({ kind: 'system' }, { type: 'frame.captured', frame: { ...frame, id: `${lane.id}_${frame.id}`, laneId: lane.id, versionId, image: { ...frame.image, hash } } });
    }
  }
  console.log(`${title}: http://127.0.0.1:4760/?local&project=${lane.id}`);
}
console.log(`Disposable data: ${dir}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void daemon.close().then(() => process.exit()));
