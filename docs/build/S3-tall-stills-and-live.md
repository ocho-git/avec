# Step 3, first part: whole-screen stills and the live simulator (daemon side)

**Built and tried on the real lane.** 23 November 2026. The canvas side (scrolling inside a frame, the simulator panel) was built by the canvas session; its checks were in a headless browser, not by hand.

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

- **A preview with more than fits, and no `ScrollView`, cannot be captured whole.** "Vehicle tiles" was cut off at the top and bottom and nothing scrolled. The `canvas-ready` skill now says such previews must scroll, and zwaailicht's preview does: its still is now 1101 pt tall, whole.
- **`avec capture` gave up after five minutes.** A full capture now takes just over that (49 stills, about 300 s), and `fetch` stops waiting for an answer at 300 s. The daemon carried on and finished; only the command reported a failure. The command now uses a plain request with no limit.
- **A quick drag throws the content on.** The first version scrolled 705 pt for a 350 pt drag, more than a screen. Easing to a stop gives 308 pt.
- **Elements settle a point or two apart.** A large title ends 2 pt off from the rows under it. The check allows 3 pt.
- **The capture simulator must be the daemon's own.** The simulator I had borrowed turned out to have its text size set to the largest, and all its stills came out with big text. Captures now set text size and appearance themselves, and run in a simulator nobody else uses.
- **Each simulator needs its own serve-sim server.** Asking for a port another simulator's server holds makes serve-sim answer with that server, which then refuses some commands for the newcomer.
- **Touches go over serve-sim's input socket now**, not one command per touch. Faster, and the timing of a drag is ours to set.

### Not done

- **Following the code to decide which stills to retake.** Tried twice on zwaailicht and dropped. By file: every screen reaches 25 of the 35 files. By declaration (173 of them): a change to any view still retakes 25 of 30 states, because previews sit inside the app's navigation container, which names every screen. Reading the code cannot tell what a still shows. Next to try: record what ran while each still was drawn (coverage counters) and retake only stills that ran a changed function.
- Flow steps are still one screen tall. Scrolling a step would leave the app scrolled for the next step.
- Stills taller than about 5300 pt are cut there (WebP's size limit).
- Horizontal content (a row of cards that scrolls sideways) is captured as it stands.

## Flows can scroll to what they tap

When the element a step has to tap is not on screen, the walk scrolls down up to five times and looks again. **Run on the real lane:** `add-place`, whose row is below the fold in the menu, now reaches all its steps (49 stills, up from 47; 260 s). One step is still not reached: `siren-check` step 4 needs a siren match in live data.

## The live simulator

| Route | What it does |
| --- | --- |
| `GET /sim` | Which lane, whether a capture has the simulator, the screen size, and what it was last asked to show |
| `GET /sim/stream.mjpeg` | The screen as a motion-JPEG stream, proxied from serve-sim |
| WebSocket `/sim/input` | Touches (`begin`, `move`, `end`, positions from 0 to 1), keys (`key` with `phase` and a `KeyboardEvent.code`), and the home button. Nothing else is accepted, and input is dropped during a capture |
| `POST /sim/open` | Opens one state's preview live, or the app itself |
| `POST /sim/still` | Keeps what is on screen now as a picture and answers its hash; the canvas places it like a pasted picture |

Tried for real: the stream flows (about 23 Mbit/s locally), `POST /sim/open` put the Menu preview on screen, and a tap through `/sim/input` flipped its "Alleen met nieuws" switch. Through the same socket: the home button, and typing "maps" into the home screen's search. Typing worked without the Device Hub window in front, which the plan had listed as a quirk of Xcode 27.

### Decisions

- **One simulator for captures and the live view.** A second one per lane costs 3 to 4.5 GB. While a capture runs the live view is busy.
- **Motion-JPEG locally.** An `<img>` shows it with no decoder to write. The remote path (step 4) will use serve-sim's H.264 stream, which spike 4 measured.
- **The daemon forwards touches, keys from a fixed table, and the home button. Nothing else.** The canvas sends the key's place on the keyboard; the daemon looks it up (letters, digits, punctuation, Enter, Backspace, arrows, Shift, Alt) and drops anything not in the table. All of it acts inside the simulated phone. serve-sim's socket also takes debug options and, when enabled, a host shell; none of that is reachable through the daemon, and the daemon never starts serve-sim with `--allow-exec`. Before any of this goes past localhost (step 4) it needs the permission check: driving the simulator is acting on the owner's Mac.
- **The simulator reads a US keyboard.** Keys are sent by position, so another layout types the US letter in that place.
- **The live view comes back after a capture.** The daemon remembers what the simulator was last asked to show and opens it again when a capture is done, running the new build. This is the plan's slow path for "the live frame follows the agent's edits"; hot reload is the fast one and is not built.

### Not done

- Other hardware buttons, rotation, two-finger gestures.
- A still kept from the live view is a picture on the canvas, not a state of a screen: it has no element regions and no before and after.
- Hot reload (the plan's remaining unproven piece of step 3).

## Is anyone listening

A comment tagged for the agent wakes an idle session. If no session is open in the lane, the thread used to say "Waiting for Claude" for ever, which is what Jip ran into.

- The daemon now tells every canvas which lanes have an idle agent session listening: a `listening` message on the sync socket, beside the log, sent after `welcome` and when it changes. `avec status` says it too.
- A lane counts as listening while a session holds its long poll, and for five seconds after one ends with "nothing yet" (the next poll follows at once).
- **Found: an idle session went deaf after an hour.** The waiter is a hook with a time limit, and the limit was 3600 s. It is now a week. Whether Claude Code honours a limit that long is **not verified**; the hint in the canvas covers the case where it does not.
