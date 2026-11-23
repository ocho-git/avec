# Step 4, M4: cursors and presence

**Room side built and tried locally.** 23 November 2026. The canvas side (drawing cursors, smoothing, follow, cursor chat) is not built yet, and nothing of M4 is deployed.

## What exists

| Piece | Where |
| --- | --- |
| `Presence`: a cursor, a selection, a viewport, a short chat line; `parsePresence` keeps only those, each part checked | `packages/protocol/src/wire.ts` |
| From a person: `presence`. To people: `here` (who is already on the canvas, and this connection's own name), `presence` (one connection's position, or its arrival), `left` | same file |
| The room passes presence straight on to everyone else | `packages/cloud/src/worker/room.ts` |

## How it works

- Presence is never logged and never stored. The room does not read its log to pass it on.
- One person in two tabs is two connections, each with its own short name.
- Nothing is sent on a timer. A cursor that does not move sends nothing, so an idle canvas lets its room sleep.
- A connection that drops is announced as `left`.

## Tried locally (two stand-in people on a development room)

| What | Result |
| --- | --- |
| Arriving | the newcomer is told who is there; those there are told someone arrived |
| 30 cursor moves in a second | 30 of 30 arrived at the other person, none came back to the sender |
| Leaving | the other person is told |
| The room reading its log during all of it | once, at the first hello |
| Anything extra put in a presence message | dropped |

## Not done

- The canvas side.
- Presence for the Mac's own local page: only people on the shared canvas see each other.
- A limit on how fast one connection may send.
- The done-when: two browsers seeing each other's cursors smoothly, and the room's awake time on Cloudflare over an idle ten minutes. Neither can be measured until the canvas side exists and it is deployed.
