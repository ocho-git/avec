# Ideas from other tools

Researched 22 November 2026. This is a source of ideas, not a competitive analysis. Rounds was read from source; Twombly from its site, docs and plugin repo. Neither was installed or run.

## Rounds (Kris Puckett)

Local, single-user canvas of everything Claude Code sessions produce. MIT. https://github.com/krispuckett/rounds

How it works:

- **Install:** `npx github:krispuckett/rounds init` adds a stdio MCP server, a skill, and two hooks (`UserPromptSubmit`, and `PostToolUse` on `Bash|Artifact|mcp__rounds__*`). No CLAUDE.md edits.
- **Passive capture:** an indexer reads every Claude Code transcript under `~/.claude`, extracting images, published pages and every Edit/Write hunk.
- **Active capture:** four MCP tools: `rounds_post`, `rounds_change`, `rounds_notes`, `rounds_reply`.
- **Server:** Node, bound to `127.0.0.1:4797`, data in `~/.rounds`. Only answers requests addressed to a local hostname, as a defence against DNS rebinding.
- **Canvas:** React, hand-written camera with spring physics and CSS transforms. No canvas library.
- **Feedback:** a pinned text note is injected by the `UserPromptSubmit` hook on the user's next prompt, with the image path and pixel coordinates. The reply shows on the pin.

Ideas to take:

- Capture that needs no cooperation from the model.
- Drag-wipe before/after, with boxes around changed pixels (8 px cells).
- A day-by-day timeline and a changed-files sheet per session, showing which other sessions touched the same file.
- The agent's reply shown on the pin.

## Twombly (Jaytel and Marvin Schwaibold)

Hosted multiplayer canvas beside your agent. Closed core, free. https://twombly.app/

How it works:

- **Install:** one prompt pasted into the agent. Native plugins for Claude Code, Codex and Cursor, a hosted MCP connector, and a plain CLI.
- **Frames:** "a folder of static files that runs with no server and no network". Four fidelity levels: a static build, a component with mock data, a frozen DOM capture, an image. A URL cannot be added, not even localhost.
- **Stack named in its plugin README:** Cloudflare for hosting and huddles, Google sign-in, Resend for invitations.
- **Feedback:** comments pinned with frame-pixel coordinates. A "Send to agent" tick pushes one to the agent.
- **Waking the agent:** a `Stop` hook with `asyncRewake` and a 3600 s timeout long-polls `localhost:<port>/hook` and exits with code 2 when a comment arrives.
- **Sharing:** owner, editor, viewer by email, plus guests by link who can view and comment.

Ideas to take:

- The per-comment "Send to agent" tick (in Avec this became the `@claude` tag).
- The agent seeing what you have selected, so "this" resolves.
- Tuning controls on a frame that sync to everyone and get written back to code.
- Follow mode, and a teammate's agent joining the same canvas.
- The long-polling wake-up hook, which is proven to work in the terminal.

## Others

| Tool | Idea worth taking |
| --- | --- |
| Agentation | Clicking an element records its selector, source path and component tree |
| Onlook | Device frames around live screens on a canvas |
| `amit-kap/infinite-canvas` | Frames go inert below 50% zoom so panning is never trapped in an iframe |
| Around | Small round auto-framed faces; video that recedes while you work |
| Pop, Tuple | Everyone gets a cursor and can draw on a shared screen |
| Figma | Cursor chat with "/", spotlight |
| Chromatic | Visual diffs per build |

One case study found a plain wall of 97 screens useless within a day. Flows, inspection and "where to look" were what worked. https://ayurchenko.xyz/work/halden

## Canvas library choice

Decision: hand-rolled, as both Rounds and Twombly did.

- **tldraw:** source-available under its own licence. Production use needs a licence key; "production" means HTTPS on a non-loopback host. Keys are domain-bound; pricing is not published. Awkward for a package people run themselves.
- **React Flow:** MIT, nodes are ordinary DOM, no pen tool or multiplayer.
- **Excalidraw:** MIT, freehand built in, collaboration not in the npm package.

## Sources

- https://github.com/krispuckett/rounds
- https://twombly.app/ and https://twombly.app/changes
- https://github.com/materic-inc/plugins
- https://github.com/benjitaylor/agentation
- https://tldraw.dev/sdk-features/license-key
- https://reactflow.dev/pro
