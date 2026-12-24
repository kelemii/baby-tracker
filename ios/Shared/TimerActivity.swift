import ActivityKit
import AppIntents
import Foundation

/// The Live Activity for a running sleep or nursing: on the Lock Screen and in
/// the Dynamic Island. Shared by the app, which starts and ends it (LiveTimers),
/// and the widget, which draws it.
struct TimerActivity: ActivityAttributes {
    typealias ContentState = QuickLog.TimerState
    let entry: Int64
    /// "sleep" or "nursing"
    let type: String
    let child: String
}

/// The buttons on it. iOS runs these in the app, also while the phone is locked.
struct StopTimerIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop timer"
    static let isDiscoverable = false
    @Parameter(title: "Entry") var entry: String

    init() {}
    init(entry: Int64) { self.entry = String(entry) }

    func perform() async throws -> some IntentResult {
        _ = try await QuickLog.stop(try await QuickLog.find(Int64(entry) ?? 0))
        return .result()
    }
}

struct NursingSideIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Change nursing side"
    static let isDiscoverable = false
    @Parameter(title: "Entry") var entry: String
    /// left, right, or pause
    @Parameter(title: "Side") var side: String

    init() {}
    init(entry: Int64, side: String) { self.entry = String(entry); self.side = side }

    func perform() async throws -> some IntentResult {
        let timer = try await QuickLog.find(Int64(entry) ?? 0)
        try await QuickLog.nurse(timer.id, child: timer.child, side: ["left", "right"].contains(side) ? side : nil)
        return .result()
    }
}
