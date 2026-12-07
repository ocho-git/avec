// Codex's own program (about 360 MB) is not shipped in a release: most Macs use Claude only. The first time Codex is
// used, Avec fetches the pinned version from npm and checks it against the sha512 written in the release's own
// package-lock.json, which the release signature covers. Nothing unchecked runs, and a source checkout, which has it
// installed by npm, fetches nothing.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { avecHome } from '../store.ts';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
/** Larger than any Codex build so far (about 150 MB packed), so a runaway download stops. */
const MAX_BYTES = 400 * 1024 * 1024;

export interface CodexFetchOptions {
  /** Avec's folder: the fetched program is kept in `codex/` there, once per version. */
  dir?: string;
  /** The folder holding `@openai/codex`, where the program's package is linked in. */
  modules?: string;
  /** The package-lock.json whose pin is trusted. */
  lock?: string;
  arch?: string;
  fetch?: typeof fetch;
}

/** The pin for this Mac's Codex program, from the lock: where it is and the sha512 it must have. */
export function codexPin(lock: string, arch: string = process.arch): { name: string; url: string; integrity: string } {
  const name = `@openai/codex-darwin-${arch === 'x64' ? 'x64' : 'arm64'}`;
  const entry = JSON.parse(readFileSync(lock, 'utf8')).packages?.[`node_modules/${name}`];
  const url = entry?.resolved, integrity = entry?.integrity;
  if (typeof url !== 'string' || !url.startsWith('https://registry.npmjs.org/@openai/codex/-/') || typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+=*$/.test(integrity)) {
    throw new Error('This Avec has no pinned Codex program for this Mac. Reinstall Avec.');
  }
  return { name, url, integrity };
}

let fetching: Promise<void> | undefined;

/** Makes sure Codex's program is there (fetched and checked once, if a release left it out); returns its CLI script. */
export async function codexReady(options: CodexFetchOptions = {}): Promise<string> {
  const modules = options.modules ?? dirname(dirname(dirname(require.resolve('@openai/codex/package.json'))));
  const cli = join(modules, '@openai', 'codex', 'bin', 'codex.js');
  const lock = options.lock ?? join(dirname(modules), 'package-lock.json');
  const arch = options.arch ?? process.arch;
  const target = join(modules, '@openai', `codex-darwin-${arch === 'x64' ? 'x64' : 'arm64'}`);
  if (existsSync(join(target, 'package.json'))) return cli;
  fetching ??= fetchCodex(target, lock, arch, options).finally(() => { fetching = undefined; });
  await fetching;
  return cli;
}

async function fetchCodex(target: string, lock: string, arch: string, options: CodexFetchOptions): Promise<void> {
  const pin = codexPin(lock, arch);
  const kept = join(options.dir ?? avecHome(), 'codex', pin.integrity.slice(7, 27).replace(/[+/]/g, '_'));
  if (!existsSync(join(kept, 'package', 'package.json'))) {
    const res = await (options.fetch ?? fetch)(pin.url, { signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`Could not download Codex (npm answered ${res.status}). Try again.`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) throw new Error('The Codex download was larger than any Codex build. Nothing was kept.');
      chunks.push(Buffer.from(chunk));
    }
    const archive = Buffer.concat(chunks);
    if (`sha512-${createHash('sha512').update(archive).digest('base64')}` !== pin.integrity) {
      throw new Error('The Codex download does not match the version this Avec pins. Nothing was kept.');
    }
    const temp = `${kept}.part-${process.pid}`;
    rmSync(temp, { recursive: true, force: true });
    mkdirSync(temp, { recursive: true });
    try {
      writeFileSync(join(temp, 'codex.tgz'), archive);
      await run('/usr/bin/tar', ['-xzf', join(temp, 'codex.tgz'), '-C', temp]);
      rmSync(join(temp, 'codex.tgz'));
      if (!existsSync(join(temp, 'package', 'package.json'))) throw new Error('The Codex download was not a Codex package. Nothing was kept.');
      rmSync(kept, { recursive: true, force: true });
      renameSync(temp, kept);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  // Linked where Codex's own script looks for it.
  rmSync(target, { recursive: true, force: true });
  symlinkSync(join(kept, 'package'), target);
}
