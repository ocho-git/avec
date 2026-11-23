# Avec

A self-run, multiplayer canvas where every git branch of an app is a living lane with its own coding agent and its own running app, so a few friends can see, run, comment on and steer each other's work in real time.

"Avec" is French for "with". Planned addresses: `avec.dev` and `avec.sh`.

## Status

Planning and six spikes are done. Step 2 of the build order, the local canvas, works end to end on one Mac: a canvas of real stills of an iOS app that updates after every agent turn, where a comment pinned to an element wakes Claude Code and comes back as a one-line reply with before and after.

Not built yet: live frames (step 3), sharing through Cloudflare (step 4), and everything after.

## Run it

Needs Node 26, Xcode and Claude Code. In a checkout of this repo:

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
