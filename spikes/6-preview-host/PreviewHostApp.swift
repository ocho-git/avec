// Spike 6: opens one #Preview of the app, live and interactive, from a link.
//   previewhost://open?file=Zwaailicht/SpikePreviews.swift&line=38
// The target compiles the app's own sources (minus its @main) so the previews are in this binary;
// SnapshotPreviewsCore finds them at runtime.
import SnapshotPreviewsCore
import SwiftUI

@main
struct PreviewHostApp: App {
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
    let line: Int?

    init?(url: URL) {
        guard url.scheme == "previewhost", url.host == "open",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let file = items.first(where: { $0.name == "file" })?.value else { return nil }
        self.file = file
        self.line = items.first(where: { $0.name == "line" })?.value.flatMap(Int.init)
    }

    /// Cold launch without a link: `simctl launch <udid> dev.avec.previewhost -previewFile X -previewLine N`.
    static func fromLaunchArguments() -> PreviewRequest? {
        guard let file = UserDefaults.standard.string(forKey: "previewFile") else { return nil }
        var parts = URLComponents(string: "previewhost://open")!
        parts.queryItems = [URLQueryItem(name: "file", value: file),
                            URLQueryItem(name: "line", value: UserDefaults.standard.string(forKey: "previewLine"))]
        return parts.url.flatMap(PreviewRequest.init)
    }
}

struct HostView: View {
    let request: PreviewRequest?
    @State private var all: [PreviewType] = []

    var body: some View {
        Group {
            if let request {
                if let preview = resolve(request) {
                    AnyView(preview.view()).id(request)
                } else {
                    ContentUnavailableView("No preview here", systemImage: "questionmark.square.dashed",
                                           description: Text("\(request.file)\(request.line.map { ":\($0)" } ?? "")"))
                }
            } else {
                List(all) { type in
                    Text("\(type.fileID ?? type.typeName):\(type.line ?? 0)  \(type.previews.first?.displayName ?? "")")
                        .font(.footnote.monospaced())
                }
            }
        }
        .task { all = FindPreviews.findPreviews() }
    }

    /// The preview that starts at the line, or else the last one that starts above it,
    /// so a link to any line inside a preview's body opens that preview.
    private func resolve(_ request: PreviewRequest) -> SnapshotPreviewsCore.Preview? {
        let inFile = FindPreviews.findPreviews().filter { $0.fileID == request.file }
        guard let line = request.line else { return inFile.first?.previews.first }
        let above = inFile.filter { ($0.line ?? 0) <= line }.max { ($0.line ?? 0) < ($1.line ?? 0) }
        return (above ?? inFile.first)?.previews.first
    }
}
