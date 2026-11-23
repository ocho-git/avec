# M5: pins, comments and replies

**Done.** The whole loop ran by itself on zwaailicht. 23 November 2026.

## What exists

| Piece | Where |
| --- | --- |
| Comment on an element, a whole frame, or empty canvas space; pins on every frame that shows the screen; thread panel; composer that says who will read it | `packages/canvas/src/ui/` and `src/model/threads.ts` (built by the canvas session) |
| States of a tagged comment: waiting for the agent, the agent has it, replied with a status | canvas, from `state.delivered` and the reply |
| Proof on a reply: the changed stills of the version made in the reply's turn | canvas, `versionForReply` |
| Resolve and reopen; a reopened thread's note goes back to the agent, tagged or not | canvas; `Lanes.waitingFor` in `packages/daemon/src/lanes.ts` |
| Routing, delivery, the one-line reply tool, context with pictures | `packages/daemon/src/lanes.ts`, `packages/plugin/bin/tools.mjs` (M1) |
| Pictures for the agent inside the lane's own folder | `.avec/context/` in the checkout, git-ignored through `.avec/.gitignore` |
| Plugin marketplace file, so the plugin can be installed and not only loaded with a flag | `.claude-plugin/marketplace.json` (validates; installing it has not been tried) |

## The loop, run for real

Lane: the zwaailicht worktree on branch `avec/canvas`. Agent: Claude Code (Sonnet) in a terminal, idle, loaded with the plugin, in accept-edits mode with the plugin's two tools allowed.

A comment pinned to the element `Menu.sirenTile` on the Menu screen: "@claude change this tile's subtitle from 'Wat reed er net langs' to 'Wat reed er zojuist langs'."

| Moment | Time after the comment |
| --- | --- |
| Handed to the idle session | 1 ms |
| Turn started | 54 ms |
| File edited (`ios/Zwaailicht/Views/NearbySheet.swift`) | 12.3 s |
| Reply posted: "Changed subtitle from "Wat reed er net langs" to "Wat reed er zojuist langs" in NearbySheet.swift." with status done | 16.5 s |
| Version 2 created | 20.2 s |

The change in the lane is exactly the one line asked for.

The canvas side of the same loop (waiting, has it, done, proof filling in, resolve, reopen) was tested by the canvas session against a real daemon with a stand-in agent, at desktop and phone width in both themes.

## What went wrong, and what it showed

- **The first attempt stalled at a permission prompt.** The screenshot and the crop of the element were in Avec's data folder, outside the lane, so Claude Code asked its owner before reading them. A session woken by a comment has nobody at the keyboard. The pictures now go into the lane's own `.avec/context/`. Tested.
- **The re-capture after the turn failed**, because the simulator had been shut down overnight and the app was installed before the simulator was booted. Fixed: the simulator is made ready first. The stills for version 2 were then taken with `avec capture`.
- **`.avec/.gitignore` showed up in version 2 as a file "found by git"**, because the daemon created it during the turn. Fixed: it is now created when the lane is registered, before the first version.

## The same loop, with nothing done by hand

Run again after the fixes above and after zwaailicht got its fixable clock. Same comment, same idle agent.

| Moment | Time after the comment |
| --- | --- |
| Turn started | 63 ms |
| File edited | 10.6 s |
| Reply posted: "Changed subtitle to "Wat reed er zojuist langs" in NearbySheet.swift:278." with status done | 12.7 s |
| Version 4 created | 14.3 s |
| Last of 25 re-captured stills in the log | 99 s |

The daemon retook only what the changed file can touch: the 8 preview states of the two screens in `NearbySheet.swift`, and the 17 flow steps that pass through them.

**The before and after is exact on previews.** Of the 8 preview stills, the 3 Menu states are marked changed, each with one box on the subtitle (0.083% of pixels). The 5 nearby-list states are marked the same. The reply links to version 4, so the canvas shows those three compares as its proof.

All 17 flow stills are marked changed by 0.01% to 0.6%. That is the live app (the location dot, ticking minutes), and the canvas shows them quietly as "Re-captured".

The comment was sent the way the canvas sends it, over the daemon's WebSocket, by a script. Typing it in the canvas page itself was tested by the canvas session with a stand-in agent, not in this run.

## Not done

- Installing the plugin from the marketplace file and the desktop app's menu. Until then it is loaded with `--plugin-dir`.
- The owner allowing the plugin's two tools once. The test passed `--allowedTools`.
- Notifications for `@name` tags (step 4), and permissions (who may tag the agent): in private mode there is one person.
- Editing or deleting a comment: there is no op for it.
