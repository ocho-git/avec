// Spike 4: paste into the serve-sim preview page (or run through the browser tool).
// Reads the stripe clock (clock.html, shown in the simulator) back out of the stream canvas
// each animation frame and compares it with this machine's clock.
// Result: delay from "simulator drew the frame" to "viewer's browser presented it", in ms.
// Only valid when the viewer and the simulator share a clock (same Mac, or NTP-synced within a few ms).
window.measureStream = (seconds = 10) => new Promise((done) => {
  const src = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const N = 26, probe = Object.assign(document.createElement('canvas'), { width: N * 4, height: 1 });
  const g = probe.getContext('2d', { willReadFrequently: true });
  const samples = [], seen = new Set();
  let frames = 0, unreadable = 0, last = -1;
  const end = performance.now() + seconds * 1000;
  function tick() {
    frames++;
    const now = Date.now();
    // one row from the middle of the screen, squeezed to 4 px per stripe
    g.drawImage(src, 0, src.height * 0.5, src.width, 1, 0, 0, probe.width, 1);
    const px = g.getImageData(0, 0, probe.width, 1).data;
    const bit = (i) => px[(i * 4 + 2) * 4] > 127 ? 1 : 0; // sample inside the stripe, away from its edges
    if (bit(0) !== 1 || bit(N - 1) !== 0) unreadable++;
    else {
      let gray = 0; for (let i = 1; i <= 24; i++) gray = (gray << 1) | bit(i);
      let t = 0; for (let x = gray; x; x >>= 1) t ^= x; // Gray code back to binary
      if (t !== last) { // a new simulator frame arrived
        last = t;
        let d = (now & 0xffffff) - t; if (d < -0x800000) d += 0x1000000;
        if (d >= 0 && d < 5000) samples.push(d); else unreadable++;
      }
    }
    if (performance.now() < end) return requestAnimationFrame(tick);
    samples.sort((a, b) => a - b);
    const q = (p) => samples[Math.min(samples.length - 1, Math.floor(p * samples.length))];
    done({ seconds, viewerFrames: frames, newStreamFrames: samples.length, fps: +(samples.length / seconds).toFixed(1), unreadable,
      min: samples[0], p50: q(0.5), p90: q(0.9), p99: q(0.99), max: samples[samples.length - 1] });
  }
  requestAnimationFrame(tick);
});

// Same reading, taken the moment the page draws each decoded frame instead of once per
// animation frame. Not limited by the viewer's refresh rate, so it also works in a background tab.
window.measureStreamAtDraw = (seconds = 10) => new Promise((done) => {
  const src = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const ctx = src.getContext('2d'), original = ctx.drawImage, N = 26;
  const samples = []; let draws = 0, unreadable = 0, last = -1;
  ctx.drawImage = function (...args) {
    original.apply(this, args);
    const now = Date.now(); draws++;
    const px = ctx.getImageData(0, Math.floor(src.height / 2), src.width, 1).data;
    const bit = (i) => px[Math.floor((i + 0.5) * src.width / N) * 4] > 127 ? 1 : 0;
    if (bit(0) !== 1 || bit(N - 1) !== 0) return void unreadable++;
    let gray = 0; for (let i = 1; i <= 24; i++) gray = (gray << 1) | bit(i);
    let t = 0; for (let x = gray; x; x >>= 1) t ^= x;
    if (t === last) return; last = t;
    let d = (now & 0xffffff) - t; if (d < -0x800000) d += 0x1000000;
    if (d >= 0 && d < 5000) samples.push(d); else unreadable++;
  };
  setTimeout(() => {
    delete ctx.drawImage;
    samples.sort((a, b) => a - b);
    const q = (p) => samples[Math.min(samples.length - 1, Math.floor(p * samples.length))];
    done({ seconds, draws, newStreamFrames: samples.length, fps: +(samples.length / seconds).toFixed(1), unreadable,
      min: samples[0], p50: q(0.5), p90: q(0.9), p99: q(0.99), max: samples[samples.length - 1] });
  }, seconds * 1000);
});
