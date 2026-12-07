import Foundation

struct MemoryEventRecord {
    var id: String
    var timestampStart: Double
    var timestampEnd: Double
    var source: String
    var appId: String?
    var windowTitle: String?
    var url: String?
    var ocrText: String?
    var tags: [String]
    var screenshotPath: String?
    var perceptualHash: String?
}

struct OpenTaskRow: Identifiable, Equatable {
    let id: String
    let eventID: String?
    let title: String
    let source: String?
    let appId: String?
    let contextSnippet: String?
    let kind: String
    /// Hours since the loop was first seen on screen.
    let stalenessHours: Double
    let status: String
    let counterparty: String?
    let owner: String?
    let dueHint: String?
    let suggestedReply: String?
    let extractor: String?
}

struct SearchHitRow: Identifiable, Equatable {
    let id: String
    let timestamp: Double
    let appId: String?
    let windowTitle: String?
    let excerpt: String
    let screenshotPath: String?
    /// Other captures of the same window in the same sitting that also matched.
    var similarCount: Int
}

/// One captured event as the open-loop detector sees it.
struct ScanEvent {
    let id: String
    let timestampStart: Double
    let timestampEnd: Double
    let source: String
    let appId: String?
    let windowTitle: String?
    let ocrText: String?
    let transcript: String?
    let url: String?
}

struct CaptureHistoryRow: Identifiable {
    let event: ScanEvent
    let screenshotPath: String?

    var id: String { event.id }

    var savedScreenshot: URL? {
        guard let screenshotPath, Paths.isScreenshot(screenshotPath),
              FileManager.default.fileExists(atPath: screenshotPath) else { return nil }
        return URL(fileURLWithPath: screenshotPath)
    }
}
