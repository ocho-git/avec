// A system prompt over the app (notifications, location, tracking, access to photos and the like) must never end up
// in a still, and must not leave the app behind it unreachable. iOS shows it above every app, and the accessibility
// tree then holds the prompt instead of the app: its title, its text and its buttons.
//
// Notifications cannot be set beforehand with `simctl privacy`, and an app asks when it likes, so prompts are found in
// the tree of every picture and answered with a tap, and the picture is taken again.
import type { ElementRegion } from '@avec/protocol';

/** The buttons iOS puts on its own permission prompts. */
const PROMPT_BUTTONS = new Set(['Allow', 'Don’t Allow', "Don't Allow", 'Allow While Using App', 'Allow Once', 'Ask App Not to Track', 'OK', 'Allow Full Access', 'Limit Access…', 'Select Photos…', 'Allow Access to All Photos', 'Keep Current Selection']);

/** The answer tapped, in this order: what lets the app go on as it would for a person who said yes. */
const ANSWERS = ['Allow', 'Allow While Using App', 'Allow Full Access', 'Allow Access to All Photos', 'OK', 'Keep Current Selection'];

/** How iOS words the title of its permission prompts: the app's name in quotes, asking for something. */
const PROMPT_TITLE = /“[^”]+”.*(Would Like|Wants|to Use|to Access|to Track|to Send|to Find|to Connect)|^Allow “[^”]+” to /;

export interface SystemAlert {
  title: string;
  /** The button to tap. */
  answer: ElementRegion;
}

/** The system prompt in a reading of the tree, if one is up. */
export function systemAlert(elements: readonly ElementRegion[]): SystemAlert | undefined {
  const title = elements.find((e) => e.kind !== 'Button' && e.label && PROMPT_TITLE.test(e.label));
  if (!title) return undefined;
  const buttons = elements.filter((e) => e.kind === 'Button' && e.label && PROMPT_BUTTONS.has(e.label));
  if (!buttons.length) return undefined;
  const answer = ANSWERS.map((label) => buttons.find((b) => b.label === label)).find(Boolean) ?? buttons.at(-1)!;
  return { title: title.label!, answer };
}
