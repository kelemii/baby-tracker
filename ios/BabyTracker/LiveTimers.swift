import ActivityKit
import Foundation
import UIKit
import WidgetKit

/// Keeps the Live Activities in step with the log: one for each sleep or nursing
/// that is going on. The log decides, so a timer started or stopped on another
/// phone is followed too, as soon as this app hears of it. There is no push
/// server: while the app does not run, nothing here changes.
@MainActor
enum LiveTimers {
    private static var job: Task<Void, Never>?
    private static let key = "liveTimers"

    /// Entries that have had their activity. Someone who swipes one away does not
    /// want it back, so each entry gets it once.
    private static var shown: Set<String> {
        get { Set(UserDefaults.standard.stringArray(forKey: key) ?? []) }
        set { UserDefaults.standard.set(Array(newValue), forKey: key) }
    }

    /// One at a time, or two could each start the same activity.
    static func refresh() async {
        let before = job
        let mine = Task { await before?.value; await run() }
        job = mine
        await mine.value
    }

    private static func run() async {
        var timers: [QuickLog.Running] = []
        if QuickLog.ready {
            // the log can't be read just now: leave what is shown as it is
            guard let now = try? await QuickLog.running() else { return }
            timers = now
        }
        let ids = Set(timers.map(\.id))
        shown = shown.filter { Int64($0).map(ids.contains) ?? false }
        var live = Set<Int64>()
        for activity in Activity<TimerActivity>.activities {
            let id = activity.attributes.entry
            guard let timer = timers.first(where: { $0.id == id }), !live.contains(id) else {
                await activity.end(nil, dismissalPolicy: .immediate)
                continue
            }
            guard activity.activityState == .active || activity.activityState == .stale else { continue }
            live.insert(id)
            let state = QuickLog.timerState(timer.entry, now: QuickLog.ms(Date()))
            if state != activity.content.state { await activity.update(ActivityContent(state: state, staleDate: nil)) }
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        for timer in timers where !live.contains(timer.id) && !shown.contains(String(timer.id)) {
            let state = QuickLog.timerState(timer.entry, now: QuickLog.ms(Date()))
            // iOS refuses this while the app is in the background, unless Siri or a
            // button started it: then it is tried again when the app is next opened
            if (try? Activity.request(attributes: TimerActivity(entry: timer.id, type: timer.type, child: timer.child.name),
                                      content: ActivityContent(state: state, staleDate: nil))) != nil {
                shown.insert(String(timer.id))
            }
        }
    }

    /// After something was logged by Siri or a Live Activity button, when the
    /// screens may not be open: show it everywhere and send it to the other phones.
    static func afterQuickLog() async {
        await refresh()
        WidgetCenter.shared.reloadAllTimelines()
        // the page, if it is open, redraws as it does for a change from iCloud
        NotificationCenter.default.post(name: CloudSync.changed, object: nil)
        // Siri waits for this, so not long; the upload goes on after it if iOS allows
        let task = BackgroundTime()
        task.id = UIApplication.shared.beginBackgroundTask { MainActor.assumeIsolated { task.end() } }
        var done = false
        Task {
            await Reminders.refresh()
            await CloudSync.shared.flush()
            await ServerMirror.shared.run()
            done = true
            task.end()
        }
        for _ in 0..<20 where !done { try? await Task.sleep(nanoseconds: 200_000_000) }
    }
}
