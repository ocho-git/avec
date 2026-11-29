# Avec: full review

29 November 2026, at `30c1ebb` (v0.4.1). Read-only: nothing in the code was changed.

## Short version

- **What exists:** a working local canvas for native iOS and web, sharing on avec.dev, Claude and Codex wired in both directions, a huddle, a shared simulator, takes, and a release with an updater. About 68,000 lines, 195 commits in eight days, 572 tests, all passing.
- **What is strong:** the shape. One op log with one set of rules shared by the Mac, the room and the page. Fail-closed defaults. Pan, zoom and cursors that never touch React. Stills that are exact, deduplicated and only retaken when their code ran.
- **What is weak:** almost nothing has been used by a second person on a second network or a second Mac. The room trusts a linked Mac more than it should (two new safety findings). The log only grows and every op re-renders the whole canvas. Several agent paths stall silently. A friend's first run is rough.
- **What is not started:** lanes side by side, hot reload, Map and Play, a direct stream, everything on a real phone.
- **My suggested order:** safety fixes (about a day), then the silent stalls, then log size and loading, then one real session with a friend and a second Mac, then first run and the design pass, then lanes.

## How this was done

- **Merge state, checked by me:** `main`, `codex/codex-integration` and GitHub are the same commit. No other branches, worktrees, stashes or open pull requests. All other Avec sessions are idle with nothing uncommitted. zwaailicht's `avec/canvas` branch is another repository and was left alone.
- **Health, run by me:** `npm run typecheck` clean; `npm test` 572 of 572 pass in 27 s.
- **The deep dive:** six read-only reviewers, one each for the daemon core, capture and streaming, cloud and protocol, the canvas engine, the interface, and setup, docs and plan. I re-read the code behind the findings marked **(checked)** below. The rest carry the reviewer's own label: **verified** (read end to end, or run against the real classes in memory) or **inferred**.
- **Not done:** nothing was run in a browser, on a simulator or against avec.dev. Timings and sizes marked "estimate" are estimates.

## What we have built

| Area | What is there | Proven how far |
| --- | --- | --- |
| Protocol | One op log per canvas, a reducer, admit rules, host rules, permissions, signing, pings | Tested; shared by all three sides |
| Daemon | Lanes, per-turn versions on hidden git refs, delivery with offer/ack/nack, owner and agent keys, approvals, run-asks, several projects on one port | Used daily on Jip's Mac |
| Native capture | Preview-host stills, flow walks, tall stills, element regions, light and dark, coverage-based retakes | Real on zwaailicht; light/dark only with a fake driver |
| Web capture | Route discovery, catalogs, templates, 2x full-page stills in bands, live iframes with DOM comments | Real on sudokuadaycom (167 previews) |
| Storage | Stills as shared exact tiles (2.1 times smaller than WebP each), thumbnails, R2 copies | Real; clearing old stills built and off |
| Canvas | Hand-rolled pan and zoom, Grid and Flows, Viewport and Full page, pins, pen, media, before/after wipe, versions, filters, navigator | Used daily; fixed for the phone crash |
| Agents | Claude plugin and native mod, Codex plugin, hooks and desktop chat link, one-line replies with receipts, waking Claude headless, approvals on the canvas, chat panels, agent cursor | Claude round trip seen; Codex desktop before/after not proven |
| Sharing | Firebase sign-in, rooms, invites, linked Macs, four levels, request inbox, notifications and email, profiles, home page, link previews | Live; tried with Jip's two accounts, not a friend on another network |
| Live | Own simulator stream, shared simulator with a driver seat, 1x/2x/3x ladder, pull a build | Live; delay over distance and a second Mac never tried |
| Huddle | Voice, video, face-cropped bubbles, screen share, always-on-top strip | Live; never with several real people |
| Takes | Several versions of a screen from parallel agent runs in worktrees | Stand-in agent only |
| Release | Archive with bundled Node, installer, LaunchAgent, `avec doctor`, daily update check, `avec update` with checksum | 0.4.1 installs; a real `avec update` needs a newer release to exist |

## What it does well

- **One set of rules.** `admit`, `fromHost`, `apply` and `asksIn` live in `packages/protocol` and run unchanged on the Mac, in the room and in the page. The room's core runs in plain Node, so it is tested without Cloudflare.
- **Fail-closed where it counts.** An unknown approval answers "expired". An uncertain Codex send is never replayed. A missing tile throws instead of drawing. A still is refused if the source moved during its build.
- **Git is never disturbed.** Versions are trees taken through a private index, so the person's index, stash and branches are untouched.
- **Delivery survives restarts.** What waits for an agent is derived from the log, not kept in memory.
- **The canvas engine is fast in the right places.** One transform write per frame for pan and zoom. Cursors are eased by direct style writes. Presence stays out of the store, so 30 cursor messages a second redraw only the cursor layer. Stills are windowed and held to a memory budget.
- **Built to cost nothing while idle.** No timers in the room, pings answered without waking it, and what must survive sleep sits on the sockets.
- **Heavy libraries are already lazy:** Firebase, RealtimeKit and MediaPipe load only when used.
- **Touch was designed in,** not added: hover twins, pinch and inertia, no autofocus on coarse pointers, reduced motion covered.
- **The release review held up.** Of thirteen fixes spot-checked, eight hold fully and five hold partly (listed under Safety).

## Plan against reality

Checked against the code, not the docs.

| Plan item | State |
| --- | --- |
| Step 2: local canvas, stills, Grid and Flows, pins, pen, before/after, Claude plugin | Built |
| Step 3: own simulator streamed, live single preview | Built |
| Step 3: hot reload | Not started |
| Step 3: Map and Play views | Not started (a type only) |
| Step 4: backend, sign-in, rooms, cursors, levels, inbox, notifications, email, driver seat, pull a build | Built |
| Step 4: canvas mute, a stop button for someone else's Claude request | Not started (Codex has Stop) |
| Step 5: lanes side by side | Partly: one lane per canvas; worktrees only for takes |
| Step 5: agents driven from the canvas | Partly: Claude through headless `claude -p --resume`, not the Agent SDK; Codex through its app server |
| Step 5: commit timeline | Partly: a per-turn version picker, no commit scrub |
| Step 5: code diffs | Partly: file names only, no diff text or line comments |
| Step 5: collision warnings, merge preview, GitHub webhook, rewind, compare agents | Not started (takes are close to compare) |
| Step 6: voice, face bubbles, always-on-top strip, cursor chat, follow | Built |
| Step 6: screen share as a canvas frame | Partly: it takes the face's place |
| Step 6: spotlight, laser pointer | Not started |
| Step 7: TestFlight intake, in-app kit, real phone, live tuning | Not started |
| Step 8: reply by email, ACP driver, recorded transitions, simulator per viewer, Realtime fan-out, Mac companion | Not started |
| Web: remote live pages for other people | Not started; shared canvases get stills |
| `#references`, day-by-day history, selection the agent can see | Not started (selection is shared between people only) |

Built but never in the plan: takes, waking Claude from the canvas, approvals and run-asks on the canvas, the chat panels, the Codex desktop link and the native Claude mod, the home page and project picker, profiles, web catalogs and templates, Full page view, light and dark, element inspection, the stream ladder, tiles, coverage retakes, device trust and signed approvals, the updater.

## Safety: new findings

These are the ones that let a person act on someone else's Mac beyond what they were given. All are small fixes.

1. **A linked Mac can pose as another Mac's simulator and read the driver's touches and keys. (checked)** The Worker copies the client's headers on `/sync` and `/host` and never removes `x-avec-stream` (`packages/cloud/src/worker/index.ts:129-132`); the room trusts it (`worker/room.ts:136`). A Mac that connects to `/host` with that header set to another Mac's id is tagged as that Mac's sender: it receives `input` and its video goes to viewers. Fix: build the headers from scratch.
2. **A level-1 member with a linked Mac can prompt another Mac's agent.** `fromHost` does not check that `comment.threadId` equals `thread.id` on `thread.opened` (`packages/protocol/src/share.ts:88-97`, checked). Pointing the comment at a thread on your own lane makes `mayReachAgent` read the wrong lane and answer "yes" (run by the reviewer against the real functions). That the other Mac then delivers it is inferred from `daemon/src/lanes.ts:413`.
3. **A Mac can make any thread "the agent's",** by forwarding an agent-authored comment without `reply` into a thread on another Mac's lane (`share.ts:41, 98-108`; run). The lane owner's next untagged note then goes to the agent. Unknown actor kinds also pass untouched (`share.ts:42`).
4. **One malformed forwarded entry bricks a canvas for good.** The room stores, then applies (`packages/cloud/src/core.ts:61-62`, checked). A `frame.captured` with no `subject` passes `fromHost` and throws in `apply`; every later wake replays the row and throws in the constructor (run on the in-memory room; that the row survives in the real Durable Object is inferred). Fix: store and apply in one transaction, skip a bad row on load, check op shapes in `fromHost`.
5. **Any local request can crash the daemon before the key check. (checked)** `new URL(req.url)` sits outside the `try` in both handlers (`packages/daemon/src/server.ts:534`, `:924`); a path of `//` throws, and nothing catches `unhandledRejection`. The LaunchAgent restarts it, so this is a nuisance, not a takeover. Whether a web page can send it depends on the browser (inferred).
6. **The linked-chat paths skip two protections.** Comments going to a native Claude chat or the Codex desktop chat use `desktopComments`, which has no random fence and no author role, only `> ` quoting and a display name (`lanes.ts:703-704, :728`). The hold for chats in auto or bypass mode exists only on the hook path (`lanes.ts:517-521`). Verified by reading. This is the path most real use goes through.
7. **The owner link is not one-time, and agents see it. (checked)** `avec open` and `avec setup` print a link carrying the permanent owner key (`packages/cli/src/main.ts:104-108, 155, 188`), and the cookie lasts a year. Run by an agent, the key lands in its transcript. The docs call it a one-time link. Fix: a short-lived code the daemon swaps for the cookie once.
8. **Sign out everywhere and unlinking a Mac leave open sockets working** (`packages/cloud/src/api.ts:114-117, 144-148`). A failed kick on removal is swallowed (`api.ts:155`). Verified by reading.
9. **A Mac that reconnects can lose what it missed.** The room marks the Mac ready, then awaits D1 (`worker/room.ts:550-552`); a broadcast in that gap moves the daemon's head past the catch-up (`daemon/src/store.ts:80-81`). Consequence verified by reading; the interleaving is inferred.
10. **Thread fields from a Mac are kept as sent.** With a far-future `statusAt`, nobody can resolve the thread, the canvas owner included (`state.ts:249-255`; run).

Spot-checks of the release review's fixes that hold only partly:
- Pictures in R2 are not keyed per Mac and have no hash check; the first full copy wins (`worker/index.ts:185-201`). Builds are fine.
- Managed Codex still marks comments delivered before the turn starts (`conversations.ts:360`).
- On an iOS lane, a capture already queued when a hold starts still builds (`server.ts:413-433`; inferred).
- Comments, answers and wake requests from the room are unsigned, so a compromised room can still prompt as the owner. Approvals and grants are signed.

Still true from before, and accepted: any process running as the Mac's user can read both keys.

## Bugs by area

Ranked within each area. None of these is in `docs/OPEN.md`.

### Agents and the daemon
1. **Wake does nothing once a Claude chat has ever linked.** The native binding is set on the mod's first hello and never cleared; the wake path returns early on it (`native.ts:26`, `lanes.ts:508, :569`). The lane shows awake and runs nothing (run).
2. **Codex burns empty turns in a loop while delivery is paused:** 16 in one second in the probe. Stop sets pause, so "Stop, then someone tags @codex" reaches it (`conversations.ts:395-397, :435-437`).
3. **A turn that never reports Stop stays "running" until the daemon restarts.** Stale turns are ended only at start (`server.ts:116`). Meanwhile hand edits make no versions and the other agent cannot take work.
4. **A level-2 question holds the lane with nothing to say yes to.** The hold starts on delivery, the card appears only with a version (`runs.ts:140-148`). The owner's own next change is then held and blamed on that person (run).
5. **One failing picture upload blocks the whole share.** The pump retries the same entry every 5 s for ever; comments behind it never go up (`share.ts:286-303`).
6. **`settings.json` without `devices` crashes the daemon** five seconds after start (`server.ts:141, :395`). `docs/OPEN.md` tells people to hand-edit that file.
7. **A folder asked about before `git init` gets no hooks until restart** (`lanes.ts:236`; run).
8. **A Mac never learns the room refused an entry;** messages over 4 MB are dropped silently and then skipped for good (`worker/room.ts:479, :564`).
9. **Things that only grow:** read receipts and permission modes per session, Codex receipts with full prompt text, `.avec/context/*.png`, a log entry per web snapshot, `daemon.log`, `web/<lane>.log`.

### Capture
1. **Uncommented code is not retaken.** Only the old line is tested for "comment or empty" (`capture/coverage.ts:194-198`; run). Uncomment a line inside a function a still ran and the still stays stale with no sign.
2. **A preview host that crashes gives a still of the home screen** (`capture/previews.ts:43-58`; inferred). Most likely with takes.
3. **Clearing old stills races a still being stored** and can leave it "missing a tile" for ever (`tiles.ts:206-219, :301-328`; run). Fix before switching `keepStillsDays` on.
4. **One failing preview state aborts the whole preview pass,** leaks a temp folder and leaves the host running (`previews.ts:33-70`). Flows already catch per flow.
5. **No timeout on any `simctl` call** (`capture/simulator.ts:78-85`). One hung call blocks that device's queue for good.
6. **Take agents are never stopped.** Drop, pick and fail clear the worktrees but keep no process handle (`iterate.ts:361-381`); the others run on for up to 20 minutes, spending tokens.
7. **A dev server outlives a crashed daemon,** and the next start refuses with "port in use" (`web.ts:66-71`).
8. Smaller: after takes the simulator keeps the last take's preview host; a daemon stopped mid-capture leaves the phase at "updating" and skips that still after restart; a failed stream-helper build is cached for the daemon's life.

### Stream
1. **The shared simulator never reconnects on the viewer's side** (`canvas/src/store/stream.ts:157-163`). After a blip or a deploy it says "Mac is not sending" until the panel is reopened.
2. **The stream freezes when a feed dies by itself;** it restarts only when someone joins or leaves (`daemon/src/stream.ts:123-124, :179-183`).
3. **The drop threshold is 2 MB of bytes shared by all sizes** (`stream.ts:213, :295`). At 3 Mbit/s that is five seconds behind before anything drops. It should be time, per size.
4. **2x aims at 4.2 Mbit/s,** above what 3x measured (`rescale.ts:44`).

### Canvas
1. **A drawing that fails midway can never be sent and leaves ghost ink.** Strokes go one op at a time; the retry re-proposes stroke 1 and is refused as a reused id (`App.tsx:464-468`).
2. **An open thread snaps a tall still back on every incoming op** (`ui/Surface.tsx:760-775`). Scroll away while an agent works and it eases back each time.
3. **A dead room socket is not noticed.** The page sends `ping` and ignores `pong`; there are no `online` or `pageshow` listeners (`store/daemon.ts:136-152`).
4. **A lost ack plus a retry makes a duplicate comment:** each attempt mints a new id (`ui/ThreadView.tsx:103`).
5. **Someone removed or signed out sees "Reconnecting" for ever** (`store/daemon.ts:118-124`).
6. **Huddle can leak a camera or microphone:** no guard across awaits in `setCamera`, no cleanup if the face camera's page step throws (the Safari path), and no leave on unmount (`huddle/huddle.ts:192-217`, `huddle/facecam.ts:50-58`). Partly inferred.
7. **Stale connections count as "here" in the room too,** not only locally: it reacts to close events only (`worker/room.ts:601-607`; inferred).
8. Smaller: seen state drifts between tabs and wraps at 5,000 ids; the floating huddle window stays open and empty after leaving.

## Known gaps

From `docs/OPEN.md`, still open and still accurate:
- Tall stills decode whole in shared mode. Regions of old stills stay in memory, and now also cost CPU on every op.
- Clearing old stills is off; nothing clears R2.
- No notification email seen end to end; the test landed in spam.
- Codex desktop turns do not produce before/after yet.
- No stop button for someone else's running Claude request.
- No tap back to the home page on a phone.

Never proven, and the list has not shrunk since 23 November:
- A friend on another network: opening, commenting, watching and driving.
- A second Mac: linking it, pulling a build onto it.
- Stream delay over distance and on a poor connection.
- Takes built by a real agent.
- The huddle with several real cameras.
- The room sleeping, as seen on a bill.
- Two agent logins on one Mac. Hot reload timing. Universal links in TestFlight.
- A full `avec update`.

## Faster, cheaper, easier

### The one structural change: the log
- **It only grows, and everything reads all of it.** 1,500 entries and 2.2 MB in six days on one lane. 86% of the bytes are `frame.captured`; 28% of the entries are `capture.updated` progress. The room loads all of it on every wake and keeps entries plus state in memory. Estimate: one busy lane reaches the 128 MB limit in four to five months.
- **Every op re-renders the whole canvas.** `ProjectCanvas` subscribes to the whole snapshot (`App.tsx:136`), so every derived list is rebuilt and every visible still re-renders. So does every huddle speaking change and every streamed agent message.
- **The fix, in order:**
  1. Keep `capture.updated` and `work.updated` out of the log.
  2. Have the store track which slices an op touched, and move huddle and conversation subscriptions into leaf components. This also removes canvas bug 2 and is the prerequisite for step 4.
  3. The browser keeps the log in IndexedDB and sends its own `since`. The protocol already carries it; the room needs no change.
  4. The room saves a state snapshot every 500 entries or so and wakes from snapshot plus tail.

### Capture speed
At about 5.7 s a still (278 s for 49):
- **Cloned simulators** would divide the pass. Biggest lever, untried.
- **Switch appearance inside one launch** instead of relaunching: about 2 s a state (estimate).
- **Read coverage behind the loop,** not inline: 0.3 to 1 s a still (estimate).
- **One Chromium for the whole web pass,** not one per batch of four pages.
- **Tile packing off the main thread.** A tall web still is 197 MB raw and the stream passes through the same thread.

### Daemon
- `snapshot` runs three git processes with a fresh index every 5 s per lane, on the event loop. One private index per lane roughly halved it in a probe.
- The map is read and validated three times per sync. Chat history parses up to 48 MB synchronously per panel open. Images are served with `readFileSync`.

### Canvas load
- The main chunk is 662 KB (211 KB gzipped) and holds the account pages, the huddle engine, both simulator panels and takes. Splitting App from Account is a two-line change.
- `headerAt` runs a `querySelectorAll` and a rect read per card on every mouse move; the layout already has the numbers.
- Inter is not preloaded.

### Cost
- **At this size it is close to nothing.** Prices fetched from Cloudflare today: a cursor-hour is about $0.007, a streaming hour through the room about $0.007 whatever the number of viewers, with no egress charge (estimates). The included 400,000 GB-s is about 868 awake room-hours a month. Whether the account is on the paid plan was not checked.
- **So a direct stream is about delay, not money.** Relaying through the room costs head-of-line blocking and a thread shared with the log.
- **R2 keeps every build for ever,** up to 90 MB each. Keys start with the canvas id, so one lifecycle rule cannot target builds: re-key as `builds/<canvas>/…` and expire.
- **Hibernation is still unproven on a bill.** A simulator panel keeps the room awake: each viewer pings once a second.

### Disk on this Mac
- App data is 928 MB. `derived/` is 654 MB of that, about 230 MB a lane, never removed; 192 MB is a spike leftover.
- `tmp/` 1.9 GB and `output/releases` 751 MB in the repo folder (ignored by git).
- 590 MB in `$TMPDIR/avec-web-browser-*`, left by a test on 26 November.
- Scaled crops are cached per any `top`/`height` asked for, with no bound.

### Setup
A friend's path is about twelve steps today. What would shorten it:
- **The landing page gives a different setup than the docs:** clone, `npm install`, `--plugin-dir`, no `avec setup` (`ui/account/Landing.tsx:14-20`). Point it at the release path.
- **One install command** that downloads, checks, installs and adds PATH. Today PATH is only printed.
- **`avec setup` could do more by itself:** detect which agents are installed, check `claude` before installing the LaunchAgent, pick the booted simulator and remember it, run the first capture, open the canvas.
- **`avec capture` should use the stored simulator** instead of asking for the UDID every time.
- **Hooks fail silently** on a 403 or timeout (`plugin/bin/hook.mjs:13-17`). `avec doctor` does not check the LaunchAgent, the running daemon's version, whether hooks ever fired, or Codex hook trust.
- **No version anywhere on the wire:** not in `/health`, hook posts or `welcome`. An old tab, an old plugin or an old daemon is never told.
- **`--help` after a subcommand runs the command** (`avec setup --help` sets up).
- **The archive is 264 MB,** held in memory with a 300 s limit, so `avec update` fails under about 7 Mbit/s. Node is copied twice. There is no rollback and no pruning.
- **Every Claude session on the Mac polls the daemon every 1.5 s,** in any folder, for ever (`plugin/hooks/register.mjs:59, :85`).
- **No Intel build,** though `docs/SETUP.md:15` promises one.
- **Env vars do not reach the daemon under the LaunchAgent** (`AVEC_NO_UPDATE_CHECK`, `AVEC_ROOMS`).

## Interface

Colour has a system (19 tokens, each with a dark value, one easing). Nothing else does.

| Property | Distinct values in `styles.css` |
| --- | --- |
| Font sizes | 16 fixed, about 8 computed |
| Radii | 21 |
| Hex colours outside tokens | about 60 |
| z-index | 21 |
| Durations | 24 |
| Shadows | 81 |

The ten changes that would raise the bar most, biggest first:
1. **Restyle the web-frame and Codex-request UI** (`styles.css:8342-8503`). It is hard-coded dark chrome with four undefined variables, so borders and backgrounds silently drop.
2. **Give a friend a first run.** Today: a blank page while the room is probed, a Join page with no project or inviter name, then a zoomed-out grid with unlabelled icons and nothing that says "tap a screen to comment".
3. **One word per thing.** project / canvas / lane; screen / still / capture / picture / preview / snapshot; comment / thread / note. Take lane, daemon, fixture, turn and checkout out of visible strings.
4. **Keyboard.** Tab is swallowed on the page (`App.tsx:1229-1238`). Takes, the shortcut sheet, the agent card and both menus have no focus move, trap, Escape or outside tap.
5. **Contrast.** `--faint` is about 2.5:1 and carries real information: the composer hint, section headings, times, the connection note, the Wake safety line.
6. **Tap targets.** Composer send is 26 px, agent and people faces 26 px, the thread switch 22 by 13.
7. **Labels.** 96 `title=` against 9 real tooltips, so nothing shows on touch.
8. **Scales** for type, radius, shadow and z-index, and a token for the agent colour (Claude orange appears 14 times as a literal).
9. **Split `styles.css`** (8,637 lines, 83 selectors declared more than once) by surface and delete about 440 dead lines and two dead components (`VersionStrip`, `WebCatalog`).
10. **Show failures where they happen:** thread actions ignore a failed result, the People error renders at the bottom of the scroll, huddle errors are a toast, sign-out failure is an `alert()`.

Other: safe-area padding is swapped left for right (`styles.css:6580, 6646`). `user-scalable=no` blocks page zoom on the account pages too. Home is blank until the room answers and offers no "new project" once one exists.

## Tests and tooling

- **Covered well:** the protocol, the room's core over eleven network orders, the sync store, delivery, tiles, layout.
- **No test at all:**
  - the Worker (`worker/room.ts`, `index.ts`, `auth.ts`): picture ownership, header stripping, who may drive, kick;
  - `fromHost` with hostile input;
  - the stream (`Feed`, `Broadcast`, `RoomStream`) and the stream helper;
  - pointer input and the flat-drawing guard below 30% zoom;
  - the huddle's join, leave and camera ordering;
  - `Share` reconnect and failing uploads;
  - `readiness.ts`, and the CLI beyond two cases (nothing on update, setup, stop or the LaunchAgent).
- **Fake only:** preview and flow capture, takes. Real-simulator scripts exist but sit outside the suite.
- **No CI and no linter.** Tests run when someone remembers.
- **Dependencies:** Codex pinned at 0.169.1 (0.172.0 is out), Firebase 12 (13 is out). `npm audit` reports six advisories, all in Firestore's gRPC and RealtimeKit's `uuid`; the page uses Firebase auth only, so I judge them not reachable.

## Docs that are out of date

- `docs/OPEN.md` says "Updated 23 November". It lists wake, the chat panel, the woken session and the home page as "Not deployed"; the canvas side is live. "Publish the release" is done. The web line sits under "Not started" but describes built work.
- `docs/HANDOFF.md`: "Steps 3 onward are not started", "private at github" (the repository is public), "Jip is registering avec.dev" (it is live), "Next step: six spikes" (done), "plain http hooks" (they are command hooks), the `asyncRewake` limit (604800 s, not 3600), and three mentions of Cloudflare Access.
- `README.md:19` still says only step 2 works. `docs/PLAN.md:569` says nothing has been built.
- `CLAUDE.md` names Tunnel under Hosting; no tunnel code exists, the stream is relayed through the room.
- `docs/SETUP.md`: the Intel archive, the "one-time link", the env var under the LaunchAgent, "open a new chat" against the CLI's `/reload-plugins`.
- The package and organisation name is listed as open in three places; it has been `ocho-git/avec` since the release.

## Future additions

Already in the plan, in the order I would take them:
1. **Lanes side by side** (step 5). It is the product's premise and the canvas still shows one lane.
2. **Code diffs with line comments, and a commit timeline.** The data is in git already; only file names are shown.
3. **A direct stream** (WebRTC). It replaces the byte threshold and the ping ladder with real rate control.
4. **Map and Play.** The screen map already holds transitions.
5. **Hot reload per lane.**
6. **The in-app kit and TestFlight intake** (step 7).

Not in the plan, suggested by this review:
- **A protocol version** on every connection, with a "reload" line in the canvas when the page is older than the daemon or the room.
- **A doctor self-test** that posts its own comment and waits for the round trip, so setup can end with "works" instead of "not yet verified".
- **A stale-turn sweeper** while the daemon runs, not only at start.
- **Compare agents built on takes:** the same prompt to Claude and Codex is one more option on what exists.
- **An agent tool that triggers a capture.** Neither agent can ask for one today.
- **Claude and Codex parity:** Codex has no idle wake and no canvas approvals; Claude has no Stop from the canvas.
- **CI on push:** typecheck, tests, canvas build, plugin validate.

## Suggested order

1. **Safety, about a day.** Items 1 to 8 under Safety, each with a test. Start with the stream header and the `fromHost` checks.
2. **Silent stalls.** Wake with a native binding, the Codex pause loop, stale turns, the stream and socket reconnects, per-state catch in previews, `simctl` timeouts, stopping take agents, the coverage rule.
3. **The log.** Progress out of the log, store slices, IndexedDB, room snapshots.
4. **One real session.** A friend on another network and a second Mac, working through the "never proven" list with numbers written down. Everything after this should be steered by what that shows.
5. **First run and the design pass.** Setup in one command, the friend's first minute, the ten interface changes.
6. **Lanes.**

Docs can be brought up to date alongside step 1; it is an hour.
