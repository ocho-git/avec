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
import SnapshotPreviewsCore
import SwiftUI

@main
struct AvecPreviewHostApp: App {
    @State private var request = PreviewRequest.fromLaunchArguments()

    var body: some Scene {
        WindowGroup {
            HostView(request: request)
                .onOpenURL { url in request = PreviewRequest(url: url) }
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
