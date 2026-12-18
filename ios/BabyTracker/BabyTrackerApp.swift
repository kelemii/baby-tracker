import BackgroundTasks
import SwiftUI
import UIKit
import UserNotifications
import WidgetKit

@main
struct BabyTrackerApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    /// Background refresh that keeps reminder notifications up to date with
    /// things logged on other phones (iOS decides how often it runs).
    nonisolated static let refreshTask = (Bundle.main.bundleIdentifier ?? "babytracker") + ".refresh"

    init() {
        UNUserNotificationCenter.current().delegate = NotificationPresenter.shared
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                Task {
                    if model.config != nil { await Reminders.requestPermissionIfNeeded() }
                    await Reminders.refresh()
                }
            case .background:
                // Anything logged in the app shows on the widget once you leave it.
                WidgetCenter.shared.reloadAllTimelines()
                Self.scheduleRefresh()
                // a little time after leaving to reschedule reminders for what was just logged
                let app = UIApplication.shared
                let task = BackgroundTime()
                task.id = app.beginBackgroundTask { MainActor.assumeIsolated { task.end() } }
                Task {
                    await Reminders.refresh()
                    task.end()
                }
            default:
                break
            }
        }
        .backgroundTask(.appRefresh(Self.refreshTask)) {
            Self.scheduleRefresh()
            await Reminders.refresh()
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
            if let config = model.config {
                TrackerScreen(config: config)
                    .id(config.token) // fresh web view after re-pairing
            } else {
                SetupView()
            }
        }
        // Tapping "Open in Baby Tracker app" in Home Assistant lands here.
        .onOpenURL { url in
            Task { await model.pair(with: url.absoluteString) }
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
        .alert("Baby Tracker", isPresented: Binding(
            get: { model.alert != nil },
            set: { if !$0 { model.alert = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.alert ?? "")
        }
    }
}
