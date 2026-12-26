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
    /// When this activity was started (not the sleep). Missing on one from an older version.
    var began: Date?
}

/// The buttons on it. iOS runs these in the app, also while the phone is locked.
struct StopTimerIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop timer"
    static let isDiscoverable = false
    @Parameter(title: "Entry") var entry: String

    init() {}
    init(entry: Int64) { self.entry = String(entry) }

    func perform() async throws -> some IntentResult {
        try await QuickLog.stopButton(Int64(entry) ?? 0)
        return .result()
    }
}

struct NightWakeIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Awake or back asleep"
    static let isDiscoverable = false
    @Parameter(title: "Entry") var entry: String
    /// What the button said: true for Awake, false for Back asleep. Not "the other
    /// one", so a tap on something old, or a second tap, can't undo it.
    @Parameter(title: "Awake") var awake: Bool

    init() {}
    init(entry: Int64, awake: Bool) { self.entry = String(entry); self.awake = awake }

    func perform() async throws -> some IntentResult {
        try await QuickLog.wakeButton(Int64(entry) ?? 0, awake: awake)
        return .result()
    }
}

struct NursingSideIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Change nursing side"
    static let isDiscoverable = false
    @Parameter(title: "Entry") var entry: String
    /// left or right
    @Parameter(title: "Side") var side: String
    /// The button showed this side in use: pause it, but not the other one if
    /// someone has changed sides since.
    @Parameter(title: "Pause", default: false) var pause: Bool

    init() {}
    init(entry: Int64, side: String, pause: Bool) { self.entry = String(entry); self.side = side; self.pause = pause }

    func perform() async throws -> some IntentResult {
        guard ["left", "right"].contains(side) else { return .result() }
        try await QuickLog.sideButton(Int64(entry) ?? 0, side: side, pause: pause)
        return .result()
    }
}
