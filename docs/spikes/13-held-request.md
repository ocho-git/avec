# Spike 13: one request held open until there is work

**Result: pass, with a limit.** `$.http.fetch` gives up at 30 s; a child process holding a stream has no limit. Run 29 November 2026, Claude Code 2.1.331, headless sessions kept open, against a stand-in server.

## What was tried

`spikes/13-held-request/`: a stand-in server (`server.mjs`, 127.0.0.1 only) that answers `/hold?s=N` after N seconds, and `/stream` that writes one line per piece of work (every 20 s here). The mod holds:

1. With `$.http.fetch`, for 10, 65, 130 and 310 s in turn, while a turn ran in the same session.
2. With `$.process.spawn(['curl', '-sN', '/stream'])`, reading lines as they come.

## Measured

| What | Result |
| --- | --- |
| `$.http.fetch`, 10 s hold | Answered after 10,007 ms |
| `$.http.fetch`, 65 / 130 / 310 s holds | Each aborted at 30,003 ms: "no complete answer within 30000ms" |
| A turn while a fetch was held | Ran and finished normally |
| `$.process.spawn` + `curl -N`, 60 s stream | All three lines arrived, 13 to 18 ms after the server wrote each |
| Child after the stream ended | Ended cleanly; the loop finished |

## What changes in the plan

- **Replace the 1.5 s poll with a stream.** The plugin starts one `curl -sN` to a new daemon route that writes a line when there is work for this chat (a delivery, a status change) and a blank line every ~20 s so a dead daemon is noticed. A comment reaches the chat within milliseconds, and an idle chat costs nothing. `curl` is on every Mac.
- The child dies with the module (reload, session end), so the plugin restarts it on a timer when it ends; that also covers a daemon restart.
- **Fallback:** where `$.process.spawn` is missing (older Claude Code), a held `$.http.fetch` of 25 s, then the poll as today.
- The agent key goes to curl in a header file (`-H @file`), never in its arguments, which other processes of the same user can read.
- The daemon route itself is in `server.ts` outside `/open` and `/native`, so it is the other thread's file, or an addition to `/native` (mine). I would put it under `/native` as `GET /native/wait`, to keep it in my files.
