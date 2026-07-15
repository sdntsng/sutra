import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

enum CaptureResult {
    case skipped
    case captured(MemoryEventRecord)
    case failed(String)
}

final class CaptureService {
    private var timer: Timer?
    private var isRunning = false
    private var lastHash: String?
    private let ocr = OCRService()
    private let queue = DispatchQueue(label: "ai.sutrana.capture", qos: .utility)

    func start(interval: Double, onResult: @escaping (CaptureResult) -> Void) {
        stop()
        isRunning = true
        let secs = max(1.5, interval)
        DispatchQueue.main.async {
            self.timer = Timer.scheduledTimer(withTimeInterval: secs, repeats: true) { [weak self] _ in
                self?.tick(onResult: onResult)
            }
            self.timer?.tolerance = secs * 0.2
            self.tick(onResult: onResult)
        }
    }

    func stop() {
        isRunning = false
        timer?.invalidate()
        timer = nil
    }

    private func tick(onResult: @escaping (CaptureResult) -> Void) {
        guard isRunning else { return }
        let privateApps = Defaults.privateApps
        queue.async {
            Task {
                do {
                    let context = AppContext.frontmost()
                    if let appId = context.appId, privateApps.contains(where: { appId.localizedCaseInsensitiveContains($0) || $0.localizedCaseInsensitiveContains(appId) }) {
                        await MainActor.run { onResult(.skipped) }
                        return
                    }

                    let cgImage = try await self.captureActiveDisplay()
                    let hash = PerceptualHash.averageHash(cgImage)
                    if let last = self.lastHash, PerceptualHash.hamming(last, hash) <= 3 {
                        await MainActor.run { onResult(.skipped) }
                        return
                    }
                    self.lastHash = hash

                    let ocrText = await self.ocr.recognize(cgImage)
                    let screenshotPath = self.saveJPEG(cgImage)
                    let now = Date().timeIntervalSince1970
                    let event = MemoryEventRecord(
                        id: UUID().uuidString,
                        timestampStart: now,
                        timestampEnd: now,
                        source: context.url == nil ? "screen" : "browser",
                        appId: context.appId,
                        windowTitle: context.windowTitle,
                        url: context.url,
                        ocrText: ocrText,
                        tags: context.url != nil ? ["browser"] : [],
                        screenshotPath: screenshotPath,
                        perceptualHash: hash
                    )
                    await MainActor.run { onResult(.captured(event)) }
                } catch {
                    await MainActor.run { onResult(.failed(error.localizedDescription)) }
                }
            }
        }
    }

    private func captureActiveDisplay() async throws -> CGImage {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first else {
            throw NSError(domain: "Sutrana", code: 1, userInfo: [NSLocalizedDescriptionKey: "No display available"])
        }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let config = SCStreamConfiguration()
        config.width = max(1280, display.width / 2)
        config.height = max(720, display.height / 2)
        config.scalesToFit = true
        config.showsCursor = false
        config.capturesAudio = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        return image
    }

    private func saveJPEG(_ image: CGImage) -> String? {
        Paths.ensureDirectories()
        let stamp = ISO8601DateFormatter().string(from: Date()).replacingOccurrences(of: ":", with: "-")
        let url = Paths.screenshotsDir.appendingPathComponent("\(stamp).jpg")
        let rep = NSBitmapImageRep(cgImage: image)
        guard let data = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.55]) else { return nil }
        do {
            try data.write(to: url)
            return url.path
        } catch {
            return nil
        }
    }
}

enum PerceptualHash {
    static func averageHash(_ image: CGImage, size: Int = 8) -> String {
        guard let context = CGContext(
            data: nil,
            width: size,
            height: size,
            bitsPerComponent: 8,
            bytesPerRow: size,
            space: CGColorSpaceCreateDeviceGray(),
            bitmapInfo: CGImageAlphaInfo.none.rawValue
        ) else {
            return "0"
        }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
        guard let data = context.data else { return "0" }
        let ptr = data.bindMemory(to: UInt8.self, capacity: size * size)
        var total = 0
        for i in 0..<(size * size) { total += Int(ptr[i]) }
        let avg = total / (size * size)
        var bits = ""
        for i in 0..<(size * size) {
            bits.append(ptr[i] >= avg ? "1" : "0")
        }
        return bits
    }

    static func hamming(_ a: String, _ b: String) -> Int {
        let n = min(a.count, b.count)
        var d = abs(a.count - b.count)
        for i in 0..<n {
            if a[a.index(a.startIndex, offsetBy: i)] != b[b.index(b.startIndex, offsetBy: i)] {
                d += 1
            }
        }
        return d
    }
}
