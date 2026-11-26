# Web project audit — 25 November 2026

**Result: shared frame/comment plumbing works; the web adapter is not implemented.** This is an evaluation, not a claim of end-to-end web support. Tracked as [OCH-890](https://linear.app/ocho-bv/issue/OCH-890/validate-avec-web-project-workflow-against-latest-sudokuadaycom).

## Testbed and boundaries

Pulled `/Users/jipvandervelde/Documents/GitHub/sudokuadaycom` with `git pull --ff-only`, from `c2cd9c00` to `cb205135ab69cc45382cadfa6f69aec11ac11f04` (302 commits). `main` matches `origin/main`, and the original checkout is clean. Tests run in a disposable local clone under `tmp/sudokuadaycom-web-test`, with a fresh `npm ci`. No credentials were copied; Cloudflare bindings use local development storage. No website source changes, deployments, simulator launches or real agent messages were made.

The website runs on `http://127.0.0.1:3047` using `npm run dev -- --hostname 127.0.0.1 --port 3047 --webpack`. The real Avec daemon on 4747 is unchanged. The integration audit uses an ephemeral daemon and separate store, closed when the script finishes unless `--serve` is supplied. A final `--serve` run is left on 4761 for inspection, with manually imported browser screenshots. It is an isolated test canvas, not an enabled browser adapter.

## Browser checks

Tested in the in-app browser at desktop size and a 390 × 844 mobile viewport:

| Check | Observed |
| --- | --- |
| Home route | Renders, but the daily puzzle shows its unavailable state without local puzzle data |
| How-to-play lesson | Renders; choosing 3 in the first-move exercise produces the correct success message on desktop and mobile |
| Mobile width | Document width is 390 CSS pixels at a 390-pixel viewport; no horizontal overflow on the tested lesson state |
| Element identification | `[data-testid="quick-start-lab"] button[aria-label="Choose 3"]` matches exactly one element. `Choose 3` alone matches two controls, so stable identifiers must include component scope |
| Printable page | Renders; choosing Hard and Letter updates both controls and the weekly-options URL to `?difficulty=hard&paper=letter` |
| Leaderboards | Shell renders, but local data is unavailable; the page explicitly reports that the leaderboard migration is missing |

PDF generation, populated leaderboards, the daily puzzle, production services, remote viewing, iframe embedding, and a real agent edit/capture loop were not validated. Desktop/mobile screenshots were visually inspected during the browser run and saved under `spikes/8-web-project/out/lesson-{desktop,mobile}.jpg`, with matching DOM rectangles in adjacent JSON files. Mobile here means a browser viewport, not an iOS simulator.

## Website tests

After a clean dependency install: **191 test files pass; 1 fails to load; 1,289 tests pass**. The failing suite is `lib/runtime-worker.test.ts`: ordinary Node/Vitest cannot resolve the `cloudflare:workers` import from `lib/puzzle-worker.ts`. This is a test runtime/configuration failure, not a failed assertion about Avec. The initial run using the checkout's existing dependencies also lacked `@cf-wasm/photon/node`; the clean install resolved that dependency failure.

Logs: `/tmp/avec-sudoku-tests-clean.log` and `/tmp/avec-sudoku-web-dev.log`. Next's local adapter also reports unavailable internal OpenNext Durable Object classes. Do not infer that a plain `next dev` process exercises the entire deployed Worker environment.

## Avec integration audit

Run from the Avec root:

```sh
node spikes/8-web-project/audit.ts tmp/sudokuadaycom-web-test
```

Use only a disposable clone. The script writes test configuration into `.avec`, registers that clone with its isolated daemon, and saves `spikes/8-web-project/out/audit.json`. It starts with **synthetic image fixtures** for precise size/diff assertions. If the exported browser screenshots and DOM rectangles exist, it then manually imports them through the real `Stills` path and repeats the context/reply checks for both agents. The selector was verified against the actual rendered site. Real agent execution is disabled. Add `--serve` to inspect the final imported frames in the browser on port 4761.

| Check | Result |
| --- | --- |
| Register a Next.js checkout | Incorrectly registers as `ios`; `Lanes.register` hardcodes the platform |
| Request capture with a web URL | HTTP 400: asks for a simulator UDID |
| Ask the build tool to build the web project | Returns `ok: false`, asking for a simulator |
| Store web frames | Pass: 1280 × 800 desktop and 390 × 844 mobile retain `source: web`, dimensions and scale |
| Read an element comment for Claude and Codex | Pass at the tool layer: selector, label, source file, screenshot and cropped element are supplied |
| Reply using each agent's read receipt | Pass at the tool layer; no native chat delivery or model work is implied |
| Snapshot a CSS change | Pass: generic Git versioning records the test CSS file |
| Refresh after that version | No web capture; the automatic path requires a configured simulator |
| Detect a header-only visual change | Fails: `markChange` always masks the top 62 points as an iPhone status bar. The same images produce a nonzero difference with the mask disabled |
| Import actual browser screenshots | Pass: real 1280 × 720 desktop and 390 × 844 mobile lesson-success screenshots render side by side in the in-app browser, with source labels and pinned comments |
| Context/reply tools with those actual screenshots | Pass for Claude and Codex identities: real screenshot and button crop returned, receipt accepted; test replies visible in Comments. These are scripted tool calls, not real model replies |

The final browser check reported no canvas console errors. Evidence: `spikes/8-web-project/out/avec-web-import.jpg`. The web lane still exposes a **Simulator** control and the comments filter still says **Claude's** for mixed-agent threads; both labels need a platform/provider-aware pass.

## Implementation needed

1. **A platform-specific runtime behind the same project model.** Explicit `web` configuration plus framework detection; keep native iOS capture and browser capture behind a common contract. Build/readiness errors must name the correct runtime.
2. **Web screen recipes in the map.** Local origin, route, desktop/mobile viewport, locale/theme, stable sample data, readiness condition and optional interaction steps. A screenshot has to identify its route, state and viewport, not merely a filename. Keep a repeatable sample-data mode separate from the real backend.
3. **Browser capture and regions.** Capture the declared viewport/scroll area, wait for fonts and app readiness, extract stable scoped DOM identifiers and visible bounds, and retain a declared source-file mapping. A DOM selector alone does not tell us the React source file. Include form values, scroll offsets, sticky elements and device scale in the design.
4. **Automatic refresh.** On a version, wait for the dev server to finish rebuilding, capture against that source version, reject stale results, and show a clear failure while retaining the previous good frames. Different projects need separate server processes/origins and browser contexts.
5. **Web presentation.** Browser-shaped project covers instead of forcing every preview into a phone; web-specific frame corners and full-height behavior; no iOS status-bar mask on web image diffs.
6. **Live web preview.** The planned iframe mode is still absent. Test embedding policy, cross-origin element picking, focus/scroll handling and inert zoomed-out frames. Cross-origin picking needs a narrow, opt-in bridge with origin and message validation. Remote access needs a per-project route and the existing permission boundary; a local page URL alone is not remote sharing.
7. **Acceptance loop on this testbed.** Start with `/how-to-play`: initial/success states at desktop/mobile sizes with deterministic built-in data. Then a small authorized source edit from each linked agent, a receipted comment reply, automatic capture, a visible before/after, burst comments and concurrent chat. Add seeded daily-puzzle/ranking states before claiming the whole site is ready.

The same canvas comments, queues, Git versions and Claude/Codex connections can be reused. These tests do not justify presenting the current iOS capture commands as working web setup.
