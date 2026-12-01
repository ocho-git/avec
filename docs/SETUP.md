# Setting up Avec

For a person, or for a coding agent (Claude Code or Codex) asked to set up Avec for the app in this checkout. Work through it in order. An agent does what it can itself and stops to ask before anything that needs the person: signing in, trusting hooks, approving a tool, choosing a simulator.

## What you need

- A Mac (macOS).
- The app in a git checkout, and git with `user.name` and `user.email` set (`git config --global user.name`).
- For iOS apps: Xcode, opened once, and its Command Line Tools (`xcode-select --install`). Find a simulator with `xcrun simctl list devices`; its id is the long code in brackets.
- For websites: run `avec web install` once after installing Avec. It fetches the browser Avec captures pages with.
- Claude Code, Codex, or both, installed and signed in.

## 1. Install Avec

In a terminal:

```bash
curl -fsSL https://github.com/ocho-git/avec/releases/latest/download/install.sh | sh
```

It downloads the newest version for this Mac, checks the download before running anything, installs it in `~/.local/share/avec`, adds it to your PATH (two lines in `~/.zshrc`), starts Avec at login and installs the Claude plugin, and says each of these as it does it, with how to undo it. Then open your app's project in Claude and type `/avec`: it adds the project and opens its canvas.

To install by hand instead: from [Releases](https://github.com/ocho-git/avec/releases), download three files into one folder: `avec-<version>-darwin-arm64.tar.gz` (or `-x64` on an Intel Mac), the `.sha256` file beside it, and `install-release.sh`. Then:

```bash
sh install-release.sh avec-<version>-darwin-arm64.tar.gz
export PATH="$HOME/.local/share/avec/bin:$PATH"     # also add this line to ~/.zshrc
avec --help
```

The archive brings its own Node and the Codex runtime Avec is built for. It installs to `~/.local/share/avec`; installing a newer archive switches to it in one step.

### From source (for contributors)

Needs Node 26 or newer.

```bash
git clone https://github.com/ocho-git/avec
cd avec && npm ci && npm run build -w @avec/canvas
```

Then run every command below as `npx --prefix <path to avec> avec …` instead of `avec …`.

## 2. Connect the app and your agent

In the app's checkout:

```bash
avec setup claude     # or: avec setup codex
```

Setup registers the checkout, starts Avec and installs the plugin. It also installs a LaunchAgent so Avec keeps running after a restart; add `--no-launch-agent` to skip that, and use `avec start` and `avec stop` yourself. Running setup again repairs it.

If Avec is not running when you open a Claude chat in one of its projects, the plugin starts it: through the LaunchAgent if setup installed one, otherwise the install in `~/.local/share/avec`. It tries at most once a minute, only in projects Avec already knows, and never after `avec stop`: a stop on purpose lasts until `avec start` (or any command that starts Avec). `avec update` holds it the same way while it runs.

- **Claude Code:** open a chat in the project and type `/avec`. The chat links by itself; an older Claude Code needs a new chat before Avec's tools appear.
- **Codex:** setup run inside a Codex chat links that chat. Otherwise run `avec connect codex <chat-id>`. In the Codex app, trust Avec's hooks when Codex asks, then start a new chat or restart the app; the hooks don't fire in a chat that was open before.
- Until the plugin's tools load, `avec context` and `avec reply` on the command line do the same.

**Not proven yet:** in the Codex desktop app, comments and replies work, but automatic before and after pictures of a turn have not been seen working. Use `avec capture` to refresh the pictures by hand.

## 3. Make the app's screens capturable

Ask the agent to follow the guide for the app's platform. A project can have both.

| The app is | Follow |
| --- | --- |
| iOS (SwiftUI, Xcode project) | [`packages/plugin/skills/canvas-ready/SKILL.md`](../packages/plugin/skills/canvas-ready/SKILL.md) |
| A website (Next.js, Vite, other) | [`packages/plugin/skills/canvas-ready/web.md`](../packages/plugin/skills/canvas-ready/web.md) |

Both end in an `.avec/map.json` and stable element identifiers.

## 4. Open the canvas and check it works

- `avec open` opens the canvas in your browser with a link that signs this browser in as the owner. The link works once, for a minute, and never carries the owner key. Run it again for a new tab or another browser.
- Take the first pictures: `avec capture` for iOS (the simulator the checkout used last, else the booted one; `avec capture <simulator-id>` picks another); web pages appear on their own.
- `avec doctor` checks the project, the linked chat, the map, the pictures and a comment round trip, then this Mac: Claude Code and its version, the plugin in Claude and in Codex, the Codex versions, and Xcode with a simulator. Each line is ok, or says what to do. Last, Avec pings the linked Claude chat and waits up to 10 s for its answer; when that comes back and the checks pass, doctor says Working.
- Leave one comment on a screen tagged `@claude` or `@codex` and let the agent answer it, so a round trip is seen for real.

## Updating

Avec looks for a newer version once a day and says so in `avec status`, `avec open`, `avec doctor` and on the canvas. An installed Avec then updates itself when nothing is running (no reply being written, no capture, no build): it downloads the new version, checks the download and that Avec signed it, keeps the version before, and restarts. If the new version does not start, Avec goes back to the one before by itself and says so. `avec rollback` goes back one version, and that version is not installed again by itself. Until versions are signed, Avec only says a newer one is out, and `avec update` installs it. `avec update --off` stops the updates it makes by itself; `avec update --on` starts them again; `avec update` installs a new version at once. Avec run from its source never updates itself: it says to `git pull`.

```bash
avec update --check    # only report
avec update            # download, check its SHA-256, install, restart Avec and update the plugins
```

Then open a new Claude chat to use the new plugin. In a source checkout, `avec update` only says to `git pull`, `npm install`, `avec stop` and `avec start`. Set `AVEC_NO_UPDATE_CHECK=1` to turn the daily check off.

## 5. Report (agents)

In a few lines: which checks passed, which did not, and what is left for the person. Installing alone is not a pass.

Everyday use (comments, permissions, sharing, several projects): [USING-AVEC.md](USING-AVEC.md).
