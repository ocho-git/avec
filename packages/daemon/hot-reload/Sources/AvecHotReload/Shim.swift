import Foundation
import InjectionLite

// Avec's side of hot reload, inside the preview host.
//
// Requests: Avec writes `<id>.request` into $AVEC_RELOAD_REQUESTS, holding source paths, one a line: every file changed
// since the build, loaded as one library. Requests are taken in turn.
// Events: one JSON line each in $AVEC_RELOAD_LOG:
//   {"t":…, "event":"started"|"begin"|"compiling"|"compiled"|"failed"|"error"|"needsRebuild"|"problem"|"said"|"reloaded"|"finished",
//    "request":…, "file":…, "detail":…}
// InjectionLite says most of this only through print(), so stdout is teed through a pipe and read here.

nonisolated(unsafe) private var out: FileHandle?
nonisolated(unsafe) private var request: String?
nonisolated(unsafe) private var busy = false
nonisolated(unsafe) private var requestTimer: DispatchSourceTimer?
private let lock = NSLock()

private func emit(_ event: String, file: String? = nil, detail: String? = nil) {
    var line: [String: Any] = ["t": Date().timeIntervalSince1970, "event": event]
    lock.lock(); defer { lock.unlock() }
    if let request { line["request"] = request }
    if let file { line["file"] = file }
    if let detail { line["detail"] = detail }
    guard let data = try? JSONSerialization.data(withJSONObject: line) else { return }
    out?.write(data + Data([0x0a]))
}

@_cdecl("avec_hot_reload_start")
public func avecHotReloadStart() {
    let env = ProcessInfo.processInfo.environment
    guard let path = env["AVEC_RELOAD_LOG"], let requests = env["AVEC_RELOAD_REQUESTS"] else { return }
    FileManager.default.createFile(atPath: path, contents: nil)
    out = FileHandle(forWritingAtPath: path)
    out?.seekToEndOfFile()
    setvbuf(stdout, nil, _IOLBF, 0)
    teeStdout()
    Recompiler.onCompilationEvent = { file, status, detail in emit(status, file: file, detail: detail) }
    NotificationCenter.default.addObserver(forName: Notification.Name("INJECTION_BUNDLE_NOTIFICATION"), object: nil, queue: nil) { _ in
        emit("reloaded")
    }
    watch(requests)
    emit("started")
}

/// Takes requests one at a time, oldest first, checking the folder a few times a second.
private func watch(_ folder: String) {
    let timer = DispatchSource.makeTimerSource(queue: .global())
    timer.schedule(deadline: .now(), repeating: .milliseconds(50))
    timer.setEventHandler {
        guard !busy, let lite = InjectionLite.current else { return }
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? []).filter { $0.hasSuffix(".request") }.sorted()
        guard let name = names.first else { return }
        let file = (folder as NSString).appendingPathComponent(name)
        let sources = ((try? String(contentsOfFile: file, encoding: .utf8)) ?? "").split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let source = sources.joined(separator: "\n")
        try? FileManager.default.removeItem(atPath: file)
        busy = true
        lock.lock(); request = String(name.dropLast(".request".count)); lock.unlock()
        emit("begin", file: source)
        lite.avecReload(sources: sources) {
            // Printed lines reach the tee a moment later: let them in before saying it is finished.
            DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(100)) {
                emit("finished", file: source)
                lock.lock(); request = nil; lock.unlock()
                busy = false
            }
        }
    }
    timer.resume()
    requestTimer = timer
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
                // Everything InjectionLite says, kept, so a reload that stops part way can say where.
                if line.hasPrefix("🔥") { emit("said", detail: String(line.prefix(400))) }
                if line.contains("Size of type") { emit("needsRebuild", detail: line) }
                if line.contains("❌ Compilation failed") { inErrors = true; errors = []; continue }
                if inErrors {
                    if line.contains(": error: ") { errors.append(line.trimmingCharacters(in: .whitespaces)) }
                    if line.hasPrefix("🔥") || line.isEmpty { if !errors.isEmpty { emit("error", detail: errors.prefix(5).joined(separator: "\n")) }; inErrors = false }
                }
                if line.contains("No symbols replaced") || line.contains("Could not locate command") || line.contains("Log scanning failed") { emit("problem", detail: line) }
            }
        }
    }
}
