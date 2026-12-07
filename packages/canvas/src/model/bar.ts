// The top-right bar is one row at every width. When it does not fit it gives things up in a fixed order, one step at
// a time, until it does: the huddle's label first, then the agents and the people fold into stacks, then the least
// used panels go behind a "more" button (Sharing, then the simulator). Comments never does. Pure.

/** Each step, in the order the bar takes them. */
export const BAR_STEPS = ['huddleIcon', 'stacks', 'sharingInMore', 'simulatorInMore'] as const;
export type BarStep = (typeof BAR_STEPS)[number];

/** What the bar shows at a level: 0 is everything, each level adds the next step. */
export interface BarParts {
  /** The huddle's button keeps its label ("Huddle"). */
  huddleLabel: boolean;
  /** Claude and Codex overlap as a stack, and the people show as one face and a count. */
  stacked: boolean;
  /** Panels shown behind "more" instead of in the row. */
  inMore: readonly ('sharing' | 'simulator')[];
}

export const BAR_MAX = BAR_STEPS.length;

export function barParts(level: number): BarParts {
  const on = (step: BarStep) => level > BAR_STEPS.indexOf(step);
  return {
    huddleLabel: !on('huddleIcon'),
    stacked: on('stacks'),
    inMore: [...(on('sharingInMore') ? ['sharing' as const] : []), ...(on('simulatorInMore') ? ['simulator' as const] : [])],
  };
}

/** The next level to try: one more step while the row does not fit, never past the last. */
export function nextBarLevel(level: number, overflowing: boolean): number {
  return overflowing ? Math.min(BAR_MAX, level + 1) : level;
}
