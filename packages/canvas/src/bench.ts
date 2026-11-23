// A speed check for the dev page: `await __avec.bench()` in the console.
// It moves the viewport the way a hand would (a steady pan, then a zoom in and out) and times every frame.
import type { ViewportController } from './viewport/controller.ts';

export interface BenchResult {
  seconds: number;
  frames: number;
  fps: number;
  /** Milliseconds: the usual frame, the slow tail, the worst. */
  median: number;
  p95: number;
  worst: number;
  /** Frames that took more than one and a half display refreshes. */
  dropped: number;
}

type Motion = 'pan' | 'zoom';

const WARM_UP = 4;

function run(controller: ViewportController, motion: Motion, seconds: number): Promise<BenchResult> {
  return new Promise((resolve) => {
    const start = controller.viewport;
    const size = controller.viewSize;
    const centre = { x: size.width / 2, y: size.height / 2 };
    const times: number[] = [];
    let first = 0;
    let last = 0;
    let warm = 0;
    let origin = 0;
    const step = (now: number) => {
      // The first frames after a rest are not counted: a page that was still is woken slowly.
      warm++;
      if (warm === WARM_UP) first = now;
      else if (warm > WARM_UP) times.push(now - last);
      last = now;
      const t = first === 0 ? 0 : (now - first) / 1000;
      if (t >= seconds) {
        controller.set(start);
        const sorted = [...times].sort((a, b) => a - b);
        const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
        const median = at(0.5);
        resolve({
          seconds: Number(t.toFixed(2)),
          frames: times.length,
          fps: Number((times.length / t).toFixed(1)),
          median: Number(median.toFixed(2)),
          p95: Number(at(0.95).toFixed(2)),
          worst: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
          dropped: times.filter((d) => d > median * 1.5).length,
        });
        return;
      }
      if (origin === 0) origin = now;
      if (motion === 'pan') {
        // A circle a third of the page wide, once every two seconds.
        const a = ((now - origin) / 1000) * Math.PI;
        controller.set({ k: start.k, x: start.x + Math.cos(a) * size.width * 0.33, y: start.y + Math.sin(a) * size.height * 0.33 });
      } else {
        // In to four times and back out, around the middle of the page.
        const k = start.k * Math.pow(4, 0.5 - 0.5 * Math.cos(((now - origin) / 1000) * Math.PI));
        const ratio = k / start.k;
        controller.set({ k, x: centre.x - (centre.x - start.x) * ratio, y: centre.y - (centre.y - start.y) * ratio });
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

export function installBench(controller: ViewportController): void {
  const bench = async (seconds = 4) => ({
    frames: document.querySelectorAll('.frame').length,
    pan: await run(controller, 'pan', seconds),
    zoom: await run(controller, 'zoom', seconds),
  });
  (window as unknown as { __avec: unknown }).__avec = { controller, bench };
}
