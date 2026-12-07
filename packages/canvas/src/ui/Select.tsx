// A choice from a short list, our own instead of the system's: a button that shows the choice, and a small menu
// that opens from it with a soft scale and fade. Keyboard: Enter, Space or the arrows open it; arrows move;
// Enter or Space picks; Escape or Tab closes. It opens below the button, or above when there is no room, and lives
// on the page so a panel's edge never cuts it off. For panels, not for things on the canvas itself.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CheckIcon, ChevronDown } from './icons.tsx';

export interface Option<T extends string> {
  value: T;
  label: string;
}

const GAP = 6;
const EDGE = 8;

/** `compact`: the button is only its chevron (the choice is shown beside it), and the menu is as wide as it needs. */
export function Select<T extends string>({ value, options, onChange, icon, label, className, compact }: { value: T; options: readonly Option<T>[]; onChange(value: T): void; icon?: ReactNode; label: string; className?: string; compact?: boolean }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [at, setAt] = useState<{ left: number; width: number; top?: number; bottom?: number } | null>(null);
  const current = options.find((o) => o.value === value) ?? options[0];

  const place = useCallback(() => {
    const r = button.current?.getBoundingClientRect();
    if (!r) return;
    const height = options.length * 36 + 12;
    const above = r.bottom + GAP + height > innerHeight - EDGE && r.top - GAP - height > EDGE;
    const left = Math.max(EDGE, Math.min(r.left, innerWidth - EDGE - Math.max(compact ? 260 : r.width, 200)));
    setAt(above ? { left, width: r.width, bottom: innerHeight - r.top + GAP } : { left, width: r.width, top: r.bottom + GAP });
  }, [options.length, compact]);

  const show = useCallback(() => {
    place();
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  }, [place, options, value]);
  const close = useCallback((focus = true) => {
    setOpen(false);
    if (focus) button.current?.focus();
  }, []);
  const pick = (i: number) => {
    const o = options[i];
    if (o && o.value !== value) onChange(o.value);
    close();
  };

  // Closes on a press elsewhere, and when the page scrolls or resizes under it.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false);
    };
    const gone = () => close(false);
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('resize', gone);
    window.addEventListener('scroll', gone, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('resize', gone);
      window.removeEventListener('scroll', gone, true);
    };
  }, [open, close]);

  useLayoutEffect(() => {
    if (open) menu.current?.focus();
  }, [open]);

  const onButtonKey = (e: KeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      show();
    }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(options.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(options.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(active);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`select ${compact ? 'select-compact ' : ''}${className ?? ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`${label}: ${current?.label ?? ''}`}
        data-open={open || undefined}
        onClick={() => (open ? close() : show())}
        onKeyDown={onButtonKey}
      >
        {icon && <span className="select-icon">{icon}</span>}
        {!compact && <span className="select-value">{current?.label}</span>}
        <span className="select-chevron">
          <ChevronDown />
        </span>
      </button>
      {open &&
        at &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="listbox"
            tabIndex={-1}
            aria-label={label}
            aria-activedescendant={`${id}-${active}`}
            className="select-menu"
            data-above={at.bottom !== undefined || undefined}
            style={{ left: at.left, ...(compact ? { minWidth: 200, maxWidth: 320 } : { width: Math.max(at.width, 200) }), top: at.top, bottom: at.bottom }}
            onKeyDown={onMenuKey}
          >
            {options.map((o, i) => (
              <div
                key={o.value}
                id={`${id}-${i}`}
                role="option"
                aria-selected={o.value === value}
                className="select-option"
                data-active={i === active || undefined}
                onPointerEnter={() => setActive(i)}
                onClick={() => pick(i)}
              >
                <span className="select-check">{o.value === value && <CheckIcon />}</span>
                {o.label}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
