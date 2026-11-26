import { useEffect, useState, type RefObject } from 'react';
import type { ViewportController } from '../viewport/controller.ts';

/** Unlike catalog culling, image work begins only when the frame actually enters the viewport. */
export function usePreviewWindow(host: RefObject<HTMLDivElement | null>, controller: ViewportController, detail: boolean) {
  const [view, setView] = useState({ visible: false, top: 0, bottom: 0 });
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let pending = 0;
    const measure = () => {
      const r = el.getBoundingClientRect(), scale = r.width / el.clientWidth;
      const visible = scale > 0 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight;
      const top = visible ? Math.max(0, -r.top / scale) : 0;
      const bottom = visible ? Math.min(el.clientHeight, (innerHeight - r.top) / scale) : 0;
      // Round outwards; image bands provide a further one-band scroll buffer.
      const next = { visible, top: Math.floor(top / 64) * 64, bottom: Math.ceil(bottom / 64) * 64 };
      setView(old => old.visible === next.visible && old.top === next.top && old.bottom === next.bottom ? old : next);
    };
    const schedule = () => { if (!pending) pending = requestAnimationFrame(() => { pending = 0; measure(); }); };
    const observer = new IntersectionObserver(schedule);
    observer.observe(el);
    const off = detail ? controller.subscribe(schedule) : () => {};
    window.addEventListener('resize', schedule);
    measure();
    return () => { observer.disconnect(); off(); window.removeEventListener('resize', schedule); cancelAnimationFrame(pending); };
  }, [host, controller, detail]);
  return view;
}
