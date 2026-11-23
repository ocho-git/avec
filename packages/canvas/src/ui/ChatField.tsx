import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Point } from '../viewport/math.ts';

/** How long a chat line stays for others after the last key. */
const FADE_MS = 4000;

/**
 * Cursor chat: a short field at our cursor ("/" opens it). What is typed shows beside our cursor for the others,
 * and goes a few seconds after typing stops. Escape closes it and takes the line away at once.
 */
export function ChatField({ at, onChange, onClose }: { at: Point; onChange(text: string | undefined): void; onClose(): void }) {
  const [text, setText] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const fade = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Beside the cursor, known before the first paint, so the field can take focus at once.
  const place = useMemo(() => {
    const box = document.querySelector('.surface')?.getBoundingClientRect();
    return { left: (box?.left ?? 0) + at.x + 18, top: (box?.top ?? 0) + at.y + 14 };
  }, [at]);

  useLayoutEffect(() => {
    field.current?.focus({ preventScroll: true });
  }, []);

  const later = () => {
    clearTimeout(fade.current);
    // Not cleared on close: the line still fades for the others after the field is gone.
    fade.current = setTimeout(() => onChange(undefined), FADE_MS);
  };

  return (
    <input
      ref={field}
      className="chat-field"
      style={place}
      value={text}
      maxLength={120}
      placeholder="Say something"
      aria-label="Say something beside your cursor"
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.trim() || undefined);
        later();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          clearTimeout(fade.current);
          onChange(undefined);
          onClose();
        } else if (e.key === 'Enter') {
          later();
          onClose();
        }
      }}
      onBlur={() => {
        later();
        onClose();
      }}
    />
  );
}
