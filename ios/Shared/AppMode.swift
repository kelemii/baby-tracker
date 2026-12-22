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
