# Waiting for you

On a Mac's own home page, above the projects: one list of everything waiting on its owner, across projects. Each item
is the project's name (a link to its canvas) over a card in the hold card's own shape and words, with its answers.
When nothing waits, the page shows nothing at all: no heading, no empty state.

What it lists, in this order:

1. **Changes that ask**: someone's change held for your yes, a first build, a worktree new to Avec. The very card the
   project's canvas shows (`model/hold.ts`), with the same answers.
2. **A chat's tool waiting for approval**: the request's own title, "Codex waits for your approval", Deny and Allow once.
3. **Quiet cards**: a change you said no to, a yes waiting for a chat to finish, a yes the Mac has not taken.
4. **A Claude chat not reporting**: "Claude is not reporting from this project.", with Fix (installs or updates the plugin).

Owner only: the Mac's own page with the owner's cookie. Retired projects and other people's Macs are left out. The list
is worked out in `packages/canvas/src/model/waiting.ts` and tested in `packages/canvas/test/waiting.test.ts`.

Rendered with `node packages/daemon/e2e/waiting-shots.ts` (a throwaway daemon and scratch projects; the approval and the
chat not reporting are added to the page's socket in the daemon's own message shapes):

- `01-nothing-waiting.png`: nothing above the projects.
- `02-one-change.png`, `03-first-build.png`, `04-tool-approval.png`, `05-chat-not-reporting.png`: one of each.
- `06-everything.png`: all of them at once, asking ones first.
- `07-everything-390-wide.png`: the same on a narrow window.
