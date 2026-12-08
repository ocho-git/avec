# Using Avec with Claude Code or Codex

Avec turns your app’s Git checkout into a canvas of real captured screens. Pin feedback to a screen or element, tag an agent, and continue working with that agent in the same chat. Canvas replies are short; the detailed conversation stays in your chat.

## First setup

Install Avec as in [SETUP.md](SETUP.md): one line in a terminal, then `/avec` in a Claude chat in your app's project. `/avec` starts Avec if needed, adds the project and opens its canvas, beside the chat in the desktop app's Browser pane or in your browser.

- **The first build waits for your yes.** A project Avec has not built before runs none of its own build commands until you say yes on the card on the canvas, in your own browser. `/avec`, `avec open`, `avec capture` and the agent's tools say so and wait. A worktree of a project you already allowed needs no card while its build inputs are as they were where it began; change one and the card is back.
  - **What the worktree card covers:** the screen map, the Xcode project and the scripts its build phases name, `project.yml`, Swift, CocoaPods, Ruby, fastlane and npm files and lockfiles, tool configs (`*.config.*`), shell scripts, `scripts/`, tracked `vendor/`, `.env` files, the files the map's commands, Makefiles and `package.json` scripts name, and anything git was told to hide there (assume-unchanged, skip-worktree, a file any ignore list hides that the project's own checkout does not have the same, a link in place of a folder, a submodule at another commit, or one not checked out whose folder holds files).
  - **What it does not cover:** installed packages (`node_modules`, `Pods`, `.build`, `DerivedData`, `vendor/bundle`), a submodule not checked out yet while its folder is empty, and anything outside the worktree the build reads, such as your shell profile or global tools.

  A project someone else asked for a change in is guarded the same way: only your answer on the card lets it build, never a command. Only you, the Mac’s owner, answer it; people at level 3 run their own requests with no card at all, and do not answer for others. From when the words of someone below level 3 reach an agent there (a chat, woken Claude, a Codex chat, a set of takes, or a thread the agent reads), the project is guarded: every worktree of it, a project around it and repos inside it, until you choose **Back to normal**. While guarded, nothing builds or serves from the project folder itself: Avec keeps its own copy of the files (in its data folder, cheap clones on APFS) and builds or serves that copy, and only a copy whose contents you said yes to. One card per worktree asks about the files as they are now: who asked, that the project is guarded since that request, and which files changed since your last yes (names for you only; others see the status line). **Build this** approves exactly those files; a change after that, yours included, asks again on the same card, and a write while a build runs never reaches it. A tree you already said yes to builds without asking. **Don’t build** keeps it unbuilt and tells whoever asked; **Build it after all** changes your mind. **Back to normal** ends the guard and builds from the project folder again, as before. If Avec cannot copy or read the project (a link out of it, the project folder’s own path in an Xcode or package file), the card says why and nothing builds. Builds read things outside the project too (DerivedData, package caches, the toolchain): those are not guarded.
  Words count by the level their author had when they reached the chat: words from someone at level 3 pause nothing, even if that person later drops to 2.
- **Two ways in.** `avec open` opens the canvas in your browser as its owner, with a link that works once, for a minute. The canvas beside a Claude chat is a viewer: it shows the canvas and takes comments, but answers nothing for you. Approvals, run requests, the first-build card, trusting a browser and sharing say "Answer this in your own browser."
- **The chat links by itself.** A Claude chat in an Avec project links by itself, and the chat you last typed in is the one that gets comments (a delivery already on its way finishes where it is). A run nobody types in (`claude -p`, a background session) never takes it, and a chat without Avec's commands holds it only while open: once it closes, or has been quiet for half an hour, any chat in the project gets comments again. `/avec-connect` switches at once; where the app has not loaded Avec's commands, `avec connect claude` run in the chat does the same, and doctor says so. Linking never lets paused comments go: `/avec-resume` or `avec resume` does. A recent Claude Code brings Avec's tools from the plugin itself; an older one loads them from the plugin's tool server, which needs a new chat.
- **What runs without asking.** Reading a comment thread and replying on the canvas run without Claude's permission prompt: they only read from and write to Avec, a reply is one line on a thread you can see, and one read allows one reply. Building and capturing always ask, since they run the project's own commands, and Avec still asks you before a build someone else requested. To have every Avec tool ask, turn off the plugin setting `quietTools`.
- **The status line** under the prompt always says where Avec stands in an Avec project, such as `Avec · main · linked · 2 comments waiting · screens updating`, or the one reason it is not working and what fixes it, such as `Avec · stopped · run avec start`, `Avec · in use by another chat · type /avec-connect` or `Avec · updated · open a new chat`. A chat whose app did not load Avec's commands is never told to type one: it says `send a message here to link`, `run avec connect claude here`, or, when comments are paused, `run avec resume`. Outside Avec's projects it says nothing.
- **Codex:** `avec setup codex` in the project; inside a Codex chat it links that chat, otherwise run `avec connect codex <chat-id>`. Trust Avec's hooks when Codex asks, then start a new chat or restart the app. In the Codex desktop app, automatic before and after pictures of a turn are not proven yet; comments and replies are.
- **Both:** `avec context <thread> --agent codex` (or `claude`) and `avec reply <thread> --agent codex --receipt <receipt> --status done --text "…"` work without waiting for the plugin's tools. Use the receipt from the read you acted on.
- `avec start`, `avec setup` and the one-line install have launchd keep Avec running: at login, and again if it stops unexpectedly. `avec stop` turns it off, at login too, until `avec start`. `avec status` says whether it is kept running. `--no-launch-agent` (setup) and `--no-keep-alive` (start) skip launchd.

Ask the agent to prepare stable accessibility identifiers, deterministic previews and `.avec/map.json`, following the canvas-ready skill. Then `avec capture` takes the first screens, in the simulator the project used last or the one that is booted (`avec capture <simulator-id>` picks another). `avec doctor` says what works and what to do next, and ends by checking the linked Claude chat answers.

Picking a take brings its files into your project only if nothing of yours would be lost; otherwise it names the files and changes nothing. `avec picks` lists the last ten picks, and `avec picks restore <time>` puts the files a pick changed back as they were, refusing if you changed any of them since. On your own canvas, the last pick shows a quiet line with Undo, which does the same, for as long as it is still safe.

**Sharing.** Click **Share → Share on avec.dev** in the project canvas when you want others to see it. Sharing sends the project's name and this Mac's name to avec.dev, where you sign in if needed and approve this Mac once. A link you just started from this Mac's canvas needs one click: with no shared project yet, one is made with your project's name, and one named after it is picked by itself. Any other link shows the full page, with the choice. Then **Copy invite link** gives you a link anyone you send it to can use to comment. The local canvas's Share pane links to the shared project; the shared canvas linking back to this Mac comes later.

## People and permissions

Each person has a level on each Mac: 1 comment, 2 prompt agents, 3 start processes, 4 approve tool use (the Mac's owner only).

- **Level 2 can ask an agent for work, within limits.** A turn woken by a comment edits only inside the project. When someone below level 3 asked, it may not change build files (the Xcode project, `package.json`, scripts, `.avec/map.json`), and anything that would run a build needs level 3 or the owner's approval. Tool approvals always stay with the owner.
- **The canvas beside a Claude chat counts as below level 3.** Comments and takes asked from it are written by Claude driving the canvas, even on your own Mac, and nothing proves they are yours: they guard the project as a friend's would, and their takes run with no shell, no hooks and no reads outside the take's folder. Ask from your own browser (`avec open`) when the request is yours.
- **Running someone else's build asks every time.** Pulling a teammate's build asks per build, in plain words: it runs their code on your Mac with your access. Say yes only when you know what changed.
- **Removing someone takes effect on every Mac.** Their pending comments are dropped and their access ends everywhere, not just on the canvas.
- **Sign out everywhere** in your account menu on avec.dev ends every signed-in browser of yours at once. Use it if you lose a device or think a sign-in leaked.

## Working together

1. Use canvas comments for precise visual feedback. Pin to an element and describe the intended result. Tag `@claude` or `@codex` once; subsequent replies go to that provider until you release the discussion.
2. Leave several comments if useful. Native delivery collects short bursts and keeps one canvas batch active per project. Comments arriving during the work remain pending. A reply acknowledges only the comments the agent read.
3. Keep chatting normally. Use the native chat for planning, code questions, private information and tool approvals. Canvas messages identify the author and screen and link back to the discussion. If requests conflict, the agent should ask rather than guess.
4. Review both the answer and the pictures. “Queued” means the chat has an inbox item; “Received” means it read context. Neither means the change is complete. Screen refresh has its own status, including failure. An unchanged view may reuse an earlier still when coverage shows its code did not change.
5. Stop the agent in its chat if needed. `avec pause codex` or `avec pause claude` pauses further canvas delivery; it cannot remove a message already submitted to the app. Claude’s native adapter also pauses on an observed interruption. Use `avec resume <agent>` after reviewing unfinished work. If the native app cannot report Stop, Avec does not pretend it observed it; the unfinished batch remains in the original chat.
6. Keep the Mac, daemon and linked chat available. Pending work survives daemon restarts. If delivery was interrupted at an uncertain point, inspect the chat before retrying. Do not resend the same request merely because a screenshot is still updating.

Linking both providers is supported, but their canvas batches run one at a time in a project. Avec cannot prevent direct chat commands or another terminal from editing that folder. Use separate Git worktrees for genuinely parallel edits.

## What Avec does not do

- A screenshot is a captured version, not proof that every screen or live device currently behaves that way. Review diffs, build and test as usual.
- Avec does not infer all app states. Maintain the screen map and deterministic preview fixtures as the app changes.
- Canvas comments cannot approve tools. Permissions remain with the Mac’s owner and the agent app.
- If you switch a Claude chat to auto while it is idle, Avec only learns of it at your next message, so leave a chat you want comments held from in its asking mode, or pause Avec for it.
- Native chat history and private planning are not copied into public canvas comments. Share deliberately.
- Git fallback detects quiet changes even without hooks and does not attribute them to an agent. A source change during a build prevents attaching its pictures to the wrong version.
- Native iOS and local web previews use different runtimes. See the native/web section below for web behavior and its shared-preview boundary. Real-phone capture remains separate work.
- Setup cannot bypass host trust prompts or promise every app supports plugin hot reload. CLI tools provide an immediate bridge while the app finishes loading the integration.

## Several projects on one Mac

Run `/avec` (or `avec open`) in each project. One Avec serves them all on port 4747; each command opens a URL with that project's stable `project` ID. Use `avec open --no-browser` to print the link without opening a tab. The local root page (`http://127.0.0.1:4747/?local`) lists your projects with an **Open in new tab** link. The back arrow beside the project name returns to that list.

The **Projects** homepage uses the same cards as the signed-in website, with screen previews and local branch names. It also includes the shared project linked to this Mac. **All shared projects** opens the website, where your signed-in account lists the other shared projects you can access. Localhost cannot read the website's sign-in cookie, so those other memberships are not automatically listed locally. **New project** on localhost takes you to the setup prompt for another checkout.

Keep as many project tabs open as you need. Each keeps its own project, versions, comments, agent subscriptions, viewport and panel settings. The tab title identifies the project and the canvas header shows its branch. Existing discussion links select the project they belong to. Closing a browser tab does not stop agents or queued work; `avec stop` stops Avec for every local project, until `avec start`.

Each project is its own git repository. A Claude chat in a git worktree of a project (as the desktop app makes for a session) shows on that project's canvas as a lane of its own, named by its branch, and under the project's card on the Projects page, never as a project of its own; its first build needs your yes only if it changed what the build runs. Claude and Codex links and pause/resume apply per project. Canvas work in one project does not block another project's agent queue.

For simultaneous live apps, assign a different simulator to each project with `avec capture <simulator-id>`. All live viewing and input addresses name the project. Projects can share a device for serialized captures, but live controls are unavailable while the device is assigned to multiple projects: use separate devices to avoid controlling another app. Builds and captures targeting one device queue together. Three canvas tabs alone do not require three booted simulators.

Sharing is scoped to the project open in the canvas. Click **Share → Share on avec.dev** and approve this Mac on avec.dev (see Sharing above). Avec links and syncs in the background without a restart. Other projects’ screenshots, comments and agent activity stay local. **Stop sharing** pauses uploads; already shared content remains on avec.dev. **Resume sharing** reuses the connection. Currently one project per local daemon can sync to a shared canvas at a time; other local tabs keep working. Older unscoped configurations require relinking explicitly. `avec share` in a checkout also scopes its link to that checkout.

## Native and web projects

Avec chooses the runtime per project. iOS uses the existing preview-host/simulator capture workflow. Web projects use the real development server, embedded as independent, scrollable pages. A mixed checkout can declare both in `.avec/map.json`.

For Next.js or Vite, `avec open` creates a starting web map if one does not exist and starts the preview. Next.js routes, generated pages, sitemaps and public navigation are discovered automatically. Your agent completes content catalogs and meaningful states such as leaderboard types and filters; you should not need to supply example URLs by hand. Existing screen IDs, names and custom recipes are preserved. The page-count menu has **Discover pages**, data checks, unresolved private/data-dependent routes and moved/deleted sources. Ask your agent to connect the project’s normal development backend and verify actual data, not just a running server. It can attach to your working localhost server or configure the same environment for a new one. Empty local Cloudflare databases are not the remote Cloudflare data. The map format and discovery exclusions are in `packages/plugin/skills/canvas-ready/web.md`. Commands are argument arrays; use an explicit unique local port. Omit the start command to attach to an already-running server.

Large catalogs use saved previews in the overview. Find a page with the screen-list filter and select **Open live**. Each canvas tab keeps at most three interactive pages; opening another pauses the least recently used page. Paused pages reload on reopening, so save unfinished form work first. Breakpoint changes and panning preserve a page while it remains live. Multiple canvas tabs each have their own three-page budget.

Dynamic routes are grouped into one screen per template: `/u/[username]` shows one profile, not every player on the leaderboard. Use **Template examples** in the screen-count menu, or the frame's example picker, to switch examples. Examples with open comments remain visible; links to other examples reveal the exact original screen. Existing comments and history are preserved. Agents can keep genuinely distinct screens separate with `webTemplate: false`.

Missing previews fill automatically in the background, four states at a time, prioritizing visible pages. The queue continues until each representative screen has previews; restarting resumes from saved successes. Failed pages show an error and wait for a retry or a new version, rather than being retried forever. **Capture all examples** additionally visits the alternative records. Captures publish progressively, and newer edits cancel obsolete work. Older previews stay visible while updating. Live browsing does not wait for snapshots.

- **Browse** interacts with the actual page: links, forms, scrolling and the app's hot reload.
- **Comment** selects a DOM element without activating it. Escape returns to Browse. Pins follow their elements as the page scrolls; their thread retains the route, actual viewport, selector and scroll position.
- Each frame has mobile/tablet/desktop presets, custom dimensions, reload and open-page controls. Breakpoints are CSS-pixel sizes, not physical device emulation. Runtime edits to a frame's dimensions are local preferences; the agent maintains the shared defaults in the map.
- **Snapshots** shows the saved stills for comparison; the version picker shows older captures. Live page state is not a historical artifact. Captures use a separate Chromium browser and optional deterministic setup steps, without the viewer's login/cookies.
- `avec web start|stop|status|discover` controls one project's preview. Stopping it stops a server started by Avec; it leaves an externally managed server running. `avec capture --web` retakes snapshots. First capture installs the pinned Chromium browser automatically; `avec web install` can prepare it ahead of time.

Claude and Codex use the same existing comment and chat paths on both platforms. The selected page's text is untrusted context. A reference snapshot may differ from a live interaction state; reproduce the route/viewport/selector supplied with the comment. No simulator is needed for web projects.

Live web embedding currently runs on the project owner's Mac. Shared canvases receive versioned screenshots and comments; remote interactive webpages are not relayed. Popups, third-party login and browser permissions remain browser-controlled. Local previews use separate ports (isolating local storage); cookies on the same loopback host can still overlap, so use distinct development cookie names across projects.

### Canvas organization

Hold **Space** while dragging or scrolling to move only the canvas, even over a scrollable saved screen or live webpage. Release it to interact with the screen again. Space still types normally in text fields. Double-click empty canvas background to toggle between **100%** and **zoom to fit**, using the same behavior as the zoom percentage button; double-clicking a screen keeps its existing frame-focus behavior.

The grid and navigator share named sections. Web sections follow discovered main navigation, then supporting pages, with legal, email and admin pages at the end. Route hierarchy, breadcrumbs and links from landing pages place details under their section. A sitemap supplies pages; its XML order is not treated as the site's navigation order.

Native sections use mapped flows and forward transitions, falling back to source folders/files. Keep the map's entry screens, tabs and flows accurate. Native navigation is inferred from that map; Avec does not automatically parse every Swift navigation implementation. Your agent can set each screen's optional `layout` metadata (`section`, `sectionOrder`, `order`, `parent`) to express the intended product structure on either platform.

Sections have a bounded grid of screens. Web states align desktop-to-mobile in columns and variants in rows; native states wrap at three columns. Search also matches section names. Changing All/Changed/Open filters keeps the remaining frames in place. Screen IDs and comment anchors stay unchanged. Changing the map's structure or frame dimensions can resize/reflow sections; this is automatic arrangement, not manually pinned coordinates.

### Scrollable web previews and comment context

Use **Viewport | Full page**, beside the zoom controls, to choose the display. Viewport keeps the organized grid with scrolling inside each screen. Full page lays captured pages in one horizontal row, aligned at the top, with each page's full saved height. Screen order and breakpoint grouping are retained. Pan the canvas to move along or down the pages; the zoom percentage toggles 100% and fit. Each project remembers its view and camera position. Native scrolling captures can expand too; ordinary native screenshots retain their original height.

Full page changes presentation, not the captured breakpoint. A below-fold comment keeps its original browser size and a scroll position that can be reopened in either view. Live pages open at their real viewport dimensions; pausing restores the expanded capture. Loose canvas notes, drawings and pasted images belong to their chosen layout. Only visible image bands load locally, including in the full-page overview. Captures still end at their saved limit.

**Overview** and **All screens** (O goes between them) are two levels. The overview shows each screen once, as its main state: the still, its name above it, what it holds in words ("3 states · 2 sub views", light and dark or another checkout's copy of a state count once) and the open threads inside. Its other stills are one or two sheets behind it. Click a stack, or Tab to it and press Return, to open it: its stills fan out from it, its own states first and each sub view below under its name, with "Overview / Screen" at the top. Esc or Overview goes back to where you were. What belongs to a screen comes from the screen map: a screen's sub views are those whose `layout.parent` names it, and on the web the pages below it by path and the examples of one template; the main state is the screen's first state. To change a stack, ask the agent to change the map. The level is remembered in this browser per project. A link to a still or comment opens its stack; a link to a note in empty space shows all screens for it ("Overview / All screens"), and Esc goes back.

Web stills are captured at **2× Retina density**: a 1280 CSS-pixel viewport saves 2560 image pixels across. Frame size, scrolling and comment positions remain in CSS pixels. Existing 1× previews stay visible until replaced by the background queue. This uses four times the image pixels during capture; local viewing still selects appropriate overview sizes and loads only nearby image bands. Historical comment references keep their original image.

Web previews save the page at each mapped viewport and scroll inside the frame without running the site. Local previews request only nearby image bands. Old viewport-only captures are replaced automatically in the normal background queue. Pages stop at 16,000 pixels, with an end marker; lazy-loading is warmed with a bounded scroll pass. Infinite feeds and nested scroll regions still need the live page.

Zoomed-out frames use tiny previews of their current scroll position. Zooming in loads Retina detail for the visible area plus a small scroll buffer; the rest of the page stays unloaded. Frames outside the browser viewport release their image work. Existing pixels remain visible while sharper replacements decode, and the page under your pointer or opened comment gets priority. New captures also prepare small overview copies. Missing captures still need the background capture queue to finish.

Changing a breakpoint or entering custom dimensions opens the live page so its CSS can reflow. Pausing returns to the saved viewport; a bitmap cannot reflow. Comments preserve the actual width, height, page, scroll position and version at selection time. Opening a comment restores that context. A saved-preview comment retains its exact historical image, including through configured still-retention cleanup. Live comments record context but do not claim to capture transient form or application state. Claude and Codex receive the same context through `read_comment_context`.

## Hot reload

Hot reload is on for every project by default. After a turn, an iOS project's preview host loads the changed Swift files in place, about 2 seconds a change, instead of building again; a web project's pages that you have in view stay open, take the dev server's own update and are shot without loading again.

- A change that cannot be reloaded (a new file, a stored property added, a project setting, more than six files since the last build, a reload over 5 seconds) builds as before. The log says why.
- If a reload ever stops the preview host, that project builds every change until Avec starts again, and the canvas offers to restart its simulator. Other projects keep reloading.
- Nothing reloads while a project is guarded: it builds and runs only from Avec's approved copy.
- To turn it off for one project, set it to `false` under `hotReload` in `settings.json` in Avec's data folder (`~/Library/Application Support/Avec`), by lane id, then restart Avec:

  ```json
  { "hotReload": { "lane_2a311afaeb8c444c": false } }
  ```

## Light, dark and inspecting saved pages

Use **Light | Dark | Both** beside the zoom controls. These show real captured appearances, including native previews and web pages. Both places the variants together; your project remembers the choice. Existing light-only native screenshots need another capture before dark images appear. New web captures fill both variants automatically in the background.

Choose **Inspect elements** (I) to select an element on a saved screenshot immediately. Hover to see its bounds; click to comment; use the hierarchy buttons to select the containing cell, row, section or component. This works below the fold and in Full page mode. Comments retain appearance, breakpoint, position and their saved reference image. Hold Space to pan as usual.

Your agent can add `data-avec-component` and `data-avec-source` to identify web components precisely, and accessibility identifiers to native views. Avec knows the structure captured with the image: it cannot inspect children inside an opaque canvas, grouped native accessibility element or unrendered virtualized content. Older screenshots gain richer inspection on their next capture. For custom theme engines or apps with a fixed appearance, see [appearance setup](build/W9-appearance-inspection.md).
