# What the hot-reload library is built from

Avec builds this folder once per Xcode version into one simulator-only library (`src/capture/hot-library.ts`) and inserts it into a project's preview host at launch. Nothing is added to the app or its project. Every source is pinned to one commit; `Package.resolved` pins the four dependencies, and the build refuses any other version.

| Source | Version | Commit | Licence |
| --- | --- | --- | --- |
| [InjectionLite](https://github.com/johnno1962/InjectionLite) | 3.0.4 | `6deabedc623793c611275bf7ff5be7a1e27b4979` | MIT, © 2023 John Holdsworth |
| [DLKit](https://github.com/johnno1962/DLKit) | 3.6.1 | `b62413f5676b2957fd8e8bf0d295ed2053b212c7` | MIT, © 2021 John Holdsworth |
| [Popen](https://github.com/johnno1962/Popen) | 2.2.4 | `8767ec3adf8001959e690a5a2f1cc27fc2331ee0` | MIT, © 2023 John Holdsworth |
| [SwiftRegex5](https://github.com/johnno1962/SwiftRegex5) | 6.3.0 | `84c3fa9a180b2c02e65e9a61287445b0482a5efe` | MIT, © 2018 John Holdsworth |
| [fishhook](https://github.com/johnno1962/fishhook) | 1.2.3 | `adc337e921bd1ce6ed2e298156a1316cc2f0bd96` | BSD 3-clause, © 2013 Facebook, Inc. |

`injectionlite.patch` changes InjectionLite in two places: it watches no folder when `AVEC_RELOAD_REQUESTS` is set, and it gains `avecReload(source:done:)` so the shim can ask for one file. Avec checks each change before asking (`src/capture/hot.ts`).

On an upgrade: change the commit here and in `hot-library.ts`, update `Package.resolved`, check that the patch still applies, and run the hot-reload spike again (`docs/spikes/18-hot-reload.md`).
