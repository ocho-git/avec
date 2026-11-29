# Spike 16: an emailed invite that signs the friend in

**Result: not tried live; read and designed.** Nothing was sent to avec.dev or Firebase. Read 29 November 2026 (code and Firebase documentation).

## Today

- The invite (`cloud/src/api.ts:192`, a one-week code from `directory.ts:233`) mails `https://avec.dev/join/<code>` (`mail.ts:143`). The link carries no sign-in.
- The Join page (`canvas/src/ui/account/Account.tsx:107`) shows sign-in: Google, or an email link.
- **The second email:** choosing the email link calls Firebase's `sendSignInLinkToEmail` (`SignIn.tsx:88`), and Firebase mails again. Opened in another browser, it also asks for the address again (`SignIn.tsx:62`).
- Accepting needs `email_verified` and the invite's address (`directory.ts:257`).

## Two ways to make it one email

| | A: a Firebase sign-in link inside our invite (recommended) | B: a custom token |
| --- | --- | --- |
| How | When the friend clicks Join, the Worker asks Google for a sign-in code for the invite's address (Identity Toolkit `accounts:sendOobCode`, `EMAIL_SIGNIN`, `returnOobLink: true`, a service-account token signed with WebCrypto) and the page finishes it with `signInWithEmailLink`, address filled in by the Worker | The Worker trades the invite code for a JWT it signs; the page calls `signInWithCustomToken` |
| Email verified | Yes, so `acceptInvite` works unchanged; a later Google sign-in lands on the same account | Not by itself: needs the user record set by the admin API too, or Google sign-in later makes a second person |
| New | A service-account key as a Worker secret; one route | The same key; more code |

Make the code when the friend clicks, not when the email is sent: then Firebase's link lifetime does not matter and the invite's week governs.

## Safety

A forwarded invite would sign in whoever holds it, as that address. Today the holder must still prove the address. So: sign in by itself only when the address has no account yet (a returning person signs in as today), keep each code single use, and consider a shorter window (48 hours) for the automatic part. Show "Signing in as j…@x.com" before it happens.

## What changes in the plan

- One email is possible with design A, at the cost of a service-account key in the Worker. All of it is in the Worker and the room (the other thread's files) plus `SignIn.tsx`.
- Phase 0 safety comes first; this widens what an invite email can do, so it waits until the invite path itself is fixed.

## Smallest local proof (not built)

A unit test in `cloud/test/` that signs the token-request JWT with a throwaway WebCrypto key and checks its claims, and an `api` test with a fake fetch that checks the `sendOobCode` body and that a used, expired or removed invite mints nothing. Both are in the other thread's files, so not built here.

## Left to try live

A service-account key with the Auth admin role; that `sendOobCode` returns the link (`oobLink`, field name from memory); that our rewritten avec.dev link signs in on a second device with `email_verified` true; how long the code lasts; that Gmail and Outlook link scanners do not use it up (they would not, if the code is only made on click).
