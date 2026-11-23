// The helper that makes a smaller copy of the simulator's stream (native/rescale.swift). It is built on this Mac
// the first time it is needed, which takes a couple of seconds, and kept beside the daemon's other files.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const source = join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'rescale.swift');
const built = new Map<string, Promise<string | undefined>>();

/** Path of the built helper, or undefined when it cannot be built here (then the full stream is sent instead). */
export function rescaleHelper(dir: string): Promise<string | undefined> {
  let known = built.get(dir);
  if (!known) {
    known = (async () => {
      try {
        const name = `rescale-${createHash('sha256').update(readFileSync(source)).digest('hex').slice(0, 12)}`;
        const path = join(dir, 'bin', name);
        if (existsSync(path)) return path;
        mkdirSync(join(dir, 'bin'), { recursive: true });
        const making = `${path}.${process.pid}.making`;
        await promisify(execFile)('xcrun', ['swiftc', '-O', '-o', making, source], { timeout: 120_000 });
        renameSync(making, path);
        return path;
      } catch {
        return undefined;
      }
    })();
    built.set(dir, known);
  }
  return known;
}

export interface Size {
  width: number;
  height: number;
  /** Pictures a second. */
  rate: number;
}

/** The same bits for each pixel as serve-sim spends on the full stream; a calm screen uses far less. */
export const bitsFor = (size: Size): number => Math.round(size.width * size.height * size.rate * 0.1);

/** Starts the helper: the full stream goes into its stdin, the smaller one comes out of its stdout. */
export function startRescale(helper: string, size: Size): ChildProcess {
  return spawn(helper, [String(size.width), String(size.height), String(size.rate), String(bitsFor(size))], { stdio: ['pipe', 'pipe', 'ignore'] });
}
