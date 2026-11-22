# Spike 4: simulator stream through a Tunnel, measured

**Result: pass on the "done when", with two gaps.** The stream runs through Cloudflare with a token and a bitrate cap, the delay is measured, and a second person in another city drove the simulator from his phone. The gaps: Cloudflare Access is not in front of it, and the delay was measured from the Mac's own network only. Run 22 November 2026, serve-sim 0.1.49, Xcode 27.1, M4 Max, Cloudflare edge at Amsterdam.

## What was tried

- serve-sim on `127.0.0.1:3210` for one simulator, with `SERVE_SIM_AUTH_TOKEN` set and `--max-bitrate 6`. No `--allow-exec`.
- A named Tunnel on the Ocho account (`avec-spike`), a Workers VPC service pointing at `127.0.0.1:3210` through it, and a 20-line Worker (`spikes/4-serve-sim/worker`) at `https://avec-spike-sim.ocho-apps.workers.dev` that passes every request to it. The path is: browser, Cloudflare edge, Worker, Tunnel, Mac.
- A way to measure delay in milliseconds without a camera:
  - `spikes/4-serve-sim/clock.html` runs in the simulator's Safari and draws the current time, every frame, as 24 black and white stripes (Gray code).
  - `spikes/4-serve-sim/measure.js` runs in the viewer's browser, reads the stripes back out of each decoded frame the moment it is drawn, and subtracts. Both ends use the same Mac's clock.
  - What it measures: from the simulator drawing a frame to the browser drawing it. That covers the simulator's display pipeline, capture, H.264 encode, transport, decode and draw.

## Done when: met

"A measured delay in milliseconds, and a second person driving the simulator."

| Part | State |
| --- | --- |
| Delay on localhost | Measured |
| Delay through Cloudflare | Measured, from the same network as the Mac |
| Auth token | Works through Cloudflare: no token or a wrong token gets 401 |
| Bitrate cap | Works: stayed under 6 Mbps |
| Input through Cloudflare | Works: a remote tap opened the app's menu; the WebSocket upgrade returns 101 |
| Command execution | Refused: `/exec` answers 403, as it should |
| Access in front | Not done |
| Second network, second person | Done for viewing: a friend in Rotterdam opened the tokenised link on his phone and the stream worked (reported by Jip, 22 November 2026; the Mac is in Amsterdam). No delay was measured on his side |
| Second person driving | Done: his taps drove the simulator on the Mac in Amsterdam (reported by Jip, 22 November 2026) |
| How it felt to him | "Ja het is wel smooth echt insane minimale delay" (yes, it is smooth, really minimal delay). An impression on a phone, not a measurement |

## Measured (H.264, 6 Mbps cap, three runs of 10 s each through Cloudflare, two on localhost)

| What | Localhost | Through Cloudflare |
| --- | --- | --- |
| Frames per second reaching the browser | 57.7 | 57.9 to 58.9 |
| Delay, median | 35 to 36 ms | 52 to 53 ms |
| Delay, 90th percentile | 37 ms | 112 to 115 ms |
| Delay, 99th percentile | 47 to 50 ms | 137 to 140 ms |
| Delay, worst frame in 10 s | 148 ms | 161 to 171 ms |
| Tap from the command line | 0.39 s | 1.05 s (includes starting the tool and the TLS handshake) |

Other numbers:

| What | Value |
| --- | --- |
| Bitrate, full-screen stripes changing every frame | 0.4 to 0.5 Mbps |
| Bitrate, zwaailicht just launched (map and list) | 4.4 to 4.7 Mbps |
| serve-sim memory | about 220 MB plus 190 MB (two node processes) |
| First request through the Worker | 0.13 to 0.23 s |

No unreadable frames in any run. The viewer was Claude's built-in browser pane while hidden, which limits animation frames to about 30 per second; measuring at draw time avoids that limit. A first attempt that sampled once per animation frame read 46 ms on localhost and is not the number to use.

**What the Cloudflare number does and does not say.** The viewer was on the same Mac and network as the simulator, so each frame went to Amsterdam and back. The median cost of that was 17 ms. A viewer in the same region on another network should be close to this; a viewer far away adds their distance to the edge. This has not been measured.

## What contradicts or sharpens the plan

- **The plan's "60 to 150 ms through a Tunnel" was slightly pessimistic at the median and right about the tail.** Median 53 ms, but one frame in ten is over 110 ms. Frames arrive in bursts through the Tunnel where localhost is steady (90th percentile 37 ms). Smoothness, not average delay, is the thing to watch.
- **Workers VPC carries the whole thing**, including the WebSocket that serve-sim uses for input. This was an open question. It means a Worker can sit in front of a Mac with no DNS record and no public hostname on the Tunnel, which is the plan's shape (Cloudflare in the middle).
- **The token has a good design for links.** serve-sim takes the token in the URL fragment (`#token=…`), which never reaches the server or Cloudflare's logs, swaps it for an HttpOnly cookie, and refuses a `?token=` query. Tested through the Worker: the page loaded and the fragment was removed.
- **serve-sim decides "remote" from forwarded headers.** A proxy in front must pass `X-Forwarded-For`, or serve-sim treats the request as local and skips the token. The Worker sets it on every request for that reason.
- **Access cannot be set up from this Mac's wrangler login.** It needs the dashboard or a token with Zero Trust rights. Until then the token is the only gate on the public address.
- Input on Xcode 27.1 needed `serve-sim repair-input` once (see spike 3).

## What exists on the Ocho account

Created by this spike. All free, and safe to delete:

- Worker `avec-spike-sim` at `https://avec-spike-sim.ocho-apps.workers.dev`. It only answers while serve-sim and the tunnel run on this Mac; otherwise it returns 502.
- Tunnel `avec-spike` (`84b2ab8e-b211-447b-b2e0-ba38e0be9eb5`).
- Workers VPC service `avec-spike-sim` (`01a20528-d9f9-7ca3-9abc-c436395028b7`).

No DNS record or Access application was created. The token is in `spikes/4-serve-sim/.token` (not tracked by git).

To remove everything:

```bash
cd spikes/4-serve-sim && npx wrangler delete avec-spike-sim
```

```bash
cd spikes/4-serve-sim && npx wrangler vpc service delete 01a20528-d9f9-7ca3-9abc-c436395028b7
```

```bash
cd spikes/4-serve-sim && npx wrangler tunnel delete avec-spike
```

(Each needs `CLOUDFLARE_ACCOUNT_ID=b958c4f995680c03f4e57f951a55107b` in the environment.)

## What is left

1. For a second-network delay figure, open the link on a second Mac on another network and paste `measure.js` into the console (the two clocks must agree to a few milliseconds, which rules out a phone).
2. Turn on Access for the Worker in the Cloudflare dashboard and check that the stream and the WebSocket still pass.
3. Change the token when the test is over (new `.token`, restart serve-sim): anyone holding the link can drive this simulator while serve-sim runs.
