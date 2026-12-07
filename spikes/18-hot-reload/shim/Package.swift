// swift-tools-version:5.9
// One simulator-only library to insert into the preview host at launch: InjectionLite plus a shim that writes
// one JSON line per reload event to the file named by AVEC_RELOAD_LOG.
import PackageDescription

let package = Package(
    name: "AvecHotReload",
    platforms: [.iOS(.v17)],
    products: [.library(name: "AvecHotReload", type: .dynamic, targets: ["AvecHotReload"])],
    dependencies: [.package(path: "../build/InjectionLite")],
    targets: [
        .target(name: "AvecHotReloadBoot"),
        .target(name: "AvecHotReload", dependencies: ["AvecHotReloadBoot", .product(name: "InjectionLite", package: "InjectionLite")]),
    ]
)
