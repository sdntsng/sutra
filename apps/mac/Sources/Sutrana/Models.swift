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
    let title: String
    let source: String?
    let appId: String?
    let contextSnippet: String?
    let kind: String
    let stalenessHours: Double
    let status: String
}
