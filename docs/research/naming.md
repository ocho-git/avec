# Naming

Decided 22 November 2026: **Avec**, French for "with".

## Why Avec

- It says the idea in one small word: building with friends, with Claude.
- Soft start, hard stop, two syllables. Reads as considered, not techy.
- Lowercase `avec` works as a wordmark and in a terminal.
- It completes itself in use: avec friends, avec Claude.

The one off-note is that it can sound a little precious. A plain, utilitarian brand around it balances that.

## Availability, as checked that day

| Thing | State |
| --- | --- |
| `avec.sh` | Free, confirmed by registry lookup and by whois |
| `avec.dev` | No registry record on one lookup; whois returned nothing either way |
| `avec.build` | No registration found |
| `avec.com`, `avec.io`, `avec.co`, `avec.app` | Taken |
| npm package `avec` | Taken |
| GitHub account `avec` | Taken |

Jip is registering `avec.dev` and `avec.sh` himself. A package name and a GitHub organisation still have to be chosen.

## Other uses of the name

- An AI email app called Avec, backed by Y Combinator, founded 2024, launched publicly April 2026.
- A Brazilian salon-software company called Avec.

Neither matters for a tool run for known people. The email app would matter if Avec ever went public.

## What Jip wants in a name

- One short, plain, real word. Calm, at the level of Apple or Anthropic product names.
- A feeling of togetherness, or of a place where work is in progress and friends drop in.
- He liked: Rounds, Agentation, Workshop, Garage, Campfire, Huddle, Along.
- He rejected: two-word names, compounds such as "Tinkershop", anything cute, and "Tandem" as cold and limited to two people.

## A lookup trap

A registry (RDAP) answer of "no record" does not mean a domain is free. `along.sh` returned no record but whois showed it blocked by a brand-protection service. Always confirm with whois:

```bash
whois -h whois.nic.sh avec.sh
```

Lookups used:

- `.com`: `https://rdap.verisign.com/com/v1/domain/<name>.com` (404 means no record).
- `.dev` and `.app`: `https://pubapi.registry.google/rdap/domain/<name>.dev` (rate-limited; pace requests).
- `.sh`: `https://rdap.identitydigital.services/rdap/domain/<name>.sh`, then whois.
