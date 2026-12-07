# Avec

A self-run, multiplayer canvas where every git branch of an app is a living lane with its own coding agent and its own running app, so a few friends can see, run, comment on and steer each other's work in real time.

"Avec" is French for "with". Planned addresses: `avec.dev` and `avec.sh`.

## Multiple local projects

Run `/avec` in a Claude chat (or `avec open`) in each project to open its own canvas tab. All projects share one Avec on this Mac; `http://127.0.0.1:4747/?local` is the project picker. Each project has its own URL, comments, agent chats and view settings. Use different simulators for simultaneous live apps. See [the usage guide](docs/USING-AVEC.md#several-projects-on-one-mac).

## Native and web

Projects can use native iOS previews/simulator captures, live web pages, or both. For web, `avec open` starts a per-project preview: browse and scroll real pages, switch breakpoints, and select DOM elements in Comment mode. Saved screenshots supply history and comparisons. Next.js pages are discovered automatically; Vite gets a starter map and other frameworks use explicit recipes. Large catalogs use saved previews, up to three live pages per tab, and bounded on-demand snapshots. See [catalog performance and coverage](docs/build/W2-web-catalogs.md).

See [the web workflow](packages/plugin/skills/canvas-ready/web.md) and [implementation and verification](docs/build/W1-web-frames.md). Live web frames are local; shared canvases retain screenshot previews.

## Status

Version 0.5.0 (December 2026). The local canvas works end to end on one Mac: real screens of an iOS app or a website that update after every agent turn, where a comment pinned to an element reaches the Claude or Codex chat and comes back as a one-line reply with before and after. Sharing on avec.dev and simulator capture work.

0.5.0 makes setup one line and `/avec`, keeps the Claude chat and the canvas in step (a held stream instead of a poll, a status line, Avec's tool calls as one quiet line, the chat you last typed in gets comments), makes every new project's first build wait for its owner's yes, opens the canvas beside the chat as a viewer that cannot answer for its owner, and lets Avec update itself once versions are signed. What is unproven is tracked in [docs/OPEN.md](docs/OPEN.md).

## Run it

Follow [docs/SETUP.md](docs/SETUP.md). In short, on a Mac with Claude Code or Codex signed in:

1. `curl -fsSL https://github.com/ocho-git/avec/releases/latest/download/install.sh | sh`
2. Open your app's project in Claude and type `/avec` (where your Claude app has no `/avec`, run `avec setup claude` in the project). For Codex: `avec setup codex` in the project.
3. Say yes to the project's first build on the canvas. `avec doctor` says what is missing.

Avec updates itself once versions are signed; see [Updating](docs/SETUP.md#updating).

Contributors run it from a clone instead: `npm ci && npm run build -w @avec/canvas`, then `npx --prefix <path to avec> avec …`. `npm test` and `npm run typecheck` check the code. Hosting shared canvases yourself: [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md).

## Claude and Codex

People: start with [Using Avec](docs/USING-AVEC.md). Agents setting up Avec for an app: follow [docs/SETUP.md](docs/SETUP.md).

Both agents share the same canvas workflow: one circle per provider, readable feedback, short burst batching, exact comment receipts, pause/resume, and separate screen-refresh status. Planning and approving tools stay in the same native chat. Private messages stay out of the shared canvas log.

`avec doctor` checks the project, chat binding, screen map, captures and comment round trip, and this Mac's Claude Code, Codex, plugin and Xcode versions. `avec context` and `avec reply` work before a newly installed plugin has loaded.

Build a release archive with `node scripts/package-release.mjs`. It includes Node, the pinned Codex 0.169.1 runtime and the built canvas. Nothing is published by this command.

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

## Licence and credits

Avec is MIT licensed: see [LICENSE](LICENSE).

Credits: the canvas uses the [Inter](https://rsms.me/inter/) typeface by Rasmus Andersson, under the SIL Open Font License (`packages/canvas/src/fonts/Inter-OFL.txt`).
