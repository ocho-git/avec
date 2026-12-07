// Avec preview host. Copy this file into the app's repo (`.avec/host/`) and build it as a second app
// target that compiles the app's own sources without the app's `@main` file.
//
// It opens one `#Preview` of the app, live and interactive:
//   launch arguments   -previewFile Zwaailicht/NearbySheet.swift -previewName "Menu"
//   or a link          avecpreview://open?file=Zwaailicht/NearbySheet.swift&name=Menu
// `file` is Swift's #fileID (module and file name). `name` is the preview's name; `line` works too.
//
// Needs the SnapshotPreviewsCore product of https://github.com/getsentry/SnapshotPreviews and the
// URL scheme `avecpreview` in the target's Info.plist.
//
// Hot reload: when Avec has loaded new code into the running host, the preview is built again with it (a SwiftUI
// view is not drawn again just because its code changed). Without Avec's library this does nothing.
//
// Sizes: after a reload Avec asks for previews at other iPhone sizes. Each is drawn off screen in this process, in a
// window with that device's size, safe areas and traits, with its element regions read here. Avec writes the ask
// as a `.sizes` file in the folder `AVEC_RELOAD_REQUESTS` names; without that folder this does nothing.
import SnapshotPreviewsCore
import SwiftUI
import UIKit

@main
struct AvecPreviewHostApp: App {
    @State private var request = PreviewRequest.fromLaunchArguments()

    init() { AvecSizes.start() }

    var body: some Scene {
        WindowGroup {
            HostView(request: request)
                .onOpenURL { url in request = PreviewRequest(url: url) }
                // From Avec, through its request folder: no URL, so iOS never asks whether to open it.
                .onReceive(NotificationCenter.default.publisher(for: AvecSizes.open)) { note in
                    if let url = note.object as? URL { request = PreviewRequest(url: url) }
                }
        }
    }
}

struct PreviewRequest: Hashable {
    let file: String
    let name: String?
    let line: Int?

    init?(url: URL) {
        guard url.scheme == "avecpreview", url.host == "open",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let file = items.first(where: { $0.name == "file" })?.value else { return nil }
        self.file = file
        self.name = items.first(where: { $0.name == "name" })?.value
        self.line = items.first(where: { $0.name == "line" })?.value.flatMap(Int.init)
    }

    static func fromLaunchArguments() -> PreviewRequest? {
        let defaults = UserDefaults.standard
        guard let file = defaults.string(forKey: "previewFile") else { return nil }
        var parts = URLComponents(string: "avecpreview://open")!
        parts.queryItems = [URLQueryItem(name: "file", value: file)]
        if let name = defaults.string(forKey: "previewName") { parts.queryItems?.append(URLQueryItem(name: "name", value: name)) }
        if let line = defaults.string(forKey: "previewLine") { parts.queryItems?.append(URLQueryItem(name: "line", value: line)) }
        return parts.url.flatMap(PreviewRequest.init)
    }
}

struct HostView: View {
    let request: PreviewRequest?
    @State private var all: [PreviewType] = []
    /// Counts hot reloads, so the preview is built again with the new code.
    @State private var reloads = 0

    var body: some View {
        Group {
            if let request {
                if let preview = resolve(request) {
                    AnyView(preview.view()).id(AvecReload(request: request, count: reloads))
                } else {
                    ContentUnavailableView("No preview here", systemImage: "questionmark.square.dashed",
                                           description: Text([request.file, request.name ?? request.line.map(String.init) ?? ""].joined(separator: " · ")))
                        .accessibilityIdentifier("AvecPreviewHost.notFound")
                }
            } else {
                List(all) { type in
                    Text("\(type.fileID ?? type.typeName):\(type.line ?? 0)  \(type.previews.first?.displayName ?? "")")
                        .font(.footnote.monospaced())
                }
            }
        }
        .task { all = FindPreviews.findPreviews() }
        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("INJECTION_BUNDLE_NOTIFICATION")).receive(on: RunLoop.main)) { _ in reloads += 1 }
    }

    /// By name when given. Otherwise the preview that starts at the line, or the last one that starts above it.
    private func resolve(_ request: PreviewRequest) -> SnapshotPreviewsCore.Preview? {
        let inFile = FindPreviews.findPreviews().filter { $0.fileID == request.file }
        if let name = request.name {
            return inFile.first { $0.previews.first?.displayName == name }?.previews.first
        }
        guard let line = request.line else { return inFile.first?.previews.first }
        let above = inFile.filter { ($0.line ?? 0) <= line }.max { ($0.line ?? 0) < ($1.line ?? 0) }
        return (above ?? inFile.first)?.previews.first
    }
}

struct AvecReload: Hashable { let request: PreviewRequest; let count: Int }

/// Draws previews off screen at other device sizes when Avec asks (spikes 19 and 20).
@MainActor
enum AvecSizes {
    struct Ask: Decodable { let out: String; let pictures: [Picture] }
    struct Picture: Decodable {
        let file: String, name: String
        let width: CGFloat, height: CGFloat, scale: CGFloat, top: CGFloat, bottom: CGFloat
        let dark: Bool
        /// When the screen scrolls, draw all of its content: the project's own size.
        var whole: Bool? = nil
    }

    private static var busy = false
    static let open = Notification.Name("AvecOpen")

    static func start() {
        guard let folder = ProcessInfo.processInfo.environment["AVEC_RELOAD_REQUESTS"] else { return }
        Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
            MainActor.assumeIsolated {
                // `<id>.open` holds an avecpreview:// link: show that preview, then say so with `<id>.opened`.
                for name in ((try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []).filter({ $0.hasSuffix(".open") }).sorted() {
                    let path = folder + "/" + name
                    let link = (try? String(contentsOfFile: path, encoding: .utf8)).flatMap { URL(string: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
                    try? FileManager.default.removeItem(atPath: path)
                    guard let link else { continue }
                    NotificationCenter.default.post(name: open, object: link)
                    // Drawn by the next frames; a moment more for the accessibility tree to follow. The reply says where
                    // live content is on screen (maps, Look Around, web views, video), which never matches a still.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                        let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first?.keyWindow
                        let live = window.map { liveContent($0, in: $0) } ?? []
                        let said = (try? JSONSerialization.data(withJSONObject: ["live": live])) ?? Data()
                        FileManager.default.createFile(atPath: path.replacingOccurrences(of: ".open", with: ".opened"), contents: said)
                    }
                }
                guard !busy, let name = (try? FileManager.default.contentsOfDirectory(atPath: folder))?.filter({ $0.hasSuffix(".sizes") }).sorted().first else { return }
                let path = folder + "/" + name
                let data = FileManager.default.contents(atPath: path)
                try? FileManager.default.removeItem(atPath: path)
                guard let data, let ask = try? JSONDecoder().decode(Ask.self, from: data) else { return }
                busy = true
                Task { @MainActor in await draw(ask); busy = false }
            }
        }
    }

    /// One picture after another, each written as `<n>.png` and `<n>.json`, then a line in `pictures.jsonl`.
    /// PNG encoding and writing run off the main thread, so the next picture is drawn meanwhile.
    static func draw(_ ask: Ask) async {
        try? FileManager.default.createDirectory(atPath: ask.out, withIntermediateDirectories: true)
        let log = ask.out + "/pictures.jsonl"
        FileManager.default.createFile(atPath: log, contents: nil)
        let queue = DispatchQueue(label: "avec.sizes.write")
        let all = FindPreviews.findPreviews()
        for (n, picture) in ask.pictures.enumerated() {
            guard let preview = all.first(where: { $0.fileID == picture.file && $0.previews.first?.displayName == picture.name })?.previews.first,
                  let (image, info, drawn) = await render(preview, picture) else {
                queue.async { append(log, ["n": n, "problem": "no preview \(picture.name) in \(picture.file)"]) }
                continue
            }
            let said = (try? JSONSerialization.data(withJSONObject: drawn)) ?? Data("{}".utf8)
            queue.async {
                guard let png = image.pngData() else { append(log, ["n": n, "problem": "no picture"]); return }
                try? png.write(to: URL(fileURLWithPath: "\(ask.out)/\(n).png"))
                try? info.write(to: URL(fileURLWithPath: "\(ask.out)/\(n).json"))
                var line = (try? JSONSerialization.jsonObject(with: said)) as? [String: Any] ?? [:]
                line["n"] = n
                append(log, line)
            }
        }
        // The queue is serial: this runs after every picture is written. A plain closure here would inherit the main
        // actor and trap on this queue.
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in queue.async { @Sendable in append(log, ["done": true]); done.resume() } }
    }

    nonisolated static func append(_ path: String, _ line: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: line), let handle = FileHandle(forWritingAtPath: path) else { return }
        handle.seekToEndOfFile()
        handle.write(data + Data("\n".utf8))
        try? handle.close()
    }

    /// A window the size of the device, behind the host's own, that reports the device's safe areas.
    static func render(_ preview: SnapshotPreviewsCore.Preview, _ p: Picture) async -> (UIImage, Data, [String: Any])? {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return nil }
        let window = AvecSizeWindow(windowScene: scene)
        window.fixed = UIEdgeInsets(top: p.top, left: 0, bottom: p.bottom, right: 0)
        window.frame = CGRect(x: 0, y: 0, width: p.width, height: p.height)
        window.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.normal.rawValue - 1)
        window.overrideUserInterfaceStyle = p.dark ? .dark : .light
        let container = AvecNoStatusBar()
        let host = UIHostingController(rootView: AnyView(preview.view()))
        container.addChild(host)
        container.view.addSubview(host.view)
        host.view.frame = container.view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.didMove(toParent: container)
        container.setOverrideTraitCollection(UITraitCollection { t in
            t.userInterfaceIdiom = .phone
            t.horizontalSizeClass = .compact
            t.verticalSizeClass = .regular
            t.displayScale = p.scale
        }, forChild: host)
        window.rootViewController = container
        window.isHidden = false
        window.layoutIfNeeded()
        try? await Task.sleep(for: .milliseconds(150))
        var said = p.whole == true ? await grow(window, host.view, p) : [:]
        let live = liveContent(host.view, in: window)
        if !live.isEmpty { said["live"] = live }
        let format = UIGraphicsImageRendererFormat()
        format.scale = p.scale
        format.opaque = true
        format.preferredRange = .standard // 8-bit sRGB, as a simulator's screenshot is
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        AvecRegions.switchOn()
        let tree: [String: Any] = ["type": "Application", "frame": ["x": 0, "y": 0, "width": p.width, "height": window.bounds.height],
                                   "children": AvecRegions.read(host.view, in: window)]
        window.isHidden = true
        window.rootViewController = nil
        return (image, (try? JSONSerialization.data(withJSONObject: [tree])) ?? Data(), said)
    }

    /// A screen that scrolls, drawn whole: the window is made as tall as its content, and the scroll view grows with it.
    /// What stays put above and below the scroll view is said, as a stitched still has it. A scroll view that does not
    /// grow (a sheet, a fixed frame) leaves the window at the device's height: the first screen, said as `first`.
    static func grow(_ window: UIWindow, _ root: UIView, _ p: Picture) async -> [String: Any] {
        guard let scroll = mainScroll(root, in: window) else { return [:] }
        let frame = scroll.convert(scroll.bounds, to: window)
        let top = frame.minY, bottom = p.height - frame.maxY
        // A WebP side holds at most 16383 pixels, as a stitched still does.
        let most = 16000 / p.scale
        var grew = false
        for _ in 0..<6 { // Lazy content measures more of itself as more of it is drawn.
            let inset = scroll.adjustedContentInset
            let missing = scroll.contentSize.height + inset.top + inset.bottom - scroll.bounds.height
            guard missing > 1, window.bounds.height < most else { break }
            let before = scroll.bounds.height
            window.frame.size.height = min(most, window.bounds.height + missing)
            window.layoutIfNeeded()
            try? await Task.sleep(for: .milliseconds(80))
            guard scroll.bounds.height > before + 0.5 else { break }
            grew = true
        }
        let inset = scroll.adjustedContentInset
        if grew && scroll.contentSize.height + inset.top + inset.bottom - scroll.bounds.height <= 1 {
            return ["tall": ["top": top, "bottom": max(0, bottom), "height": p.height]]
        }
        window.frame.size.height = p.height
        window.layoutIfNeeded()
        try? await Task.sleep(for: .milliseconds(80))
        return ["first": true]
    }

    /// Where content from outside the app's own drawing is, in points of the window: a map, Look Around, a web view,
    /// video. It loads and moves on its own, so a still of it never matches another still pixel for pixel.
    static func liveContent(_ root: UIView, in window: UIWindow) -> [[String: CGFloat]] {
        let kinds = ["MKMapView", "LookAround", "WKWebView", "AVPlayerView", "VKMapView"]
        var found: [[String: CGFloat]] = []
        var queue = [root]
        while !queue.isEmpty, found.count < 20 {
            let view = queue.removeFirst()
            guard !view.isHidden, view.alpha > 0.01 else { continue }
            let name = NSStringFromClass(type(of: view))
            if kinds.contains(where: { name.contains($0) }) || NSStringFromClass(type(of: view.layer)).contains("AVPlayerLayer") {
                let f = view.convert(view.bounds, to: window).intersection(window.bounds)
                if !f.isNull, f.width > 1, f.height > 1 { found.append(["x": f.minX, "y": f.minY, "width": f.width, "height": f.height]) }
                continue
            }
            queue.append(contentsOf: view.subviews)
        }
        return found
    }

    /// The scroll view that holds the screen's content: the outermost one that scrolls up and down, most of the screen
    /// tall and nearly all of it wide, with more content than fits.
    static func mainScroll(_ root: UIView, in window: UIWindow) -> UIScrollView? {
        var queue = [root]
        while !queue.isEmpty {
            let view = queue.removeFirst()
            if let scroll = view as? UIScrollView, scroll.isScrollEnabled, !scroll.isHidden {
                let f = scroll.convert(scroll.bounds, to: window)
                let inset = scroll.adjustedContentInset
                if f.height >= window.bounds.height * 0.5, f.width >= window.bounds.width * 0.9,
                   scroll.contentSize.height + inset.top + inset.bottom > scroll.bounds.height + 1 { return scroll }
            }
            queue.append(contentsOf: view.subviews)
        }
        return nil
    }
}

/// Element regions read inside the app (spike 20), in the shape the simulator's own accessibility tree has.
@MainActor
enum AvecRegions {
    private static var on = false

    /// SwiftUI builds its accessibility elements only when something asks for them. Ask, for this process.
    static func switchOn() {
        guard !on, let lib = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW) else { return }
        on = true
        typealias SetBool = @convention(c) (Int32) -> Void
        for name in ["_AXSSetAutomationEnabled", "_AXSApplicationAccessibilitySetEnabled"] {
            if let f = dlsym(lib, name) { unsafeBitCast(f, to: SetBool.self)(1) }
        }
    }

    static func read(_ root: UIView, in window: UIWindow) -> [[String: Any]] {
        var seen = 0
        let idSelector = NSSelectorFromString("accessibilityIdentifier")
        func visit(_ element: Any, depth: Int) -> [[String: Any]] {
            guard depth < 40, seen < 3000 else { return [] }
            seen += 1
            let object = element as? NSObject
            var children: [Any] = []
            if let view = element as? UIView {
                children = view.accessibilityElements ?? view.subviews
            } else if let elements = object?.accessibilityElements {
                children = elements
            } else if let object {
                let n = object.accessibilityElementCount()
                if n != NSNotFound && n > 0 { children = (0..<n).compactMap { object.accessibilityElement(at: $0) } }
            }
            let below = children.flatMap { visit($0, depth: depth + 1) }
            let id = object?.responds(to: idSelector) == true ? (object?.value(forKey: "accessibilityIdentifier") as? String ?? "") : ""
            guard let object, object.isAccessibilityElement || (!id.isEmpty && !(element is UIWindow)) else { return below }
            let f = window.convert(object.accessibilityFrame, from: window.screen.coordinateSpace)
            let traits = object.accessibilityTraits
            var node: [String: Any] = ["frame": ["x": f.origin.x, "y": f.origin.y, "width": f.width, "height": f.height], "children": below,
                                       "type": traits.contains(.button) ? "Button" : traits.contains(.image) ? "Image" : traits.contains(.staticText) ? "StaticText" : "Element"]
            if let label = object.accessibilityLabel, !label.isEmpty { node["AXLabel"] = label }
            if !id.isEmpty { node["AXUniqueId"] = id }
            if let value = object.accessibilityValue, !value.isEmpty { node["AXValue"] = value }
            return [node]
        }
        return visit(root, depth: 0)
    }
}

final class AvecSizeWindow: UIWindow {
    var fixed: UIEdgeInsets = .zero
    override var safeAreaInsets: UIEdgeInsets { fixed }
}

final class AvecNoStatusBar: UIViewController {
    override var prefersStatusBarHidden: Bool { true }
}
