import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

enum CaptureResult {
    /// Nothing stored this tick. The reason, if any, is worth showing the user.
    case skipped(String?)
    /// The screen is the same as the last stored capture, which is still up.
    case unchanged(eventId: String, at: Double)
    case captured(MemoryEventRecord, ocrFailed: Bool, screenshotFailed: Bool)
    case failed(String)
}

struct CaptureSettings {
    var interval: Double
    var privateApps: [String]
    var keepScreenshots: Bool
}

/// One long-lived loop: capture, wait, repeat. A single loop cannot overlap
/// itself when OCR is slower than the interval, and settings are re-read on
/// every pass so changes apply without a restart.
final class CaptureService {
    private var loop: Task<Void, Never>?
    private let ocr = OCRService()

    /// Longest edge of the frame handed to OCR. Small UI text needs pixels.
    private static let ocrMaxEdge = 2560
    /// Longest edge of the JPEG kept on disk for later viewing.
    private static let screenshotMaxEdge = 1600
    /// Past this much input silence, the user is away (or watching a film).
    private static let idleSeconds: Double = 300
    /// Out of 256 bits. Below this the frame counts as "the same screen".
    private static let sameScreenBits = 6
    /// A nearly-identical screen is still re-read this often, so slow edits
    /// (typing a paragraph) are not lost.
    private static let refreshSeconds: Double = 45

    private final class LoopState {
        var lastHash: String?
        var lastContextKey: String?
        var lastEventId: String?
        var lastStoredAt: Double = 0
    }

    func start(
        settings: @escaping @MainActor () -> CaptureSettings,
        onResult: @escaping @MainActor (CaptureResult) -> Bool
    ) {
        stop()
        let ocr = self.ocr
        loop = Task.detached(priority: .utility) {
            let state = LoopState()
            while !Task.isCancelled {
                let config = await settings()
                let result = await CaptureService.captureOnce(config: config, state: state, ocr: ocr)
                let accepted = await MainActor.run {
                    !Task.isCancelled && onResult(result)
                }
                if !accepted, case .captured(let event, _, _) = result {
                    if let path = event.screenshotPath { try? FileManager.default.removeItem(atPath: path) }
                    state.lastEventId = nil
                }
                if Task.isCancelled { break }
                let pause = max(1.5, config.interval)
                try? await Task.sleep(nanoseconds: UInt64(pause * 1_000_000_000))
            }
        }
    }

    func stop() {
        loop?.cancel()
        loop = nil
    }

    private static func captureOnce(
        config: CaptureSettings,
        state: LoopState,
        ocr: OCRService
    ) async -> CaptureResult {
        guard CGPreflightScreenCaptureAccess() else {
            return .failed("Screen Recording permission needed (Permissions tab)")
        }
        if isScreenLocked() { return .skipped("Screen locked") }
        if secondsIdle() > idleSeconds { return .skipped("Idle") }

        let context = await AppContext.frontmost()
        if PrivacyRules.isPrivate(context.appId, denylist: config.privateApps) {
            return .skipped("Private app in front, not capturing")
        }
        if context.isPrivateBrowsing {
            return .skipped("Private browser window, not capturing")
        }

        do {
            let image = try await captureDisplay(context: context, privateApps: config.privateApps)
            let now = Date().timeIntervalSince1970
            let hash = PerceptualHash.averageHash(image)

            if let lastHash = state.lastHash, let lastId = state.lastEventId,
               state.lastContextKey == context.key {
                let distance = PerceptualHash.hamming(lastHash, hash)
                let fresh = now - state.lastStoredAt < refreshSeconds
                if distance == 0 || (distance <= sameScreenBits && fresh) {
                    return .unchanged(eventId: lastId, at: now)
                }
            }

            let text = try? ocr.recognize(image)
            let screenshot = config.keepScreenshots ? saveJPEG(image, at: now) : nil
            let id = UUID().uuidString
            let event = MemoryEventRecord(
                id: id,
                timestampStart: now,
                timestampEnd: now,
                source: context.url == nil ? "screen" : "browser",
                appId: context.appId,
                windowTitle: context.windowTitle,
                url: context.url,
                ocrText: text,
                tags: context.url != nil ? ["browser"] : [],
                screenshotPath: screenshot,
                perceptualHash: hash
            )
            state.lastHash = hash
            state.lastContextKey = context.key
            state.lastEventId = id
            state.lastStoredAt = now
            return .captured(event, ocrFailed: text == nil, screenshotFailed: config.keepScreenshots && screenshot == nil)
        } catch {
            let failure = error as NSError
            return .failed("Screen capture failed (\(failure.domain) \(failure.code))")
        }
    }

    private static func captureDisplay(context: FrontAppContext, privateApps: [String]) async throws -> CGImage {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let focused = content.displays.first { $0.displayID == context.displayID }
        guard let display = focused ?? content.displays.first else {
            throw NSError(domain: "Sutra", code: 1, userInfo: [NSLocalizedDescriptionKey: "No display available"])
        }

        // Private apps are cut out of the frame even when they are only
        // visible in the background, and so is Sutra's own popover.
        let ownBundleId = Bundle.main.bundleIdentifier
        let excluded = content.applications.filter { app in
            app.bundleIdentifier == ownBundleId
                || PrivacyRules.isPrivate(app.bundleIdentifier, denylist: privateApps)
        }
        let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])

        // Capture at up to 2x, keeping the display's aspect ratio.
        let scale = min(Double(filter.pointPixelScale), 2)
        var width = Double(display.width) * scale
        var height = Double(display.height) * scale
        let longest = max(width, height)
        if longest > Double(ocrMaxEdge) {
            width *= Double(ocrMaxEdge) / longest
            height *= Double(ocrMaxEdge) / longest
        }

        let config = SCStreamConfiguration()
        config.width = max(1, Int(width))
        config.height = max(1, Int(height))
        config.showsCursor = false
        config.capturesAudio = false
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    }

    private static func secondsIdle() -> Double {
        guard let anyInput = CGEventType(rawValue: ~0) else { return 0 }
        return CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyInput)
    }

    private static func isScreenLocked() -> Bool {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        return (session["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue ?? false
    }

    private static func saveJPEG(_ image: CGImage, at timestamp: Double) -> String? {
        Paths.ensureDirectories()
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd'T'HH-mm-ss.SSS"
        let name = formatter.string(from: Date(timeIntervalSince1970: timestamp))
        let url = Paths.screenshotsDir.appendingPathComponent("\(name).jpg")

        let small = downscale(image, maxEdge: screenshotMaxEdge)
        guard let destination = CGImageDestinationCreateWithURL(
            url as CFURL, UTType.jpeg.identifier as CFString, 1, nil
        ) else { return nil }
        let options = [kCGImageDestinationLossyCompressionQuality: 0.6] as CFDictionary
        CGImageDestinationAddImage(destination, small, options)
        return CGImageDestinationFinalize(destination) ? url.path : nil
    }

    private static func downscale(_ image: CGImage, maxEdge: Int) -> CGImage {
        let longest = max(image.width, image.height)
        guard longest > maxEdge else { return image }
        let factor = Double(maxEdge) / Double(longest)
        let width = max(1, Int(Double(image.width) * factor))
        let height = max(1, Int(Double(image.height) * factor))
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ) else { return image }
        context.interpolationQuality = .medium
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return context.makeImage() ?? image
    }
}

enum PerceptualHash {
    /// 16x16 average hash as a 256-character bit string.
    static func averageHash(_ image: CGImage, size: Int = 16) -> String {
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
        bits.reserveCapacity(size * size)
        for i in 0..<(size * size) {
            bits.append(ptr[i] >= avg ? "1" : "0")
        }
        return bits
    }

    static func hamming(_ a: String, _ b: String) -> Int {
        var distance = abs(a.utf8.count - b.utf8.count)
        for (x, y) in zip(a.utf8, b.utf8) where x != y {
            distance += 1
        }
        return distance
    }
}
