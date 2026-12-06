// Builds the lane's app for the simulator and installs it, so flows are walked on what the code is now.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Lane, ScreenMap } from '@avec/protocol';
import { coverageSettings } from './coverage.ts';
import type { Simulator } from './simulator.ts';

const run = promisify(execFile);

/**
 * Builds and installs when the map names a project and a scheme. Without them the app is taken as installed already.
 * Returns how long the build took and where the app is, or undefined when there was nothing to build.
 * The build carries the compiler's coverage counters, so a still can say which code drew it (coverage.ts).
 */
export async function buildAndInstall(home: string, lane: Lane, map: ScreenMap, sim: Simulator, target: { scheme?: string; bundleId?: string } = map.app, extra: { settings: readonly string[]; derived: string } = { settings: [], derived: join(home, 'derived', lane.id) }): Promise<{ seconds: number; app: string; derived: string } | undefined> {
  const { project } = map.app;
  const { scheme, bundleId } = target;
  if (!project || !scheme) return undefined;
  const { derived } = extra;
  const started = Date.now();
  try {
    await run('xcodebuild', ['build', '-project', join(lane.repoRoot, project), '-scheme', scheme, '-configuration', 'Debug', '-destination', `id=${sim.udid}`, '-derivedDataPath', derived, '-quiet', ...coverageSettings, ...extra.settings], { maxBuffer: 50_000_000, timeout: 20 * 60_000 });
  } catch (error) {
    const output = String((error as { stdout?: string }).stdout ?? '') + String((error as { stderr?: string }).stderr ?? '');
    const errors = output.split('\n').filter((line) => /error:/.test(line)).slice(0, 8);
    throw new Error(`The app did not build.\n${errors.join('\n') || output.slice(-1500)}`);
  }
  const products = join(derived, 'Build', 'Products', 'Debug-iphonesimulator');
  const apps = existsSync(products) ? readdirSync(products).filter((name) => name.endsWith('.app')) : [];
  let app: string | undefined;
  for (const name of apps) {
    const { stdout } = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', join(products, name, 'Info.plist')]).catch(() => ({ stdout: '' }));
    if (!bundleId || stdout.trim() === bundleId) { app = join(products, name); break; }
  }
  if (!app) throw new Error(`The build finished but no app${bundleId ? ` with bundle id ${bundleId}` : ''} was found in ${products}.`);
  await sim.install(app);
  return { seconds: Math.round((Date.now() - started) / 1000), app, derived };
}
