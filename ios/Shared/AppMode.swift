import Foundation

/// Which tracker the app opens: the phone's own database (Naplet on its own),
/// or a paired server. Kept in the app group, so the widget follows the app.
enum AppMode {
    private static let key = "useLocalStore"

    static var groupID: String? { Bundle.main.object(forInfoDictionaryKey: "BTAppGroup") as? String }

    static var groupFolder: URL? {
        groupID.flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
    }

    private static var defaults: UserDefaults { groupID.flatMap { UserDefaults(suiteName: $0) } ?? .standard }

    /// The iCloud switch in Settings, for this phone only: on unless switched off. Off,
    /// nothing is sent to iCloud or asked of it (see CloudSync.setOn).
    static var cloudOn: Bool {
        get { defaults.object(forKey: "cloudOn") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "cloudOn") }
    }

    /// Set from switching iCloud off until this phone, with it on again, has heard from
    /// iCloud in full. In between, a child that is gone from iCloud is not removed here.
    static var cloudCatchUp: Bool {
        get { defaults.bool(forKey: "cloudCatchUp") }
        set { defaults.set(newValue, forKey: "cloudCatchUp") }
    }

    /// What iCloud sync last reported, for Settings.
    static var syncStatus: String {
        get { defaults.string(forKey: "syncStatus") ?? "Not backed up to iCloud yet" }
        set { defaults.set(newValue, forKey: "syncStatus") }
    }

    /// When iCloud last answered in full with what is new, and it was stored: the log
    /// on this iPhone holds what other phones had uploaded by then.
    static var syncedAt: Date? {
        get { defaults.object(forKey: "syncedAt") as? Date }
        set { defaults.set(newValue, forKey: "syncedAt") }
    }

    /// Which iCloud this phone's sync bookkeeping belongs to: Apple's test one
    /// (builds installed from Xcode) or the real one (TestFlight, App Store).
    static var cloudEnvironment: String? {
        get { defaults.string(forKey: "cloudEnvironment") }
        set { defaults.set(newValue, forKey: "cloudEnvironment") }
    }

    /// Whether every record field has been created in the test iCloud.
    static var schemaSeed: String {
        get { defaults.string(forKey: "schemaSeed") ?? "" }
        set { defaults.set(newValue, forKey: "schemaSeed") }
    }

    /// The name others see on what this person logs.
    static var userName: String {
        get { defaults.string(forKey: "userName") ?? "" }
        set { defaults.set(String(newValue.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40)), forKey: "userName") }
    }

    /// This person's iCloud user id in this app, to tell their entries apart.
    static var userID: String {
        get { defaults.string(forKey: "userID") ?? "" }
        set { defaults.set(newValue, forKey: "userID") }
    }

    /// Set when something iCloud sent couldn't be stored: at the next launch
    /// the app asks iCloud for everything again.
    static var syncRefetch: Bool {
        get { defaults.bool(forKey: "syncRefetch") }
        set { defaults.set(newValue, forKey: "syncRefetch") }
    }

    /// Something the person should be told the next time they look at the app.
    static var notice: String {
        get { defaults.string(forKey: "notice") ?? "" }
        set { defaults.set(newValue, forKey: "notice") }
    }

    /// "Keep my server up to date": the log on this iPhone is also sent to the
    /// server this phone is paired with (see ServerMirror).
    static var mirrorOn: Bool {
        get { defaults.bool(forKey: "mirrorOn") }
        set { defaults.set(newValue, forKey: "mirrorOn") }
    }

    /// What sending to the server last reported, for Settings.
    static var mirrorStatus: String {
        get { defaults.string(forKey: "mirrorStatus") ?? "" }
        set { defaults.set(newValue, forKey: "mirrorStatus") }
    }

    /// The paired server's address as shown to the person; empty if not paired.
    static var serverHost: String {
        get { defaults.string(forKey: "serverHost") ?? "" }
        set { defaults.set(newValue, forKey: "serverHost") }
    }

    /// What gets a Live Activity on this phone (Settings, Reminders). In the app group,
    /// so that the app, Siri and the Live Activity's buttons all go by the same.
    static var lockScreen: LockScreen {
        get {
            var s = LockScreen()
            if let v = defaults.object(forKey: "lockScreen.sleep") as? Bool { s.sleep = v }
            if let v = defaults.object(forKey: "lockScreen.nursing") as? Bool { s.nursing = v }
            if let v = defaults.object(forKey: "lockScreen.from") as? Int { s.from = v }
            if let v = defaults.object(forKey: "lockScreen.until") as? Int { s.until = v }
            return s
        }
        set {
            defaults.set(newValue.sleep, forKey: "lockScreen.sleep")
            defaults.set(newValue.nursing, forKey: "lockScreen.nursing")
            defaults.set(newValue.from, forKey: "lockScreen.from")
            defaults.set(newValue.until, forKey: "lockScreen.until")
        }
    }

    /// On a phone that never chose: the on-phone log, unless it's already
    /// paired with a server.
    static func chooseDefault(paired: Bool) {
        if defaults.object(forKey: key) == nil { isLocal = !paired }
    }

    static var isLocal: Bool {
        get { defaults.bool(forKey: key) }
        set { defaults.set(newValue, forKey: key) }
    }
}

/// Which running timers show on the Lock Screen and in the Dynamic Island.
/// (Which day a sleep counts for is a rule of its own: see sleep.js.)
struct LockScreen: Equatable {
    var sleep = true, nursing = true
    /// A sleep shows if it starts from `from` and before `until`, in minutes after
    /// midnight. The time between may cross midnight; the same time twice is all day.
    var from = 19 * 60, until = 6 * 60

    func shows(_ type: String, started: Date, calendar: Calendar = .current) -> Bool {
        guard type == "sleep" else { return nursing }
        guard sleep else { return false }
        let t = calendar.dateComponents([.hour, .minute], from: started), at = (t.hour ?? 0) * 60 + (t.minute ?? 0)
        if from == until { return true }
        return from < until ? at >= from && at < until : at >= from || at < until
    }

    /// Changes from the page: any of sleep, nursing (on or off), from and until ("19:00").
    mutating func update(from message: [String: Any]) {
        if let v = message["sleep"] as? Bool { sleep = v }
        if let v = message["nursing"] as? Bool { nursing = v }
        if let v = Self.minutes(message["from"]) { from = v }
        if let v = Self.minutes(message["until"]) { until = v }
    }

    var forPage: [String: Any] { ["sleep": sleep, "nursing": nursing, "from": Self.clock(from), "until": Self.clock(until)] }

    private static func minutes(_ v: Any?) -> Int? {
        let hm = (v as? String ?? "").split(separator: ":").map { Int($0) ?? -1 }
        guard hm.count >= 2, (0..<24).contains(hm[0]), (0..<60).contains(hm[1]) else { return nil }
        return hm[0] * 60 + hm[1]
    }
    private static func clock(_ m: Int) -> String { String(format: "%02d:%02d", m / 60, m % 60) }
}
