import CoreGraphics
import Foundation
import Vision

final class OCRService {
    /// Synchronous on purpose: call it from a background task. Reading
    /// `request.results` after `perform` avoids the completion-handler path,
    /// which can fire in addition to a thrown error.
    func recognize(_ image: CGImage) -> String {
        let request = VNRecognizeTextRequest()
        // Memory is only as good as the text in it; `.fast` drops too much
        // small UI text to be worth the saved milliseconds.
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.automaticallyDetectsLanguage = true
        let handler = VNImageRequestHandler(cgImage: image, options: [:])
        do {
            try handler.perform([request])
        } catch {
            return ""
        }
        let observations = request.results ?? []
        return observations
            .compactMap { $0.topCandidates(1).first?.string }
            .joined(separator: "\n")
    }
}
