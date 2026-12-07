// Test only: sends 0.4.1's and 0.5.1's fetches to GitHub to the loopback stand-in, unchanged otherwise.
const port = process.env.AVEC_TEST_GH;
if (port) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
    if (url.protocol === 'https:' && ['api.github.com', 'github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'].includes(url.hostname)) {
      return real(`http://127.0.0.1:${port}${url.pathname}${url.search}`, init);
    }
    if (['127.0.0.1', 'localhost'].includes(url.hostname)) return real(input, init);
    return Promise.reject(new Error(`test: refused ${url.hostname}`));
  };
}
