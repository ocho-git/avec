// A repository with several checkouts on the canvas, by screen (docs/PLAN.md "Two people, one project", slice 3):
// each screen's base still, from the default branch's checkout, with a variant beside it from each checkout whose still
// differs. The lane filter picks this, every checkout's stills, or one checkout as it was before.
import { baseLane, checkoutsOf, DEFAULT_BRANCHES, differsFromBase, type CanvasState, type Frame, type Lane } from '@avec/protocol';
import { framesAsOf } from './versions.ts';

/** `screens`: the base and what differs from it; `all`: every checkout's stills; `one`: the opened checkout alone. */
export type CheckoutFilter = 'screens' | 'all' | 'one';

export const CHECKOUT_FILTERS: readonly { value: CheckoutFilter; label: string }[] = [
  { value: 'screens', label: 'By screen' },
  { value: 'all', label: 'All checkouts' },
  { value: 'one', label: 'This checkout' },
];

/** The other checkouts of the opened one's repository, when there are any: the filter shows only then. */
export function sharedCheckouts(state: CanvasState, lane: Lane | undefined): Lane[] {
  return lane?.repo ? checkoutsOf(state, lane.repo) : [];
}

/** What a variant is called beside its base: the screen's state, whose it is, and its branch unless the default. */
export function variantTitle(frame: Frame, lane: Lane, ownerName: (id: string) => string): string {
  return [frame.title, ownerName(lane.owner), ...(DEFAULT_BRANCHES.includes(lane.branch) ? [] : [lane.branch])].join(' · ');
}

/**
 * The stills of a repository's rows, base first: the base checkout's newest of each subject, then each other
 * checkout's that differ (`screens`) or all of them (`all`), titled by whose they are. Undefined for `one`, or when the
 * opened checkout has no other on the canvas: today's view of the one checkout.
 */
export function checkoutFrames(state: CanvasState, lane: Lane | undefined, filter: CheckoutFilter, ownerName: (id: string) => string): Frame[] | undefined {
  if (filter === 'one' || !lane?.repo) return undefined;
  const all = checkoutsOf(state, lane.repo);
  if (all.length < 2) return undefined;
  const base = baseLane(state, lane.repo);
  const out: Frame[] = base ? framesAsOf(state, base.id) : [];
  for (const other of all) {
    if (other.id === base?.id) continue;
    for (const frame of framesAsOf(state, other.id)) {
      if (filter === 'screens' && !differsFromBase(state, frame)) continue;
      out.push({ ...frame, title: variantTitle(frame, other, ownerName) });
    }
  }
  return out;
}
