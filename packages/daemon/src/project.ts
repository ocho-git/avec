import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { Platform, ScreenMap } from '@avec/protocol';
import { readMap } from './capture/flows.ts';
import { discoverRoutes, routeScreen } from './routes.ts';

export function platformsAt(root: string): Platform[] {
  const read = readMap(root);
  if (read && !('problems' in read)) {
    const native = !!(read.map.app.project || read.map.app.bundleId || read.map.screens.some(s => s.states.some(t => t.preview)));
    if (read.map.app.web) return native ? ['ios', 'web'] : ['web'];
    if (native) return ['ios'];
  }
  const pkg = packageAt(root);
  return pkg?.scripts?.dev ? ['web'] : ['ios'];
}
function packageAt(root: string): any {
  try { return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); } catch { return undefined; }
}
/** Make a reviewable starting map; never replace an agent-maintained map. */
export function prepareWeb(root: string): void {
  if (existsSync(join(root, '.avec/map.json'))) return;
  const pkg = packageAt(root);
  if (!pkg?.scripts?.dev) return;
  const dependencies = { ...pkg.dependencies, ...pkg.devDependencies };
  const next = !!dependencies.next, vite = !!dependencies.vite;
  // Unknown servers need an explicit local origin/command rather than guessed flags.
  if (!next && !vite) return;
  const port = 3100 + createHash('sha256').update(root).digest().readUInt16BE(0) % 4000;
  const command = ['npm', 'run', 'dev', '--', next ? '--hostname' : '--host', '127.0.0.1', '--port', String(port), ...(next ? Number(String(dependencies.next).match(/\d+/)?.[0]) >= 16 ? ['--webpack'] : [] : ['--strictPort'])];
  const paths = discoverRoutes(root).filter(p => !p.path.includes('['));
  if (!paths.length) paths.push({ path: '/', source: '' });
  const used = new Set<string>();
  const map: ScreenMap = { version: 1, app: { name: pkg.name || 'Web project', web: { origin: `http://127.0.0.1:${port}`, command, ...(pkg.scripts.build ? { build: ['npm', 'run', 'build'] } : {}) } }, screens: paths.map(p => routeScreen(p, used)), transitions: [], flows: [] };
  mkdirSync(join(root, '.avec'), { recursive: true });
  writeFileSync(join(root, '.avec/map.json'), JSON.stringify(map, null, 2) + '\n', { flag: 'wx' });
}
