# Step 4, M8: the agent's cursor

**Built and tried on this Mac's page, against a copy of the canvas. Deployed to avec.dev (630772b, version 58ede60e), but not yet seen there during a turn. The real `@claude` turn stopped at the start: the zwaailicht session was out of usage.** 24 November 2026.

While a lane's agent works, a cursor named "Claude" (or "Codex") walks the canvas: from the comment it was given, to the stills its edits show in, to the new stills. It looks like a person's cursor, in the agent's colour, with a soft dot beside its name while the turn runs.

## What exists

| Piece | Where |
| --- | --- |
| `file.changed` carries `stills`: the stills whose code ran in that file, from compiler coverage | `packages/protocol/src/ops.ts`, `Lanes.#stillsFor` and `stillsThatRan` in the daemon |
| `Turn.edits`: every edit of a turn, in order, with its time and stills | `packages/protocol/src/state.ts` |
| The walk: a turn's stops, worked out from the log | `packages/canvas/src/model/agentwalk.ts` |
| The cursor, in the layer that pans and zooms | `packages/canvas/src/ui/AgentCursors.tsx`, drawn by `Surface` |

## How it works

- **Only the log.** Nothing new is sent while the agent works, so the page here and a shared canvas show the same thing. The room passes `stills` through untouched (`fromHost` forwards ops whole), so the room needs no deploy for it; the page does.
- **Only subject keys leave the Mac.** The coverage records stay on the Mac. An edit to a shared file lists many stills (`AppClock.swift`: 49), about 1.5 KB per edit.
- **Stops, in order:**
  1. The pin of each comment that started the turn (at most 3), then its element. The comments are the ones handed to the turn's session since its last turn ended, up to 10 s after the turn started. The daemon logs both in one go, in either order.
  2. With no comment, the newest still.
  3. For each edit: the stills that run the file. Those the file draws come first, then the nearest, 3 at most. A file with no stills (`.avec/map.json`) adds no stop. Without `stills` (a web lane, or no coverage yet), the frame's `sourceFile` is used.
  4. After the turn: each new still that changed (3 at most), at the middle of its biggest change.
- **Pace.** Each stop is held for 2.4 s, including a 1.1 s glide that eases in and out. If the agent gets more than 2 stops ahead, the cursor skips to catch up instead of replaying. A turn joined more than 10 s in, on page load, starts where it is now.
- **Leaving.** The dot stops when the turn ends. With no new version the cursor leaves 2.5 s later. With one, it waits up to 2 minutes for the new stills, stays 10 s on the last one, then fades. A turn that is still "running" after an hour is not shown (the daemon ends such turns at an hour).
- **Cost.** One transform write per frame, only while gliding, with no React render per frame. React renders when a stop is added or the cursor moves on. The dot's breathing is a small opacity animation; below 30% zoom (`[data-flat]`) it stops, like everything else on the canvas. With reduced motion it never breathes.
- **No flash.** A new cursor stays hidden for 0.6 s, so a turn whose comment arrives a moment later does not flash on the newest still first.

## Tried

- **Tests:** 11 in `packages/canvas/test/agentwalk.test.ts` cover the stops, the comment-to-turn link, the leaving times, the reducer and the pace. 1 in `packages/daemon/test/coverage.test.ts` covers `stillsThatRan`. The full suite passes.
- **A real `@claude` comment on the zwaailicht lane**, on this Mac's page (`127.0.0.1:4747/?local`), with the daemon restarted on the new code:
  - `comment.delivered` and `turn.started` were logged.
  - The cursor appeared at the comment's pin, labelled, with the dot.
  - The session then answered "You're out of usage credits". It sent no `Stop`, so the turn stayed open and the cursor with it. That led to the fix below. With the fix in, sending that turn's `StopFailure` ended it, and the cursor left 3 s later.
- **The rest, on a copy:** a second daemon (port 4848, copied log, coverage and stills, no sharing, no simulator) and a clone of zwaailicht, driven through `/hooks` with the plugin's own payloads:
  - `file.changed` carried `stills` (30 for `IncidentDetail.swift`).
  - The cursor went pin, then the IncidentDetail stills nearest first, then the AppClock stills, about 2.4 s apart.
  - The dot went off at `turn.ended`. The cursor faded 2.5 s after a turn with no version, and 2 minutes after one whose stills never came.

## Not checked

- **The glide by eye.** The browser pane was hidden, which pauses animation frames, so I saw the stops but not the motion.
- **avec.dev during a turn.** The page is deployed and loads cleanly, but no agent has worked since.
- **The element stop** and **the new-still stop**, live. Both are covered by tests only. The canvas's comment tool picked whole screens, and the copy has no simulator to capture new stills.
- **Codex**, and a phone.

## Turns that fail

A turn that ends on an error (out of usage, a rate limit, an API error) sends no `Stop`. Claude Code sends `StopFailure` instead, with `error` (such as `rate_limit` or `billing_error`) and the last thing it said. This is verified in the hooks docs and in the installed 2.1.170. The docs do not say which `error` "out of usage credits" gives.

The plugin now forwards `StopFailure` to the daemon. The daemon ends the turn there, with what was said (or "Stopped: <error>") as its summary. Anything changed before the failure becomes a version, as on `Stop`. A failure with no turn running logs nothing. A session that was already running may need a restart to pick up the new hook (not checked).

Before this, such a turn read as running until `endStaleTurns`, an hour later, and so did the canvas's "Working on it" and the cursor. Tested in `packages/daemon/test/daemon.test.ts`.
