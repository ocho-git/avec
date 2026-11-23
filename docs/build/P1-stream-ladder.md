# Performance, part 1: a stream sized to the viewer

**Built and live on avec.dev, the viewer's side included (the canvas session built that).** 23 November 2026. Tried from one browser on the Mac's own network. Nothing has been seen on a phone or a second laptop yet.

## Why

Everyone watching was sent 1206 × 2622 at 60 pictures a second. A Retina laptop can show at most 804 × 1748 of that; a phone may not decode the full size in hardware. And a viewer that fell behind stayed behind.

## The sizes

| Rung | Pixels (402 × 874 pt screen) | Rate | Made by |
| --- | --- | --- | --- |
| 3x | 1206 × 2622 | 60 | serve-sim, untouched |
| 2x | 804 × 1748 | 30 | our helper |
| 1x | 402 × 874 | 30 | our helper |

A size is made only while someone watches it. Someone who says nothing gets 2x.

## What exists

| Piece | Where |
| --- | --- |
| The rungs, their sizes, and which one a panel can show | `packages/protocol/src/stream.ts` |
| The helper: decodes serve-sim's stream and encodes it again at another size and rate, in hardware | `packages/daemon/native/rescale.swift` |
| Building the helper on this Mac the first time (1.6 s, then kept in `bin/`) | `packages/daemon/src/rescale.ts` |
| One feed per size in use; a full line drops pictures until a whole one can go out | `packages/daemon/src/stream.ts` (`Feed`) |
| Each viewer gets the size it asked for; whole pictures on demand; a ping that measures the line | `packages/cloud/src/worker/room.ts` (the stream part) |
| The whole thing run against a local room | `packages/daemon/test/manual-ladder.ts` |
| What the canvas has to do | shared notes, `stream-ladder-for-canvas.md` |

## How it works

- **A helper beside serve-sim, not a change to it.** serve-sim's encoder has no size or rate option. Adding one means patching its Swift, building it with a toolchain it does not ship (node-swift), and patching its minified JavaScript bundle to pass the option through; all of that again on every upgrade. Judged by reading its source, not by building it. The helper is 200 lines of Swift with no dependencies: bytes in on stdin, bytes out on stdout. It listens on nothing and runs nothing.
- **30 a second without losing the last picture.** The helper passes on a picture at most every 1/30 s. One that came too soon waits and goes out when its turn comes, unless a newer one replaced it, so the screen never stops one step short of where the app ended up.
- **A whole picture on demand.** `SIGUSR1` makes the helper's next picture a whole one. The room asks for one when someone joins a size or says they fell behind, at most twice a second per size. The full stream can only do this by starting again, which is what it did before.
- **The room keeps each size's description** (a few dozen bytes), so someone joining a size that is already running gets it at once. It keeps no video.
- **One byte says which size a piece is**, on the way from the Mac to the room only. Viewers get the same bytes as before.
- **Old and new work together.** A room that does not know about sizes gets the full stream as before (the live daemon runs this way against avec.dev right now). A Mac that does not know about sizes sends pieces without the byte, and the room gives everyone its one stream.
- **A slow line from the Mac.** When more than 2 MB is waiting to leave, pictures are dropped, and nothing goes out again until a whole one can: a picture that builds on a dropped one would draw rubbish. (Before, it dropped and carried on.)
- **A slow line to a viewer.** The room cannot see it. The viewer can: it pings down the same socket as the video, and the round trip grows when video is queued. That, and its own decode queue, decide when to step down.

## Measured

| What | Result |
| --- | --- |
| Building the helper | 1.6 s, once |
| The stream header's reordering hint | present on all three sizes (`max_num_reorder_frames = 0`, read with ffmpeg) |
| Helper's processor time, calm screen | 0.13 s per 8 s of stream, 45 MB of memory |
| Bytes in the same 6 s, calm screen | 3x 1.5 MB (most of it the JPEG and first picture), 2x 0.41 MB, 1x 0.10 MB |
| First whole picture after joining a size nobody watched | 0.4 s |
| First whole picture after asking for one | 0.14 s |
| Ping round trip, local room | 2 ms |
| Two viewers on different sizes | each got only its own; a size stopped within a second of its last viewer leaving |
| Decoding each viewer's bytes with ffmpeg | the right size, no errors |
| On avec.dev, from a signed-in browser | a viewer who says nothing got 2x; asking for 1x and for 3x each gave that size with a whole picture within 1 s; ping 44 ms |

## Not known yet

- Anything on a phone or a second laptop. The readout for that is the canvas session's first job.
- The helper's delay and cost while the screen is moving.
- Whether 30 a second at 2x is enough, or the laptop case wants 60.
- WebRTC through Cloudflare's media servers is still the next step if a poor network stays bad.
