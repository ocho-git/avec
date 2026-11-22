# Avec: hand-off

Written 22 November 2026, at the end of the planning conversation. Read this first.

## What Avec is

A self-run, multiplayer canvas where every git branch of an app is a living lane with its own coding agent and its own running app, so a few friends can see, run, comment on and steer each other's work in real time.

## Where things stand

- **Planning is finished.** Every open choice in the plan has been decided.
- **Nothing is built.** No code, no installs, no accounts created.
- **This folder holds documents only.** It is not a git repository yet.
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

Worth adding if time allows:

- Two people's agent logins on one Mac (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`).
- Hot reload with InjectionNext on edits made by an agent, timed.

After the spikes, follow the build order in `docs/PLAN.md`. Steps 2 to 7 together are the first version to show people.

## Estimates and untested claims

Do not rely on these until a spike confirms them.

- Stream delay of 60 to 150 ms through a Tunnel.
- Hot reload at 1 to 3 seconds; rebuild and relaunch at 10 to 30 seconds.
- Pulling a simulator build onto another Mac works as described.
- A comment can wake an idle session in the desktop app (it does in the terminal, per Twombly's plugin).
- Two agent logins can coexist on one Mac.
- Universal links behave in TestFlight builds.
- Codex hooks fire when Codex is driven through its app server.
- TestFlight screenshots can be matched to screens by time.
- Glass effects render in snapshot stills on iOS 26 and later.
- Email sending and receiving on Cloudflare (not researched at all).
- Simulator memory and timing were measured on an M4 Max.

## Testbeds

- **iOS:** zwaailicht, at `/Users/jipvandervelde/Developer/zwaailicht`.
- **Web:** the sudokuadaycom website, at `/Users/jipvandervelde/Documents/GitHub/sudokuadaycom` (confirmed by Jip; not the `sudokuaday.com` folder beside it).

## Open items for Jip

- A package name and a GitHub organisation, since `avec` is taken on both.
- Whether to rename the living plan document, whose title still says "Shared agent canvas".
- Whether this folder should become a git repository now.

## Things learned the hard way in planning

- Jip does not want competitor or positioning talk, or licensing caveats. He wants the ambitious version and short answers.
- Names: he rejected compound and cute names outright. The bar is a short, plain, calm word.
- Domain lookups: a registry "no record" answer does not mean free. `along.sh` was blocked by a brand-protection service and only whois showed it.
