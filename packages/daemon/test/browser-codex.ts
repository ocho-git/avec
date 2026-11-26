// Manual browser test: an isolated daemon and checkout, using existing sample pictures only.
// node packages/daemon/test/browser-codex.ts [--real]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LogEntry } from '@avec/protocol';
import { startDaemon } from '../src/server.ts';
import { fakeCodex } from './fake-codex.ts';
import { CodexRpc } from '../src/codex/rpc.ts';
const dir = mkdtempSync(join(tmpdir(), 'avec-browser-'));
const root = join(dir, 'project');
execFileSync('git', ['init', '-q', root]);
writeFileSync(join(root, 'README.md'), '# Avec disposable browser test\n');
execFileSync('git', ['-C', root, 'add', '.']);
execFileSync('git', ['-C', root, '-c', 'user.name=Avec test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'Initial sample']);
const real = process.argv.includes('--real');
const daemon = await startDaemon({ port: real ? 4759 : 4758, home: join(dir, 'data'), tidyStills: false, codexConnect: real ? async (cwd, handlers, env) => {
  const rpc = new CodexRpc(cwd, handlers, env);
  await rpc.initialize(); return rpc;
} : fakeCodex({ delay: 500 }) });
const lane = daemon.lanes.register(root, daemon.me.id, 'claude');
const entries: LogEntry[] = JSON.parse(readFileSync(resolve('packages/canvas/public/demo/log.json'), 'utf8'));
const versionId = daemon.store.state.laneVersions[lane.id]![0]!;
for (const entry of entries) {
  if (entry.op.type === 'map.updated') daemon.store.append({ kind: 'system' }, { ...entry.op, laneId: lane.id });
  if (entry.op.type === 'frame.captured') {
    const frame = entry.op.frame;
    const hash = daemon.store.putImage(readFileSync(resolve('packages/canvas/public/demo/images', frame.image.hash)), 'webp');
    daemon.store.append({ kind: 'system' }, { type: 'frame.captured', frame: { ...frame, laneId: lane.id, versionId, image: { ...frame.image, hash } } });
  }
}
console.log(`Browser test (${real ? 'real Codex' : 'fake Codex; no commands run'}): http://127.0.0.1:5173/?source=daemon&daemon=${daemon.port}`);
console.log(`Disposable checkout: ${root}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void daemon.close().then(() => process.exit()));
