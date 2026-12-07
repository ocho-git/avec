// A system prompt over the app (notifications, location, tracking, access to photos and the like) must never end up
// in a still, and must not leave the app behind it unreachable. iOS shows it above every app; the accessibility tree
// then holds the prompt instead of the app, under a root element with no name (an app's own screen, an alert it shows
// itself included, keeps the app's name there).
//
// It is found by that structure, not by its words, so a simulator in any language is covered, and answered by where
// its buttons are: what lets the app go on as for a person who said yes, unless the screen map says no to it. The shape
// alone is not enough to tap: a screen of the app's own could have it. iOS's own process must also be in front
// (`systemInFront`), as serve-sim says: measured on iOS 27, SpringBoard while the location prompt was up, the app's own
// bundle once it was answered.
import type { ElementRegion } from '@avec/protocol';

/** What a prompt asks for, as far as its shape tells: two buttons side by side, or two or more stacked. */
export type PromptShape = 'side by side' | 'stacked';

export interface SystemAlert {
  title: string;
  shape: PromptShape;
  /** The button to tap. */
  answer: ElementRegion;
}

/**
 * The prompt in a reading of the tree, if one is up. `nameless`: the tree's root had no name. `deny`: the shapes to
 * say no to (`promptAnswers`).
 *
 * Where the buttons are says which is which on iOS's own prompts: side by side (notifications), no on the left and
 * yes on the right; two stacked (tracking), no above yes; three or more stacked (location, photos), no at the bottom
 * and the yes for using the app just above it.
 */
export function systemAlert(elements: readonly ElementRegion[], nameless: boolean, deny: ReadonlySet<PromptShape> = new Set()): SystemAlert | undefined {
  if (!nameless || elements.some((e) => e.identifier)) return undefined;
  const buttons = elements.filter((e) => e.kind === 'Button' && e.frame.width > 0 && e.frame.height > 0);
  if (buttons.length < 2 || buttons.length > 4) return undefined;
  const title = elements.find((e) => e.kind === 'StaticText' && e.label)?.label ?? 'a system prompt';
  const sideBySide = buttons.length === 2 && Math.abs(buttons[0]!.frame.y - buttons[1]!.frame.y) < 2;
  if (sideBySide) {
    const [left, right] = [...buttons].sort((a, b) => a.frame.x - b.frame.x) as [ElementRegion, ElementRegion];
    return { title, shape: 'side by side', answer: deny.has('side by side') ? left : right };
  }
  const stack = [...buttons].sort((a, b) => a.frame.y - b.frame.y);
  const no = stack.length === 2 ? stack[0]! : stack.at(-1)!;
  const yes = stack.length === 2 ? stack[1]! : stack.at(-2)!;
  return { title, shape: 'stacked', answer: deny.has('stacked') ? no : yes };
}

/** Whether the process serve-sim says is in front is iOS's own, as when one of its prompts is over the app. */
export function systemInFront(bundleId: string | undefined, app?: string): boolean {
  return !!bundleId && bundleId !== app && bundleId.startsWith('com.apple.');
}

/** `simctl privacy` names: what can be granted or refused before launch, so no prompt comes up for it. */
export const SETTABLE = new Set(['calendar', 'contacts-limited', 'contacts', 'location', 'location-always', 'photos-add', 'photos', 'media-library', 'microphone', 'motion', 'reminders', 'siri']);

/**
 * How the screen map's `launch.deny` is met. What `simctl privacy` can set is refused before launch; for the rest the
 * prompt's shape says what it is: notifications are the only prompt with two buttons side by side, tracking the only
 * one with two stacked.
 */
export function promptAnswers(deny: readonly string[] = []): { revoke: string[]; shapes: Set<PromptShape> } {
  const shapes = new Set<PromptShape>();
  if (deny.includes('notifications')) shapes.add('side by side');
  if (deny.includes('tracking')) shapes.add('stacked');
  return { revoke: deny.filter((d) => SETTABLE.has(d)), shapes };
}
