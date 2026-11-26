# W9: appearances and saved element inspection

Implemented 25 November 2026. Local code and Sudoku acceptance; not deployed.

## Appearance

The canvas has **Light | Dark | Both**, remembered per project, for Grid, Full page and Flows. Both keeps distinct frames for the same state; native walks get separate appearance rows. Navigator entries, links, comments, drawings, history and before/after matching carry appearance. Legacy frames and comments remain light. Changing the display never recolors a bitmap.

Captures produce both appearances by default. The agent can restrict a fixed-theme app with `app.appearances: ["light"]` (or `["dark"]`) in `.avec/map.json`. The web queue still processes four subjects per batch, prioritizes visible subjects, and resumes successes. Initial regeneration takes longer because both images and richer element maps must be captured. Existing images remain visible while their replacements arrive. Live frames retain the three-page limit.

Web capture uses a separate browser context with the requested color scheme. The local proxy also applies appearance per live iframe, before app scripts: media queries, conventional `dark`/`light` and `theme-dark`/`theme-light` root classes, `data-theme`, and the `theme` storage preference. The storage preference is isolated within that document and never written back to the user's site storage. Thus Light and Dark can be open simultaneously without fighting over a shared preference. Apps with different conventions can configure:

```json
{"app":{"web":{"theme":{"storageKey":"theme","lightClass":"theme-light","darkClass":"theme-dark","attribute":"data-theme"}}}}
```

This is a project adapter, not a guarantee that arbitrary custom theme logic can be overridden. Inaccessible cross-origin stylesheets retain their browser policy in live frames; server-selected theme assets, closed shadow roots and custom application theme engines may need explicit project integration. Saved captures have native browser color-scheme emulation too.

Native previews and flows select simulator appearance inside its serialized capture queue and restore the previous setting even after failure. Coverage keys include appearance, so conditional dark code gets its own coverage. Opening a captured native state live also passes the selected appearance. No real simulator was booted, launched or interacted with for this change. Existing native lanes gain dark images at their next authorized capture; missing dark images are not fabricated from light ones.

## Inspect

**Inspect elements** (I) works directly on saved screenshots. It outlines the smallest captured element under the pointer and selects it on the first click. Parent buttons in the inspector move up the captured hierarchy. The image remains paused; no hidden live iframe is needed. Web comment mode uses the same richer saved regions.

Web capture now records meaningful containers, sections, tables, rows, cells, direct text, controls and images, along with exact CSS-pixel rectangles and parent selectors. Labels are bounded; form values and hidden elements are omitted. Work is bounded to 20,000 inspected DOM nodes / 5,000 saved regions. Rectangles are clipped to the captured document, which retains the existing 16,000 CSS-pixel height cap. Full-page selections preserve the actual captured breakpoint and document position rather than pretending the full bitmap is a giant viewport.

Optional `data-avec-component="LeaderboardRow"` and `data-avec-source="components/LeaderboardRow.tsx"` markers add precise component/source names. Avec does not infer arbitrary React internals. Native inspection uses actual accessibility elements and preserves parent relationships when the supplied tree has them. A grouped accessibility element, canvas, closed shadow root or virtualized/unrendered row cannot expose child structure that was not captured. Old screenshots retain their original, less detailed metadata; new captures upgrade it.

## Verification

- Full suite: 488 tests passed, including the final identity collision hardening. Root and canvas types passed again after the final UI refinements.
- Root and canvas TypeScript checks and production canvas build pass.
- Real browser capture regression: distinct light/dark pixels at 2×, table cell -> row parent chain, explicit component/source names, below-fold coordinates, hidden text/form-value exclusion, and isolated storage preference.
- Native fake-driver acceptance runs both actual preview and flow capture pipelines, publishes four independent subjects, checks different image hashes, and restores appearance. Separate failure test checks restoration after an exception. No simulator is needed for these tests.
- In-app browser, real Sudoku checkout on localhost 4762: light/dark desktop and mobile stills visible together; independent light/dark live iframes verified by rendered root classes and screenshot; selected a saved card at document y=1205, moved from heading to its container, and retained a 1280×800 breakpoint with zero iframes.
- Local comment `th_JkbfZemi6Ug364vk` exercised the saved dark selection and was resolved after testing. No agent was tagged.

Final browser check also selected rating text `2053.8`, its table cell, and then its full leaderboard row (32,188 · 1216×61 CSS px) in the dark saved screenshot, with zero iframes. Open live from Inspect correctly returned to Browse with the dark variant. Both local daemons (4747 and the Sudoku acceptance canvas at 4762) were restarted with the final backend; the native checkout was verified unchanged before restart.

## Clean web stills (26 November)
Screenshot-only CSS hides the Next.js dev badge/menu, including its shadow root. Real error dialogs remain visible, and live pages keep their indicator. `webCapture.chromeVersion` queues refreshed stills automatically, treating the capture policy upgrade as a new comparison baseline. A real Chromium pixel test checks badge removal, preservation of app UI/error dialogs, and restoration of the live badge.
