# M1: daemon and plugin

**Done.** 22 November 2026. Claude Code 2.1.170, Node 26.3.1.

## What exists

| Piece | Where | What it does |
| --- | --- | --- |
| Daemon | `packages/daemon` | One local server on `127.0.0.1:4747`: the canvas log in SQLite, images by content hash, turn snapshots, comment delivery, the WebSocket for the canvas |
| Plugin | `packages/plugin` | Claude Code plugin named `avec`: three `http` hooks, the idle waiter, and a tool server with `read_comment_context` and `reply_to_comment`. Plain JavaScript, no dependencies |
| Command | `packages/cli` | `avec` in a checkout starts the daemon if needed and registers the checkout as a lane. Also `avec status`, `avec stop`, `avec daemon` |

Data lives in `~/Library/Application Support/Avec/` (`AVEC_HOME` overrides it).

## Done when: met

"A turn in a registered repo creates a version in the log; a comment posted to the daemon wakes the session; the agent's reply lands in the log, capped to one line."

Run against a real Claude Code session (Haiku) in a throwaway clone of the web testbed:

| Step | Result |
| --- | --- |
| Headless turn editing one file and creating one by shell | Version 2 with `M README.md` (seen by the hook) and `A m1-shell.txt` (found by git) |
| Comment "@claude what framework does this repo use?" sent to an idle terminal session | Delivered at once; turn started 263 ms later |
| The agent | Called `read_comment_context`, read `package.json`, called `reply_to_comment` |
| Reply in the log, 10.8 s after the comment | "Next.js 16.2.11 with React 19, deployed to Cloudflare via opennextjs-cloudflare." with status done |

`npm test`: 24 tests pass (10 protocol, 14 daemon, the daemon ones over the real HTTP and WebSocket server against a real git repository). `npm run typecheck`: clean.

## Found while building

- **`claude -p` does not exit while the idle waiter runs.** A one-shot run waits for an `asyncRewake` hook to end, so it hung until the waiter was killed (then exited within 1 s). The waiter now steps aside in one-shot runs. It tells by the entry point in its environment (`sdk-cli`) and, because a nested run inherits its parent's environment, by the command line of the Claude process above it. A headless turn with the plugin now takes 6 s.
- **Entries could reach a canvas out of order.** Handing a comment to the agent logs a delivery from inside the comment's own notification, so listeners saw the delivery first. The store now queues notifications. A test holds this in place.
- **Delivery belongs in the log.** A new op, `comment.delivered`, records which session has a comment. So a restart never hands the same comment over twice, and the canvas can show "waiting for that Mac" until it is set.
- **The two tools need allowing once.** In default permission mode Claude Code asks before calling a plugin's tools. The test passed `--allowedTools "mcp__plugin_avec_avec"`. For daily use the owner allows them once.
- **A checkout nested inside another project inherits that project's `CLAUDE.md`.** In the first live test the agent read avec's instructions and went looking for the real testbed. Lanes should not live inside the avec folder; the zwaailicht worktree does not.

## Safety, as built

- The server binds to `127.0.0.1`. It refuses any request whose `Host` is not its own (DNS rebinding) and any request or WebSocket whose `Origin` is not the canvas's. Without this, a web page anywhere could post a comment tagged for the agent from the visitor's browser. Tested.
- A canvas can open threads, comment, resolve, reopen and draw. It cannot post as an agent, start or end turns, create versions, or mark a comment delivered. The daemon overwrites the author, the time and the tags on everything a canvas sends.
- Comments reach an agent only when a person wrote them and tagged the lane's agent. They arrive quoted and labelled as another person's text that cannot approve tool use.
- Sessions outside a registered lane are untouched: nothing is logged and their waiter is told to stop.
- No route runs a command for a caller.

## Not done here

- **Installing the plugin from the desktop app's menu.** It is loaded with `--plugin-dir` for now. A marketplace file and `avec` installing it are left for M5, where the desktop flow is tested.
- **Publishing.** `avec` runs as TypeScript from this checkout. Node refuses to do that for files under `node_modules`, so a published `avec-cli` needs a compile step first.
- `capture_step` and `render_previews` tools: they come with M3.
- Agent messages mid-turn (`agent.message`) and approvals (`approval.needed`) are in the protocol but nothing emits them yet; they belong to driven agents in step 5.
