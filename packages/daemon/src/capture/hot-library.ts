// The hot-reload library: InjectionLite at a pinned commit, patched, plus Avec's shim (packages/daemon/hot-reload),
// built once per Xcode version into Avec's own folder. Never part of the app or its project.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { GIT } from '../git.ts';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const INJECTION_LITE = { url: 'https://github.com/johnno1962/InjectionLite', commit: '6deabedc623793c611275bf7ff5be7a1e27b4979' };
/** The repository's copy of the shim, the patch and the pins. */
export const SOURCES = new URL('../../hot-reload/', import.meta.url).pathname;

/** What decides the build: the Xcode version and every file of the shim. A change to either builds it again. */
export async function libraryKey(xcode?: string): Promise<string> {
  const version = xcode ?? (await run('xcodebuild', ['-version'])).stdout.trim().split('\n').at(-1)!.replace(/^Build version /, '');
  const hash = createHash('sha256').update(INJECTION_LITE.commit);
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (name.name.startsWith('.')) continue;
      const path = join(dir, name.name);
      if (name.isDirectory()) walk(path);
      else hash.update(path.slice(SOURCES.length)).update(readFileSync(path));
    }
  };
  walk(SOURCES);
  return `${version.replace(/[^A-Za-z0-9.]/g, '')}-${hash.digest('hex').slice(0, 12)}`;
}

const building = new Map<string, Promise<string>>();

/**
 * Libraries of an older Xcode or older sources, removed once a newer one is built. The newest two stay (`keep` and the
 * one before it), so switching back to the Xcode before costs no build; one still building (`.building`) and anything
 * not named as a library's folder are left alone.
 */
export function pruneLibraries(folder: string, keep: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  const built = (name: string) => { try { return statSync(join(folder, name)).mtimeMs; } catch { return 0; } };
  const others = names.filter((name) => name !== keep && !name.endsWith('.building') && /^[A-Za-z0-9.]*-[0-9a-f]{12}$/.test(name))
    .sort((a, b) => built(b) - built(a));
  const old = others.slice(1);
  for (const name of old) rmSync(join(folder, name), { recursive: true, force: true });
  return old;
}

/**
 * The library's path, built first when this Xcode version has none yet (about a minute, once; it fetches the pinned
 * sources). The build refuses package versions other than the pinned ones.
 */
export function hotLibrary(home: string): Promise<string> {
  return libraryKey().then((key) => {
    const dir = join(home, 'hot-reload', key);
    const lib = join(dir, 'AvecHotReload.framework', 'AvecHotReload');
    if (existsSync(lib)) return lib;
    let job = building.get(dir);
    if (!job) {
      job = build(dir, lib).finally(() => building.delete(dir));
      building.set(dir, job);
    }
    return job;
  });
}

async function build(dir: string, lib: string): Promise<string> {
  const work = `${dir}.building`;
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const lite = join(work, 'InjectionLite'), shim = join(work, 'AvecHotReload');
  try {
    // Avec's own copy of a public repository, in Avec's own folder: no project is touched, and none of the user's git
    // settings, hooks or credentials are read.
    const env = { PATH: '/usr/bin:/bin', HOME: work, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
    await run(GIT, ['clone', '--quiet', '--no-recurse-submodules', INJECTION_LITE.url, lite], { timeout: 120_000, env });
    await run(GIT, ['-C', lite, 'checkout', '--quiet', INJECTION_LITE.commit], { env });
    await run(GIT, ['-C', lite, 'apply', join(SOURCES, 'injectionlite.patch')], { env });
    cpSync(SOURCES, shim, { recursive: true });
    await run('xcodebuild', ['build', '-scheme', 'AvecHotReload', '-destination', 'generic/platform=iOS Simulator', '-configuration', 'Debug',
      '-derivedDataPath', join(work, 'dd'), '-clonedSourcePackagesDirPath', join(work, 'spm'), '-onlyUsePackageVersionsFromResolvedFile', '-disableAutomaticPackageResolution', '-quiet'],
      { cwd: shim, maxBuffer: 50_000_000, timeout: 15 * 60_000 });
    const built = join(work, 'dd', 'Build', 'Products', 'Debug-iphonesimulator', 'PackageFrameworks', 'AvecHotReload.framework');
    if (!existsSync(join(built, 'AvecHotReload'))) throw new Error('the build finished without the library');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    renameSync(built, join(dir, 'AvecHotReload.framework'));
    writeFileSync(join(dir, 'built.json'), JSON.stringify({ at: new Date().toISOString(), injectionLite: INJECTION_LITE.commit }));
    pruneLibraries(dirname(dir), basename(dir));
    return lib;
  } catch (error) {
    const said = String((error as { stderr?: string }).stderr ?? '').split('\n').filter((l) => /error/.test(l)).slice(0, 5).join('\n');
    throw new Error(`The hot-reload library did not build: ${said || (error instanceof Error ? error.message : String(error))}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
