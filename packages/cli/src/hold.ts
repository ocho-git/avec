// Two small files in the daemon's folder that keep Avec from being started behind the owner's back.
// `held`: the owner stopped Avec on purpose, or an update is running. The Claude plugin reads it and does not start
// Avec until `avec start` (or any command that starts it) clears it. An update's hold goes stale after 15 minutes,
// so a crashed update cannot keep Avec down for good.
// `daemon.lock`: taken before the daemon opens its store, so two starts at once cannot both open it.
import { closeSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export type HoldReason = 'stopped' | 'updating';
export const HOLD_FILE = 'held';
export const UPDATE_HOLD_MS = 15 * 60_000;

export function hold(home: string, why: HoldReason): void {
  writeFileSync(join(home, HOLD_FILE), JSON.stringify({ why, at: Date.now() }) + '\n', { mode: 0o600 });
}

export function held(home: string, now = Date.now()): HoldReason | undefined {
  try {
    const { why, at } = JSON.parse(readFileSync(join(home, HOLD_FILE), 'utf8')) as { why?: unknown; at?: unknown };
    if (why === 'stopped') return why;
    if (why === 'updating' && typeof at === 'number' && now - at < UPDATE_HOLD_MS) return why;
  } catch { /* None. */ }
  return undefined;
}

export function release(home: string): void {
  rmSync(join(home, HOLD_FILE), { force: true });
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
};

/**
 * Takes the daemon's lock, or answers false when a live daemon holds it. A lock left by a process that is gone is
 * taken over. Returns the release.
 */
export function lockDaemon(home: string, pid = process.pid): (() => void) | false {
  const file = join(home, 'daemon.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      writeSync(fd, String(pid));
      closeSync(fd);
      return () => { try { if (readFileSync(file, 'utf8').trim() === String(pid)) rmSync(file, { force: true }); } catch { /* Gone. */ } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let owner = 0;
      try { owner = Number(readFileSync(file, 'utf8').trim()); } catch { /* Being written: treat as live. */ return false; }
      if (owner && owner !== pid && alive(owner)) return false;
      rmSync(file, { force: true });
    }
  }
  return false;
}
