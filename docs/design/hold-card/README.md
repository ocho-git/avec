# The hold card

When a chat changes a project because of someone else's words, the change waits for the Mac owner's yes before it
builds. This is the card that asks, on the owner's own canvas, in each of its states.

One card, four parts, always in this order:

1. **Title.** What is waiting, in one line: "Anna’s change is ready in Checkout".
2. **One line of facts**, dimmed: when it was asked, and whether your own edits are in it.
3. **At most a note or two**, only when something stands in the way. A grey dot means it sorts itself out (a chat still
   working). An orange dot means someone has to look (Avec can't read the change).
4. **The answers**, on their own row, right-aligned. The main one is blue; a card already answered has no blue button
   and no shadow.

It wraps instead of cutting words off, and is at most 440 points wide.

| State | Picture |
| --- | --- |
| Waiting | `01-waiting.png` |
| Waiting, with your own edits and someone else's | `02-waiting-with-your-edits.png` |
| A chat is still working | `03-chat-still-working.png` |
| Asks again once the chat stops (the same card, without the note) | `04-asks-again.png` |
| Avec could not read the change | `05-could-not-read.png` |
| The project's git folder changed | `06-git-folder-changed.png` |
| First build on this Mac | `07-first-build.png` |
| A worktree new to Avec | `08-new-to-avec.png` |
| Said no to: Back to normal, Build it after all | `09-declined.png` |
| Said yes while Claude is still working | `10-queued.png` |

The wording lives in `packages/canvas/src/model/hold.ts` (tested in `packages/canvas/test/hold.test.ts`), the card in
`packages/canvas/src/ui/HoldCard.tsx`.

To render the pictures again (a throwaway Avec on its own port and folder, headless Chromium):

```bash
npm run build -w @avec/canvas && node packages/daemon/e2e/hold-card-shots.ts
```
