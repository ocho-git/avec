# Step 3, first part: whole-screen stills and the live simulator (daemon side)

**Daemon side built and tried on the real lane.** 23 November 2026. The canvas side (scrolling inside a frame, the simulator panel) is with the canvas session and not built yet.

Jip's testing asked for both: a still that is taller than one screen could not be scrolled, and the canvas and the simulator should be one interface.

## Whole-screen stills

A preview whose content goes on below the fold is scrolled in the simulator and stitched into one tall still.

| Piece | Where |
| --- | --- |
| How far a scroll went, and what stayed put | `scrolledBy` in `packages/daemon/src/capture/tall.ts` |
| The stitched picture's layout and its regions | `planTall`, same file |
| Cutting and joining the pictures | `stitch`, same file |
| The capture loop | `captureTall`, same file; used for preview stills |
| `Frame.viewport` and `Frame.pinned` | `packages/protocol/src/records.ts` |

How it works:

- The daemon drags a finger up the screen, slowly, easing to a stop before lifting so the content is not thrown on.
- How far the content moved is read from the element tree: elements present before and after moved by the same amount, give or take a few points. Elements that did not move are pinned (a header, a bar at the bottom).
- The first screen is kept down to the bottom band; from each later stop only the rows that came into view are added; the bottom band goes last.
- Regions come from every stop, placed where they sit in the tall picture, each once.
- If the elements disagree about how far the screen moved, the one-screen still is kept. Nothing is guessed.

### Measured, on zwaailicht

Simulator "Avec · zwaailicht" (iPhone 17 Pro, iOS 26.5), which the daemon now has to itself:

| What | Value |
| --- | --- |
| Full capture: 30 preview states and 5 flows | 228 s (158 s before tall stills) |
| Tall stills | 6 of 30, from 997 to 2081 pt tall |
| "Incident: Live, several services" | 402 × 1916 pt, 32 regions, 20.5 s |
| One scroll | about 308 pt, with every element moving together |
| A preview that does not scroll | one extra look, about 5 s, then kept as it is |

The seams are not visible in the stitched pictures I looked at.

### Found on the way

- **A preview with more than fits, and no `ScrollView`, cannot be captured whole.** "Vehicle tiles" is cut off at the top and bottom and nothing scrolls. The `canvas-ready` skill now says such previews must scroll. zwaailicht's own preview still needs that change.
- **A quick drag throws the content on.** The first version scrolled 705 pt for a 350 pt drag, more than a screen. Easing to a stop gives 308 pt.
- **Elements settle a point or two apart.** A large title ends 2 pt off from the rows under it. The check allows 3 pt.
- **The capture simulator must be the daemon's own.** The simulator I had borrowed turned out to have its text size set to the largest, and all its stills came out with big text. Captures now set text size and appearance themselves, and run in a simulator nobody else uses.
- **Each simulator needs its own serve-sim server.** Asking for a port another simulator's server holds makes serve-sim answer with that server, which then refuses some commands for the newcomer.
- **Touches go over serve-sim's input socket now**, not one command per touch. Faster, and the timing of a drag is ours to set.

### Not done

- Flow steps are still one screen tall. Scrolling a step would leave the app scrolled for the next step.
- Stills taller than about 5300 pt are cut there (WebP's size limit).
- Horizontal content (a row of cards that scrolls sideways) is captured as it stands.

## Flows can scroll to what they tap

When the element a step has to tap is not on screen, the walk scrolls down up to five times and looks again. Written and type-checked; **not yet run on the real lane**, so `add-place` (whose row is below the fold in the menu) is still reported as unreachable in the last capture.

## The live simulator

| Route | What it does |
| --- | --- |
| `GET /sim` | Which lane, whether a capture has the simulator, the screen size |
| `GET /sim/stream.mjpeg` | The screen as a motion-JPEG stream, proxied from serve-sim |
| WebSocket `/sim/input` | Touches from the canvas: `begin`, `move`, `end` with positions from 0 to 1. Nothing else is accepted, and touches are dropped during a capture |
| `POST /sim/open` | Opens one state's preview live, or the app itself |

Tried for real: the stream flows (about 23 Mbit/s locally), `POST /sim/open` put the Menu preview on screen, and a tap through `/sim/input` flipped its "Alleen met nieuws" switch.

### Decisions

- **One simulator for captures and the live view.** A second one per lane costs 3 to 4.5 GB. While a capture runs the live view is busy.
- **Motion-JPEG locally.** An `<img>` shows it with no decoder to write. The remote path (step 4) will use serve-sim's H.264 stream, which spike 4 measured.
- **The daemon forwards touches only.** serve-sim's socket also takes keys, buttons and, when enabled, a host shell. None of that is reachable through the daemon, and the daemon never starts serve-sim with `--allow-exec`.

### Not done

- The panel in the canvas.
- "Capture this as a still" from the live view.
- Keyboard input, hardware buttons, rotation.
- Hot reload (the plan's remaining unproven piece of step 3).
