# Website screenshots

Taken from a local build (`wrangler dev` on the built canvas), 7 December 2026.

- `1-before-*`, `1-after-*`: the landing page and demo before and after the layout fixes, at 1280×800, 1440×900, 1512×982, 1728×1117 and a 390-wide phone. `demoframe` is the demo inside the landing page's window.
- `2-version-1440`: the released version beside the setup button.
- `4-coin-*`: the demo rebuilt from Coin, the made-up money app in `examples/coin`.
  - `landing-*`, `demoframe-*`, `demo-*`: the landing page, its demo frame, and `/demo` open on Mira's balance thread, at the same five sizes. `change-*`: the before and after the landing page tells.
  - `lane-send`, `lane-activity`: the two branches (`/demo#lane=lane_coin_send`, `/demo#lane=lane_coin_activity`). `canvas-light`: the canvas with no thread open, in light.
  - `app-*`: Coin's own screens. `app-home-round1` to `app-home-send-round3` are the rounds on Home and Send.

To regenerate the demo: `npm run demo -w @avec/canvas`.

## Rounds on Home and Send

- Round 1 to 2: switches that are off rendered as on (`data-x="undefined"` is still an attribute), so the keys and the money-in colour were wrong. The comma crashed into the balance digits; titles and the stacked avatars' initials were cut off; pots showed cents; the amount and its "available" line drifted apart.
- Round 2 to 3: the first version's sparkline was a flat line with one spike, now a calm month; the newest home got its sparkline beside the month's change, a clearer split icon, and a fade under the tab bar. On Send the people row moved off the bar and the others stay in full colour, with a tick on the one chosen.
