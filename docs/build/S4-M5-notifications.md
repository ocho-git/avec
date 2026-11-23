# Step 4, M5: notifications

**Room side built, deployed and tested in Node. Not yet seen end to end:** no notification email has been sent by the room itself, and the canvas side is in progress. 23 November 2026.

## What exists

| Piece | Where |
| --- | --- |
| What needs a person's attention, from the log: `tagged`, `answered`, `asked`; `thread.seen` and `state.seen` | `packages/protocol/src/pings.ts`, `ops.ts`, `state.ts` |
| Who is owed an email and when; what the email says | `packages/cloud/src/mail.ts` |
| The room's alarm, and its table of what has been emailed | `packages/cloud/src/worker/room.ts` |
| Per person, per canvas: smart, always or never | `migrations/0002_notifications.sql`, `GET` and `POST /api/c/<canvas>/settings` |

## How it works

- A ping is worked out from the log by the same function in every canvas and in the room.
- `@jip` and `@jipvandervelde` both reach "Jip van der Velde": first name, or the whole name run together.
- When something is said the room sets an alarm. Three minutes after a ping was made, whoever it was for and has not looked at that thread gets one email with everything waiting for them on that canvas. Never twice for the same thing.
- This is the room's only timer, and it is set only when something was said. An idle room still sleeps.
- Mail is from `notifications@avec.dev`, sent through Cloudflare's email service (set up; Workers Paid).
- What people wrote is quoted in the email as text. It cannot carry markup.

## Tried

- The rules, in Node: an email only for what stayed unseen, once; always and never; nobody without an address; markup in a comment shown, not run.
- One test email from the command line reached Gmail and **landed in spam** ("similar to messages identified as spam"). The domain's records are all in place; the sender is brand new. Expect the first real ones to land there too.

## Not done

- A picture of the still with the pin in the email: pictures on avec.dev need sign-in, so an email cannot load them.
- Reply by email.
- The canvas side: the list, marking threads seen, settings, browser notifications (canvas session, in progress).
- Until the canvas marks threads seen, everything counts as unseen: once it is deployed without that, people would be emailed about things they did read. The room side is deployed; the first emails will show this.
