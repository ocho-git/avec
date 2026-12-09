# Setting up Avec

For a person, or for a coding agent (Claude Code or Codex) asked to set up Avec for the app in this project. Work through it in order. An agent does what it can itself and stops to ask before anything that needs the person: signing in, trusting hooks, approving a tool, choosing a simulator, saying yes to a project's first build.

## What you need

- A Mac (macOS).
- The app in a git repository, and git with `user.name` and `user.email` set (`git config --global user.name`).
- For iOS apps: Xcode, opened once, and its Command Line Tools (`xcode-select --install`).
- For websites: run `avec web install` once after installing Avec. It fetches the browser Avec takes pages with.
- Claude Code, Codex, or both, installed and signed in.

## 1. Install Avec

In a terminal:

```bash
curl -fsSL https://github.com/ocho-git/avec/releases/latest/download/install.sh | sh
```

It downloads the newest version for this Mac, checks the download before running anything, installs it in `~/.local/share/avec`, adds it to your PATH (two lines marked `# Avec` in `~/.zshrc`), starts Avec at login and installs the Claude plugin. It says each of these as it does it, with how to undo it. Then open a new terminal.

To install by hand instead: from [Releases](https://github.com/ocho-git/avec/releases), download three files into one folder: `avec-<version>-darwin-arm64.tar.gz` (or `-x64` on an Intel Mac), the `.sha256` file beside it, and `install-release.sh`. Then:

```bash
sh install-release.sh avec-<version>-darwin-arm64.tar.gz
export PATH="$HOME/.local/share/avec/bin:$PATH"     # also add this line to ~/.zshrc
avec setup claude --no-project
```

The archive brings its own Node and the Codex runtime Avec is built for. Installing a newer archive switches to it in one step and keeps the one before for `avec rollback`.

### From source (for contributors)

Needs Node 26 or newer.

```bash
git clone https://github.com/ocho-git/avec
cd avec && npm ci && npm run build -w @avec/canvas
```

Then run every command below as `npx --prefix <path to avec> avec …` instead of `avec …`.

## 2. Add the project

- **Claude Code:** open a chat in the app's project and type `/avec`. It starts Avec if needed, adds the project and opens its canvas: beside the chat in the desktop app's Browser pane, or in your browser. The chat links by itself, and the chat you last typed in is the one that gets comments. An older Claude Code needs a new chat before Avec's tools appear. Where the app has no `/avec` (a Claude Code before 2.1.287, or before 2.1.286 in the desktop app, or mods refused by managed settings), use `avec setup claude` below: the chat still links when you send it a message.
- **Codex:** in the project, run `avec setup codex`. Setup run inside a Codex chat links that chat; otherwise run `avec connect codex <chat-id>`. Trust Avec's hooks when Codex asks, then start a new chat or restart the app; the hooks don't fire in a chat that was open before.
- From a terminal, `avec setup claude` (or `codex`) in the project does the same as `/avec` and also starts Avec at login (`--no-launch-agent` skips that). Running it again repairs it.
- Until the plugin's tools load, `avec context` and `avec reply` on the command line do the same.

**A new project's first build waits for your yes.** Its `.avec/map.json` holds build commands, and a project you just cloned could hold anything. So the first build of every project Avec has not built before waits until you say yes on the card on the canvas, in your own browser. A git worktree of a project you already allowed (as the Claude desktop app makes for each session) needs no card of its own while everything that decides what its build runs is as it was where the worktree began ([USING-AVEC.md](USING-AVEC.md) lists what that covers). Change one of those and the card comes back; Avec checks again before every build. `/avec`, `avec open`, `avec capture` and the agent's build and capture tools all say so and wait; none of them can say yes for you, and the canvas beside the chat cannot either.

`avec start` hands Avec to launchd: a LaunchAgent (`~/Library/LaunchAgents/dev.avec.daemon.plist`) starts it at login and again if it stops unexpectedly, 10 s later, and longer (up to 5 minutes) if it keeps failing. It logs to Avec's `daemon.log`. It runs a release by its `current` link, so an update or rollback leaves it pointing at the right version; from source it runs that checkout's CLI with the Node `avec start` ran with. `avec status` says whether it is kept running. `avec stop` stops Avec and removes the LaunchAgent: off, at login too, until `avec start`. `avec start --no-keep-alive` starts it once without launchd.

If Avec is not running when you open a Claude chat in one of its projects, the plugin starts it: through the LaunchAgent if there is one, otherwise the install in `~/.local/share/avec`, without setting launchd up. It tries at most once a minute, only in projects Avec already knows, and never after `avec stop`: a stop on purpose lasts until `avec start` (or any command that starts Avec). An update holds it the same way while it runs.

**Not proven yet:** in the Codex desktop app, comments and replies work, but automatic before and after pictures of a turn have not been seen working. Use `avec capture` to refresh them by hand.

## 3. Make the app's screens capturable

Ask the agent to follow the guide for the app's platform. A project can have both.

| The app is | Follow |
| --- | --- |
| iOS (SwiftUI, Xcode project) | [`packages/plugin/skills/canvas-ready/SKILL.md`](../packages/plugin/skills/canvas-ready/SKILL.md) |
| A website (Next.js, Vite, other) | [`packages/plugin/skills/canvas-ready/web.md`](../packages/plugin/skills/canvas-ready/web.md) |

Both end in an `.avec/map.json` and stable element identifiers.

## 4. Open the canvas and check it works

- `avec open` opens the canvas in your browser with a link that signs this browser in as the owner. The link works once, for a minute, and never carries the owner key. Run it again for a new tab or another browser.
- The canvas `/avec` opens beside a Claude chat is a viewer: it shows the canvas and takes comments, but answers nothing for you (tool approvals, run requests, the first-build card, trusting a browser, sharing). Those say "Answer this in your own browser."
- Take the first screens: `avec capture` for iOS (the simulator the project used last, else the booted one; `avec capture <simulator-id>` picks another; Avec makes its own simulator of that kind and leaves yours alone); web pages appear on their own once the first build is allowed.
- `avec doctor` checks the project, the map and the screens, then this Mac: Claude Code and its version, the plugin in Claude and in Codex, the Codex versions, and Xcode with a simulator. Each line is ok, or says what to do. Last, Avec pings the linked Claude chat and waits up to 10 s for its answer; when that comes back and the checks pass, doctor says Working.
- Leave one comment on a screen tagged `@claude` or `@codex` and let the agent answer it, so a round trip is seen for real.

## Updating

Avec looks for a newer version once a day and says so in `avec status`, `avec open`, `avec doctor` and on the canvas. An installed Avec updates itself when no turn or capture is running: it downloads the new version, checks the download and that Avec signed it, keeps the version before, and restarts. If the new version does not start, Avec goes back to the one before by itself and says so. `avec rollback` goes back one version, and that version is not installed again by itself. Until versions are signed (`docs/RELEASING.md`), Avec only says a newer one is out, and `avec update` installs it.

```bash
avec update --check    # only report
avec update            # download, check it, install, restart Avec and update the plugins
avec update --off      # stop the updates Avec makes by itself (--on starts them again)
avec rollback          # back to the version before
```

Then open a new Claude chat to use the new plugin; the status line says "Avec · updated · open a new chat" until you do. Avec run from its source never updates itself: `avec update` says to `git pull`, `npm install`, `avec stop` and `avec start`. Set `AVEC_NO_UPDATE_CHECK=1` to turn the daily check off.

## 5. Report (agents)

In a few lines: which checks passed, which did not, and what is left for the person. Installing alone is not a pass.

Everyday use (comments, permissions, sharing, several projects): [USING-AVEC.md](USING-AVEC.md).
