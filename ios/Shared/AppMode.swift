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
