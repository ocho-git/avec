// What the hold card on a Mac's own canvas says: a change made for someone else waits for its owner's yes before it
// builds. One card, in a few short parts: a title that says what is waiting, one quiet line of facts (when, where, with
// whose edits), at most one note when something stands in the way, and the answers. Pure, so every state can be
// rendered and tested from plain input.

import { CHANGE_GROUP_LABEL, changeGroup, runsCode, type Change, type ChangeGroup, type ChangeHow } from '@avec/protocol';

export type HoldAction = 'firstBuild' | 'decline' | 'build' | 'buildThis' | 'back' | 'buildAfter' | 'recheck';

export interface HoldInput {
  /** Waiting for an answer, said no to, a yes the Mac has not taken, or a yes waiting for a chat to finish. */
  kind: 'waiting' | 'declined' | 'notTaken' | 'queued';
  /** "Anna’s", "Anna and Bo’s". */
  whose: string;
  /** The worktrees a yes builds: "Checkout", "Checkout and Onboarding". */
  where: string;
  /** The name already shown above the card (the home list's project heading): left out of the title when it is all `where` says. */
  shownAbove?: string;
  /** "this Mac", "Bo’s Mac". */
  mac: string;
  /** The letter of a take, when the change is one. */
  take?: string;
  /** A worktree new to Avec: its name. Asked on its own, with no person behind it. */
  newCheckout?: string;
  /** Its build commands have not run on that Mac yet. */
  firstBuild?: boolean;
  /** The owner's own edits are in it too. */
  mine?: boolean;
  /** When the first request in it came, already put in words: "Mon 2:05 PM". */
  asked?: string;
  /** Asked again after the owner's yes: what it would build changed since. */
  again?: boolean;
  /** Why Avec could not read the change, as the Mac says it. */
  unread?: string;
  /** A chat still works on the change: the card is there once, and its yes waits until the chat stops. */
  working?: boolean;
  /** The project's own dev server keeps reloading these edits: Avec did not start it, so cannot stop it. */
  ownServer?: boolean;
  /** This page can ask its Mac to read the change again (its own page, not the shared canvas). */
  mayRecheck?: boolean;
  /** This browser cannot answer for that Mac: the line that says so, instead of the answers. */
  untrusted?: string | null;
  /** Who said no: "You", "Bo". */
  declinedBy?: string;
  /** The chat a queued yes waits for. */
  agent?: 'claude' | 'codex';
  /**
   * The project is guarded (runs.ts on the Mac): this card asks for its tree as it is now. Back to normal is always
   * offered, and what changed since the last approved tree is listed (its Mac's owner alone is sent the names).
   */
  guarded?: boolean;
  changed?: readonly string[];
  changedMore?: number;
  /** Every change (up to MAX_CHANGES) and how many there were: the owner's alone, listed in full on the card. */
  changes?: readonly Change[];
  changeCount?: number;
  /** Someone's words reached a chat Avec could not name: every project on this Mac is guarded with this one. */
  wide?: boolean;
  /** Guarded, and its map serves from the owner's own dev server: Avec does not show it until Back to normal. */
  guardedOwnServer?: boolean;
}

/** One group of a guarded card's changes: Source, Configuration, Packages, Other files. */
export interface ChangeList {
  group: ChangeGroup;
  label: string;
  count: number;
  /** How many of them decide what runs when it builds. */
  runs: number;
  items: { path: string; how: ChangeHow; runs: boolean }[];
}

export interface HoldNote {
  /** `wait`: it sorts itself out. `warn`: someone has to look. */
  tone: 'wait' | 'warn';
  text: string;
}

export interface HoldView {
  /** Answered or waiting on something else: no shadow, dimmer, no strong answer. */
  quiet: boolean;
  title: string;
  /** One line of facts, joined with a middle dot. */
  meta?: string;
  notes: HoldNote[];
  actions: HoldAction[];
  /** A guarded card's changes, grouped, for its Mac's owner: every path, with the ones that decide what runs marked. */
  changes?: { groups: ChangeList[]; total: number; runs: number; more: number };
}

export const HOLD_LABEL: Record<HoldAction, string> = {
  firstBuild: 'Allow first build',
  decline: 'Don’t build',
  build: 'Build and run',
  buildThis: 'Build this',
  back: 'Back to normal',
  buildAfter: 'Build it after all',
  recheck: 'Try again',
};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function holdView(input: HoldInput): HoldView {
  const notes: HoldNote[] = [];
  const answers = !input.untrusted;
  const what = input.take ? `take ${input.take}` : 'change';
  const inWhere = input.shownAbove !== undefined && input.shownAbove === input.where ? '' : ` in ${input.where}`;

  if (input.kind === 'queued') {
    return { quiet: true, title: `Building when ${input.agent === 'codex' ? 'Codex' : 'Claude'} finishes`, meta: `${input.whose} ${what} in ${input.where}`, notes, actions: [] };
  }
  if (input.kind === 'notTaken') {
    return {
      quiet: true,
      title: `${capital(input.mac)} hasn’t taken your yes`,
      meta: `${input.whose} ${what} in ${input.where} stays unbuilt`,
      notes: [{ tone: 'warn', text: `If ${input.mac} runs an older Avec, update Avec on it.` }],
      actions: [],
    };
  }

  // Why it asks again, then what stands in the way, most pressing first.
  if (input.again && input.kind === 'waiting') notes.push({ tone: 'wait', text: 'Changed since you said yes, so it asks again.' });
  if (input.unread) {
    const where = input.unread.includes(': ') ? input.unread.slice(0, input.unread.indexOf(': ')) : '';
    const why = where ? input.unread.slice(where.length + 2) : input.unread;
    const fix = input.kind === 'declined' ? 'If it stays that way, check it by hand, then Back to normal.' : 'If it stays that way, choose Don’t build, check it by hand, then Back to normal.';
    // The Mac's reason is a sentence in plain words: "The project’s git folder is damaged." Named by worktree.
    const plain = where ? why.replace(/^The project’s /, `${where}’s `) : why;
    notes.push({ tone: 'warn', text: `Avec can’t read the change. ${plain.replace(/([^.])$/, '$1.')} Nothing builds until it can. ${fix}` });
  }
  // A guarded project's yes covers the tree as it is when you answer, so a chat still working is no reason to wait.
  if (input.working && !input.guarded && (input.kind === 'waiting' || input.kind === 'declined')) notes.push({ tone: 'wait', text: 'A chat is still working in this project. You can answer when it stops.' });
  if (input.ownServer) notes.push({ tone: 'warn', text: 'Your own dev server keeps reloading these edits. Stop it until you answer: Avec only stops what it started.' });
  if (input.untrusted) notes.push({ tone: 'wait', text: input.untrusted });

  if (input.guarded && !input.newCheckout) return guardedView(input, notes, answers);

  const facts = [
    input.asked ? `Asked ${input.asked}` : undefined,
    input.mine ? 'With your edits since' : undefined,
  ];

  if (input.kind === 'declined') {
    if (input.firstBuild) facts.push('First build not allowed yet');
    return {
      quiet: true,
      title: `${input.declinedBy ?? 'You'} said no to ${input.whose} ${what}`,
      meta: [`In ${input.where}`, ...facts.slice(1)].filter(Boolean).join(' · '),
      notes: [{ tone: 'wait', text: input.unread ? 'Nothing in it builds. Go back to normal once you’ve fixed it by hand.' : 'Nothing in it builds. Build it after all, or go back to normal once you’ve fixed it by hand.' }, ...notes],
      // Unreadable: nothing would build, so no Build it after all; Try again reads it again.
      // While a chat still works on it: only the first build alone, until it stops.
      actions: answers ? (input.working ? (input.firstBuild && !input.unread ? ['firstBuild' as const] : []) : [...(input.firstBuild && !input.unread ? ['firstBuild' as const] : []), 'back', ...(input.unread ? (input.mayRecheck ? ['recheck' as const] : []) : ['buildAfter' as const])]) : [],
    };
  }

  if (input.newCheckout) {
    return {
      quiet: false,
      title: `${input.newCheckout} is new to Avec`,
      meta: `Its build commands haven’t run on ${input.mac} yet`,
      notes,
      actions: answers ? ['build'] : [],
    };
  }

  if (input.firstBuild) notes.unshift({ tone: 'wait', text: `Its build commands haven’t run on ${input.mac} yet. You can allow just the first build.` });
  return {
    quiet: false,
    title: input.unread ? `Avec can’t read ${input.whose} ${what}${inWhere}` : input.working ? `${input.whose} ${what}${inWhere}` : `${input.whose} ${what} is ready${inWhere}`,
    meta: facts.filter(Boolean).join(' · ') || undefined,
    notes,
    // Unreadable: nothing would build, so the main answer is not offered; Try again reads it again.
    // While a chat still works on it, only Don't build (and the first build alone): a yes waits until it stops.
    actions: answers ? (input.unread ? [...(input.take ? [] : ['decline' as const]), ...(input.mayRecheck ? ['recheck' as const] : [])] : [...(input.firstBuild ? ['firstBuild' as const] : []), ...(input.take ? [] : ['decline' as const]), ...(input.working ? [] : ['build' as const])]) : [],
  };
}

/** "A.swift", "A.swift and Podfile", "A.swift, Podfile and 3 more": the last part of each path, as many as read well. */
export function changedLine(paths: readonly string[], more = 0): string {
  const names = paths.map((p) => p.slice(p.lastIndexOf('/') + 1) || p);
  const shown = names.slice(0, 3);
  const rest = names.length - shown.length + more;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/**
 * A guarded project's card: the tree as it is now, waiting for a yes. Who asked and since when; what changed since the
 * last approved tree; Build this, Don't build, Back to normal. The owner's own edits ask too, so the title is about
 * the project, not about whose change it is.
 */
/** The changes grouped for the card: code that decides what runs first in each group, then by path. */
export function changeLists(changes: readonly Change[], count = changes.length): HoldView['changes'] {
  const order: ChangeGroup[] = ['config', 'source', 'packages', 'other'];
  const groups = order.map((group) => {
    const items = changes.filter((c) => changeGroup(c.path) === group).map((c) => ({ path: c.path, how: c.how, runs: runsCode(c.path) }));
    items.sort((a, b) => Number(b.runs) - Number(a.runs) || (a.path < b.path ? -1 : 1));
    return { group, label: CHANGE_GROUP_LABEL[group], count: items.length, runs: items.filter((i) => i.runs).length, items };
  }).filter((g) => g.count > 0);
  return { groups, total: count, runs: groups.reduce((n, g) => n + g.runs, 0), more: Math.max(0, count - changes.length) };
}

function guardedView(input: HoldInput, before: HoldNote[], answers: boolean): HoldView {
  // Its own dev server: nothing to build or approve, only Back to normal shows it again.
  if (input.guardedOwnServer && !input.unread) {
    return {
      quiet: true,
      title: `${input.where} isn’t shown while guarded`,
      meta: [`Guarded since ${input.whose} request`, input.asked].filter(Boolean).join(' · '),
      notes: [{ tone: 'warn', text: 'This project uses your own dev server. While guarded Avec does not show it.' }, ...(answers ? [{ tone: 'wait' as const, text: 'Back to normal doesn’t make chats that already read the request forget it.' }] : [])],
      actions: answers ? ['back'] : [],
    };
  }
  const notes = [...before];
  const changes = input.changes?.length ? changeLists(input.changes, input.changeCount) : undefined;
  // Said once, beside Back to normal: going back does not take the request out of a chat that already read it.
  if (answers) notes.push({ tone: 'wait', text: 'Back to normal doesn’t make chats that already read the request forget it.' });
  if (input.wide) notes.unshift({ tone: 'warn', text: 'The request reached a chat Avec couldn’t name, so every project on this Mac is guarded.' });
  if (changes?.runs) notes.unshift({ tone: 'warn', text: `${changes.runs} of the changes decide what runs when it builds.` });
  if (changes) notes.unshift({ tone: 'wait', text: `${changes.total} change${changes.total === 1 ? '' : 's'} since your last yes.` });
  else if (input.changed?.length) notes.unshift({ tone: 'wait', text: `Changed: ${changedLine(input.changed, input.changedMore)}` });
  if (input.firstBuild) notes.unshift({ tone: 'wait', text: `Its build commands haven’t run on ${input.mac} yet. You can allow just the first build.` });
  const meta = [`Guarded since ${input.whose} request`, input.asked].filter(Boolean).join(' · ');
  const first = input.firstBuild && !input.unread ? ['firstBuild' as const] : [];
  if (input.kind === 'declined') {
    return {
      quiet: true,
      title: `${input.declinedBy ?? 'You'} said no to ${input.where} as it is now`,
      meta,
      ...(changes ? { changes } : {}),
      notes: [{ tone: 'wait', text: input.unread ? 'Nothing in it builds. Go back to normal once you’ve looked at it.' : 'Nothing in it builds. Build it after all, or go back to normal once you’ve looked at it.' }, ...notes],
      actions: answers ? [...first, 'back', ...(input.unread ? (input.mayRecheck ? ['recheck' as const] : []) : ['buildAfter' as const])] : [],
    };
  }
  return {
    quiet: false,
    ...(changes ? { changes } : {}),
    title: input.unread ? `Avec can’t read ${input.where}` : input.take ? `Build take ${input.take} as it is?` : `Build ${input.where} as it is now?`,
    meta,
    notes,
    actions: answers ? (input.unread
      ? [...(input.take ? [] : ['decline' as const]), 'back' as const, ...(input.mayRecheck ? ['recheck' as const] : [])]
      : [...first, ...(input.take ? [] : ['decline' as const]), 'back' as const, 'buildThis' as const]) : [],
  };
}
