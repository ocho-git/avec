# Avec: hand-off

Written 22 November 2026, at the end of the planning conversation. Read this first.

## What Avec is

A self-run, multiplayer canvas where every git branch of an app is a living lane with its own coding agent and its own running app, so a few friends can see, run, comment on and steer each other's work in real time.

## Where things stand

- **Two people, one project (designed 7 December 2026, not built):** what happens when two Macs share checkouts of one repository is measured in `e2e:two` (stage 10), and the design (one canvas per repository, organised by screen with a base and a variant per checkout) is in `docs/PLAN.md`, "Two people, one project", with its slices.
- **0.5.1 (7 December 2026):** the review rounds on `docs/SEAMLESS.md` closed. Merged to `codex/codex-integration` and deployed (Worker, page, Jip's daemon) up to 592bf8f: the hold card (`docs/design/hold-card`), selection to the chat's next prompt, `show_on_canvas`, "Claude is not reporting" with Fix, `avec doctor --report`, the daemon surviving bad ids and throws. After it, on `jip/seamless-f68930`, not yet merged: the status line and the canvas chip in one set of words, a friend's first look by level, worktree branches opening their own canvas, the release commands, two more `e2e:claude` checks. The release is one command once Jip makes the key: `npm run release:key`, commit, `npm run release` (a dry run with a throwaway key passed; `docs/RELEASING.md`). What only Jip can check: `docs/OPEN.md`, "Only Jip can check".
- **0.5.0, the fixes and effortless setup (1 December 2026):** the plan in `docs/SEAMLESS.md`, built and joined on one branch, not yet released. Part 1 (safety fixes, silent stalls, the log kept in the browser) and Part 2 (setup in one line and `/avec`; the Claude chat and the canvas in step through a held stream, a status line and quiet tool lines; sharing with one approval). Every new project's and worktree's first build waits for its owner's yes on the canvas. The canvas beside a Claude chat is a viewer that cannot answer for its owner. Self-update is built but stays quiet until Jip makes the release key (`docs/RELEASING.md`). What was built and what is not proven: the end of `docs/SEAMLESS.md` and `docs/OPEN.md`. Spikes 9 to 17: `docs/spikes/`.

- **Project sharing and link previews (26 November):** Share starts linking from the active project, syncs without restarting, supports cancellation/stop/resume, filters other projects before uploading, and publishes metadata/screens progressively. Project/invite URLs have server-rendered social metadata and distinct PNG cards. One active shared connection per daemon remains the current limit. See `docs/build/S4-M8-project-share.md`.

- **Appearances and saved inspection (25 November):** Light/Dark/Both frames, independent live web themes, appearance-aware comments/history/links, and richer saved DOM selection with parent hierarchy. Native preview/flow capture supports both appearances with restoration; verified with a fake driver, not a simulator. See `docs/build/W9-appearance-inspection.md`.

- **Viewport / Full page display (25 November):** per-project persisted views, top-aligned horizontal full-height rows for web and native stills, visible-only image bands, original breakpoint comments and viewport-sized live pages. Full-page background notes have a separate layout identity. See `docs/build/W8-full-page-view.md`.

- **Faster local web previews (25 November):** direct stored-tile region reads, tiny overview crops, visible Retina bands, decoded-image handover and cancellable priority queues. Four cold bands improved from 1.65 s to 103 ms locally; all 167 displayed Sudoku previews loaded in the browser overview. See `docs/build/W7-web-preview-loading.md`.

- **Organized web and native canvases (25 November):** navigation/route hierarchy for web, mapped flows/transitions/source groups for native, shared section ordering in the navigator and canvas, viewport matrices and bounded state grids. See `docs/build/W6-canvas-arrangement.md`.

- **Scrollable web stills and viewport-aware comments (25 November):** bounded full-page capture, local image bands, immutable saved references and restoration of live/custom viewport comments. See `docs/build/W5-web-stills.md`.

- **Web templates and complete previews (25 November):** dynamic examples are grouped without deleting anchors/history; background capture drains in small batches, prioritizes visible pages and resumes saved work. See `docs/build/W4-web-templates.md`.

- **Concrete web pages and backend checks (25 November):** sitemap/navigation/prerender/catalog discovery, query-state grouping, explicit data checks, and Sudoku with remote staging data are implemented. See `docs/build/W3-web-discovery.md` for coverage and remaining authenticated-fixture boundaries.

- **Large web catalogs (25 November):** full additive Next route discovery, a three-live-page budget, twelve-state automatic snapshot passes, on-demand/full captures, progress and persistent errors are implemented. The 200-page in-app browser benchmark and real Sudoku acceptance are recorded in `docs/build/W2-web-catalogs.md`.
- **Native and live web runtimes (25 November):** platform-aware setup, interactive web frames, breakpoints, DOM comments, browser snapshots/history and automatic web refresh are implemented and tested on the latest Sudoku testbed. Native capture remains intact. See `docs/build/W1-web-frames.md` for evidence and the remote-live-web boundary.
- **Multiple local projects (25 November):** one daemon, a project picker and independent project URLs/tabs are implemented; see `docs/build/M7-local-projects.md`.
- **Open work is tracked in `docs/OPEN.md`:** what is half done, never proven, or not started.
- **Claude/Codex integration (25 November):** native-chat delivery, burst queues, exact read/reply receipts, setup diagnostics and portable packaging are implemented. See the latest section of `docs/build/C1-codex.md` for live-test evidence and release boundaries, and `docs/USING-AVEC.md` for the user workflow.

- **Planning is finished.** Every open choice in the plan has been decided.
- **The six spikes have been run** (22 November 2026). Results are in `docs/spikes/`, throwaway code in `spikes/`. Five pass and one is partial (see "Spike results").
- **Step 2 of the build order, the local canvas, is built and works end to end** on zwaailicht (23 November 2026). One note per milestone is in `docs/build/`; start with `M5-comments.md` for the whole loop. Steps 3 onward are not started.
- **This folder is a git repository**, private at `github.com/ocho-git/avec`.
- **zwaailicht has a branch for this**, `avec/canvas`, in its own worktree at `~/Developer/zwaailicht-avec`: previews, identifiers, the screen map, the preview host and a fixable clock. Not pushed.
- **Domains:** Jip is registering `avec.dev` and `avec.sh` himself. `avec.sh` was confirmed free two ways. `avec.dev` showed no registry record on one lookup only.
- **Names that are taken:** the npm package `avec` and the GitHub account `avec`. A package and organisation name still has to be chosen (see "Open items").

## Why it exists

Jip worked in Figma with teams for a decade and has spent the last year working alone inside Claude. What he lost:

- A way to show progress, changes and flows without sending a link or a TestFlight build.
- Working together: seeing what the other person is doing and stepping in.
- A light way to give feedback on friends' work without setting up their environment.
- Structured feedback from TestFlight, which today arrives as loose screenshots and text.

Most of his work with friends is native iOS, so native realism matters more than web.

## What to read

| Need | File |
| --- | --- |
| The whole design | `docs/PLAN.md` |
| Settled decisions and working rules | `CLAUDE.md` |
| Hooks, plugins, pushing messages into Claude Code | `docs/research/claude-code-integration.md` |
| Driving Codex and other agents | `docs/research/agent-harnesses.md` |
| Native iOS capture, streaming, hot reload | `docs/research/native-ios-frames.md` |
| TestFlight feedback and the Swift package | `docs/research/in-app-kit-and-testflight.md` |
| Cursors, voice, face bubbles on Cloudflare | `docs/research/huddle-and-cursors.md` |
| Ideas borrowed from other tools, canvas library choice | `docs/research/prior-tools.md` |
| Naming and domain checks | `docs/research/naming.md` |
| Xcode 27.1 agent tool schemas, dumped locally | `docs/research/reference/xcode-27.1-mcp-tools.jsonl` |

## Next step: six spikes

Each spike proves one risky piece on its own, with throwaway code. Record the result, including numbers, in this folder.

| # | Spike | How | Done when |
| --- | --- | --- | --- |
| 1 | Turn-end snapshot becomes a frame | A Claude Code plugin with a `Stop` hook and a `PostToolUse` hook for `Edit\|Write` that post to a local daemon; git covers shell-made changes | Finishing a turn in a testbed makes a new version appear, with its changed files, without the model being asked |
| 2 | A comment wakes a session | `UserPromptSubmit` injecting `additionalContext`, plus a `Stop` hook with `asyncRewake` that long-polls the daemon and exits with code 2 | A comment typed in a browser reaches an idle session in seconds, tested in the terminal and in the desktop app |
| 3 | iOS flow walk gives a still with pinned regions | In zwaailicht: render every `#Preview`, walk one flow in the simulator saving a screenshot and the accessibility tree per step, overlay hit regions in a browser | Clicking an element on the still names it and resolves to an identifier. Also check whether glass effects appear in the stills |
| 4 | Simulator stream through a Tunnel, measured | serve-sim behind a Cloudflare Tunnel and Access, with an auth token and a capped bitrate, viewed from a second network | A measured delay in milliseconds, and a second person driving the simulator |
| 5 | Pull the build | Build zwaailicht for the simulator on one Mac, zip the `.app`, install it on a second Mac with `simctl install`, launch with a link | The app runs on the second Mac with no build there; note what state is missing |
| 6 | One preview, live from a link | A small host app on SnapshotPreviews' public core that opens `previewhost://open?file=...&line=...` | One zwaailicht preview opens interactively from a link |

## Spike results

| # | Spike | Result | File |
| --- | --- | --- | --- |
| 1 | Turn-end snapshot becomes a version | Pass | `docs/spikes/1-turn-snapshot.md` |
| 2 | A comment wakes a session | Pass, terminal and desktop app | `docs/spikes/2-comment-wake.md` |
| 3 | iOS flow walk gives a still with pinned regions | Pass, after adding previews and identifiers to a clone | `docs/spikes/3-ios-flow.md` |
| 4 | Simulator stream through a Tunnel | Pass: delay measured through Cloudflare, and a friend in Rotterdam drove the simulator from his phone. Access is not set up | `docs/spikes/4-serve-sim.md` |
| 5 | Pull the build | Partial: works on a second simulator, no second Mac tried | `docs/spikes/5-pull-build.md` |
| 6 | One preview, live from a link | Pass | `docs/spikes/6-preview-host.md` |
| 7 | Which stills a change needs retaken (added 23 November) | Pass | `docs/spikes/7-coverage.md` |

Screenshots from the runs are in `docs/spikes/img/`. The full-size captures stay in each spike's `out/` folder, which git ignores.

What the spikes change in the plan:

- **Turn hooks are plain `http` hooks, not `async`.** `async` exists only on `command` hooks and is killed when a headless run exits. A blocking hook costs about 0.3 s per turn.
- **Versions are git trees taken through a private index**, kept on `refs/avec/versions/N`. This captures untracked files, which `git stash create` does not.
- **A real app starts with no previews and no identifiers.** zwaailicht had neither. Writing previews (with sample data) and an identifier convention is the agent's first job on a new app, before any still can be rendered or pinned.
- **serve-sim 0.1.49 has no `ax`, `tap @eN` or `settle` commands.** The accessibility tree is an HTTP endpoint, the tree is flat and includes off-screen elements, and taps needed `serve-sim repair-input` once on Xcode 27.1.
- **"Launch with a link" goes through the daemon**, not the app: zwaailicht has no URL scheme. For the preview host, use launch arguments for cold starts; a link from Safari raises an "Open in…?" prompt.
- **The preview host compiles the app's sources into itself.** It is a second target in the app's project, not a separate app.
- **Project-level hooks reach every session open on the folder, immediately.** A second desktop session joined in without a restart. Hooks need to be scoped per session.
- **A Worker reaches the Mac through Workers VPC and a Tunnel, with no DNS record.** Stream and WebSocket input both pass. This is how Cloudflare sits in the middle. Access still has to be set up in the dashboard; this Mac's wrangler login cannot do it.
- **Through Cloudflare the stream is fast on average and bursty.** Median 53 ms against 36 ms on localhost, but the 90th percentile is 113 ms against 37 ms.

Worth adding if time allows:

- Two people's agent logins on one Mac (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`).
- Hot reload with InjectionNext on edits made by an agent, timed.

After the spikes, follow the build order in `docs/PLAN.md`. Steps 2 to 7 together are the first version to show people.

## Step 2: what was built

Code is in `packages/` (protocol, daemon, canvas, plugin, cli). How to run it is in `README.md`.

| Milestone | Note |
| --- | --- |
| Protocol: one log of ops per canvas | `docs/build/M0-protocol.md` |
| Daemon, plugin, the `avec` command | `docs/build/M1-daemon-plugin.md` |
| Stills from previews and flows | `docs/build/M3-stills.md` |
| Before and after per version | `docs/build/M4-before-after.md` |
| Pins, comments and replies | `docs/build/M5-comments.md` |
| Flows view, pen and pictures | `docs/build/M6-flows-pen.md` |

The canvas itself (M2 and the canvas halves of M4 to M6) has no note of its own; its files are listed in M4, M5 and M6.

What step 2 changed in the plan:

- **Preview stills go through the preview host, not SnapshotPreviews**, because only the host gives an accessibility tree to pin comments to. Stills are one screen tall for now.
- **An app needs one clock that can be fixed**, or its preview stills change with the time of day and every screen that shows a time looks changed.
- **Flow stills on a live app are never steady.** They are shown as "re-captured", not "changed". A sample-data mode in the app would fix it; not built.
- **Pictures for the agent live inside the lane's folder** (`.avec/context/`). Anywhere else, a woken session stalls at a permission prompt.
- **The idle waiter must step aside in one-shot runs**, or `claude -p` never exits.

Loose ends before step 3: `avec` installing the plugin, scrolling in flows, a simulator per lane made by the daemon, the sample-data mode.

## Step 4: what was built (23 November 2026)

Sharing works on `https://avec.dev`: sign in, a canvas, invites, a linked Mac, live comments, the agent answering, who may prompt, cursors, notifications, the live simulator with a driver seat, and pulling a build. One note per milestone in `docs/build/S4-M0` to `S4-M7`; the cost shape is in `docs/research/cost-savings.md`.

| Milestone | State |
| --- | --- |
| M0 a log that can be merged | Done |
| M1 the room | Done, live |
| M2 sign-in, people, the link | Done, live. Tried by Jip with two of his own accounts; not by a friend on another network |
| M3 who may prompt, the inbox | Done, live. No stop button for someone else's running request |
| M4 cursors and presence | Done, live. Room sleeping on Cloudflare not measured |
| M5 notifications | Done, live. No notification email seen end to end; the one test email landed in spam |
| M6 the shared simulator | Done, live, relayed through the room. Delay not measured; direct connection not built |
| M7 pull a build | Done, live. Not run on a second Mac |

Run it: `avec share` in a lane links the Mac (agree in the browser); `avec unshare` stops; `avec pull` runs another lane's build. Deploy: `cd packages/cloud && npx wrangler deploy` (it ships `packages/canvas/dist` too, so build the canvas first). Firebase commands need Node 20 on this Mac.

## Performance: what was built (23 November 2026)

Research and measurements: `docs/research/performance.md`. Two parts are built; the other two complaints (the app crashes on mobile, navigation is heavy) wait for the canvas session's audit.

| Part | State |
| --- | --- |
| A stream sized to the viewer: 1x, 2x and 3x, each made only while watched (`docs/build/P1-stream-ladder.md`) | Live on avec.dev, viewer side included. Nothing seen on a phone or a second laptop |
| Canvas memory: pictures sized to what is shown, within a budget (audit in the shared notes, `canvas-performance.md`) | Page-side fixes live. Tall-still crops and a lighter load are open |
| Stills as shared tiles (`docs/build/P2-stills-as-tiles.md`) | Built and running on this Mac's real stills: 2.1 times smaller than a WebP each, every pixel identical. Clearing old stills exists and is off |

**Everything half done, unproven or not started is listed in `docs/OPEN.md`.** Keep it current.

## Estimates and untested claims

Checked by a spike on 22 November 2026:

- **Measured:** which stills a change needs. Reading the code says nearly all of them (25 of 30 for any view). The compiler's coverage counters say which code ran for each still: a change to one function retakes 6 of 30 in the middle case, at no extra time per still. Today's file rule also misses stills (a file drawn by 25 states is listed for 2). Built into the daemon the same day: one changed line in the incident screen retook 6 of 30 states, a line in a shared model file none (`docs/build/S3-retake-what-ran.md`).
- **Confirmed:** a comment wakes an idle session, in the terminal and in the desktop app (about 20 ms to the turn starting in both; spike 2). Installing the hooks as a plugin from the desktop app's menu was not tried; they were loaded from project settings.
- **Confirmed on the simulator:** glass effects render in snapshot stills, on iOS 27.0. The tint over dark content and the colour saturation differ a little from live (spike 3). Not checked on iOS 26.x or a real device.
- **Confirmed in part:** pulling a simulator build works on a second simulator of a different model and iOS version (link to running app in 0.7 to 0.9 s). A second Mac was not tried (spike 5).
- **Measured, replaces the estimate of 60 to 150 ms:** stream delay at 58 fps is 36 ms median on localhost (37 ms at the 90th percentile) and 53 ms median through a Worker and Tunnel (113 ms at the 90th percentile, 140 ms at the 99th). The viewer was on the same network as the Mac, with the edge in Amsterdam; a second network was not tried (spike 4).
- **Confirmed:** Workers VPC carries serve-sim's WebSocket input (spike 4).
- **Measured, low end holds:** a clean build of zwaailicht takes 11 s; install and relaunch under 1 s (spike 5). Not measured on a large app.
- **Changed:** first boot of a new simulator took 57 s here (during a build), against 21 s in the research note. Plan for 20 to 60 s.

Still open. Do not rely on these until measured:

- Stream delay for a viewer on another network or far from the Mac.
- Sign-in in front of the stream. It will be Firebase Authentication checked in the Worker, not Cloudflare Access (decided 23 November 2026).
- Hot reload at 1 to 3 seconds.
- Pulling a simulator build onto a second Mac.
- Two agent logins can coexist on one Mac.
- Universal links behave in TestFlight builds.
- Codex hooks fire when Codex is driven through its app server.
- TestFlight screenshots can be matched to screens by time.
- Email on Cloudflare. Researched 23 November 2026, not tried: sending to anyone needs the Workers Paid plan ($5 a month), which includes 3,000 emails a month, then $0.35 per 1,000. It is in beta. A new account starts with a small daily limit that grows by itself; the number is not published. `wrangler email sending enable avec.dev` adds the SPF and DKIM records. Receiving has not been looked at.
- How long an `asyncRewake` hook may run (3600 s is set; about a minute was observed).
- Simulator memory and timing were measured on an M4 Max.

## Testbeds

- **iOS:** zwaailicht, at `~/Developer/zwaailicht`.
- **Web:** the sudokuadaycom website, at `~/Documents/GitHub/sudokuadaycom` (confirmed by Jip; not the `sudokuaday.com` folder beside it).

Spikes work on throwaway clones under `spikes/<n>/testbed`, never on these folders.

## Open items for Jip

- A package name. The spikes use the placeholder `avec-spike`; the repository lives under the `ocho-git` organisation.
- Whether to rename the living plan document, whose title still says "Shared agent canvas".
- Spike 4's Worker, Tunnel and VPC service were deleted on 23 November 2026, once the shared canvas on `avec.dev` carried the simulator. The old link no longer works.
- Spike 5: a second Mac, when one is at hand.

## Things learned the hard way in planning

- Jip does not want competitor or positioning talk, or licensing caveats. He wants the ambitious version and short answers.
- Names: he rejected compound and cute names outright. The bar is a short, plain, calm word.
- Domain lookups: a registry "no record" answer does not mean free. `along.sh` was blocked by a brand-protection service and only whois showed it.
