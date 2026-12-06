import CryptoKit
import Foundation

/// Open-loop rules. This is a line-for-line port of
/// `packages/memory/src/open-tasks.ts`: the menu-bar app and the MCP server
/// scan the same database, and derive task ids from the same normalised key,
/// so a loop found by either lands on one row. Change both together.
enum LoopContext {
    case chat
    case collab
    case meeting
}

struct LoopCandidate {
    let kind: String
    let key: String
    let title: String
    let snippet: String
    /// Hold the task back until this time (unix seconds); nil shows it now.
    let holdUntil: Double?

    var id: String { OpenLoopDetector.taskId(forKey: key) }
}

enum OpenLoopDetector {
    static let unansweredAfterSeconds: Double = 4 * 3600
    static let meetingSettleSeconds: Double = 3600
    static let meetingMinSpanSeconds: Double = 300
    static let expireAfterSeconds: Double = 14 * 86400
    static let maxCommitmentsPerEvent = 3

    private static let commitment = regex(
        #"\b(?:i(?:'|’)?ll|i will|i can|let me|we(?:'|’)?ll|we will)\s+(?:send|share|get back|follow up|circle back|draft|review|check|look into|update|ping|email|call|intro|introduce|schedule|set up|forward)\b|\bi promise\b|\bi owe you\b"#
    )
    private static let ask = regex(
        #"\b(?:can you|could you|would you|will you|let me know|any updates?|following up|follow-up on|gentle reminder|just checking in|circling back|waiting (?:on|for) you|when can (?:you|we)|are you able to)\b"#
    )
    private static let meetingTitle = regex(#"\b(?:zoom meeting|google meet|meet -|huddle|webex meeting)\b"#)
    private static let chatTitle = regex(
        #"\b(?:gmail|inbox|slack|whatsapp|outlook|linkedin|messenger|telegram|discord|microsoft teams)\b"#
    )

    private static let chatApps = [
        "slack", "com.apple.mail", "com.apple.mobilesms", "whatsapp", "discord",
        "com.microsoft.teams", "telegram", "signal", "com.microsoft.outlook",
        "superhuman", "sparkdesktop", "mimestream", "com.facebook.archon",
    ]
    private static let chatHosts = [
        "mail.google.com", "outlook.live.com", "outlook.office.com", "outlook.office365.com",
        "app.slack.com", "web.whatsapp.com", "discord.com/channels", "teams.microsoft.com",
        "teams.live.com", "web.telegram.org", "linkedin.com/messaging", "x.com/messages",
        "twitter.com/messages", "messenger.com", "mail.proton.me", "app.hey.com",
        "app.intercom.com",
    ]
    private static let collabHosts = ["github.com", "linear.app", "notion.so", "docs.google.com"]
    private static let collabApps = ["com.linear", "notion.id"]
    private static let meetingApps = [
        "us.zoom.xos", "com.apple.facetime", "com.cisco.webexmeetingsapp", "com.webex.meetingmanager",
    ]
    private static let meetingHosts = ["meet.google.com/", "zoom.us/j/", "zoom.us/wc/", "whereby.com/"]
    private static let browserApps = [
        "safari", "chrome", "thebrowser", "firefox", "edgemac", "brave", "vivaldi", "opera",
    ]

    private static func regex(_ pattern: String) -> NSRegularExpression {
        // Patterns are compile-time constants; a typo should fail loudly in development.
        try! NSRegularExpression(pattern: pattern, options: [.caseInsensitive])
    }

    private static func matches(_ regex: NSRegularExpression, _ text: String) -> Bool {
        regex.firstMatch(in: text, range: NSRange(text.startIndex..<text.endIndex, in: text)) != nil
    }

    private static func contains(_ list: [String], _ haystack: String) -> Bool {
        !haystack.isEmpty && list.contains { haystack.contains($0) }
    }

    /// Lower-case, keep only a-z and 0-9, single spaces, at most `max` characters.
    static func normalizeKey(_ text: String, max: Int = 80) -> String {
        var out = ""
        var pendingSpace = false
        for scalar in text.lowercased().unicodeScalars {
            let v = scalar.value
            if (v >= 97 && v <= 122) || (v >= 48 && v <= 57) {
                if pendingSpace && !out.isEmpty { out.append(" ") }
                pendingSpace = false
                out.unicodeScalars.append(scalar)
            } else {
                pendingSpace = true
            }
        }
        return String(out.prefix(max)).trimmingCharacters(in: .whitespaces)
    }

    static func taskId(forKey key: String) -> String {
        let digest = Insecure.SHA1.hash(data: Data(key.utf8))
        return String(digest.map { String(format: "%02x", $0) }.joined().prefix(16))
    }

    static func clip(_ text: String, _ max: Int) -> String {
        let cleaned = text
            .split(whereSeparator: { $0.isWhitespace })
            .joined(separator: " ")
        return cleaned.count <= max ? cleaned : String(cleaned.prefix(max)) + "…"
    }

    static func localDayKey(_ timestamp: Double) -> String {
        // Gregorian on purpose: the Node side formats the same key, and the
        // user's own calendar (Buddhist, Japanese) would give another year.
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .current
        let c = calendar.dateComponents(
            [.year, .month, .day],
            from: Date(timeIntervalSince1970: timestamp)
        )
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    static func classify(_ event: ScanEvent) -> LoopContext? {
        let app = (event.appId ?? "").lowercased()
        let url = (event.url ?? "").lowercased()
        let title = event.windowTitle ?? ""

        if contains(meetingApps, app) || contains(meetingHosts, url) || matches(meetingTitle, title) {
            return .meeting
        }
        if event.source == "call" { return .meeting }
        if event.source == "chat" || contains(chatApps, app) || contains(chatHosts, url) { return .chat }
        if contains(collabApps, app) || contains(collabHosts, url) { return .collab }
        if url.isEmpty && contains(browserApps, app) && matches(chatTitle, title) { return .chat }
        return nil
    }

    static func candidates(for event: ScanEvent) -> [LoopCandidate] {
        guard let context = classify(event) else { return [] }
        let title = (event.windowTitle ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var out: [LoopCandidate] = []

        if context == .meeting {
            let name = title.isEmpty ? "Meeting" : title
            out.append(
                LoopCandidate(
                    kind: "meeting",
                    key: "meeting|\(normalizeKey(name))|\(localDayKey(event.timestampStart))",
                    title: clip("Meeting follow-up: \(name)", 160),
                    snippet: clip("You were in “\(name)”. Any notes or follow-ups to send?", 200),
                    holdUntil: max(event.timestampEnd, event.timestampStart) + meetingSettleSeconds
                )
            )
        }

        let lines = "\(event.ocrText ?? "")\n\(event.transcript ?? "")"
            .split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { $0.count >= 12 && $0.count <= 400 }

        var commitments = 0
        var asked = false
        for line in lines {
            if commitments < maxCommitmentsPerEvent && matches(commitment, line) {
                let norm = normalizeKey(line)
                if norm.count >= 10 {
                    commitments += 1
                    out.append(
                        LoopCandidate(
                            kind: "commitment",
                            key: "commitment|\(norm)",
                            title: clip("Follow up: “\(clip(line, 110))”", 160),
                            snippet: clip(title.isEmpty ? line : "\(title): \(line)", 200),
                            holdUntil: nil
                        )
                    )
                }
                continue
            }
            if !asked && context == .chat && matches(ask, line) {
                let norm = normalizeKey(line)
                if norm.count >= 10 {
                    asked = true
                    out.append(
                        LoopCandidate(
                            kind: "unanswered",
                            key: "unanswered|\(normalizeKey(title, max: 60))|\(norm)",
                            title: clip("Possible unanswered ask\(title.isEmpty ? "" : ": \(title)")", 160),
                            snippet: clip(line, 200),
                            holdUntil: event.timestampStart + unansweredAfterSeconds
                        )
                    )
                }
            }
        }
        return out
    }
}
