import BackgroundTasks
import SwiftUI
import UIKit
import UserNotifications
import WidgetKit

@main
struct BabyTrackerApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    /// Background refresh that keeps reminder notifications up to date with
    /// things logged on other phones (iOS decides how often it runs).
    nonisolated static let refreshTask = (Bundle.main.bundleIdentifier ?? "babytracker") + ".refresh"

    init() {
        UNUserNotificationCenter.current().delegate = NotificationPresenter.shared
        Reminders.onScreen = { await MainActor.run { UIApplication.shared.applicationState == .active } }
        AppMode.chooseDefault(paired: ConfigStore.load() != nil)
        LocalAPI.backups = Backup.route
        // also when iOS wakes the app for a change made on another phone
        CloudSync.shared.start()
        AppMode.serverHost = ConfigStore.load()?.url.host ?? ""
        ServerMirror.shared.start()
        // Siri, Shortcuts and Live Activity buttons, which may run without the screens
        QuickLog.saved = { await LiveTimers.afterQuickLog() }
        NotificationCenter.default.addObserver(forName: CloudSync.changed, object: nil, queue: .main) { _ in
            Task { await LiveTimers.refresh() }
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                // the daily copy of the log kept on this iPhone (see Backup)
                if model.local { DispatchQueue.global(qos: .utility).async { _ = Backup.runIfDue() } }
                Task {
                    await LiveTimers.refresh() // first: the reminders may have a question to wait for
                    await Reminders.refresh()
                    NapletShortcuts.updateAppShortcutParameters() // the children's names, for Siri
                }
            case .background:
                // Anything logged in the app shows on the widget once you leave it.
                WidgetCenter.shared.reloadAllTimelines()
                Self.scheduleRefresh()
                // a little time after leaving to reschedule reminders for what was just logged,
                // and to upload it: the others should see it now, not when iOS next gets round to it
                let app = UIApplication.shared
                let task = BackgroundTime()
                task.id = app.beginBackgroundTask { MainActor.assumeIsolated { task.end() } }
                Task {
                    await LiveTimers.refresh() // the page tells of a change a moment later: too late if it was just closed
                    await Reminders.refresh()
                    await CloudSync.shared.flush()
                    await ServerMirror.shared.run()
                    task.end()
                }
            default:
                break
            }
        }
        .backgroundTask(.appRefresh(Self.refreshTask)) {
            Self.scheduleRefresh()
            await Reminders.refresh()
            await LiveTimers.refresh()
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    nonisolated static func scheduleRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: refreshTask)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 20 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }
}

/// Holds a UIKit background-task ID so it's ended exactly once.
@MainActor
final class BackgroundTime {
    var id = UIBackgroundTaskIdentifier.invalid
    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Group {
            if model.local {
                LocalScreen()
            } else if let config = model.config {
                TrackerScreen(config: config)
                    .id(config.token) // fresh web view after re-pairing
            } else {
                SetupView()
            }
        }
        // Tapping "Open in Naplet" in Home Assistant lands here.
        .onOpenURL { url in
            Task { await model.open(link: url.absoluteString) }
        }
        // A setup link opened while already paired: ask before switching servers.
        .confirmationDialog("Connect to a different tracker?", isPresented: Binding(
            get: { model.pendingLink != nil },
            set: { if !$0 { model.pendingLink = nil } }
        ), titleVisibility: .visible, presenting: model.pendingLink) { link in
            if model.local {
                // the log stays on this iPhone; the server only gets a copy of it
                Button("Keep the log here and update \(link.url.host ?? "that server")") {
                    Task { await model.pairForUpdates(link) }
                }
            }
            Button("Connect to \(link.url.host ?? "the new server")", role: .destructive) {
                Task { await model.pair(link) }
            }
            Button("Cancel", role: .cancel) {}
        } message: { link in
            Text("A setup link for \(link.url.host ?? "another server") was opened. \(model.local ? "This phone can keep its own log and send that server a copy of every change, or show that server instead of the log on this iPhone." : "This phone would show that server instead of \(model.config?.url.host ?? "your tracker").") Continue only if you just created this link in Home Assistant.")
        }
        #if DEBUG
        // Test hook for Debug builds only: pair from a launch environment
        // variable (xcrun simctl launch with SIMCTL_CHILD_BT_PAIR_LINK=...).
        .task {
            if model.config == nil, let link = ProcessInfo.processInfo.environment["BT_PAIR_LINK"] {
                await model.pair(with: link)
            }
        }
        #endif
        .alert("Naplet", isPresented: Binding(
            get: { model.alert != nil },
            set: { if !$0 { model.alert = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.alert ?? "")
        }
    }
}
