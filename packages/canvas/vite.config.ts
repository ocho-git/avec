import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import react from '@vitejs/plugin-react';
import { defineConfig, type Connect, type Plugin } from 'vite';
import { LOG_FILE, readImage } from './fixtures/store.ts';
import { releaseVersion } from './version.ts';

/**
 * Serves the fixture the way the daemon serves a real canvas:
 *   GET /images/<hash>            the stored image
 *   GET /images/<hash>?w=<pixels> a copy scaled to that width
 *   GET /fixture/log.json         the fixture log (the daemon sends its log over the WebSocket instead)
 */
function fixture(): Plugin {
  const handle: Connect.NextHandleFunction = (req: IncomingMessage, res: ServerResponse, next) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const image = /^\/images\/([0-9a-f]{32})$/.exec(url.pathname);
    if (image) {
      const w = url.searchParams.get('w');
      const width = w === null ? undefined : Number(w);
      if (width !== undefined && !(Number.isFinite(width) && width > 0)) {
        res.statusCode = 400;
        res.end('w must be a number of pixels.');
        return;
      }
      readImage(image[1]!, width).then(
        (found) => {
          if (!found) {
            res.statusCode = 404;
            res.end('No image with that hash.');
            return;
          }
          res.setHeader('Content-Type', found.type);
          // Named by its bytes, so it never changes.
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.end(found.bytes);
        },
        (error: unknown) => {
          res.statusCode = 500;
          res.end(String(error));
        },
      );
      return;
    }
    if (url.pathname === '/fixture/log.json') {
      readFile(LOG_FILE).then(
        (bytes) => {
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(bytes);
        },
        () => {
          res.statusCode = 404;
          res.end('No fixture. Run: npm run fixture -w @avec/canvas');
        },
      );
      return;
    }
    next();
  };
  return {
    name: 'avec-fixture',
    configureServer: (server) => void server.middlewares.use(handle),
    configurePreviewServer: (server) => void server.middlewares.use(handle),
  };
}

export default defineConfig({
  plugins: [react(), fixture()],
  // The version the website shows: read from the plugin's manifest at build time, never typed in.
  define: { __AVEC_VERSION__: JSON.stringify(releaseVersion()) },
  // Assets from the root whatever the page's path: the room also serves this page at /c/<canvasId>/….
  base: '/',
  // The face crop's Worker loads the face detector on demand, which needs a module Worker.
  worker: { format: 'es' },
  // Local servers bind to this Mac only.
  // The daemon lets this one address talk to it, so the port is fixed.
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173 },
});
