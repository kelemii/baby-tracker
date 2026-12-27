import Foundation
import WebKit
import WidgetKit

@MainActor
final class AppModel: ObservableObject {
    @Published var config: ServerConfig? = ConfigStore.load()
    @Published var checking = false
    @Published var alert: String?
    /// A setup link that arrived while this phone is already paired. It is only
    /// used after the person confirms (see RootView).
    @Published var pendingLink: ServerConfig?
    /// Naplet used on its own: data in the phone's database, no server.
    @Published var local = AppMode.isLocal
    private var observers: [NSObjectProtocol] = []

    init() {
        for (name, on) in [(Notification.Name.napletLeaveLocal, false), (.napletUseLocal, true)] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.setLocal(on) }
            })
        }
        // Older versions opened the server's own pages, which kept the phone's token in a
        // cookie. The app's screens use none: whatever is left of those goes.
        Task { await WKWebsiteDataStore.default().removeData(ofTypes: [WKWebsiteDataTypeCookies], modifiedSince: .distantPast) }
    }

    func setLocal(_ on: Bool) {
        AppMode.isLocal = on
        local = on
        WidgetCenter.shared.reloadAllTimelines()
        Task {
            await Reminders.refresh()
            await LiveTimers.refresh()
        }
    }

    /// A babytracker:// link was opened. Any app or web page can open one, so a
    /// link never replaces a working setup by itself: that would point the app
    /// at whatever server the link names and forget the real one.
    func open(link text: String) async {
        if config != nil || local, let candidate = ServerConfig(pairingLink: text) {
            pendingLink = candidate
            return
        }
        await pair(with: text)
    }

    /// Validates a setup link, checks the server accepts it, then saves it.
    func pair(with text: String) async {
        guard let candidate = ServerConfig(pairingLink: text) else {
            alert = "That isn't a Naplet setup link. In Home Assistant open Baby → Settings → Phone app and create a new one."
            return
        }
        await pair(candidate)
    }

    /// Checks the server accepts this setup, then saves it.
    func pair(_ candidate: ServerConfig) async {
        checking = true
        defer { checking = false }
        do {
            try await Connection.check(candidate)
            await clearWebData()
            // a list of changes kept for another server means nothing to this one
            if candidate != config { ServerMirror.shared.setOn(false) }
            ConfigStore.save(candidate)
            config = candidate
            AppMode.serverHost = candidate.url.host ?? ""
            AppMode.isLocal = false
            local = false
            WidgetCenter.shared.reloadAllTimelines()
            await Reminders.refresh()
            await LiveTimers.refresh()
        } catch {
            alert = error.localizedDescription
        }
    }

    /// Pairs with a server while the log stays on this iPhone: the server is
    /// sent a copy of every change ("Keep my server up to date").
    func pairForUpdates(_ candidate: ServerConfig) async {
        checking = true
        defer { checking = false }
        do {
            try await Connection.check(candidate)
            ConfigStore.save(candidate)
            config = candidate
            AppMode.serverHost = candidate.url.host ?? ""
            ServerMirror.shared.setOn(true)
            alert = "This iPhone now keeps \(candidate.url.host ?? "your server") up to date. You can switch it off in Settings, under Data and backups."
        } catch {
            alert = error.localizedDescription
        }
    }

    /// Forget this server (sign out on this phone).
    func forget() {
        ServerMirror.shared.setOn(false)
        AppMode.serverHost = ""
        ConfigStore.clear()
        config = nil
        WidgetCenter.shared.reloadAllTimelines()
        Task {
            await Reminders.removeAll()
            await LiveTimers.refresh()
            await clearWebData()
        }
    }

    private func clearWebData() async {
        let store = WKWebsiteDataStore.default()
        await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }
}

enum Connection {
    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    /// One authenticated request to the server, with the same certificate rules
    /// as the screens' requests (ServerAPI).
    static func check(_ config: ServerConfig) async throws {
        let delegate = PinningDelegate(config: config)
        let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        var request = URLRequest(url: config.url.appendingPathComponent("api/health"), timeoutInterval: 15)
        request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")

        let response: URLResponse
        do {
            response = try await session.data(for: request).1
        } catch {
            if config.pin != nil, (error as? URLError)?.code == .cancelled {
                // Trust.evaluate refused the server's certificate
                throw Failure("The server at \(config.url.host ?? "that address") has a different certificate from the one in this setup link, so nothing was sent to it. Create a new setup link in Home Assistant.")
            }
            throw Failure("Couldn't reach \(config.url.host ?? "the server"). If you're away from home, check the VPN is connected.\n\n\(error.localizedDescription)")
        }
        switch (response as? HTTPURLResponse)?.statusCode ?? 0 {
        case 200: return
        case 401: throw Failure("The server didn't accept this setup link. It may have been removed; create a new one in Home Assistant.")
        case 429: throw Failure("Too many failed attempts from this network. Try again in an hour.")
        case let code: throw Failure("The server answered with an unexpected error (\(code)).")
        }
    }
}


