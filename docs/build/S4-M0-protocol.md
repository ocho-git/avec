# Step 4, M0: a log that can be merged

**Done.** 23 November 2026. Plan: step 4 in `docs/PLAN.md`; the approved build plan names the milestones M0 to M7.

## The idea

The room's log is a merge. A host's own entries are born in its local log and forwarded; everything else is born in the room and copied down. A Mac never waits for the network.

| Piece | Where |
| --- | --- |
| `LogEntry.origin` (in the room: which host, and its number there) and `LogEntry.room` (on a host: the room's number) | `packages/protocol/src/ops.ts` |
| `forShare`: what a host sends up. Never an entry it copied down; the lane's path on the Mac is cut to the folder's name | `packages/protocol/src/share.ts` |
| `fromHost`: what the room does with it. A host speaks for its own lanes and its own owner only | same file |
| `admit`, the rule for what a canvas may propose, moved out of the daemon so the room uses the same one | `packages/protocol/src/admit.ts` |
| A host's messages: `host` (in place of `hello`), `forward`, `listening`; the room's `welcome.yours` and `forwarded` | `packages/protocol/src/wire.ts` |
| `Lane.host`: which Mac, set by the room | `packages/protocol/src/records.ts` |

## Two rules that keep the logs telling one story

- A host reacts only to what it has received, so a reply follows its comment in both logs.
- Where two things can happen at the same moment in different places, the state goes by their times, not their place in the log: comments in a thread are kept in the order they were written, and for resolve, reopen and taking a thread back, the later one wins.

## Done when: met

"A test merges a host's log and people's ops in different interleavings and replays to the same state."

`packages/protocol/test/share.test.ts` plays one afternoon (a lane, stills, Anna's tagged comment, the agent's reply, a comment written on the Mac, a resolve in the room against a reopen on the Mac) over eleven differently behaved networks. Each time the host's state and the room's state are equal, and the outcome is the same across all of them. It also checks that no path from the Mac reaches the room, and that a host cannot write to another Mac's lane or speak as someone else.

## Left for the milestone that uses it

The plan listed these under M0. They are added where they are first used, so nothing is built on a guess:

- Presence messages (cursor, selection, viewport): M4.
- Grants and requests waiting on the owner: M3.
- Pings and their seen marks: M5.
- People and members: M2.

## Not decided here

- **Two events in the same millisecond.** Two comments are ordered by their ids. A resolve and a reopen at the very same millisecond in different places can end differently in the two logs. Not handled; a millisecond is small.
- **Clocks.** Times come from whoever admitted the entry: the room for people, the Mac for its own. A Mac with a wrong clock would misplace its comments in a thread.
