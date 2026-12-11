import Foundation
import XCTest
@testable import Sutra

final class ActivityTests: XCTestCase {
    private func temporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    private func capture(_ id: String, _ title: String, _ text: String, at time: Double) -> MemoryEventRecord {
        MemoryEventRecord(id: id, timestampStart: time, timestampEnd: time, source: "screen",
                          appId: "com.tinyspeck.slackmacgap", windowTitle: title, url: nil,
                          ocrText: text, tags: [], screenshotPath: nil, perceptualHash: nil)
    }

    func testHistoryPaginationAndForget() throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = MemoryStore(database: directory.appendingPathComponent("test.db"))
        defer { store.close() }
        store.migrate()
        let now = Date().timeIntervalSince1970
        for id in ["a", "b", "c"] { XCTAssertTrue(store.insert(capture(id, id, "OCR for " + id, at: now))) }
        let first = try XCTUnwrap(store.recentCaptures(limit: 1).first)
        XCTAssertEqual(first.id, "c")
        XCTAssertEqual(store.recentCaptures(before: first).map(\.id), ["b", "a"])
        XCTAssertEqual(store.capture(id: "b")?.event.ocrText, "OCR for b")
        XCTAssertEqual(store.forget(since: now), 3)
        XCTAssertNil(store.capture(id: "b"))
    }

    func testModelOnlyClosesRelatedTasksWithEvidenceInLatestCapture() throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = MemoryStore(database: directory.appendingPathComponent("test.db"))
        defer { store.close() }
        store.migrate()
        let now = Date().timeIntervalSince1970
        XCTAssertTrue(store.insert(capture("a", "#pricing", "I'll send the pricing deck by Friday.", at: now - 70)))
        XCTAssertTrue(store.insert(capture("b", "#support", "I'll review the customer account today.", at: now - 60)))
        XCTAssertNotNil(store.detectOpenTasks())
        XCTAssertTrue(store.insert(capture("c", "#pricing", "Sent the pricing deck to Priya just now.", at: now)))
        let latest = try XCTUnwrap(store.capture(id: "c")?.event)
        let related = store.modelTasks(for: latest, since: now - 100)
        let target = try XCTUnwrap(related.first)
        XCTAssertEqual(related.count, 1)
        let other = try XCTUnwrap(store.listOpenTasks().first { $0.eventID == "b" })
        let noMatch = LLMAnalysis.Result(tasks: [], closures: [
            .init(id: target.id, evidence: "I didn't send anything"),
            .init(id: other.id, evidence: "Sent the pricing deck to Priya"),
        ])
        XCTAssertEqual(store.applyModelResult(noMatch, to: latest, existing: related)?.closed, 0)
        let valid = LLMAnalysis.Result(tasks: [], closures: [.init(id: target.id, evidence: "Sent the pricing deck to Priya")])
        XCTAssertEqual(store.applyModelResult(valid, to: latest, existing: related)?.closed, 1)
        XCTAssertEqual(store.listOpenTasks().map(\.id), [other.id])
    }

    func testDiagnosticsPersistsAndCanBeCleared() throws {
        let directory = try temporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("test.log")
        let log = Diagnostics(url: url)
        log.record("OCR", "Recognition failed")
        log.record("OCR", "Recognition failed")
        let reloaded = Diagnostics(url: url)
        XCTAssertEqual(reloaded.lines.count, 1)
        XCTAssertTrue(reloaded.lines.first?.hasSuffix("[OCR] Recognition failed") ?? false)
        reloaded.clear()
        XCTAssertTrue(Diagnostics(url: url).lines.isEmpty)
    }
}
