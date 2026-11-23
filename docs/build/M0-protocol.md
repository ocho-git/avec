# M0: skeleton and protocol

**Done.** 22 November 2026. Plan: step 2 of `docs/PLAN.md`, milestones in the approved step 2 plan.

## What exists

- npm workspaces at the repo root, `packages/*`. TypeScript throughout.
- **No build step.** Node 26 runs `.ts` files directly, so `tsc` only checks types (`npm run typecheck`). Rules that follow from that: import with the `.ts` extension, and no enums or parameter properties.
- `packages/protocol` (`@avec/protocol`), with no dependencies:

| File | Holds |
| --- | --- |
| `src/records.ts` | Lane, Version, Frame, ElementRegion, Thread, Comment, Stroke, Turn, Anchor |
| `src/map.ts` | The screen map (`.avec/map.json`) and `validateMap`, which answers in plain words |
| `src/ops.ts` | The 16 ops and the log entry; `mayPropose` says what a person's canvas may send |
| `src/state.ts` | `apply` and `replay`: the state of a canvas is its log, applied in order |
| `src/wire.ts` | WebSocket messages between a canvas and whoever holds the log |
| `src/text.ts` | `parseMentions` (who a comment tags) and `capReply` (one line, 140 characters) |

## Done when: met

"Types compile and a test replays a log into the same state twice."

- `npm run typecheck`: clean.
- `npm test`: 10 tests pass, including replay twice, replay after a JSON round trip, and a refused gap.

## Rules the protocol enforces

- **One log per canvas**, numbered from 1 with no gaps. A gap is an error, not something to skip.
- **The reducer reads nothing but the log.** No clock and no random ids inside it. Ids and times arrive in the entries.
- **The log holder sets the actor.** A canvas cannot say who it is, cannot post an agent's reply, and cannot send lane or agent ops.
- **Comments anchor to a screen and an element identifier**, never to a pixel on a still.
- **Frames line up across versions by subject** (`screen:IncidentDetail/live`, `flow:open-incident#1`), which is what makes before and after possible.
- **An unknown op is skipped**, so an older canvas keeps working when new ops appear.

## Contract between the daemon (M1) and the canvas (M2)

Both sides build against this. The daemon binds to `127.0.0.1` only.

| What | Where |
| --- | --- |
| Daemon address | `http://127.0.0.1:4747` |
| Log sync | WebSocket at `/sync`, messages from `src/wire.ts`. The canvas sends `hello` with `canvasId: "local"` and the last `seq` it has |
| Images | `GET /images/<hash>` returns the stored image. `GET /images/<hash>?w=<pixels>` returns it scaled to that width, for zoomed-out frames |
| Hooks from Claude Code | `POST /hooks` (the plugin's `http` hooks) |
| Waiter | `GET /wait?session=<id>` (the plugin's long poll) |

In private mode there is one canvas, `local`, and one person: the Mac's owner.

## Decisions made here

- **Reply cap: 140 characters**, cut at a word with an ellipsis. Enforced in the reply tool, not left to the model.
- **Tags:** `@claude` and `@codex` are agents; any other `@name` is a person. Email addresses and text in backticks are not tags.
- **Storage ids:** images are named by the hash of their bytes, so the same still is stored once across versions.
