// swift-tools-version:5.9
// One simulator-only library that Avec inserts into a project's preview host at launch: InjectionLite, patched so
// that Avec decides when to reload, plus a shim that writes one JSON line per event. Nothing is added to the app or
// its project. Built once per Xcode version by src/capture/hot-library.ts, which puts InjectionLite beside this
// folder at the pinned commit and applies injectionlite.patch.
import PackageDescription

let package = Package(
    name: "AvecHotReload",
    platforms: [.iOS(.v17)],
    products: [.library(name: "AvecHotReload", type: .dynamic, targets: ["AvecHotReload"])],
    dependencies: [.package(path: "../InjectionLite")],
    targets: [
        .target(name: "AvecHotReloadBoot"),
        .target(name: "AvecHotReload", dependencies: ["AvecHotReloadBoot", .product(name: "InjectionLite", package: "InjectionLite")]),
    ]
)
