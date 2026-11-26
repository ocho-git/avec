import type { Appearance } from '@avec/protocol';
import type { Simulator } from './simulator.ts';

/** Called inside the simulator queue; restore the user's setting even if a capture fails. */
export async function withAppearance<T>(sim: Pick<Simulator, 'simctl' | 'udid'>, appearance: Appearance, work: () => Promise<T>): Promise<T> {
  const before = (await sim.simctl('ui', sim.udid, 'appearance')).stdout.trim().toLowerCase();
  if (before !== 'light' && before !== 'dark') throw Error('Could not read simulator appearance.');
  try {
    await sim.simctl('ui', sim.udid, 'appearance', appearance);
    return await work();
  } finally { await sim.simctl('ui', sim.udid, 'appearance', before); }
}
