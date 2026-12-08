# Avec: project plan

Nov 22, 2026 · @Jip

> Snapshot exported on 22 November 2026 from the living plan document: https://claude.ai/artifact/W63yFRMJ6ErQu266vxEpJ4 (private to its owner unless shared). If the two differ, the living document wins. Start with `docs/HANDOFF.md`.

We are building a self-run, multiplayer canvas where every git branch of an app is a living lane with its own coding agent and its own running app, so a few friends can see, run, comment on and steer each other's work in real time.

## What we are building

A canvas that sits beside your coding agents and shows the real work as it happens: every screen, every flow, every branch, with the people working on it present on the same surface.

**Who it is for.** You and a small group of known people (friends, teammates). It is self-run, tailored to how you work, and not designed as a product for strangers.

**What it works on.** Mostly native iOS apps in Swift and SwiftUI. Web apps too, which are the easy case.

**The problems it removes**

- Progress, changes and flows are hard to show; today it is a link or a TestFlight build.
- Working together is gone. Nobody sees what the other is doing, and work gets thrown over the fence.
- Giving feedback on someone else's work needs their whole environment set up.
- TestFlight feedback arrives as loose screenshots and paragraphs of text.

**Two ways to use it**

- **Local and private:** a canvas for you and your agent, with no account and no network.
- **Shared:** the same canvas, with your people on it live.

**Principles**

1. **The real work, not a mock.** Frames show your actual app at a specific commit.
2. **Every machine hosts its own work.** Your Mac runs your lanes; Cloudflare stitches everyone's lanes into one canvas.
3. **Git is the source of truth** for what changed, on which branch, at which commit.
4. **Any agent.** Claude and Codex first, others through a generic driver.
5. **Humans talk by default; agents act when tagged.**
6. **Short.** An agent's reply is one line plus a before/after.
7. **The owner stays in control of their machine.** Others act on it only with permission.
8. **Build the ambitious version.** Other tools are a source of ideas, nothing more.

## At a glance

```mermaid
flowchart TB
  subgraph you["You, on your Mac"]
    d1["Daemon: captures, builds, streams, watches git"]
    l1["Your lanes: a worktree, an agent and a simulator each"]
  end
  subgraph friend["A friend, on their Mac"]
    d2["Daemon: the same daemon, under their login"]
    l2["Their lanes: visible to you, promptable if they allow"]
  end
  subgraph cf["Cloudflare: joins every host into one canvas"]
    room["Room per canvas: presence, comments, pins, lane state"]
    store["Storage: stills, recordings, builds, snapshots"]
    tunnel["Tunnel: live simulator streams"]
    rt["Voice and video: huddle, face bubbles, screen share"]
  end
  you <-->|"dials out, nothing exposed"| cf
  friend <-->|"dials out"| cf
  cf <-->|"live, both ways"| canvas["Canvas in a browser: laptop, tablet or phone"]
  cf <-->|"feedback, tuning"| phone["Phone with the in-app kit"]
  ext["GitHub, TestFlight, email"] -->|"webhooks, replies"| cf
```

Each Mac only dials out to Cloudflare, so nothing at home is exposed. Browsers, phones and outside services all meet in the canvas's room.

## Architecture

Four pieces: a daemon on each person's Mac, a Cloudflare backend, one canvas web app, and a small Swift package inside the iOS app.

### The daemon, on every participant's Mac

Installed with one command, together with a plugin for the coding agent. Each person's daemon hosts only that person's work.

- **Serves the canvas locally** for private mode and stores its data on disk.
- **Runs lanes:** worktrees, agent sessions, builds, simulators and their streams.
- **Captures:** stills, recordings, accessibility trees and the built app.
- **Watches git** and snapshots uncommitted work at the end of every agent turn.
- **Dials out to Cloudflare.** Nothing on the home or office network is exposed.
- **Shows an indicator** whenever someone else's work is running on the machine, with a stop button.

### The Cloudflare backend

| Piece | Job |
| --- | --- |
| Worker | API, permission checks, webhooks from GitHub and App Store Connect, email in and out |
| Durable Object, one per canvas | The realtime room: presence, cursors, comments, pen strokes, lane state. Queues work for offline hosts and schedules the "was this ping seen" check |
| R2 | Stills, recordings, built apps, snapshots of work in progress |
| D1 | People, canvases, memberships, permissions, notification settings |
| Firebase Authentication | Sign-in: Google, Apple, GitHub or email. A Worker checks the token. Replaces Cloudflare Access (23 November 2026) |
| Tunnel | Carries live simulator streams from a Mac to browsers |
| Realtime | Voice, video and screen share |
| Email | Notifications out, replies in |

### The canvas app

One web app for both modes. It talks to the local daemon in private mode and to the Durable Object when shared, over the same protocol, so sharing a canvas means switching sync on. The canvas is hand-rolled, with no canvas library. It also runs in phone and tablet browsers.

### The in-app kit

A small Swift package compiled into debug and TestFlight builds only. It connects the real app on a real phone to the canvas. Details are in its own section below.

### When a host is offline

- Its lanes show as offline, with their last stills, recordings and diffs.
- Others can still pull and run its last uploaded build.
- Comments and agent tags queue until the machine is back.

### Optional: an always-on Mac

The same daemon on a machine that never sleeps gives lanes that stay alive overnight. It is an add-on, not part of the core. The M4 Mac mini with 16 GB would hold two or three live lanes; its 512 GB disk fills first, so builds and captures would go on an external SSD.

## Lanes and git

Every branch or worktree is a lane on the canvas, with its own agent session, its own running app and its own stream. `main` is the baseline lane. A lane lives on the machine that runs it and carries its owner's name.

### What a lane shows

- **Only what changed.** The screens that differ from `main`, each with a before/after, so a branch reads as a visual diff and not a file list.
- **Activity.** Who prompted, what the agent is editing right now, and its last one-line reply.
- **A commit timeline.** Scrub one lane, or the whole canvas, to any commit and the frames follow.
- **Code diffs.** Per turn, per commit, or against `main`. A comment on a line goes to the agent like any pin.
- **A live frame** of the running app.
- **A prompt box.** Anyone with permission can prompt the lane, with their name attached and a queue if the agent is busy.

### Seeing edits as they happen

- The daemon snapshots uncommitted work at the end of every agent turn, into hidden git refs that leave your own index untouched.
- Each snapshot is uploaded as stills and diffs, so others see your progress without reaching into your machine.
- Hot reload updates the lane's live frame within seconds for edits inside a view's body.
- The per-turn snapshots also allow rewinding a lane to before a given prompt.
- **Versions are named vX.y**, worked out from the log so every Mac and the room say the same name. X goes up each time the lane's commit (HEAD) moves, as Avec sees it: a pull or merge of ten commits is one step, and a rebase or amend never renames older versions. y counts the changes since that commit, so vX.0 is the commit itself and v12.3 the third change after it. A commit of work a version already showed makes the next vX.0 with no new stills: it shows that version's. Internally each version keeps a plain counter `n` (its order, refs and links) and the commit it was made at (`head`). Versions made by Avec 0.5.2 or older have no `head`; theirs is read from what was measured, so their names are a close guess.

### Across lanes

- **Collision warnings.** Two lanes touching the same file get a badge before it becomes a merge conflict.
- **Merge preview.** Build what `main` would look like with one or more lanes merged, and run that app before merging. The build runs on the machine of whoever asks.
- **GitHub webhook.** Pushes, pull requests and checks appear on the canvas. Any host with the repo can fetch, build and capture a pushed branch, so it gets stills and a runnable app even if its author runs no daemon.
- **Compare agents.** Send the same prompt to a Claude lane and a Codex lane and compare the two results as running apps.

### Pull the build

Simulator builds are unsigned and portable between Apple-silicon Macs, so a lane's app can run on someone else's machine without a build.

- The daemon uploads the built app for each published version to R2.
- Anyone with an Apple-silicon Mac and Xcode installs it into their own simulator: no build, no stream lag, and the lane's host can be asleep.
- Your daemon streams your own local simulator into your browser, so it still sits inside the canvas frame.
- Every version keeps its build, so old and new can run side by side.

Limits:

- The app's backend must be reachable. A server on someone's laptop is not, when that laptop sleeps.
- You start in a fresh state. A demo-data mode or a test account is the reliable fix; sign-in tokens in the keychain probably will not travel.
- Some Apple services (iCloud, push, purchases) are limited in any simulator.

Risk: a simulator app is not sandboxed. It runs as a normal process on your Mac and can read your files, so pulls are limited to trusted people, with a prompt the first time you pull from someone new.

Status: this comes from general knowledge of simulator builds and has not been tested for this project.

### One trade-off

Hot reload and Xcode's shared build cache do not work together. Each lane chooses between instant edits and faster full builds.

## Two people, one project

Designed 7 December 2026, from what `e2e:two` (stage 10) measured when a friend clones the owner's project to her Mac and shares it to his canvas. Not built yet; the slices are at the end.

### What happens today

- **The canvas lives on each Mac, not in the project.** The canvas id is in the Mac's data folder (`share-<project>.json`), chosen when someone approves the link code. Nothing is committed, so a second person's checkout has no idea which canvas it belongs to.
- **A Mac shares one project at a time.** A second one is refused until the first stops.
- **Both checkouts do reach one room**, as two projects with the same title and branch, different ids and different Macs. Nothing in a project says which repository it is.
- **Versions and stills are per checkout.** Hers are named from v1.0 again. When both are at the same commit, the commit (and, without local edits, the git tree) is the same, so a common base can be found.
- **Comments route correctly.** One on her checkout goes to her Mac and her chat.
- **The page breaks.** A room page with no `?project=` shows the first project in the log, there is no way to switch, and the two "Kitchen"s can't be told apart.

### The design

**One canvas per repository.** The first share writes `.avec/project.json` with the canvas's address (`{ "canvas": "c_…", "room": "https://avec.dev" }`) and asks its owner to commit it. Any checkout that has the file joins that canvas when its owner shares: one approval, as now, but the canvas is already chosen. Someone who is not a member is told whose canvas it is and to ask for an invite. A Mac can share several projects at once (one connection each). A project in the room carries `repo`, the canvas id from the file, so the page knows which projects are checkouts of the same repository.

**Organised by screen.** For one repository the canvas has one row per screen and state, as the screen map names them. Each row shows:

- **The base:** the still from the checkout on the default branch at its newest commit, whoever's Mac it is.
- **A variant per checkout,** only where that checkout's still differs from the base.

Whether it differs is decided by the Mac that took the still. It fetches the base still from the room (pictures go through the room already), compares the pictures with the same code that makes a version's before/after, and compares the element regions (the same identifiers in the same places). The answer goes up as `frame.compared` (the base still, the boxes, the share of pixels that changed, the regions that moved). A still that matches the base adds nothing to its row. When the base changes, every Mac compares again.

**Compare a variant** beside the base or as a wipe over it (the wipe the canvas has, with the base as before).

**A lane filter** at the top: All, by screen (the default for a shared repository), or one checkout, which gives today's view back exactly. The room page also gets a project switcher. Projects with the same title are named by their owner: "Kitchen · Anna".

**Who is changing what.** Each variant shows its owner's face, the branch, and how far it is from the base: commits ahead and behind, and files changed. Each Mac works that out with git against its own copy of the default branch and sends it with each version (`base: { commit, ahead, behind, files }`). A row shows its variants' faces in one strip, so a glance says who is on that screen.

**Folding into the base on merge.** When a branch's head becomes part of the default branch, its variants leave their rows. The base updates when the default branch's checkout captures the merged commit; until then the row says "Merged · base updating". A branch nobody has on the default branch yet keeps its variants.

**Comments go to the alternative they're on.** A comment on a variant is a comment on that checkout: its Mac, its owner's chat, its owner's permissions, as today. A comment on the base goes to the default branch's checkout. On someone else's variant, Ask mine instead opens the same request on your own checkout of that screen, with a link back to the thread it came from. Nothing about the original thread changes, so an older Mac never acts on a request meant for another.

**Pictures and state through the room; code only through git.** Stills, regions, comparisons, distances and comments go through the room. Code never does: no diffs or files beyond the names a version already lists. Trying someone's variant means fetching their pushed branch with git.

**Old daemons and pages keep working.** Everything new is additive: `repo`, `base` and `frame.compared` are new fields and a new op. The room is deployed first. An old page shows the one-checkout view. An old daemon (0.4.1) shares one project and never sends comparisons, so its stills show as variants until compared, which a newer Mac on the same repository can do for it from the room's pictures.

### Slices

1. **The repository's canvas.** `.avec/project.json` written on first share and read on later ones, `repo` on a project, several shared projects per Mac. `e2e:two`: her clone joins his canvas without choosing one. *Built, except several shared projects per Mac: the daemon's store keeps one room position and one identity, so each canvas needs its own (7 December).*
2. **Find and name.** The room's project switcher, owner names on same-titled projects, and a sensible first project (the viewer's own, then the default branch's). *Built 7 December: a chevron beside the title in the bar, "Kitchen · Anna" (and the branch where one person has two), checked in `e2e:two`; shots in `docs/design/together/`. The switcher lists each project's branches too ("Coin · main", "Coin · send-redesign"), and shows in the front page's demo, so all three of its branches open (7 December).*
3. **By screen, behind the filter.** `frame.compared` from the Mac, the base per row, variants only where different, and the lane filter. `e2e:two`: her changed screen shows as a variant, an unchanged one does not. *Built 7 December: the base is the repository's first checkout on the default branch (it stays the base while it is there; the newest commit decides once slice 7 folds merges). Each Mac compares its own newest stills (`compare.ts`), reading another Mac's picture from the room and packing its own the way the room keeps it, so equal screens compare equal; regions compare by identifier. The filter is a quiet word after the title (By screen, All checkouts, This checkout), hidden on a phone, where rows stay by screen. Not yet: a newer Mac comparing an older Mac's stills for it, and variants' threads on the canvas (slice 6). Shots `after-rows-*` in `docs/design/together/`.*
4. **Who and how far.** Faces, branch and ahead/behind on variants and rows. *Built 7 December: each version carries `base: { branch, commit, ahead, behind, files }`, which its Mac works out against its own main (or master, trunk; the local branch, else `origin`'s) from the project's ref files and objects, files counting edits not yet committed. A variant shows its owner's face before its name and "send-redesign · 3 ahead, 1 behind · 4 files" after it; the base shows neither, and a variant's title is its state alone. A row's heading carries the faces of everyone with a variant on it. `e2e:two` checks her versions carry it and the page names her variants by it; shots `after-who-1280.png` and `after-rows-*` in `docs/design/together/`.*
5. **Compare.** Side by side and the wipe against the base. *Built 7 December: in a repository's rows a variant's wipe is against its row's base still (labels "Jip · main" and "Anna · anna/port", the boxes its Mac sent with `frame.compared`, "Not compared yet" until it has), from its screen's panel (Wipe, Side by side), C, or Diff for every variant at once. Side by side opens over the canvas like Takes, each still at the height there is, with a Wipe there too; Shift C opens it, Esc closes it. Each version's distance is now measured after it is made (`version.measured`), against the base checkout's commit when that Mac has it. `e2e:two` checks her variant opens against his base; shots `after-compare-*` in `docs/design/together/`.*
6. **Ask mine instead.** *Built 7 December: on a thread on someone else's checkout of the same project, Ask mine instead opens a box with the original's first comment in it, to read and change; Ask opens a new thread of yours on your own checkout (the one you have open, else your oldest), on the same screen, state, element and size, with `askedFrom` linking back. A web page's place comes along as a live page only when your checkout's map has it; the other lane's still and version never do. The room and the Mac both refuse an `askedFrom` thread unless it is by the owner of the lane it is on, a different checkout of the same project. The original is unchanged; it lists "Anna asked on anna/port instead", and hers says "Asked instead of Teo’s thread on main"; each opens the other, switching checkout. Shots `after-ask-mine-*` in `docs/design/together/`. Where it points is rebuilt from the asker's own checkout by the room, the Mac and the page alike (`askedAnchor`): a screen and state only as its map names them, an element and size only as its own stills have them, a page only as its map's path, no label, no drawings; nothing typed into the other thread's anchor carries over. On the asker's Mac its words count as the original author's too: below level 3 there, asking guards the project as their comment would, and the box says so ("Teo's words: your project will be guarded"). The box shows the whole text, says how many lines are below when it scrolls, and takes out invisible formatting characters, which are also taken out of every comment handed to an agent. At most 20 threads are asked instead of one; the original lists three and counts the rest. Not in `e2e:two`: the room's rules are covered in `share.test.ts`, the Mac's in `delivery.test.ts`.*
7. **Fold on merge.** *Built 7 December: a checkout off the default branch whose Mac measures it 0 ahead with nothing uncommitted, after it once had work of its own (`workedOn`, kept from its measurements, so a branch just made off main is never "merged"), leaves By screen; All checkouts still shows it. Measured against the base checkout's current commit, it is in the base, and the row says "Merged · base updating" until the base has stills of its newest version; merged only on its own Mac's main, which the base checkout lacks, the row says the same until the base pulls. Measured against a base commit that has moved on, it keeps its variants until its Mac measures it again. Shots `after-rows-fold-*` in `docs/design/together/`. Review fixes: the base must itself be measured clean at its default branch's head (0 ahead, nothing uncommitted), so a base checkout switched to someone's branch or with edits folds nothing; a checkout that changes branch is registered again, so the room's dating sees it leave main; the row reads the base version at the merged commit, so a later base version without stills keeps "in base". Squash and rebase merges fold by tree: a branch still ahead whose changed files all match the base head's (`landed`) counts as merged. Limits: only up to 2,000 changed files are compared; a file changed again on main after the squash makes the branch read as not landed until it is merged again or retired; a merge only on the branch's own Mac's main folds once the base checkout has a version at that commit, or, when the base pulls past it, once the branch's Mac measures it again against the base's new head (the base moving starts that round). `e2e:two` merges a branch between the two Macs: her shared checkout commits on `anna/today`, he fast-forwards his main to it, her row reads base updating, and folds once his yes builds the merged commit. Found by it and fixed: a commit of what the folder already held made no version, so the base stayed measured at its old commit (the newest version is now measured again when HEAD moves under the same tree); and Avec's own `.avec/.gitignore`, never committed, counted as a changed file, so no checkout read as clean. Parked: choosing the base by newest commit when several checkouts are on main. A proposal promoted another main checkout when its newest measurement said it was ahead, clean, pushed and had stills, but each of those is its own Mac's word: any dated main checkout could make itself the base by claiming them, which reopens what letting the room alone decide the base closed. It unparks only on a fact the room itself can check (for example the room seeing the commit on the shared remote), never a Mac's claim. Until then the base checkout pulls; if "Merged · base updating" sits for long, the cheap improvement is wording that tells the base's owner to pull. A shared project's pane asks its owner to commit `.avec/project.json` and `.avec/.gitignore` together while either is not in HEAD (`notCommitted`).*

Each slice renders its states to `docs/design/together/` as PNGs, and keeps `e2e:two` passing.

## Native iOS

Rendering SwiftUI in a browser is not viable for a real app, so every native frame shows real pixels from a real simulator or device, at one of six levels of realism. Any frame can step up a level.

| Level | What you get | Works when the host is off | How |
| --- | --- | --- | --- |
| 1. Still | A real screenshot of every preview and every flow step, full-height so content scrolls under pinned bars, with tappable element regions | Yes | Preview rendering plus the agent walking flows in the simulator |
| 2. Recorded | A click-through where each tap plays the real recorded transition at 60 fps | Yes | Recorded clips trimmed around each tap; we build the generator |
| 3. Live screen | One SwiftUI preview running interactively with mock data: no login, no navigating | No | A small preview host app with a deep link per preview |
| 4. Live app | The whole app in a streamed simulator, with a driver seat | No | Hardware video stream through a Cloudflare Tunnel |
| 5. Local | The pulled build running in your own simulator | Yes | See "Pull the build" |
| 6. Phone | The real build on a real phone, stream-only, confined to the app | Not applicable | The in-app kit |

### Level 1: stills

- **Previews.** SnapshotPreviews finds every `#Preview` at runtime and writes an image plus a data file with its name and source line. Prefire is the alternative and can order previews into flows.
- **Flows.** The agent walks real flows in the simulator and saves a screenshot and the accessibility tree at each step.
- **Scrolling.** SnapshotPreviews expands the first scroll view to full height. Navigation and tab bars are cropped separately and pinned. Glass-style bars bake in whatever was beneath them at capture.
- **Element pins.** The accessibility tree gives each element's frame, label and identifier. The agent maintains an identifier convention such as `CheckoutView.payButton`, so comments survive re-renders and map back to source.
- **Source links.** Frame to file and line works today. Element to file and line has no ready-made tool; the identifier convention, or a debug-only tagging modifier, covers it.
- **Alternative capture path.** Xcode 27's own agent tools render previews to images and return a screenshot plus hierarchy for each simulated tap.

### Level 2: recorded click-through

- serve-sim records at a constant 60 fps and can tap and wait for the screen to settle, which gives exact trim points. A push navigation settles about 1.4 seconds after the tap.
- No existing tool generates this from a real iOS app, so we build it. It is the highest-upkeep level.
- Play mode uses instant cuts between stills. Recorded transitions are parked for now.

### Level 3: live single screen

- SnapshotPreviews renders previews as real interactive views, and its public core returns each preview's file, line and view.
- A host app of roughly 100 lines opens one preview from a link such as `previewhost://open?file=...&line=...`.
- Previews must be compiled into the build, which needs a debug-like configuration.

### Level 4: live app, streamed

- **The streamer.** serve-sim reads the simulator's framebuffer, encodes hardware H.264 at 60 fps, and the browser decodes it directly. Touch, keyboard, hardware buttons and rotation are sent back. It can serve several simulators.
- **Through Cloudflare.** The stream passes through a Tunnel unbuffered. Expected delay is roughly 60 to 150 ms on the same continent. That figure is an estimate, not a measurement.
- **Limits.** Each viewer pulls their own copy, so the host's upload speed is the cap. Bitrate would be held to about 4 to 8 Mbps for remote viewers.
- **Upgrade path.** With more than about three viewers or a weak uplink, publish once to Cloudflare Realtime and let it fan out. That is one to two weeks of work.
- **One simulator per viewer** is feasible. A clone took 3.8 seconds and booted in 2.5 seconds on your Mac. Each simulator uses 3 to 4.5 GB of memory.
- **Quirks on Xcode 27.** Keyboard input needs the Device Hub window in front, and typing is US layout only.

### Hot reload

- InjectionNext with Inject reloads code when a file is saved, including saves made by an agent.
- It covers changes inside function bodies only. New stored properties, new files and model-shape changes need a rebuild.
- Estimated at 1 to 3 seconds per reload and 10 to 30 seconds for a rebuild that relaunches to the same screen. Neither figure is measured.
- Setup is a debug-only linker flag and one annotation per view, which a tool adds. Both compile out of release builds.

### What a simulator is not

The canvas labels live frames so nobody judges the wrong thing:

- No haptics, no real camera, no real push delivery.
- Performance is not representative of a phone.
- Glass effects render differently in places.
- A mouse is not a finger, and scrolling over a stream feels slightly detached.

## The canvas

One map of the app sits under every view, and the four view modes are different layouts of that same map.

### The screen map

The agent maintains the map in the repo, from reading the code and walking the app, so it is versioned with git.

- **Screens**, each with its states: loading, empty, error, dark mode, large text.
- **Transitions:** which element on one screen leads to which other screen, with the recorded clip when one exists.
- **Flows:** named paths through the map.
- **Versions:** one per commit and one per agent turn.

### Four view modes

| Mode | Layout | Use |
| --- | --- | --- |
| Grid | Every screen | Scan everything; filter by changed since your last look, or has open comments |
| Flows | One row per flow, states stacked under each screen | Review a flow end to end |
| Map | A flow chart with arrows starting from the element you tap | See structure and branches |
| Play | A device frame with tap areas | Click through to feel the flow; one button switches the screen to live |

### Pins, pen and media

- **Comments attach to a screen and an element**, not to a position. They show in every view mode and survive re-renders.
- **Pen.** Drawings on a frame travel with it. Drawings in empty space belong to that one layout.
- **Media.** Paste or drag images and video onto the canvas.
- **Selection.** The agent sees what you have selected, so "this" resolves.
- **Before/after.** Any changed frame has a drag-wipe compare with boxes around the pixels that changed.
- **History.** A day-by-day timeline, and a changed-files sheet per session.

### Live tuning

- A frame can expose sliders, colours, toggles and spring settings.
- Dragging one on the canvas changes the value in the running app, in a simulator or on phones running the in-app kit, for everyone at once.
- The agent reads the final values and writes them into the code.
- On native, a value is declared tunable in code with its file and line recorded. No library does remote tuning for SwiftUI today, so we build the transport.

### Web frames

- Locally, web screens are live iframes of the dev server's routes.
- Remote viewers get the real app through a tunnel while the host is online, and the last published snapshot otherwise.
- Frames go inert when zoomed out, so panning never gets trapped inside one.
- Picking an element records its selector, component and source file.

## Comments, mentions and replies

A comment is for humans by default, and who you tag decides what happens.

### Routing

| You write | What happens |
| --- | --- |
| No tag | A note on the canvas. Nobody is pinged and no agent starts |
| `@jip` | That person is notified. No agent is involved |
| `@claude` or `@codex` | The lane's agent picks it up, if the author may prompt it |
| `@jip @claude` | The agent starts, and the person is notified that it did |

- **The agent tagged is the lane's agent**, running on the lane owner's machine. Tagging a different agent than the lane runs offers to start a second lane from that branch with that agent.
- **Context travels with the tag:** the whole thread, the frame, the pinned element and a crop of the screenshot.
- **Tagging later works.** Anyone with permission can add an agent tag to an existing thread once the humans agree.
- **No permission means a request.** The comment lands in the lane owner's inbox to approve, edit or reject.
- **Offline lanes queue.** The tag shows as waiting for that machine.
- **References.** `#checkout` points at a screen, lane or commit, and the agent receives its source as context.
- **Agents tagging agents** works only when a human wrote the tag, never from an agent's own reply.

### Agent replies

- **One line**, hard-capped by the reply tool itself.
- **Proof attached automatically:** the before/after of the affected frame and a link to the commit.
- **A status on every comment:** done, partly done, not done with a one-line reason, or a question back. The pin's colour matches.
- **The commenter closes the loop** by resolving or reopening in one click. A reopen returns to the agent with the new note.
- **Batching.** One change that answers several comments posts the same line and before/after to each.
- Replies post straight away.

### Notifications

A ping is any of: someone tagged you, an agent finished something you asked for, or something is waiting on you (a request to prompt your agent, or a tool approval).

| Your state | Delivery |
| --- | --- |
| On the canvas and active | In-canvas ping only |
| Connected, thread not opened after a few minutes | Email |
| Not connected | Email after a short wait, with several pings batched into one |

- **Setting per person:** Smart (the default, as above), Always email, or Never email. Each canvas can be muted.
- **Waiting-on-you pings** also go out as browser and phone notifications, because an agent is idle until you answer.
- **The email contains** who tagged you, the comment, a crop of the frame with the pin, and a link to that thread.

### Reply by email

- Each notification carries a private, unguessable reply address tied to you and that one thread. It expires.
- The reply must come from your account's address and pass the standard email authenticity checks.
- A valid reply counts as a comment from you, with your permissions, so `@claude` in it prompts the agent.
- Only the new text is read. Quoted history and signatures are stripped.
- Tool approvals cannot be given by email.

## Permissions and safety

Permissions are granted per person, per machine, and the machine's owner keeps the final say.

| Level | Allows | Who has it |
| --- | --- | --- |
| 1. Comment | Comment, pin and draw anywhere on the canvas | Everyone on the canvas |
| 2. Prompt agents | Tag your agents and use the prompt box on your existing lanes | People you grant it to |
| 3. Start processes | Create new lanes on your machine (worktree, agent session, build, simulator), up to a cap on how many run at once | People you grant it to |
| 4. Approve tool use | Answer an agent's permission prompts | You only |

### Risks we design for

- **Someone else's prompt runs an agent on your laptop, under your login.** Levels 2 and 3 are granted by name. Tool approvals always come to you, never to the person who prompted. The machine shows an indicator and a stop button while others' work runs.
- **Text from other people is untrusted input to an agent.** It can never approve tool use, and comments from people without prompt rights do not reach the agent until you approve them.
- **Pulling a build runs someone's code unsandboxed** on your Mac. It is limited to trusted people, with a prompt the first time.
- **A driven simulator is only the simulator.** Remote viewers get touch and keyboard inside it, behind an access token, and never command execution on the host.
- **The real phone is stream-only**, captured from inside the app so notifications and other apps never show. Remote control of a real phone is out: every route through the Mac exposes the whole phone, and iPhone Mirroring is unavailable in the EU.
- **Email replies** use private reply addresses and sender checks.
- **Each lane runs under its owner's own Claude or Codex login.** Both keep their login in a folder that can be set per person. That is documented but untested with several people on one machine.
- **The local server listens on localhost only.**

## Working together live

Cursors, voice, face bubbles and a shared simulator all run on Cloudflare at no extra cost for a group this size.

### Cursors and presence

- Each person's cursor, selection and viewport are shared through the canvas's Durable Object, sent 20 to 30 times a second while moving and smoothed on arrival.
- **Cursor chat:** press "/" to type a note beside your cursor that fades.
- **Follow** a person, or **spotlight** to ask everyone to follow you.
- **Laser pointer** and fading ink for pointing at things.

### Huddle

- **Voice, video and screen share** run on Cloudflare RealtimeKit. It includes 10,000 participant-minutes a month, then costs $0.002 a minute. Twenty hours of four-person huddles is 4,800 minutes, so free.
- **Face bubbles.** The camera feed is face-detected, cropped to a small circle and sent as a small square video, so no room is ever shown. Bubbles sit in a draggable cluster, with a speaking ring on each person's cursor.
- **Options:** attach bubbles to cursors, and a tint that makes video recede while you work.
- **Sound.** Noise suppression is built in. A "same room" toggle mutes playback between people sitting together.
- **Screen share** appears as a frame on the canvas that others can point at and draw on.

### Bubbles outside the browser tab

- Chrome, Edge and Firefox 151 or later can show an always-on-top strip of faces over other apps. It is a small rectangular window, not free-floating circles. Safari cannot.
- True round bubbles floating over Xcode need a small Mac menu-bar companion, estimated at two to four weeks. That comes later.

### Shared simulator

- **A driver seat.** One person drives; anyone clicks to take control. Everyone sees the driver's touches and can still point and comment on top.
- Your own touch indicator is drawn instantly on your side, so it never lags.
- Mac users can skip the stream entirely by pulling the build.

### Phone streaming

- The stream is captured from inside the app. iOS 27 has an app-only capture that needs no extension; older versions use in-app capture with a permission prompt.
- **Simple first version:** low-rate frames over the kit's existing connection, with no prompt and no video stack. It misses video and camera content.
- **Full version:** LiveKit's Swift SDK already supports the iOS 27 app-only capture. Cloudflare's iOS SDK documents only the whole-phone route, so phone video may need LiveKit. Deferred.
- Touches are drawn in the app, so viewers see where you tap.

## TestFlight intake and the in-app kit

TestFlight feedback can land on the canvas with no code in the app, and a small Swift package adds the rest.

### TestFlight feedback, with no app code

- Apple sends a webhook when a tester submits a screenshot or a crash.
- A Worker verifies it and fetches the submission: comment, tester, build, device, OS version and screenshot.
- The screenshot is copied to R2 straight away, because Apple's link expires.
- A card appears on the canvas. With the kit installed, the card can be matched to its screen by time; without it, the card goes to an inbox to place by hand.

### Getting builds to phones

- TestFlight uploads can be automated from the command line. Processing usually takes 5 to 30 minutes, going by reports and not an Apple figure.
- Up to 100 internal testers need no review. The first build for an external group goes through review.
- For your own devices, the Mac can install a build directly in seconds.

### The in-app kit

Compiled into debug and TestFlight builds only, and built in this order:

| Step | Feature | Why |
| --- | --- | --- |
| 1 | One connection to the canvas, announcing build, commit, device and tester | Everything else rides on it |
| 2 | Named screens: a `.reviewScreen("Checkout")` modifier the agent inserts, which records file and line | Reliable screen identity |
| 3 | Shake to capture: screenshot, draw on it, comment, send | Feedback from a real phone lands pinned on the right frame |
| 4 | "Open on my phone": a link on the canvas launches the installed build at that screen | Round trip from canvas to device |
| 5 | Live tuning values over the same connection | Tune on a real device from the canvas |
| 6 | App-only streaming into a huddle | Later |

### Findings that shape it

- **Shake or a button is the main trigger.** Detecting a user screenshot works, but the full-screen screenshot preview in iOS 26 competes with any sheet we show.
- **Walking the view tree does not work for SwiftUI** on iOS 26 and later, since text and images are drawn without views. Explicit screen names and accessibility identifiers replace it.
- **Reading the accessibility tree from inside the app needs a private call.** That is fine in debug builds and risky in TestFlight uploads.
- **Links should be ordinary https links** under the canvas's domain. Reports are mixed on how these behave in TestFlight builds, so it needs a test on a non-developer phone.
- **App Clips do not fit** this use.

## Agents

The canvas never talks to an agent directly. It understands a small set of our own events (turn started, file changed, message, needs approval, turn ended, reply to a comment), and each harness gets a thin adapter.

### Two ways an agent connects

- **Driven.** The daemon launches the agent in a worktree and controls it: prompt with images, stream what it does, answer its permission requests, resume it later.
- **Attached.** A session you started yourself in a terminal or desktop app. A plugin connects it from the side with hooks, a tool server and an instruction file.

Git watching is the floor under both. It works with any harness, and with edits made by hand.

### Three drivers

| Driver | Covers | Interface | Note |
| --- | --- | --- | --- |
| Claude | Claude Code | Its Agent SDK | Prompts with images, streaming, approvals |
| Codex | Codex | `codex app-server` | Threads, turns, mid-turn steering, typed approvals, diffs, token usage. Labelled experimental, so we pin a version and regenerate its types on upgrade |
| Generic | Cursor, OpenCode, Antigravity CLI, Copilot CLI, Goose and others | Agent Client Protocol, version 1 | One prompt at a time, coarser usage data, features vary by agent |

### What differs between agents

|  | Claude | Codex | Generic |
| --- | --- | --- | --- |
| Prompt from the canvas, with images | Yes | Yes | Yes, where the agent accepts images |
| Live activity and diffs | Yes | Yes | Yes, coarser |
| Approve or deny from the canvas | Yes | Yes | Yes |
| Redirect mid-task | Yes | Yes | No |
| A comment wakes an idle attached session | Yes | No | Mostly no |

The last row matters only for attached sessions. A Codex or Cursor session receives a comment at its next prompt, tool call or end of turn.

### How an attached Claude Code session works

- **Canvas updates.** A hook at the end of every turn publishes what changed, fed by a hook that records each edited file. Git covers changes made through the shell. None of this depends on the model remembering to post.
- **Comments in.** A hook injects waiting comments on your next prompt, and a long-polling hook wakes an idle session. An existing tool already does this; whether the wake-up works in the desktop app is untested.
- **The agent's tools.** Post to the canvas, reply to a comment, read context, all through a local tool server.
- **Images.** Written to a file and referenced by path.
- **Packaging.** One plugin repo can serve Claude and Codex, since their plugin formats are close.

### Support levels

| Level | What works | Needs |
| --- | --- | --- |
| Full | Prompting from the canvas, live activity, approvals, replies on comments | A driver or rich hooks |
| Attached | Canvas updates, comments delivered, replies | Tool server support |
| Watch-only | Canvas updates from git; comments fetched when the agent asks | Nothing |

## Tech stack

Everything runs on your Macs plus Cloudflare, and most pieces reuse something that already exists.

| Piece | Choice | How sure |
| --- | --- | --- |
| Canvas rendering | Hand-rolled pan and zoom in the web app, no canvas library | Chosen. tldraw needs a domain-bound production key with unpublished pricing |
| Realtime rooms | One Durable Object per canvas with hibernating WebSockets and a small presence protocol of our own | Pricing and limits verified |
| Cursor smoothing | perfect-cursors (MIT), copied in | Verified; unmaintained but tiny |
| Files and records | R2 and D1 | Chosen |
| Sign-in | Firebase Authentication, checked in a Worker | Chosen 23 November 2026, replacing Cloudflare Access; free to 50,000 people a month |
| Voice, video, screen share | Cloudflare RealtimeKit core SDK with our own bubble interface | Pricing verified |
| Face cropping | MediaPipe Face Detector in the browser | Verified |
| Bubbles outside the tab | Document Picture-in-Picture | Chrome and Edge 116+, Firefox 151+, not Safari |
| Simulator stream and control | serve-sim (Apache-2.0), mounted in the daemon, behind Tunnel and Access | Features verified; latency estimated |
| Preview rendering | SnapshotPreviews (MIT) or Prefire (Apache-2.0) | Verified |
| Live single screen | Our own host app on SnapshotPreviews' public core | Designed, not built |
| Hot reload | InjectionNext with Inject | Works with agent edits; timings estimated |
| Flow walking and recording | serve-sim tap and record, Xcode 27's agent tools, or Maestro | All exist; pick during the spikes |
| Agent drivers | Claude Agent SDK, `codex app-server`, Agent Client Protocol SDK | Verified |
| Agent plugin | Hooks, a local tool server and a skill, in one plugin repo | Mechanisms verified |
| GitHub | Webhooks into a Worker | Standard |
| TestFlight | App Store Connect webhooks and feedback API | Verified |
| Email | Cloudflare's email sending and routing | Assumed; not researched yet |
| In-app kit | Our own Swift package | Designed, not built |
| Phone video | LiveKit's Swift SDK, or simple frames over the kit's connection | Deferred |

## Build order

A round of spikes comes first. The proposal is that steps 2 to 7 together make the version you first show people, and step 8 follows it.

1. **Spikes: prove the risky pieces.**
   - A turn-end hook produces a snapshot and a frame appears.
   - A comment wakes a session, in the terminal and in the desktop app.
   - An iOS flow walk yields a still with pinned element regions.
   - A simulator stream through a Tunnel, with the real delay measured.
   - A build pulled onto a second Mac and run.
   - One preview opened live from a link.
2. **Local canvas, native first.**
   - Daemon, canvas app and the screen map.
   - Stills for previews and flows; Grid and Flows views.
   - Pins, pen, per-turn versions with before/after.
   - The Claude Code plugin: comments to the agent, one-line replies back.
3. **Live frames.**
   - Your own simulator streamed into the canvas.
   - The preview host for live single screens.
   - Hot reload.
   - Map and Play views, with instant cuts between stills.
4. **Share.**
   - Cloudflare backend, sign-in, rooms and cursors.
   - The four permission levels, mention routing and the request inbox.
   - Notifications and email.
   - The driver seat on a shared simulator, and pulling a build.
5. **Lanes.**
   - Worktrees as lanes, with agents driven from the canvas: Claude first, then Codex.
   - Activity, commit timeline, code diffs.
   - Collision warnings, merge preview, the GitHub webhook.
6. **Huddle.**
   - Voice, face bubbles, screen share as a frame.
   - The always-on-top strip of faces.
7. **Device.**
   - TestFlight intake.
   - The in-app kit, steps 1 to 5, including live tuning.
8. **After the first version.**
   - Recorded transitions in Play mode (parked).
   - The generic agent driver and comparing agents side by side.
   - Reply by email.
   - A simulator per viewer, and fan-out through Cloudflare Realtime.
   - The Mac companion for round floating bubbles.
   - Phone streaming.
   - An always-on host.

## Decisions made so far

These are the choices you have made in our discussion.

| Topic | Decision |
| --- | --- |
| Purpose | Your own tool, run by you, for you and people you know. Other products are a source of ideas only |
| Starting point | Built fresh, not forked from an existing tool |
| Scope | Plan for the most ambitious version |
| Hosting | Each person's Mac hosts their own lanes, with Cloudflare in the middle. An always-on Mac is optional |
| Platforms | Native iOS is the main case; web is supported |
| Agents | Claude and Codex, and any other harness where possible |
| Accounts | Everyone has their own Claude account; each lane runs under its owner's login |
| Real phone | Stream-only for now |
| Outside clients | Not a concern for now |
| Comments | For humans by default; an agent acts only when tagged, and only if permissions allow |
| Agent replies | As short as possible: one line, with the change shown |
| Acting on someone's machine | You can grant others the right to prompt your agents and to start processes on your machine |
| Tool approvals | Always with the machine's owner |
| Notifications | Email when a ping was not seen on the canvas, with a per-person setting to always get email |
| Email replies | Can tag agents |
| View modes | Grid, grouped by flow, flow chart, and interactive click-through |
| Live presence | Multi-cursor, huddle, and camera bubbles in the style of Around |
| Name | Avec, French for "with", at avec.dev and avec.sh |
| Play mode | Stills only, with instant cuts. Recorded transitions are parked |
| Sign-in | Firebase Authentication |
| First version | Steps 2 to 7 of the build order |
| Testbeds | The zwaailicht iOS app and the sudokuadaycom website |
| Phone pings | Browser notifications only for now |
| Per-lane default | Hot reload |
| Screen map | Maintained by the agent only; people change it by asking the agent |

## Open questions and things not yet tested

Nothing has been built or installed yet. The plan rests on research and on a few estimates that the spikes should confirm.

### Choices still open

- [x] **Name.** Decided: Avec, French for "with". Domains to register: avec.dev and avec.sh.
- [x] **Play mode, first version.** Decided: stills only, with instant cuts. Recorded transitions are parked.
- [x] **Sign-in.** Decided: Firebase Authentication (23 November 2026; was Cloudflare Access).
- [x] **First version.** Decided: steps 2 to 7 of the build order.
- [x] **Testbeds.** Decided: the zwaailicht iOS app and the sudokuadaycom website.
- [x] **Phone pings.** Decided: browser notifications only for now. Can be extended later.
- [x] **Per-lane default.** Decided: hot reload.
- [x] **The screen map.** Decided: maintained by the agent only. People change it by asking the agent.

### Estimates and untested claims

- **Stream delay** of 60 to 150 ms through a Tunnel is an estimate.
- **Hot reload** at 1 to 3 seconds, and rebuilds at 10 to 30 seconds, are estimates.
- **Pulling a build** onto another Mac comes from general knowledge and has not been tried here.
- **Waking a session from a comment** is unconfirmed in the desktop app.
- **Two people's agent logins** side by side on one Mac is documented as possible, not tested.
- **Universal links** in TestFlight builds have mixed reports.
- **Codex hooks** may or may not fire when Codex is driven through its app server.
- **Matching TestFlight screenshots to screens** by time is an idea, not a known technique.
- **Glass effects in stills.** One third-party report says they were missing from snapshot captures on iOS 26, so check early.
- **Email on Cloudflare,** both sending and receiving replies, has not been researched yet.
- **Simulator memory and timing** were measured on an M4 Max. A smaller Mac will be slower.

## Sources

Pages and repositories the research read on 22 November 2026.

**Tools studied for ideas**

- [Rounds](https://github.com/krispuckett/rounds) and its [launch post](https://x.com/krispuckett/status/2123811826895036437)
- [Twombly](https://twombly.app/), its [changelog](https://twombly.app/changes) and [plugin repo](https://github.com/materic-inc/plugins)
- [Agentation](https://github.com/benjitaylor/agentation)
- [DialKit](https://github.com/joshpuckett/dialkit)
- [Around, as described at launch](https://techcrunch.com/2020/03/18/around-video-calling/)

**Native iOS**

- [serve-sim](https://github.com/EvanBacon/serve-sim)
- [SnapshotPreviews](https://github.com/getsentry/SnapshotPreviews)
- [Prefire](https://github.com/BarredEwe/Prefire)
- [InjectionNext](https://github.com/johnno1962/InjectionNext)
- [Giving external agents access to Xcode](https://developer.apple.com/documentation/xcode/giving-external-agents-access-to-xcode)
- [tapflow's streaming latency log](https://raw.githubusercontent.com/jo-duchan/tapflow/main/contributing/streaming-latency-log.md)
- [LiveKit iOS screen sharing](https://github.com/livekit/client-sdk-swift/blob/main/Docs/ios-screen-sharing.md)
- [App Store Connect beta feedback API](https://developer.apple.com/documentation/appstoreconnectapi/beta-feedback-screenshot-submissions)
- [iPhone Mirroring requirements](https://support.apple.com/120421)
- [AccessibilitySnapshot](https://github.com/cashapp/AccessibilitySnapshot)
- [PinpointKit](https://github.com/Lickability/PinpointKit)

**Cloudflare and the browser**

- [Realtime SFU pricing](https://developers.cloudflare.com/realtime/sfu/pricing/)
- [RealtimeKit pricing](https://developers.cloudflare.com/realtime/realtimekit/pricing/)
- [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [WebSocket best practices](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Document Picture-in-Picture](https://developer.mozilla.org/en-US/docs/Web/API/Document_Picture-in-Picture_API)
- [MediaPipe Face Detector](https://developers.google.com/edge/mediapipe/solutions/vision/face_detector)
- [perfect-cursors](https://github.com/steveruizok/perfect-cursors)
- [tldraw licence keys](https://tldraw.dev/sdk-features/license-key)

**Agents**

- Claude Code [hooks](https://code.claude.com/docs/en/hooks.md), [channels](https://code.claude.com/docs/en/channels.md) and [plugins](https://code.claude.com/docs/en/plugins/overview.md)
- Codex [app server](https://learn.chatgpt.com/docs/app-server) and [hooks](https://learn.chatgpt.com/docs/hooks)
- [Agent Client Protocol](https://agentclientprotocol.com/get-started/agents.md)
