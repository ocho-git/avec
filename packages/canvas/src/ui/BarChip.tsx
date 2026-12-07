// The bar's one status chip: it hangs from the bar's bottom edge, half over it, centred under the icon it is about,
// in the bar's own surface. Drawn outside the panel (which clips what overflows it) and never in the way: nothing of it
// over the bar takes a pointer, and it gives way to an open panel and to a card or menu opened over that spot.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { chipPlace, type BarChip as Chip, type ChipAnchor } from '../model/bar.ts';

/** What the chip must not sit over: a card or menu opened from the bar, a thread's card. */
const OVER = '.agent-card-layer, .bar-more-menu, aside[aria-label="Thread"]';

export function BarChip({ chip, head, hidden }: { chip: Chip | null; head: RefObject<HTMLElement | null>; hidden: boolean }) {
  // The last chip stays drawn while it fades out.
  const [last, setLast] = useState<Chip | null>(chip);
  if (chip && chip !== last && (chip.text !== last?.text || chip.anchor !== last?.anchor || chip.title !== last?.title)) setLast(chip);
  const el = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; width: number; pointer: number; aimed: boolean } | null>(null);
  const [covered, setCovered] = useState(false);
  const shown = last;
  // Gone: drawn until its fade has run, then taken away.
  useEffect(() => {
    if (chip) return;
    const t = setTimeout(() => setLast(null), 220);
    return () => clearTimeout(t);
  }, [chip]);
  useLayoutEffect(() => {
    if (!shown) return;
    const measure = () => {
      const bar = head.current;
      const self = el.current;
      if (!bar || !self) return;
      const box = bar.getBoundingClientRect();
      const icon = iconFor(bar, shown.anchor);
      const at = icon?.getBoundingClientRect() ?? box;
      // Its own width, whatever room it was given last: the words, its padding and border.
      const text = self.querySelector<HTMLElement>('.bar-chip-text');
      const style = getComputedStyle(self);
      const natural = Math.ceil((text?.scrollWidth ?? 0) + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth));
      const p = chipPlace({ left: at.left, right: at.right }, natural, innerWidth);
      const height = self.offsetHeight;
      const next = { left: Math.round(p.left), top: Math.round(box.bottom - height / 2), width: Math.round(p.width), pointer: Math.round(p.pointer), aimed: !!icon };
      setPlace((old) => (old && old.left === next.left && old.top === next.top && old.width === next.width && old.pointer === next.pointer && old.aimed === next.aimed ? old : next));
      const mine = { left: next.left, right: next.left + next.width, top: next.top, bottom: next.top + height };
      const over = [...document.querySelectorAll(OVER)].some((o) => {
        const r = o.getBoundingClientRect();
        return r.width > 0 && r.left < mine.right && r.right > mine.left && r.top < mine.bottom && r.bottom > mine.top;
      });
      setCovered(over);
    };
    measure();
    // The bar changes size as panels open and close (in steps), the page as the window does, and cards come and go.
    const sized = new ResizeObserver(measure);
    if (head.current) sized.observe(head.current);
    const cards = new MutationObserver((records) => {
      const card = (n: Node) => n instanceof Element && (n.matches(OVER) || !!n.querySelector(OVER));
      if (records.some((r) => [...r.addedNodes, ...r.removedNodes].some(card))) measure();
    });
    cards.observe(document.body, { childList: true, subtree: true });
    addEventListener('resize', measure);
    return () => { sized.disconnect(); cards.disconnect(); removeEventListener('resize', measure); };
  }, [shown, head]);
  if (!shown) return null;
  const on = !!chip && !hidden && !covered && !!place;
  return createPortal(
    <div
      ref={el}
      className="bar-chip"
      role="status"
      data-on={on || undefined}
      data-tone={shown.tone}
      title={shown.title ?? shown.text}
      style={place ? { left: place.left, top: place.top, maxWidth: place.width } : { left: -9999, top: 0 }}
    >
      {place?.aimed && <span className="bar-chip-pointer" aria-hidden="true" style={{ left: place.pointer }} />}
      <span className="bar-chip-text">{shown.text}</span>
      {/* Only its lower half, below the bar, can be pointed at: for the full note in its tooltip. */}
      <span className="bar-chip-hit" aria-hidden="true" />
    </div>,
    document.body,
  );
}

/** The icon a chip hangs under: the simulator's button (or the "more" button holding it), an agent's dot. */
function iconFor(bar: HTMLElement, anchor: ChipAnchor): Element | null {
  const visible = (e: Element | null) => (e && e.getBoundingClientRect().width > 0 ? e : null);
  if (anchor === 'device') return visible(bar.querySelector('[data-chip="device"]')) ?? visible(bar.querySelector('[data-chip="more"]'));
  if (anchor === 'claude' || anchor === 'codex') return visible(bar.querySelector(`.agent-face[data-agent="${anchor}"] .agent-face-dot`)) ?? visible(bar.querySelector(`.agent-face[data-agent="${anchor}"]`));
  return null;
}
