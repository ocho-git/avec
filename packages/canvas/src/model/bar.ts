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

// The bar's status is not in its row: one small chip hangs from the bar's bottom edge, under the icon it is about, so
// a word never makes the bar wider. One at a time: a failure beats something working, which beats quiet words.

/** What a chip is about: the screens (under the simulator's button), an agent (under its dot), or the canvas. */
export type ChipAnchor = 'bar' | 'device' | 'claude' | 'codex';
export type ChipTone = 'failure' | 'working' | 'idle';
export interface BarChip {
  text: string;
  anchor: ChipAnchor;
  tone: ChipTone;
  /** The full note, for the tooltip. */
  title?: string;
}

export interface BarStatus {
  /** The canvas's own connection. */
  connection: 'ok' | 'reconnecting' | 'failed';
  /** The demo's stills, shown with no Mac behind them. */
  sample?: boolean;
  /** A change held for the owner's yes, in its plain words (model/asks.ts `heldLine`), and how it stands. */
  held?: { line: string; answer: 'waiting' | 'queued' | 'yes' | 'no' };
  /** The stills being refreshed, or a refresh that failed. */
  screens?: { phase: 'updating' | 'ready' | 'failed'; note?: string };
  /** A linked chat's own status words (status-words.ts), per agent. */
  chats?: Partial<Record<'claude' | 'codex', readonly string[]>>;
}

const RANK: Record<ChipTone, number> = { failure: 0, working: 1, idle: 2 };

/** The one chip the bar shows now, if any. */
export function barChip(s: BarStatus): BarChip | null {
  const all: BarChip[] = [];
  if (s.connection === 'failed') all.push({ text: 'Not connected', anchor: 'bar', tone: 'failure' });
  if (s.connection === 'reconnecting') all.push({ text: 'Reconnecting', anchor: 'bar', tone: 'working' });
  if (s.screens?.phase === 'failed') all.push({ text: 'Screen refresh failed · older screens shown', anchor: 'device', tone: 'failure', ...(s.screens.note ? { title: s.screens.note } : {}) });
  if (s.screens?.phase === 'updating') all.push({ text: 'Updating screens', anchor: 'device', tone: 'working' });
  if (s.held) all.push({ text: s.held.line, anchor: 'claude', tone: s.held.answer === 'yes' || s.held.answer === 'queued' ? 'working' : 'idle' });
  for (const agent of ['claude', 'codex'] as const) {
    const words = s.chats?.[agent];
    if (!words?.length) continue;
    // A chat that is just linked has nothing to say; the screens' words are the screens' chip.
    const said = words.filter((w) => w !== 'linked' && w !== 'screens updating');
    if (!said.length) continue;
    const line = said.join(' · ');
    all.push({ text: line.charAt(0).toUpperCase() + line.slice(1), anchor: agent, tone: said.includes('started before the update') ? 'failure' : 'idle' });
  }
  if (s.sample) all.push({ text: 'Sample stills', anchor: 'bar', tone: 'idle' });
  return all.sort((a, b) => RANK[a.tone] - RANK[b.tone])[0] ?? null;
}

/**
 * Where a chip goes across the page: centred under its icon (`anchor`, the icon's left and right), moved sideways to
 * stay `margin` inside the viewport, its pointer kept under the icon (`pointer`, from the chip's left edge, never
 * closer than `inset` to its rounded ends).
 */
export function chipPlace(anchor: { left: number; right: number }, width: number, viewport: number, margin = 8, inset = 10): { left: number; width: number; pointer: number } {
  const w = Math.min(width, viewport - 2 * margin);
  const centre = (anchor.left + anchor.right) / 2;
  const left = Math.max(margin, Math.min(viewport - margin - w, centre - w / 2));
  return { left, width: w, pointer: Math.max(inset, Math.min(w - inset, centre - left)) };
}
