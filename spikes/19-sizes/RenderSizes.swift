// Spike 19: draws previews off screen at several device sizes inside the running host, and writes PNGs.
// Launch arguments:
//   -renderOut <dir>          where to write <preview>@<device>.png, timings.jsonl and done
//   -renderDevices <file>     JSON array of RenderDevice
//   -renderPreviews <file>    JSON array of {"file": "Zwaailicht/X.swift", "name": "Preview name"}
//   -renderWaitMs <n>         how long to let a picture settle before drawing it (default 150)
// After a hot reload it draws the same set again, into <dir>/reload-<n>/.
import SnapshotPreviewsCore
import SwiftUI
import UIKit

struct RenderDevice: Codable {
    let name: String
    let width: CGFloat, height: CGFloat, scale: CGFloat
    let top: CGFloat, bottom: CGFloat
    var dark: Bool?
    var left: CGFloat?, right: CGFloat?
    /// "regular" for a wide display such as the iPhone Duo's inner screen. Default compact.
    var horizontal: String?
}

struct RenderTarget: Codable { let file: String; let name: String }

@MainActor
enum SizeRenderer {
    static var reloads = 0

    static func startIfAsked() {
        let d = UserDefaults.standard
        guard let out = d.string(forKey: "renderOut"),
              let devicesPath = d.string(forKey: "renderDevices"),
              let targetsPath = d.string(forKey: "renderPreviews") else { return }
        let devices: [RenderDevice], targets: [RenderTarget]
        do {
            devices = try JSONDecoder().decode([RenderDevice].self, from: Data(contentsOf: URL(fileURLWithPath: devicesPath)))
            targets = try JSONDecoder().decode([RenderTarget].self, from: Data(contentsOf: URL(fileURLWithPath: targetsPath)))
        } catch { print("SizeRenderer: \(error)"); return }
        if d.bool(forKey: "renderAccessibility") { enableAccessibility() }
        let wait = d.object(forKey: "renderWaitMs") == nil ? 150 : d.integer(forKey: "renderWaitMs")
        Task {
            try? await Task.sleep(for: .seconds(1.5)) // let the on-screen preview come up first
            await renderAll(targets: targets, devices: devices, out: out, wait: wait, pass: "launch")
        }
        NotificationCenter.default.addObserver(forName: Notification.Name("INJECTION_BUNDLE_NOTIFICATION"), object: nil, queue: .main) { _ in
            Task { @MainActor in
                reloads += 1
                // -renderRequest <file>: the previews to draw after this reload, written by the daemon from coverage.
                var now = targets
                if let path = UserDefaults.standard.string(forKey: "renderRequest"), let data = FileManager.default.contents(atPath: path),
                   let asked = try? JSONDecoder().decode([RenderTarget].self, from: data) { now = asked }
                await renderAll(targets: now, devices: devices, out: out + "/reload-\(reloads)", wait: wait, pass: "reload-\(reloads)")
            }
        }
    }

    static func renderAll(targets: [RenderTarget], devices: [RenderDevice], out: String, wait: Int, pass: String) async {
        try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
        let all = FindPreviews.findPreviews()
        // What the real window looks like right now (spike 22: which display, which size, which size classes).
        if let w = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first?.keyWindow {
            let t = w.traitCollection, i = w.safeAreaInsets
            let info: [String: Any] = ["width": w.bounds.width, "height": w.bounds.height, "scale": w.screen.scale,
                "screenWidth": w.screen.bounds.width, "screenHeight": w.screen.bounds.height,
                "safe": [i.top, i.left, i.bottom, i.right], "horizontal": t.horizontalSizeClass == .compact ? "compact" : "regular",
                "vertical": t.verticalSizeClass == .compact ? "compact" : "regular", "idiom": t.userInterfaceIdiom.rawValue]
            try? JSONSerialization.data(withJSONObject: info, options: [.sortedKeys]).write(to: URL(fileURLWithPath: out + "/screen.json"))
        }
        let start = Date()
        var log = ""
        for target in targets {
            guard let preview = all.first(where: { $0.fileID == target.file && $0.previews.first?.displayName == target.name })?.previews.first else {
                log += #"{"error":"no preview \#(target.name)"}"# + "\n"; continue
            }
            for device in devices {
                let t0 = Date()
                guard let (png, info) = await render(preview, on: device, wait: wait) else { continue }
                let t1 = Date()
                let base = "\(out)/\(slug(target.name))@\(slug(device.name))"
                try? png.write(to: URL(fileURLWithPath: base + ".png"))
                try? info.write(to: URL(fileURLWithPath: base + ".json"))
                let t2 = Date()
                log += String(format: #"{"pass":"%@","preview":"%@","device":"%@","drawMs":%.0f,"writeMs":%.0f,"t":%.3f}"#,
                              pass, target.name, device.name, t1.timeIntervalSince(t0) * 1000, t2.timeIntervalSince(t1) * 1000, t2.timeIntervalSince1970) + "\n"
            }
        }
        log += String(format: #"{"pass":"%@","totalMs":%.0f,"t":%.3f}"#, pass, Date().timeIntervalSince(start) * 1000, Date().timeIntervalSince1970) + "\n"
        if let h = FileHandle(forWritingAtPath: out + "/../timings.jsonl") ?? { FileManager.default.createFile(atPath: out + "/../timings.jsonl", contents: nil); return FileHandle(forWritingAtPath: out + "/../timings.jsonl") }() {
            h.seekToEndOfFile(); h.write(Data(log.utf8)); try? h.close()
        }
        FileManager.default.createFile(atPath: out + "/done", contents: Data())
    }

    /// SwiftUI builds its accessibility elements only when something asks for them. Turn that on for this process.
    static func enableAccessibility() {
        guard let lib = dlopen("/usr/lib/libAccessibility.dylib", RTLD_NOW) else { print("SizeRenderer: no libAccessibility"); return }
        typealias SetBool = @convention(c) (Int32) -> Void
        for name in ["_AXSSetAutomationEnabled", "_AXSApplicationAccessibilitySetEnabled"] {
            if let f = dlsym(lib, name) { unsafeBitCast(f, to: SetBool.self)(1); print("SizeRenderer: \(name)(1)") }
        }
    }

    static func slug(_ s: String) -> String { s.replacingOccurrences(of: #"[^A-Za-z0-9]+"#, with: "-", options: .regularExpression) }

    /// One picture: a window the size of the device, behind the host's own window, with that device's traits and safe areas.
    static func render(_ preview: SnapshotPreviewsCore.Preview, on device: RenderDevice, wait: Int) async -> (Data, Data)? {
        let c0 = Date()
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return nil }
        // A window in the app's scene always gets the real phone's safe areas, and they cannot be made smaller.
        // A window without a scene has none, so this device's can be set exactly. -renderMethod scene keeps the scene.
        let inScene = UserDefaults.standard.string(forKey: "renderMethod") == "scene"
        // -renderSafe window (default): a window that reports this device's safe areas itself, in the app's scene so it draws.
        let fixedWindow = UserDefaults.standard.string(forKey: "renderSafe") ?? "window" == "window"
        let window: UIWindow
        if fixedWindow {
            let w = FixedSafeAreaWindow(windowScene: scene)
            w.fixed = UIEdgeInsets(top: device.top, left: device.left ?? 0, bottom: device.bottom, right: device.right ?? 0)
            window = w
        } else {
            window = inScene ? UIWindow(windowScene: scene) : UIWindow(frame: .zero)
        }
        window.frame = CGRect(x: 0, y: 0, width: device.width, height: device.height)
        window.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.normal.rawValue - 1)
        if device.dark == true { window.overrideUserInterfaceStyle = .dark }
        // The real status bar adds its own height to the top safe area; a controller that hides it does not get that.
        let container = NoStatusBarController()
        // -renderSafe swiftui: SwiftUI ignores UIKit's (inherited, too large) safe area and gets this device's as padding.
        let swiftUISafe = UserDefaults.standard.string(forKey: "renderSafe") == "swiftui"
        let root = swiftUISafe ? AnyView(AnyView(preview.view()).safeAreaPadding(EdgeInsets(top: device.top, leading: 0, bottom: device.bottom, trailing: 0))) : AnyView(preview.view())
        let host = UIHostingController(rootView: root)
        if swiftUISafe { host.safeAreaRegions = [] }
        container.addChild(host)
        container.view.addSubview(host.view)
        host.view.frame = container.view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.didMove(toParent: container)
        container.setOverrideTraitCollection(UITraitCollection { t in
            t.userInterfaceIdiom = .phone
            t.horizontalSizeClass = device.horizontal == "regular" ? .regular : .compact
            t.verticalSizeClass = .regular
            t.displayScale = device.scale
        }, forChild: host)
        window.rootViewController = container
        window.isHidden = false
        window.layoutIfNeeded()
        // The window sits on the real screen, so it inherits the real device's safe areas. Replace them with this device's.
        let inherited = container.view.safeAreaInsets
        if !swiftUISafe && !fixedWindow { host.additionalSafeAreaInsets = UIEdgeInsets(top: device.top - inherited.top, left: -inherited.left,
                                                     bottom: device.bottom - inherited.bottom, right: -inherited.right) }
        window.layoutIfNeeded()
        let c1 = Date()
        if wait > 0 { try? await Task.sleep(for: .milliseconds(wait)) }
        let c2 = Date()
        let format = UIGraphicsImageRendererFormat()
        format.scale = device.scale
        format.opaque = true
        format.preferredRange = .standard // 8-bit sRGB, as simctl screenshots are
        let useLayer = UserDefaults.standard.string(forKey: "renderDraw") == "layer"
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { context in
            if useLayer { window.layer.render(in: context.cgContext) }
            else { _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        }
        let c3 = Date()
        let safe = host.view.safeAreaInsets
        let regions = Regions.read(host.view, in: window)
        window.isHidden = true
        window.rootViewController = nil
        let c4 = Date()
        guard let png = image.pngData() else { return nil }
        let c5 = Date()
        let info: [String: Any] = ["device": device.name, "inherited": ["top": inherited.top, "bottom": inherited.bottom, "left": inherited.left, "right": inherited.right], "safeArea": ["top": safe.top, "bottom": safe.bottom, "left": safe.left, "right": safe.right],
                                   "regions": regions, "ms": ["setup": c1.timeIntervalSince(c0) * 1000, "wait": c2.timeIntervalSince(c1) * 1000, "draw": c3.timeIntervalSince(c2) * 1000, "regions": c4.timeIntervalSince(c3) * 1000, "png": c5.timeIntervalSince(c4) * 1000]]
        return (png, (try? JSONSerialization.data(withJSONObject: info, options: [.sortedKeys])) ?? Data())
    }
}

/// Element regions read inside the app (spike 20): every accessibility element under a view, with its frame in the window.
@MainActor
enum Regions {
    static func read(_ root: UIView, in window: UIWindow) -> [[String: Any]] {
        var out: [[String: Any]] = []
        var seen = 0
        func visit(_ element: Any, depth: Int) {
            guard depth < 40, seen < 3000 else { return }
            seen += 1
            let object = element as? NSObject
            // Leaves, and containers that carry one of the app's identifiers (a group made with .accessibilityElement(children: .contain)).
            let idSelector = NSSelectorFromString("accessibilityIdentifier")
            let containerId = (object?.responds(to: idSelector) == true ? object?.value(forKey: "accessibilityIdentifier") as? String : nil) ?? ""
            if let object, object.isAccessibilityElement || (!containerId.isEmpty && !(element is UIWindow)) {
                let frame = object.accessibilityFrame // screen coordinates
                let local = window.convert(frame, from: window.screen.coordinateSpace)
                var row: [String: Any] = ["frame": [local.origin.x, local.origin.y, local.width, local.height]]
                if let label = object.accessibilityLabel, !label.isEmpty { row["label"] = label }
                // SwiftUI's elements answer accessibilityIdentifier without declaring the protocol, so ask by selector.
                if object.responds(to: idSelector), let id = object.value(forKey: "accessibilityIdentifier") as? String, !id.isEmpty { row["identifier"] = id }
                if let value = object.accessibilityValue, !value.isEmpty { row["value"] = value }
                out.append(row)
            }
            var children: [Any] = []
            if let view = element as? UIView {
                if let els = view.accessibilityElements { children = els } else { children = view.subviews }
            } else if let els = object?.accessibilityElements {
                children = els
            } else if let container = object as? NSObject {
                let n = container.accessibilityElementCount()
                if n != NSNotFound && n > 0 { children = (0..<n).compactMap { container.accessibilityElement(at: $0) } }
            }
            for child in children { visit(child, depth: depth + 1) }
        }
        visit(root, depth: 0)
        return out
    }
}

/// A window that reports the safe areas it is given instead of the real screen's.
final class FixedSafeAreaWindow: UIWindow {
    var fixed: UIEdgeInsets = .zero
    override var safeAreaInsets: UIEdgeInsets { fixed }
}

final class NoStatusBarController: UIViewController {
    override var prefersStatusBarHidden: Bool { true }
}
