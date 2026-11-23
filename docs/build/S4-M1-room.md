# Step 4, M1: the room

**Built and run locally** under `wrangler dev`, with the real zwaailicht lane. 23 November 2026. Nothing is deployed, and there is no sign-in yet: outside development the room lets nobody in.

## What exists

| Piece | Where |
| --- | --- |
| The room's rules: what goes into a shared log, who is sent what. Plain TypeScript, tested in Node | `packages/cloud/src/core.ts` |
| The room: a Durable Object with the log in its own SQLite and hibernating WebSockets | `packages/cloud/src/worker/room.ts` |
| The Worker in front: who a request is from, sockets to the room, pictures to and from R2, the canvas page | `packages/cloud/src/worker/index.ts`, `auth.ts` |
| The Mac's side: follows the local log up to the room, pictures first, and copies others' entries down | `packages/daemon/src/share.ts` |
| `Store.copyDown`, and a `room` column in the local log | `packages/daemon/src/store.ts` |
| The page under `/c/<canvas>` (built by the canvas session) | `packages/canvas/src/store/where.ts` |

Routes: `/c/<canvas>` the page, `/c/<canvas>/sync` a person's socket, `/c/<canvas>/host` a daemon's socket, `/c/<canvas>/images/<hash>` pictures (`PUT` by a host, `GET` with `?w=` by anyone on the canvas).

## Run it locally

```
cd packages/cloud && npx wrangler dev --port 8787 --ip 127.0.0.1
```

- `packages/cloud/.dev.vars` holds `DEV=1` and a secret; `share.json` in the daemon's folder names the room and holds the same secret. Both are local files and are not in git.
- `http://127.0.0.1:8787/dev/login?name=Anna&to=/c/zwaailicht` makes this browser "Anna" (development only).
- `node packages/cloud/dev/person.mjs Anna look` connects as a person and says what the room holds.
- Remove `share.json` and restart the daemon to stop sharing.

## Done when: met locally

"The zwaailicht lane syncs into a local room, a second browser sees the canvas and its stills update live after a turn, and the room is asleep when nobody acts."

| What | Result |
| --- | --- |
| First sync of the lane's whole history | 467 entries and 241 pictures, in under three minutes (400 entries and 213 pictures after 81 s) |
| A person connecting | all 467 entries, no gaps, the first after 24 to 47 ms |
| The page from the room | the canvas at `/c/zwaailicht` with every still, in the built-in browser |
| What others see of the lane | its folder's name, never the path on the Mac; the owner as the signed-in person, not the Mac's local name |
| A still, full size and 320 wide | 449 KB and 43 KB for the one checked |
| A tagged comment sent through the room as another person | on the Mac 3 ms later; the agent's reply back in the room after 4.2 s |
| The room idle for 40 s with two connections open, pinged every 10 s | asleep throughout; pings were answered without waking it |
| Waking | 15 to 16 ms to read 472 entries back; a note sent after the idle spell was answered in 20 ms |
| New stills after a real change (a stand-in turn, then put back) | 9 stills and their 4 new pictures reached the room behind the capture; 17 entries in all |

## Found on the way: a blank still

The first still after a fresh install came out as a white screen: the app had not drawn yet, and a blank screen holds still just as well as a finished one. It was saved as "Incident: Live". Worse, the retake rule then believed nothing had run for it and skipped it at the next change.

- Captures now wait until something with a name is on screen, up to ten seconds.
- A still with nothing on it is kept but gets no record, so it is taken again next time, and the capture reports it.
- The blank still was retaken and is right again (5748 px tall, 32 elements).

## Decisions made here

- **The room reads its whole log back when it wakes.** 16 ms at 472 entries, so about 3 ms per hundred. Fine for now; at tens of thousands of entries it needs a saved snapshot. Not built.
- **Pictures go up before the entry that names them**, narrow copies first and the full one last, so nobody is told about a still they cannot load, and a half-sent picture is sent again.
- **What a host said about listening is kept with its socket**, not in the room's memory, because memory is gone after a sleep and the socket is not.
- **A refused entry does not stop a host's later ones.** It is logged in the room and not asked for again.
- **The full history goes up on first share**, every still of every version. For zwaailicht that is 241 pictures. Sharing only the newest stills first, and the rest behind, would make the first minute better.

## Not done

- Sign-in, people and invites (M2). Until then only the development way in exists.
- A picture pasted by someone in the room is stored in R2 but not fetched down to the Mac's own page.
- Pasting a picture from a shared page (`POST /c/<canvas>/images`).
- An end-to-end script with two real browsers. Checked by hand and with a stand-in person instead.
- The room on Cloudflare itself. Sleeping was seen in wrangler's local runtime, not measured on a bill.

## Left in Jip's log by these checks

Two threads on the Menu screen: the tagged test comment with the agent's answer "received", and a note saying it was left after an idle spell. Versions named "Sharing test" and "Retake the blank incident still".
