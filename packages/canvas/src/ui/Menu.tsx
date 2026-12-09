// A small menu under a button: the comment panel's, shared. The button says whether it is open; opening moves focus to
// the first item, Escape or a press outside closes it and gives focus back to the button; arrow keys, Home and End
// move between the items, Tab leaves in the page's own order.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { menuStep } from '../model/menu-keys.ts';
import { Tooltip } from './Tooltip.tsx';

export interface MenuProps {
  /** The button's own look and content. */
  buttonClass: string;
  button: ReactNode;
  /** The button's name when its content is an icon or says less than it does. */
  buttonLabel?: string;
  /** Our tooltip over the button, for an icon. */
  tip?: string;
  /** The menu's name for a screen reader. */
  label: string;
  wrapClass?: string;
  menuClass?: string;
  children: (close: () => void) => ReactNode;
}

const ITEMS = '[role^="menuitem"]:not([disabled])';

export function Menu({ buttonClass, button, buttonLabel, tip, label, wrapClass = 'menu-wrap', menuClass = 'thread-menu', children }: MenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener('pointerdown', away, true);
    root.current?.querySelector<HTMLElement>(ITEMS)?.focus({ preventScroll: true });
    return () => removeEventListener('pointerdown', away, true);
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); return; }
    const items = [...(root.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    const next = menuStep(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (next === null) return;
    e.preventDefault();
    items[next]?.focus({ preventScroll: true });
  };
  const own = (
    <button ref={trigger} type="button" className={buttonClass} aria-label={buttonLabel} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((o) => !o)}>
      {button}
    </button>
  );
  return (
    <div className={wrapClass} ref={root} onKeyDown={onKeyDown}>
      {tip ? <Tooltip tip={tip}>{own}</Tooltip> : own}
      {open && (
        <div className={menuClass} role="menu" id={id} aria-label={label}>
          {children(close)}
        </div>
      )}
    </div>
  );
}
