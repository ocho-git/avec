// Takes stills of Coin: serves this folder on a local port, opens each asked-for screen in a headless browser at its
// device's size, and returns the picture with the box of every element marked `data-id` (what comments pin to).
// Used by packages/canvas/fixtures/demo.ts, which turns them into the demo canvas.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = dirname(fileURLToPath(import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

export const DEVICES = {
  /** A 6.1-inch phone, in points, at two pixels a point. */
  phone: { width: 390, height: 844, scale: 2 },
  /** An 11-inch tablet, in points. */
  tablet: { width: 820, height: 1180, scale: 2 },
} as const;
export type Device = keyof typeof DEVICES;

export interface Shot {
  screen: string;
  state: string;
  device: Device;
  appearance: 'light' | 'dark';
  lane: string;
  v: number;
}

export interface Region {
  identifier: string;
  kind: string;
  label?: string;
  frame: { x: number; y: number; width: number; height: number };
}

export interface Captured extends Shot {
  png: Buffer;
  regions: Region[];
}

export async function capture(shots: Shot[]): Promise<Captured[]> {
  // Local only, and only this folder.
  const server = createServer((req, res) => {
    const path = normalize(new URL(req.url ?? '/', 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
    if (path.includes('..')) {
      res.statusCode = 400;
      res.end();
      return;
    }
    readFile(join(ROOT, path)).then(
      (bytes) => {
        res.setHeader('Content-Type', TYPES[extname(path)] ?? 'application/octet-stream');
        res.end(bytes);
      },
      () => {
        res.statusCode = 404;
        res.end();
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const browser = await chromium.launch();
  try {
    const out: Captured[] = [];
    for (const shot of shots) {
      const size = DEVICES[shot.device];
      const page = await browser.newPage({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.scale, colorScheme: shot.appearance });
      const query = new URLSearchParams({ screen: shot.screen, state: shot.state, device: shot.device, appearance: shot.appearance, lane: shot.lane, v: String(shot.v) });
      await page.goto(`http://127.0.0.1:${port}/?${query}`);
      await page.waitForSelector('html[data-ready]');
      await page.evaluate(() => document.fonts.ready);
      const png = await page.screenshot({ type: 'png' });
      const regions = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-id]')].map((el) => {
          const box = el.getBoundingClientRect();
          const label = el.innerText.replace(/\s+/g, ' ').trim().slice(0, 120);
          return {
            identifier: el.dataset.id!,
            kind: el.tagName === 'A' || el.tagName === 'BUTTON' ? 'Button' : 'Other',
            ...(label ? { label } : {}),
            frame: { x: Math.round(box.x * 100) / 100, y: Math.round(box.y * 100) / 100, width: Math.round(box.width * 100) / 100, height: Math.round(box.height * 100) / 100 },
          };
        }).filter((r) => r.frame.width > 0 && r.frame.height > 0 && r.frame.y < innerHeight),
      );
      out.push({ ...shot, png, regions });
      await page.close();
    }
    return out;
  } finally {
    await browser.close();
    server.close();
  }
}
