# Step 4, M6: the shared simulator

**Built, deployed and tried on avec.dev with the real Mac.** 23 November 2026. The delay end to end has not been measured, and nobody on another network has tried it.

## What exists

| Piece | Where |
| --- | --- |
| The Mac sends serve-sim's H.264 stream to the room, only while someone is watching; it checks who a touch is from before the simulator gets it | `packages/daemon/src/stream.ts` |
| The room passes video from a Mac to its viewers and keeps none of it; one viewer at a time drives | `packages/cloud/src/worker/room.ts` (the stream part) |
| Routes `/c/<canvas>/stream/host` (a Mac) and `/c/<canvas>/stream/view?host=<Mac>` (a person) | `packages/cloud/src/worker/index.ts` |

## How it works

- **Relayed through the room, not direct.** The plan was to measure a direct connection against a relayed one first. A direct one needs a WebRTC library in the daemon and a second network to try it from; neither was at hand. The relay needs neither, costs nothing per GB, and is what a direct path would fall back to anyway. Direct is still the better end state and is not built.
- **Only while watched.** The room tells the Mac how many are watching. At zero the Mac stops reading the simulator's stream. When someone joins it starts again, so the newcomer gets a whole picture at once.
- **The stream is serve-sim's own format**, passed on untouched: a description of the video, whole pictures, pictures that build on earlier ones, and one JPEG to show at once. A browser decodes it with WebCodecs.
- **The driver seat.** A viewer asks to drive. The room allows it for the Mac's owner and for anyone the owner lets prompt that Mac's agents (level 2), and tells everyone who is driving. Asking again takes the seat over.
- **The Mac decides for itself.** Each touch arrives with who it is from. The daemon checks that person's level against its own copy of the grants, then puts it through the same table as local input: a touch, a key from the fixed list, the home button. Nothing else, and nothing while a capture has the simulator.

## Tried on avec.dev, from a signed-in browser on the same network as the Mac

| What | Result |
| --- | --- |
| Frames received and decoded in 8 s | 559, at 1206 × 2622 |
| Bitrate with the app on screen | about 3.0 Mbit/s |
| From connecting to the first whole picture | 2.6 s (most of it the Mac getting the simulator ready; the JPEG comes sooner) |
| Asking to drive, as the owner | granted, and announced to viewers |
| A touch sent before asking to drive | not passed on |
| After the last viewer left | the Mac stopped sending within 3 s |

## The canvas side (built by the canvas session), tried on avec.dev

From the signed-in browser beside this session, as the Mac's owner:

| What | Result |
| --- | --- |
| The Simulator button | there once the Mac is online; missing for a few seconds right after the Mac reconnects |
| Opening the panel | the running app, live, with "Nobody is driving" and Drive |
| Drive, then a tap on the app's menu button | "You are driving"; the app's menu opened in the stream |
| Closing the panel | the Mac stopped sending |

The canvas session measured, through a local room with a stand-in Mac: about 60 pictures a second drawn, and 5 to 13 ms from a picture arriving to it being on screen. That is the browser's share of the delay only.

## Not done, or not known

- **The delay.** Not measured through the room. Spike 4 measured 53 ms through a Worker and Tunnel; this path is different.
- **A direct connection** between the Mac and the viewer.
- Opening a particular state live from the shared canvas. Viewers see whatever the simulator is showing.
- A limit on the bitrate for people far away.
