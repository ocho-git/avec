// A release install's two links: `current`, the release that runs, and `previous`, the one `avec rollback` goes back to.
import { existsSync, readlinkSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

/** Swaps `current` and `previous`, each by a link moved into place in one step. Returns the release now current. */
export function swapReleases(prefix: string): { back: string; from: string } {
  const previous = join(prefix, 'previous'), current = join(prefix, 'current');
  let back: string, from: string;
  try { back = readlinkSync(previous); from = readlinkSync(current); } catch { throw new Error('There is no earlier version to go back to.'); }
  if (!existsSync(back)) throw new Error('The earlier version is no longer on this Mac.');
  const tmp = (name: string) => join(prefix, `.${name}-${process.pid}`);
  symlinkSync(back, tmp('current'));
  renameSync(tmp('current'), current);
  symlinkSync(from, tmp('previous'));
  renameSync(tmp('previous'), previous);
  return { back, from };
}
