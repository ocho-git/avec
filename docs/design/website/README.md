# Website screenshots

Taken from a local build (`wrangler dev` on the built canvas), 7 December 2026.

- `1-before-*`, `1-after-*`: the landing page and demo before and after the layout fixes, at 1280×800, 1440×900, 1512×982, 1728×1117 and a 390-wide phone. `demoframe` is the demo inside the landing page's window.
- `2-version-1440`: the released version beside the setup button.
- `5-coin-*`: the demo with Coin redone flat, after Jip's samples: plain colours, no gradients, glass or shadows; light first, dark as well. Set in Basier Circle (Regular to SemiBold, never Bold), with a soft blue (#A5DAFF, its ink #0D344C) and Jip's colour groups for people, shops and pots.
  - `landing-*`, `demoframe-*`, `demo-*`: the landing page, its demo frame, and `/demo` open on Mira's balance thread, at the same five sizes. `change-*`: the before and after the landing page tells.
  - `pane-done-*`: the demo frame's drawn canvas after Send to Claude: the conversation ran on the left, the reply is in the thread, and Home shows its new version. The frame no longer holds the real canvas; "Open the canvas" goes to it.
  - `lane-send`, `lane-activity`: the two branches (`/demo#lane=lane_coin_send`, `/demo#lane=lane_coin_activity`). `canvas`: the canvas with no thread open.
  - `app-*`: Coin's own screens. `app-home` is main's first home, its newest, the first run and the newest in dark; `app-send-redesign` is main's Send beside the send-redesign branch's.

To regenerate the demo: `npm run demo -w @avec/canvas`.

## What the flat round changed

- Every gradient, glow, inner highlight, shadow and blur is gone: cards are white on a light grey ground (black on black in dark), avatars and shop marks are flat discs, the card face is one ember with a darker C, the tab bar shows icons only, and sheets sit inset with the page dimmed behind.
- Home is a balance card with two buttons and four tiles, and becomes (on main's v3) the balance as a centred headline over one thick line with 1W to All under it. Send has bare keypad digits and a single full-width button; the first run is a flat picture of coins and shapes with two buttons.
