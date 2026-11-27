# Setting up Avec: for the agent

You are a coding agent (Claude Code or Codex) and someone asked you to set up Avec for the app in this checkout. This page is the whole job. Work through it in order, do what you can yourself, and stop to ask before anything that needs the person (signing in, approving a tool, choosing a simulator).

## 1. Install Avec, or use the one that is there

- If `avec` is on the path, use it.
- Otherwise clone the private repository `ocho-git/avec` next to the app (the person needs access), then in it: `npm ci && npm run build -w @avec/canvas` (Node 26+). Run the CLI as `node <avec>/packages/cli/src/main.ts`.

## 2. Connect this app and this chat

In the app's checkout:

- `avec setup claude` or `avec setup codex`, for the agent you are. It registers the project, starts Avec and installs the plugin.
- Connect this chat: Codex links itself when setup runs inside the chat; in Claude, ask the person to type `/reload-plugins` and then `/avec-connect` here.
- If the plugin's tools have not loaded yet, `avec context` and `avec reply` on the command line do the same.

## 3. Make the app's screens capturable

Follow the guide for the app's platform. A project can have both.

| The app is | Follow |
| --- | --- |
| iOS (SwiftUI, Xcode project) | [`packages/plugin/skills/canvas-ready/SKILL.md`](../packages/plugin/skills/canvas-ready/SKILL.md) |
| A website (Next.js, Vite, other) | [`packages/plugin/skills/canvas-ready/web.md`](../packages/plugin/skills/canvas-ready/web.md) |

Both end in an `.avec/map.json` and stable element identifiers.

## 4. Check it works

- `avec doctor` reports the project, the linked chat, the map, the stills and a comment round trip, each on its own.
- Take the first stills (`avec capture <simulator-id>` for iOS; the live preview for web).
- Ask the person to leave one comment on a screen tagged `@claude` or `@codex`, and answer it, so a round trip is seen for real.

## 5. Report

In a few lines: which checks passed, which did not, and what is left for the person. Installation alone is not a pass.

More on everyday use (comments, batching, pausing, several projects): [USING-AVEC.md](USING-AVEC.md).
