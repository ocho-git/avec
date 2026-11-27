// Holds the viewport and writes it to the page. Panning and zooming never go through React:
// each animation frame, at most one transform is written to the layers.
import type { Rect } from '@avec/protocol';
import { between, clampK, fitRect, panBy, sameViewport, zoomTo, type Insets, type Point, type Size, type Viewport } from './math.ts';

type Listener = (v: Viewport, size: Size) => void;

interface Move {
  from: Viewport;
  to: Viewport;
  start: number;
  duration: number;
}

interface Glide {
  /** Pixels per millisecond. */
  vx: number;
  vy: number;
  last: number;
}

const ease = (t: number) => 1 - Math.pow(1 - t, 3);

export class ViewportController {
  private v: Viewport = { x: 0, y: 0, k: 1 };
  private size: Size = { width: 0, height: 0 };
  private root: HTMLElement | null = null;
  private layers: HTMLElement[] = [];
  private dots: HTMLElement | null = null;
  private frame = 0;
  private writtenK = 0;
  private move: Move | null = null;
  private glide: Glide | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly calm = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

  get viewport(): Viewport {
    return this.v;
  }

  /** Panel placement must reserve space at the destination, without cancelling an in-flight zoom. */
  get destination(): Viewport {
    return this.move?.to ?? this.v;
  }

  get viewSize(): Size {
    return this.size;
  }

  /** `root` carries the zoom as CSS variables; every layer gets the same transform. */
  attach(root: HTMLElement, layers: HTMLElement[], dots: HTMLElement | null = null): void {
    this.root = root;
    this.layers = layers;
    this.dots = dots;
    this.writtenK = 0;
    this.write();
  }

  detach(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.root = null;
    this.layers = [];
    this.dots = null;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  resize(size: Size): void {
    if (size.width === this.size.width && size.height === this.size.height) return;
    // Keep the middle of the page on the same world point.
    if (this.size.width > 0) {
      this.v = panBy(this.v, (size.width - this.size.width) / 2, (size.height - this.size.height) / 2);
      if (this.move) this.move = null;
    }
    this.size = size;
    this.request();
  }

  /** Jumps there now. Stops any motion. */
  set(v: Viewport): void {
    this.move = null;
    this.glide = null;
    this.v = { x: v.x, y: v.y, k: clampK(v.k) };
    this.request();
  }

  panBy(dx: number, dy: number): void {
    this.set(panBy(this.v, dx, dy));
  }

  zoomBy(at: Point, factor: number): void {
    this.set(zoomTo(this.v, at, this.v.k * factor));
  }

  /** Shared by the percentage button and an empty-canvas double-click. */
  toggleActual(onFit: () => void): void {
    if (Math.round(this.viewport.k * 100) === 100) onFit();
    else this.zoomToActual();
  }

  /** Moves there over a short time, or at once when the person asked for less motion. */
  animateTo(target: Viewport, duration = 280): void {
    const to = { x: target.x, y: target.y, k: clampK(target.k) };
    this.glide = null;
    if (this.calm?.matches || duration <= 0 || sameViewport(this.v, to)) {
      this.set(to);
      return;
    }
    this.move = { from: this.v, to, start: performance.now(), duration };
    this.request();
  }

  /** Zooms in or out by `factor` around a page point (the middle of the page by default), with motion. */
  stepZoom(factor: number, at?: Point): void {
    const centre = at ?? { x: this.size.width / 2, y: this.size.height / 2 };
    const base = this.move ? this.move.to : this.v;
    this.animateTo(zoomTo(base, centre, base.k * factor), 180);
  }

  /** Shows a still at its size in points: one point is one pixel. */
  zoomToActual(at?: Point): void {
    const centre = at ?? { x: this.size.width / 2, y: this.size.height / 2 };
    this.animateTo(zoomTo(this.v, centre, 1));
  }

  fit(rect: Rect, insets: Insets, maxK = 1): void {
    if (rect.width <= 0 || rect.height <= 0 || this.size.width <= 0) return;
    this.animateTo(fitRect(rect, this.size, insets, maxK));
  }

  /** Carries a touch pan on after the finger lifts, slowing to a stop. */
  fling(vx: number, vy: number): void {
    if (this.calm?.matches || Math.hypot(vx, vy) < 0.15) return;
    this.move = null;
    this.glide = { vx, vy, last: performance.now() };
    this.request();
  }

  stop(): void {
    this.move = null;
    this.glide = null;
  }

  private request(): void {
    if (this.frame === 0) this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    this.frame = 0;
    if (this.move) {
      const t = Math.min(1, (now - this.move.start) / this.move.duration);
      this.v = between(this.move.from, this.move.to, ease(t), this.size);
      if (t >= 1) {
        this.v = this.move.to;
        this.move = null;
      } else this.request();
    } else if (this.glide) {
      const dt = Math.min(48, now - this.glide.last);
      this.glide.last = now;
      this.v = panBy(this.v, this.glide.vx * dt, this.glide.vy * dt);
      const slow = Math.pow(0.995, dt);
      this.glide.vx *= slow;
      this.glide.vy *= slow;
      if (Math.hypot(this.glide.vx, this.glide.vy) < 0.02) this.glide = null;
      else this.request();
    }
    this.write();
    for (const listener of this.listeners) listener(this.v, this.size);
  };

  private write(): void {
    if (!this.root) return;
    const { x, y, k } = this.v;
    // Whole device pixels, so type and hairlines stay sharp at rest.
    const dpr = window.devicePixelRatio || 1;
    const tx = Math.round(x * dpr) / dpr;
    const ty = Math.round(y * dpr) / dpr;
    // Zoomed in, the layers are moved by the graphics card (translate3d), which keeps a pan smooth. Safari draws
    // such a layer at the size it is laid out and shrinks it afterwards: zoomed far out, the whole canvas was
    // drawn at full size first, about a gigabyte of pixels on a phone, and the page was killed. So below
    // `FLAT_BELOW` the layers are plain 2D: drawn straight onto the page at the size they are seen.
    const transform = k < FLAT_BELOW ? `translate(${tx}px, ${ty}px) scale(${k})` : `translate3d(${tx}px, ${ty}px, 0) scale(${k})`;
    for (const layer of this.layers) layer.style.transform = transform;
    this.root.toggleAttribute('data-flat', k < FLAT_BELOW);
    if (this.dots) {
      // A dot every `DOT_GAP` world units, so they move with the screens. The element is a tile larger than the
      // page and is only shifted (by whole tiles back), so a pan moves one transform and repaints nothing.
      const gap = DOT_GAP * k;
      const at = (t: number) => (((t - gap / 2) % gap) + gap) % gap - gap;
      this.dots.style.transform = `translate(${at(tx)}px, ${at(ty)}px)`;
      if (k !== this.writtenK) {
        // Full from `DOTS_FULL` up, gone by `DOTS_GONE`, in between by degrees. Hidden, it is not drawn at all.
        const o = Math.min(1, Math.max(0, (k - DOTS_GONE) / (DOTS_FULL - DOTS_GONE)));
        this.dots.style.setProperty('--ds', `${gap}px`);
        // The dots grow a little as the view zooms in past 100%: 0.9px up to about 2.2px at 4x.
        this.dots.style.setProperty('--dr', `${0.9 + Math.min(1.3, Math.log2(Math.max(k, 1)) * 0.65)}px`);
        this.dots.style.opacity = String(o);
        this.dots.style.visibility = o > 0.01 ? 'visible' : 'hidden';
      }
    }
    if (k !== this.writtenK) {
      this.writtenK = k;
      // Chrome inside the layers is scaled back by --inv, so it stays one size on the page.
      this.root.style.setProperty('--k', String(k));
      this.root.style.setProperty('--inv', String(1 / k));
    }
  }
}

/**
 * Below this zoom the layers are not handed to the graphics card. At 0.3 a phone's screen shows about eleven
 * screens' worth of canvas, which is what it held without trouble before; less zoom than that grows fast.
 */
export const FLAT_BELOW = 0.3;

/** The dotted grid on the page: its spacing in world units, and the zoom it is fully shown from and gone below. */
export const DOT_GAP = 32;
const DOTS_FULL = 0.9;
const DOTS_GONE = 0.4;
