import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { WorkQueue } from '../../../protocol/src/work-queue.ts';

const downloads = new WorkQueue(6);
interface Loaded { source: string; url: string; style: CSSProperties }

/** Keep decoded pixels on screen until their replacement is ready; cancel obsolete downloads. */
export function PreviewImage({ src, priority, style, alt = '' }: { src?: string; priority: number; style: CSSProperties; alt?: string }) {
  const [shown, setShown] = useState<Loaded | null>(null);
  const current = useRef(shown);
  current.current = shown;
  const wantedStyle = useRef(style);
  wantedStyle.current = style;
  useEffect(() => {
    if (!src || src === current.current?.source) return;
    const abort = new AbortController();
    let pendingUrl: string | undefined;
    void downloads.run(async () => {
      abort.signal.throwIfAborted();
      const response = await fetch(`${src}${src.includes('?') ? '&' : '?'}priority=${priority}`, { signal: abort.signal });
      if (!response.ok) throw Error(`Preview returned ${response.status}`);
      pendingUrl = URL.createObjectURL(await response.blob());
      const image = new Image();
      image.src = pendingUrl;
      await image.decode();
      abort.signal.throwIfAborted();
      const next = { source: src, url: pendingUrl, style: wantedStyle.current };
      pendingUrl = undefined;
      setShown(next);
    }, priority, abort.signal).catch(() => { if (pendingUrl) URL.revokeObjectURL(pendingUrl); });
    return () => abort.abort();
  }, [src, priority]);
  useEffect(() => () => { if (shown) URL.revokeObjectURL(shown.url); }, [shown]);
  return shown ? <img src={shown.url} data-preview-source={shown.source} alt={alt} draggable={false} style={shown.style} /> : null;
}
