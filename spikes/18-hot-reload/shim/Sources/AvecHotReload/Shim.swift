import Foundation
import InjectionLite

// Writes one JSON line per event to $AVEC_RELOAD_LOG:
//   {"t":…, "event":"compiling"|"compiled"|"failed"|"reloaded"|"needsRebuild"|"error", "file":…, "detail":…}
// InjectionLite reports most of this only through print(), so stdout is teed through a pipe and read here.

nonisolated(unsafe) private var out: FileHandle?
private let lock = NSLock()

private func emit(_ event: String, file: String? = nil, detail: String? = nil) {
    var line: [String: Any] = ["t": Date().timeIntervalSince1970, "event": event]
    if let file { line["file"] = file }
    if let detail { line["detail"] = detail }
    guard let data = try? JSONSerialization.data(withJSONObject: line) else { return }
    lock.lock(); defer { lock.unlock() }
    out?.write(data + Data([0x0a]))
}

@_cdecl("avec_hot_reload_start")
public func avecHotReloadStart() {
    guard let path = ProcessInfo.processInfo.environment["AVEC_RELOAD_LOG"] else { return }
    FileManager.default.createFile(atPath: path, contents: nil)
    out = FileHandle(forWritingAtPath: path)
    out?.seekToEndOfFile()
    setvbuf(stdout, nil, _IOLBF, 0)
    teeStdout()
    Recompiler.onCompilationEvent = { file, status, detail in emit(status, file: file, detail: detail) }
    NotificationCenter.default.addObserver(forName: Notification.Name("INJECTION_BUNDLE_NOTIFICATION"), object: nil, queue: nil) { _ in
        emit("reloaded")
    }
    emit("started")
}

private func teeStdout() {
    var fds: [Int32] = [0, 0]
    guard pipe(&fds) == 0 else { return }
    let original = dup(STDOUT_FILENO)
    dup2(fds[1], STDOUT_FILENO)
    Thread.detachNewThread {
        let reader = FileHandle(fileDescriptor: fds[0])
        var pending = ""
        var errors: [String] = []
        var inErrors = false
        while true {
            let data = reader.availableData
            if data.isEmpty { break }
            _ = data.withUnsafeBytes { write(original, $0.baseAddress, data.count) }
            pending += String(decoding: data, as: UTF8.self)
            while let nl = pending.firstIndex(of: "\n") {
                let line = String(pending[..<nl]); pending = String(pending[pending.index(after: nl)...])
                if line.contains("Size of type") { emit("needsRebuild", detail: line) }
                if line.contains("❌ Compilation failed") { inErrors = true; errors = []; continue }
                if inErrors {
                    if line.contains(": error: ") { errors.append(line.trimmingCharacters(in: .whitespaces)) }
                    if line.hasPrefix("🔥") || line.isEmpty { if !errors.isEmpty { emit("error", detail: errors.prefix(5).joined(separator: "\n")) }; inErrors = false }
                }
                if line.contains("Hot reload complete") { emit("patched", detail: line) }
                if line.contains("No symbols replaced") || line.contains("Could not locate command") { emit("problem", detail: line) }
            }
        }
    }
}
