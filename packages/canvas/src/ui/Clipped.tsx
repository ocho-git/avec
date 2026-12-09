// A line of text cut at its end when it does not fit, never wrapped; when it is cut, our tooltip holds the whole of it.
import { useLayoutEffect, useRef, useState } from 'react';
import { Tooltip } from './Tooltip.tsx';

export function Clipped({ text, className }: { text: string; className?: string }) {
  const el = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const s = el.current;
    if (!s) return;
    const measure = () => setCut(s.scrollWidth > s.clientWidth + 1);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(s);
    return () => seen.disconnect();
  }, [text]);
  const line = (
    <span ref={el} className={`clipped${className ? ` ${className}` : ''}`} tabIndex={cut ? 0 : undefined}>
      {text}
    </span>
  );
  return <Tooltip tip={text} wide off={!cut}>{line}</Tooltip>;
}
