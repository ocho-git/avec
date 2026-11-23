# Performance and storage: what was measured and read

23 November 2026. Jip: the app crashes on mobile, it is heavy to navigate, the simulator lags on other devices, and stills should not pile up as huge files. Researched before building. Measured means on Jip's own data or the live site; **read** means from a source (listed at the end); **I** means inferred.

The canvas page itself (memory, load, navigation) is being audited by the canvas session; its report is `canvas-performance.md` in the shared notes folder and is summarised here when it lands.

## Stills on disk

Measured on the real lane: 467 stills logged, 172 distinct pictures kept as lossless WebP, 132.6 MB (0.77 MB each). Decoded they are 2,302 MB of pixels. Storing each whole picture once already saves 191 files.

| Way of storing them, all exact | Size | Against today |
| --- | --- | --- |
| Today: one lossless WebP per distinct picture | 132.6 MB | |
| Tiles of 64 px, each distinct tile stored once | 44.6 MB | 3.0 times smaller |
| Tiles of 128 px | 51.8 MB | 2.6 times |
| Tiles of 256 px | 74.0 MB | 1.8 times |
| Each still as its difference from the previous one of the same screen | 95.9 MB | 1.4 times |
| All pixels in one long-range zstd stream | 65.9 MB | 2.0 times |
| Lossless JPEG XL, effort 7 and 9 (16 stills) | 108% and 100% of WebP | no gain |
| Lossless WebP at effort 6 instead of 4 | the same | no gain |

- **Only 21% of 64 px tiles are distinct.** Four in five tiles of every picture are already in another picture: status bars, headers, the map, the same rows in another state, the same screen in an earlier version.
- **A better codec does not help.** WebP lossless is already about the best single-picture format for this kind of content, which matches what was read: JPEG XL is within a few percent either way on screenshots, AVIF lossless is far worse.
- **Differences against the previous version help little** here, because a version changes few stills and unchanged ones are already stored once.
- **Nobody publishes doing tiles.** Visual-testing products (Chromatic, Percy, Screenshotbot) store whole files by hash and rely on retention rules (read). So this is our own design, not a borrowed one.
- **What tiles cost:** a still becomes a list of tile names plus the tiles; showing one means putting it back together (in the daemon or a Worker, or by the page drawing tiles). Content that shifts by a few pixels vertically no longer lines up with the grid, which is the weak spot for tall stitched stills.
- The growth that matters more than the format is **how many stills are made**. The retake rule (step 3) already cut that; a retention rule (keep every version's stills for a while, then only those a comment or a compare points at) is the other half.

## The simulator stream on other devices

Measured earlier: 1206 x 2622 at about 60 pictures a second, about 3 Mbit/s, codec string `avc1.640033`, relayed through the canvas's room.

- **That is H.264 High profile at level 5.1.** A phone's hardware decoder may not take a 3-megapixel portrait picture at 60 a second at that level; the browser then decodes in software or fails (I, from the level table; Android's baseline requirement is far lower). This alone can explain "slow on other devices".
- **Decoder reordering.** A project doing the same thing (an iOS simulator through a relay into WebCodecs) measured 267 ms from decode to on screen until its stream declared that pictures never need reordering, then 2.5 ms (read). Whether serve-sim's stream declares it has not been checked.
- **Falling behind and staying behind.** Over a WebSocket nothing tells the sender to slow down. A viewer that cannot keep up queues pictures and shows the past. The usual cure: when the queue is more than two or three deep, skip to the next whole picture; draw only the newest picture per screen refresh; drop in the relay too when a viewer's socket is backed up (read, and I).
- **One room, one place.** A Durable Object lives near whoever first opened it and never moves (read). A viewer far away pays the trip there and back.
- **Other transports.** WebRTC is the lowest delay in practice (tens of ms locally, 150 to 180 ms remote in one analysis); Cloudflare's SFU puts each viewer on the nearest location. WebTransport and Media over QUIC are newer and not better today (read).

Ranked by expected effect on what a viewer feels, cheapest first (effects are I until measured):

1. A second, smaller stream for anyone who is not on the Mac itself: about 720 wide, 30 a second, 1 to 1.5 Mbit/s. Within what phones decode in hardware.
2. Catch up to live in the viewer (skip to the next whole picture when behind; newest picture only), and drop in the relay for a slow viewer.
3. Check and fix reordering in the stream's settings.
4. A whole picture on demand and every 1 to 2 s, so catching up is quick.
5. Media over WebRTC through Cloudflare's SFU instead of the room's socket. The biggest change, and the one that helps most on a poor network.

To measure first, per device: the decode queue's depth over time, decode-to-screen time, and whether decoding is in hardware.

## Sources read

- https://raw.githubusercontent.com/jo-duchan/tapflow/main/contributing/streaming-latency-log.md
- https://github.com/w3c/webcodecs/issues/698
- https://developer.mozilla.org/docs/Web/API/VideoDecoder/decodeQueueSize
- https://developers.cloudflare.com/durable-objects/reference/data-location/
- https://developers.cloudflare.com/realtime/sfu/calls-vs-sfus/
- https://discourse.openrobotics.org/t/where-does-latency-in-webrtc-video-streaming-come-from-an-analysis/54566
- https://caniuse.com/webcodecs
- https://cloudinary.com/blog/jpeg-xl-and-the-pareto-front
- https://developer.chrome.com/blog/jpeg-xl-in-chrome
- https://github.com/facebook/zstd/wiki/Zstandard-as-a-patching-engine
- https://fossil-scm.org/home/doc/trunk/www/image-format-vs-repo-size.md
- https://www.chromatic.com/docs/faq/do-builds-expire
- https://d2cxb6o1z81w2k.cloudfront.net/blog/can-git-lfs-scale
