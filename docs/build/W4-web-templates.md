# Web templates and complete preview queues — 25 November 2026

W3 discovered URLs but treated repeated records as separate screens. Its first snapshot batch stopped after twelve states. This replaces those defaults with representative screens and a draining background queue.

## Templates

- Dynamic Next route matches add `webTemplate` metadata to existing and newly discovered screens. Static routes take precedence. No screen/state IDs, titles, recipes, comments or historical frames are deleted or reassigned.
- The local canvas and navigator show one example per template, with its existing breakpoint/query states. Alternative examples are selectable in the screen-count menu and frame toolbar. Choices are local to the project/viewer.
- Examples with open comments stay visible, and links to hidden examples reveal the original screen. An agent can use `webTemplate: false` for a genuinely distinct screen, or explicitly set a template for a router without filesystem discovery.
- Runtime/build discovery adds a representative only when the family lacks one. Explicit catalogs can keep useful alternative examples. Existing catalogs are grouped without a destructive cleanup.

## Preview queue

- The daemon automatically fills missing representative previews in batches of four. Visible subjects get priority; explicitly requested examples remain queued and persist across restarts even if viewport interest changes.
- One headless capture browser is shared across projects. The lane lock is released between batches. The three-interactive-frame limit is unchanged.
- Successful captures for the current version are reused. Failed subjects leave the automatic queue and stay visible as failures until an explicit retry or a new version. Source changes cancel obsolete work; stopping the preview stops the queue.
- The menu reports overall coverage. Empty frames say Preview queued or Preview failed. Existing saved previews remain while the new version fills.
- Capture all examples opts into alternative records through the same batched worker. The CLI's explicit full capture remains a synchronous visit to all mapped states.

## Verification

- 464 tests passed, including a real Chromium/HTTP daemon test with more than one batch, interrupted capture, daemon restart, persistent alternative requests, failure suppression and explicit retry.
- Migration regression confirms original IDs and custom recipes survive, static route precedence and explicit opt-outs work, and repeated synchronization is idempotent.
- Root/canvas typechecks and production canvas build passed (existing large-chunk advisory).
- Sudoku's 201 example paths now present as 71 representative screens. The in-app browser showed a single profile in the navigator, switched it from Milazmoravy to Evgenii, and rendered Evgenii's real populated profile inside the iframe. A preserved screen URL revealed that example again after it was hidden.
- Final acceptance: **169/169 requested states ready, zero capture failures**, including the representative canvas and an additional profile example. All three backend-data checks were Ready. The print route briefly returned a Next.js development-module HTTP 500; a direct request warmed it successfully and its targeted retry passed. A regression also covers retries issued while another batch still holds older error state.
- The disposable test checkout and isolated acceptance daemon remain the testbed; original Sudoku checkout is unchanged. No simulator, commit, push or deployment.
