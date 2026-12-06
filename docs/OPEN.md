# Open work

What is half done, waiting, unproven or not started. Updated 29 November 2026. Keep this current: when something here is finished, remove it; when something is left half done, add it.

## Half done

| What | Where it stands | Next |
| --- | --- | --- |
| Codex desktop chat routing (`docs/build/C1-codex.md`) | Linked `@codex` comments, untagged follow-ups, daemon restart and canvas replies verified end to end on localhost with the actual desktop chat. Owner link controls tested in the in-app browser. No separate sidebar session starts. Three native hooks now trusted with Jip's explicit approval; manual Siren recapture verified visually at v21 | Deploy the updated shared Worker/UI when requested; verify closed-app reopening. Already-loaded desktop chat still emitted no lifecycle events after trust: restart Codex and verify actual hook execution before claiming automatic before/after captures |
| Stream sized to the viewer (`docs/build/P1-stream-ladder.md`) | Live on avec.dev: 1x, 2x and 3x, a viewer picks and steps by itself. Tried from one browser on the Mac's own network only | Jip opens the readout on his phone and a second laptop; numbers into the note; tune the thresholds from them |
| Native chat setup and queue (25 November, `docs/build/C1-codex.md`) | Shared durable batches, exact read receipts, native Claude mod, automatic Codex chat binding, CLI fallback, readiness checks, Git refresh fallback, shared status UI and a local Mac release archive implemented. Native Claude CLI round trip and follow-up observed | Publish the release and deploy Worker/UI together when requested. Validate Claude Desktop hot reload and a real simulator capture through the Git fallback; no zero-restart claim for unsupported app modes |
| Tall stills | Local web previews request nearby 1024-pixel bands (W5); native/history/shared renderers still decode whole images | The daemon and the room crop a band on request (`?w=&y=&h=`); the page asks for the band it shows |
| Loading a canvas | The log now comes in batches of 32 and is kept in the browser, so a page asks only for what is new. A first visit still replays the whole log | Apply between frames; current stills first |
| Regions of old stills | Every superseded still keeps all its regions in memory | Drop them once a newer version of the same state exists; fetch on compare |
| Clearing old stills (`docs/build/P2-stills-as-tiles.md`) | Built, switched off | Jip sets `"keepStillsDays": 30` in `settings.json` when he wants it. R2 copies are not cleared by anything yet |
| Thumbnails on the Mac | 117 MB in `images/scaled/`, now more than the stills themselves (80 MB) | Make them on demand with a size cap, or clear them with the stills they belong to |
| Face crop in the huddle | Third version (hold still, one slow move) is live | Jip's verdict |
| Profiles (avatar, name, username) | Live | Jip's verdict |
| Email-link sign-in | Switched on in Firebase on 23 November after a friend hit "not switched on yet" | Confirm with that friend that the link arrives and signs in |
| Notification email | One test landed in spam | See one real notification arrive; look at why spam (new domain, no history) |
| Iterations (`docs/build/I1-iterations.md`) | First slice built, deployed to avec.dev, running on Jip's daemon. Tried on zwaailicht with a stand-in agent only | Jip asks for takes on a real screen (Claude on Opus 5.5 runs now); measure it. Codex 0.142.5 needs an upgrade before `takeAgent: "codex"` works. Then blind picks, play a take in the simulator |
| Waking Claude from the canvas (`packages/daemon/src/wake.ts`) | Built. Claude's face sits beside the people; its card wakes it (level 3) and takes a prompt (level 2, a comment on the lane). Awake means the daemon runs each request as a headless turn of the lane's session (resumed and forked, edits only, no shell) for 30 minutes. Tried through the local room with a stand-in for Claude, and the exact `claude` flags tried alone. Not deployed | Jip wakes zwaailicht's Claude from avec.dev and asks for one change; check the reply and the version arrive. Then Codex |
| Claude's conversation in the side panel (`packages/daemon/src/chat.ts`, `ui/ChatPanel.tsx`) | Built. Claude's face opens it: what people said to Claude, what it said, one line per thing it did, live from the transcript on the Mac, with the ask box and Wake below. Never its thinking, a tool's output or a command's text. Its owner always sees it; others only once the owner switches it on, and only at level 2 or more (checked by the room and again on the Mac). Not in the log, not kept in the room. Tried through the local room with a real transcript and a stand-in Mac. Not deployed | Jip opens zwaailicht's conversation on avec.dev while Claude works |
| A woken Claude as a normal session (`daemon/src/wake.ts`, `approvals.ts`) | Built. It continues the lane's real session when nothing has it open, in the normal permission mode with an allow-list (reading and editing the project, the Avec tools, read-only git): anything else waits for the owner's Allow on the canvas (a card in the conversation, a badge on Claude's face, a browser notification, an email after 3 minutes), no after 30 minutes. A `build_app` tool builds the lane's scheme; a failed build after a turn is told to Claude, at most twice in a row. Tried end to end with real Claude (Haiku) on a throwaway daemon: asked, allowed on the canvas, ran, replied. Not deployed | Jip asks a woken Claude on zwaailicht for a change that needs a build; measure the build inside a turn. A 30-minute wait on an answer is untried (2.5 minutes worked) |
| Pictures kept per Mac (Phase 0, item 9 of `docs/SEAMLESS.md`) | The Worker keeps each Mac's pictures under `<canvas>/hosts/<host>/<hash>` and serves them by Mac with `?host=`; without it, the old canvas-wide copy (first Mac's to finish) is served. Not deployed | The page must name the Mac: `imageUrl` in `canvas/src/images.ts` and its callers (`FrameView`, `FullPagePicture`, `Takes`, `WebFrame`, `Surface`; the home page's cover in `ui/account/Home.tsx`) pass the lane's host. Until then the canvas-wide copy can still be another Mac's. A hash check by the Worker is not possible as pictures are named today (the name is a hash of the original pixels; a smaller copy is sent) |
| Home page on avec.dev (`ui/account/Home.tsx`) | Built: canvases as cards with the latest changed screen in a phone, who else is in each now, an agent listening, and steps to start. Rooms keep this in D1 (`glances`, migration 0006). Not deployed | Deploy with the migration; a room writes its card the first time someone opens it after that |

| Phase 2 of `docs/SEAMLESS.md`, the log (fixes thread, branch jip/fixes-2fe6cd) | Done, not deployed: progress beside the log; per-slice revisions in the page store; the log kept in the browser (IndexedDB); the room saves a snapshot every 500 entries and wakes from it | Measure on a real canvas: wake time, first paint with a kept log, renders per op. Clear the kept logs on sign-out (account UI). App itself still re-renders per op; only its derived lists are spared |
| Worktree lanes | A Claude session in a git worktree of a project this Mac has becomes a lane by itself, named by its branch. Its first build or capture is refused to the agent until the owner captures it once (`avec capture` there, or Capture / Start on the canvas) | The canvas has no card for that yes yet: the agent's refusal says what to do. Untried with the desktop app's own worktrees |

## Never proven

- 0.5.0 in a real Claude chat: the status line, a comment arriving within a second over the held stream, the quiet tool rows, `/avec` opening the Browser pane as a viewer, the plugin starting Avec. Tested headless and against the plugin test kit only (`docs/spikes/9` to `12`).
- A real signed release and self-update: there is no release key yet (`docs/RELEASING.md`), so self-update stays quiet. The whole chain (update, rollback, back by itself) is tested in a throwaway home against a stand-in for GitHub, not against GitHub, and not under the LaunchAgent.
- The one-click share approval depends on browsers sending the local canvas's origin as the referrer; where they do not, the full page shows, which is safe.
- Takes built by a real agent: how long the directions and the parallel runs take, and whether three takes come out really different.
- A friend on another network: opening a canvas, commenting, watching and driving the simulator.
- A second Mac: linking it, pulling a build onto it.
- Stream delay over distance, and on a poor connection.
- The helper that makes smaller streams while the screen is moving (cost and delay).
- The huddle with several real cameras and microphones; screen share between two people.
- The room sleeping on Cloudflare when nobody moves (cost).
- Whether 30 pictures a second at 2x is enough for a laptop viewer.

## Not started

From the plan (`docs/PLAN.md`):

- Hot reload per lane.
- Map and Play views.
- A direct stream from the Mac to the viewer (WebRTC), or through Cloudflare's media servers. Today it is relayed through the room.
- Reply to a notification by email.
- A stop button for someone else's running request.
- Local live web frames, browser captures, route/viewport recipes, DOM comments and web build/refresh are implemented; the header diff bug is fixed (`docs/build/W1-web-frames.md`). Remote interactive web relay through the authenticated tunnel remains open. Shared web canvases use captured stills. Authenticated sample states need project-specific recipes; mobile CSS breakpoints are not device emulation.
- Step 5: lanes (several branches side by side, each with its own agent and app).
- Step 7: a real phone, and the in-app kit.

Asked for by Jip, to do after performance:

- A pass over the UI design, in its own session.

## Small things noticed

- A held chat is known by the session id the caller sends, but only to carry the requests into another repository. In a marked repository, any chat's tool other than the reading ones pauses it, whoever ran it (a fork or a reopened chat has a new id), and every version from then on is paused whoever makes it. A caller with the agent key can still name a fresh id in a repository the chat was never seen in. The agent key is readable by any process running as the Mac's user, so this is the same limit as below; the hold stops words from other people reaching a build through a chat, not code already running here.
- The first `avec update` by hand from 0.4.1 does not start the previews again: the command line that sends the stop is the installed 0.4.1 one, which does not ask Avec to note them. Updates after that one do.
- A Mac still on 0.4.1 ignores a no. The card goes from the page, but that Mac keeps the change paused until its next change, which asks again. Updating the Mac ends this.
- A Mac on an Avec from before answers named their card (before b19f741) cannot read a yes from this page, and keeps the change paused. A Mac on this Avec closes the card once it builds; so twenty seconds after a yes that Mac has not taken, the page says so and asks to update Avec there.
- A no pressed while the room still ran the older rules never reached the room: the shared canvas still shows that card open. The Mac kept the no, and its own page shows it. On the shared canvas, a second no changes nothing; a yes there builds it, as Build it after all does.
- A chat that writes into another repository with a shell command that does not name its folder (a relative path, a script) carries the requests there only once anything of it shows there: a hook from that folder, a tool call, a build request. Versions made there before that moment are not paused, and a preview running there may have reloaded those writes already.
- After a yes on a project, a change a chat hid there in a stash or on another branch, and that someone brings back by hand later, is not held. The turn that hid it did ask: its edits made the card.
- A held turn that shows no sign of life for three minutes counts as ended, so its card shows, and as having run a tool that changes files. If it was only quiet and keeps writing after the owner's yes, those writes are not paused: the yes cleared the repository, and the same chat raises no further cards there.
- A marked repository is paused on any tool but a short list that only reads (Read, Grep, Glob, LS, NotebookRead, WebFetch, WebSearch, TodoWrite, ToolSearch, and Avec's own thread, reply, build, capture and approve tools, under the plugin's server name or `avec`), run by any chat working in its folders. Avec vouches for a turn only when it saw every tool call before it ran: the plugin's hooks now say so, and send a hook before and after every tool (two small node processes per tool call). Otherwise the turn counts as having written when it ends: a chat still on the older hooks (until it is restarted), a turn that spans a restart of Avec, a turn with no tool call seen, a tool call whose hook came too late, a tool call seen only after it ran, and always a Codex chat or another harness. So a plain question asked of a Codex chat pauses the project until the owner answers. A tool call whose hooks both never reach a running Avec is not noticed.
- Text from someone below level 3 marks a project only when Avec hands it to an agent: delivered, given as a thread's context, or read with the thread. The same words pasted into a chat by the owner, or read by the agent from a file or a web page, mark nothing.
- A chat that only read and replied leaves its project buildable, but the project's preview stays off until the owner answers its card: a yes with nothing changed just ends the pause.
- While a repository is marked, the gate reads every worktree even while a chat works there: what is there mid-turn becomes a version of its own (credited to git, not the chat), and the turn's own version counts from there.
- A snapshot now goes through an index kept per worktree (in the system's temporary folder), so git rehashes only files that changed: 33 ms instead of 266 ms for a worktree of 4,000 changed files (measured on this Mac). The gate still reads synchronously, so a marked repository with many worktrees blocks the daemon for each worktree's read; it is not yet one shared read in the background.
- A web preview Avec did not start (`app.web` with no `command`: the project's own dev server) keeps reloading paused edits. Avec stops only its own proxy; the card says so, and the owner stops that server.
- A file Avec cannot read keeps the project paused for good. The card says so; the way out is Don't build, then Back to normal once the owner has checked it by hand.
- A project with a worktree cut inside its folder makes one extra version after this update: that worktree leaves the project's tree, as it is a checkout of its own.
- A page opened before this Avec answers a card unsigned on the Mac's own page as before, but signed from the shared canvas it is refused with "Reload it": answers now say which card they were given on.
- Back to normal pressed while a held turn still runs clears the repository anyway: what that turn writes afterwards counts as the owner's own.
- A card that someone at level 3 answered under the older rules reads open again on the shared canvas once the Worker is deployed: the room now counts only the owner's answer. The Mac built it back then; the owner's answer there just closes the card (a yes takes its screens again).
- A Mac still on the Avec before this one takes a yes from someone at level 3 there. Updating the Mac ends this.
- A take keeps its build in memory. After a restart, a yes on a take's card builds nothing and the log says so; ask for the takes again.
- The owner key still releases a held change over the local socket: the canvas's own connection, opened with that key, can say yes on the card. So an agent with a shell that reads the owner key file can release a hold itself. This is the same limit as "any process running as the Mac's user can read both keys": the hold stops words from other people, not code already running as the owner.
- A turn that thinks for over an hour without running a single tool makes no hook the daemon sees, and is ended by the sweeper. Every tool now sends a hook (`PreToolUse`, Claude and Codex), so reading and shell work count as signs of life.
- The Worker and the room are now tested in Node (`packages/cloud/test/room/harness.ts`): a stand-in for the Durable Object, node:sqlite for its storage, fake D1 and R2. Their own types check with `npx wrangler types` once (writes the git-ignored `worker-configuration.d.ts`), then `npx tsc -p packages/cloud`.
- A delivery comes as `line` (for people: who, where, their words) and `note` (for the model, which reads only the note). Nothing in the note outside a fenced block is a person's text unless it is a quoted JSON string (`packages/daemon/src/delivery.ts`). Showing `line` to the person without the model reading it is track B's.
- A chat switched to auto (or any mode that acts unasked) while idle is seen only at its next prompt or stop: Claude Code gives a plugin the mode only with its own hook events, and has no way to read it in between. The Stop hook sends the mode it last saw on its held request (`GET /wait?…&mode=`), and the native routes take `mode` too; an idle switch still waits for the next event. On a Mac with managed settings the plugin's own prompt and stop hooks are refused, so it leaves the mode to the command hooks.
- Comments from anyone but the owner wait until Avec knows the receiving chat asks before acting. Claude Code's hooks report the mode; woken turns and Codex started by Avec record it themselves. A linked Codex desktop chat has no mode reported yet, so a friend's comment to it waits, with a note on the canvas. Check what Codex's hooks send.
- Every newly registered checkout's first build waits for its owner's yes on a canvas card (a `run.waiting` by `new-checkout`); checkouts registered before count as allowed. Only the owner's answer clears it. The other thread's Browser-pane cookie must not count as the owner for that answer. The project page does not list worktree lanes under their project yet: `worktreeLanes()` in `canvas/src/model/projects.ts` is ready for `ui/account/LocalHome.tsx` (the other thread's).
- `ui/AgentFace.tsx` still makes a new thread id on a retried prompt to the agent; `model/resend.ts` has what it needs (the file is in neither thread's list).
- Before deploying the Worker: the upgrade path (`/sync`, `/host`, `/stream/*`) has only run against a stand-in for the Durable Object. Smoke-test it under `wrangler dev` first, all on this Mac:
  1. In `packages/cloud`: `.dev.vars` with `DEV=1`, `DEV_HOST_SECRET=<anything>`, `SESSION_SECRET=<anything>`; `npx wrangler d1 migrations apply avec --local`; `npx wrangler dev`.
  2. A throwaway daemon (its own `AVEC_HOME` and port) shared to `http://127.0.0.1:8787` with the dev secret: its lane and stills reach the room, and `node packages/cloud/dev/person.mjs Anna` sees them with no gaps.
  3. A Mac connecting to `/c/<canvas>/stream/host` with `x-avec-stream` set to another Mac's id is accepted as a stream of its own Mac: the Worker replaces the header, so the claim is ignored (checked under `wrangler dev`). The room's 403 is only for a header that reached it unreplaced. A page's `x-avec-who` header is ignored the same way.
  4. Restart `wrangler dev` (the room wakes from its SQLite) and check the canvas still opens; stop the daemon mid-forward and start it again: nothing is missing.
  5. Sign out everywhere from one browser while a canvas is open in another: that page's socket closes with 4003.

- **Safari and graphics layers (the phone crash, fixed 23 November).** Zooming out killed the page on Jip's iPhone. Not pictures: the page held 26 MB of them. Safari gives every animating element its own layer, drawn at its laid-out size (13 to 30 MB per still at 3x), and stills faded in by the dozen. Stills no longer fade in, nothing on the canvas animates below 30% zoom, and below 30% the canvas is drawn flat. It never reproduced in a simulator or in Chrome. Before adding an animation or `will-change` to anything on the canvas, think of this.
- A page opened with `?trace` sends a trail of what it holds to the Worker's log (`npx wrangler tail --format json`), for a page that dies on a phone.

- A trained zstd dictionary for tiles might bring them closer to WebP tiles in size. Not measured.
- `wrangler` says an update is available (4.166 to 4.167).
- After a deploy the room keeps running the old code for a minute or two. A check right after deploying can mislead.
- The Simulator button is missing for a few seconds right after a Mac reconnects.
- The npm package name and GitHub organisation are still to be chosen (see `docs/HANDOFF.md`, "Open items"). The home page's steps install from the repository until then.
- In the local room, connections from pages that were closed long ago still count as "here" (three of Jip's on one canvas). Look whether avec.dev does the same; if so, close connections that stop pinging. The home page's "who is here" shows the same thing.
- A woken turn also sees the owner's claude.ai connector tools. Using one asks the owner, like anything else outside the allow-list.
- `--permission-mode auto` is not a gate for prompts that come from other people: measured on 24 November, it ran `rm -rf` outside the project and a POST to another server without asking, because the prompt asked for them. Woken turns use the normal mode with an allow-list instead.
- On a phone the wordmark is hidden in the canvas, so there is no tap back to the home page there yet.
