# Avec

A self-run, multiplayer canvas where every git branch of an app is a living lane with its own coding agent and its own running app, so a few friends can see, run, comment on and steer each other's work in real time.

"Avec" is French for "with". Planned addresses: `avec.dev` and `avec.sh`.

## Multiple local projects

Run `avec open` in each checkout to open its own canvas tab. All projects share one localhost daemon; `http://127.0.0.1:4747/?local` is the project picker. Each project has its own URL, comments, agent chats and view settings. Use different simulators for simultaneous live apps. See [the usage guide](docs/USING-AVEC.md#several-projects-on-one-mac).

## Native and web

Projects can use native iOS previews/simulator captures, live web pages, or both. For web, `avec open` starts a per-project preview: browse and scroll real pages, switch breakpoints, and select DOM elements in Comment mode. Saved screenshots supply history and comparisons. Next.js pages are discovered automatically; Vite gets a starter map and other frameworks use explicit recipes. Large catalogs use saved previews, up to three live pages per tab, and bounded on-demand snapshots. See [catalog performance and coverage](docs/build/W2-web-catalogs.md).

See [the web workflow](packages/plugin/skills/canvas-ready/web.md) and [implementation and verification](docs/build/W1-web-frames.md). Live web frames are local; shared canvases retain screenshot previews.

## Status

Planning and six spikes are done. Step 2 of the build order, the local canvas, works end to end on one Mac: a canvas of real stills of an iOS app that updates after every agent turn, where a comment pinned to an element wakes Claude Code and comes back as a one-line reply with before and after.

Sharing and simulator capture are implemented. Current acceptance boundaries are tracked in [docs/OPEN.md](docs/OPEN.md).

## Run it

Needs Node 26, Xcode for iOS captures, and a Claude Code or Codex login. In a checkout of this repo:

```bash
npm install && npm run build -w @avec/canvas
```

Then, in the checkout of the app (it needs an `.avec/map.json`; the agent writes it, see `packages/plugin/skills/canvas-ready/SKILL.md`):

```bash
npx --prefix /path/to/avec avec                             # start the daemon, make this checkout a lane
npx --prefix /path/to/avec avec capture <simulator UDID>    # build the app and take every still
claude --plugin-dir /path/to/avec/packages/plugin           # the lane's agent
```

The canvas is at `http://127.0.0.1:4747`. `npm test` and `npm run typecheck` check the code.

## Claude and Codex

**Agents setting up Avec for an app: follow [docs/SETUP.md](docs/SETUP.md).**

People: start with [Using Avec](docs/USING-AVEC.md). In your app’s checkout, run `avec setup claude` or `avec setup codex`. Setup installs the plugin and registers the checkout. Codex setup run from a chat links that exact chat automatically. In Claude, reload the plugin and use `/avec-connect`.

Native chats share the same canvas workflow: one circle per provider, readable feedback, short burst batching, exact comment receipts, pause/resume, and separate screen-refresh status. Continue planning and approving tools in the same native chat. Private messages stay out of the shared canvas log. Unlinked Codex lanes retain the managed sidebar conversation; linking is an explicit switch.

`avec doctor` checks the project, chat binding, screen map, captures and comment round trip. CLI `avec context` and `avec reply` work before a newly installed MCP server has loaded. Host trust prompts and plugin reload limitations remain visible; setup does not claim every existing chat can reload without a restart.

Build a self-contained macOS archive with `node scripts/package-release.mjs`. Install it with `sh scripts/install-release.sh /path/to/archive.tar.gz`. The archive includes Node, the pinned Codex 0.169.1 runtime and the built canvas. Nothing is published by these commands.

Implementation and measured boundaries: [Claude and Codex in Avec](docs/build/C1-codex.md).

## Where to start

| File | What it is |
| --- | --- |
| [docs/HANDOFF.md](docs/HANDOFF.md) | Start here: state of the project, decisions, what to do next |
| [docs/PLAN.md](docs/PLAN.md) | The full plan, section by section |
| [docs/build/](docs/build/) | One note per milestone of what was built: what works, what was measured, what was found |
| [docs/spikes/](docs/spikes/) | The six spikes and their results |
| [docs/research/](docs/research/) | What the research found, with sources and what was verified |
| [CLAUDE.md](CLAUDE.md) | How to work in this repo, for coding agents |

The living version of the plan is at https://claude.ai/artifact/W63yFRMJ6ErQu266vxEpJ4 (private to its owner unless shared).
