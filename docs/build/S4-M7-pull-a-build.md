# Step 4, M7: pull a build

**Built, deployed, and tried on avec.dev from this Mac. Not run on a second Mac.** 23 November 2026.

## What exists

| Piece | Where |
| --- | --- |
| `build.published` and `state.builds`: a lane's newest build others can pull | `packages/protocol` |
| After the app is built for a capture, it is zipped and sent to the room's storage | `Share.publishBuild`, called from `capture()` in the daemon |
| `PUT` and `GET /c/<canvas>/builds/<version>`; only a linked Mac of the canvas may do either | `packages/cloud/src/worker/index.ts` |
| Fetching and unpacking a build; installing and launching it in a simulator | `Share.fetchBuild`, `POST /pull` in the daemon |
| `avec pull [lane] [simulator]` | `packages/cli/src/main.ts` |

## How it works

- A build is published when the daemon builds the app anyway (for flows). Nothing is built just to publish.
- Pulling happens on the puller's own Mac, by their own daemon, with their own Mac's credential. A web page never reaches a daemon.
- **Running it is running someone else's code on your Mac.** The first time, for each person whose build it is, `avec pull` asks, in the terminal, and remembers a yes in the daemon's settings. The daemon refuses without it.

## Tried

In Node, against a stand-in room: a build is sent once, the room hears of it, and it comes back whole.

On avec.dev, with this Mac pulling its own lane's build as a stand-in for a second Mac:

| What | Result |
| --- | --- |
| A full capture | published the build, 4.0 MB zipped |
| Pulling without having said yes | refused |
| Pulling after saying yes | fetched from the room's storage, installed and running in 1.8 s |

## Not done

- A second Mac. Spike 5 ran a pulled build on a second simulator of another model and iOS version; a different Mac is still untried.
- A button on the canvas. It would go through the room to the puller's own daemon; only the command exists.
- Builds over 90 MB (zwaailicht's is 3.6 MB).
- Old builds are not removed from storage.
