import Foundation

/// Local, bounded operational metadata. Callers supply fixed messages and counts,
/// never OCR text, window titles, URLs, keys, provider payloads or raw errors.
final class Diagnostics {
    private let limit = 200
    private let url: URL
    private(set) var lines: [String]

    init(url: URL = Paths.diagnosticsPath) {
        self.url = url
        let existing = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        lines = existing.split(separator: "\n").suffix(limit).map(String.init)
    }

    func record(_ category: String, _ message: String) {
        let entry = "[\(category)] \(message)"
        if lines.last?.hasSuffix(" " + entry) == true { return }
        lines.append(Date().ISO8601Format() + " " + entry)
        if lines.count > limit { lines.removeFirst(lines.count - limit) }
        save()
    }

    func clear() {
        lines.removeAll()
        save()
    }

    private func save() {
        let output = lines.isEmpty ? "" : lines.joined(separator: "\n") + "\n"
        try? output.write(to: url, atomically: true, encoding: .utf8)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
}
