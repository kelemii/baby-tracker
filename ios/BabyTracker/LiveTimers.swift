import ActivityKit
import Foundation
import UIKit
import WidgetKit

/// Keeps the Live Activities in step with the log: one for each nursing and sleep that
/// is going on and that this phone is set to show (AppMode.lockScreen). The log decides, so a timer started or stopped on another
/// phone is followed too, as soon as this app hears of it. There is no push
/// server: while the app does not run, nothing here changes.
@MainActor
enum LiveTimers {
    private static var job: Task<Void, Never>?
    private static let key = "liveTimersBegan"

    /// When each entry last got an activity. Someone who swipes one away does not
    /// want it back, so an entry gets it once, except as QuickLog.renews says.
    private static var began: [String: Date] {
        get { UserDefaults.standard.dictionary(forKey: key) as? [String: Date] ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    /// One at a time, or two could each start the same activity.
    static func refresh() async {
        let before = job
        let mine = Task { await before?.value; await run() }
        job = mine
        await mine.value
    }

    private static func run() async {
        // what was just switched off goes at once, also when the server can't be reached
        let show = AppMode.lockScreen
        for activity in Activity<TimerActivity>.activities
        where !show.shows(activity.attributes.type, started: activity.content.state.started) {
            began[String(activity.attributes.entry)] = nil
            await activity.end(nil, dismissalPolicy: .immediate)
        }
        var timers: [QuickLog.Running] = []
        if QuickLog.ready {
            // the log can't be read just now: leave what is shown as it is
            guard let now = try? await QuickLog.running() else { return }
            timers = now
        }
        timers = timers.filter { QuickLog.onLockScreen($0.entry, show) }
        // one that isn't to be shown is forgotten: switched on again, it comes back
        let ids = Set(timers.map { String($0.id) })
        began = began.filter { ids.contains($0.key) }
        let allowed = ActivityAuthorizationInfo().areActivitiesEnabled, now = Date()
        var there = Set<Int64>()
        for activity in Activity<TimerActivity>.activities {
            let id = activity.attributes.entry
            guard let timer = timers.first(where: { $0.id == id }), !there.contains(id) else {
                await activity.end(nil, dismissalPolicy: .immediate)
                continue
            }
            // ended: by iOS after its 8 hours, but still to be seen
            let running = activity.activityState == .active || activity.activityState == .stale
            guard running || activity.activityState == .ended else { continue }
            there.insert(id)
            // the new one first: if iOS refuses it, the old one is still there
            if allowed, timer.type == "sleep", QuickLog.renews(began: activity.attributes.began, there: true, now: now), start(timer) {
                await activity.end(nil, dismissalPolicy: .immediate)
            } else if running {
                let state = QuickLog.timerState(timer.entry, now: QuickLog.ms(now))
                if state != activity.content.state { await activity.update(ActivityContent(state: state, staleDate: nil)) }
            }
        }
        guard allowed else { return }
        for timer in timers where !there.contains(timer.id) {
            if let last = began[String(timer.id)], timer.type != "sleep" || !QuickLog.renews(began: last, there: false, now: now) { continue }
            _ = start(timer)
        }
    }

    /// iOS refuses this while the app is in the background, unless Siri or a button
    /// started it (a LiveActivityIntent): then it is tried again when the app is next opened.
    private static func start(_ timer: QuickLog.Running) -> Bool {
        let now = Date(), state = QuickLog.timerState(timer.entry, now: QuickLog.ms(now))
        guard (try? Activity.request(attributes: TimerActivity(entry: timer.id, type: timer.type, child: timer.child.name, began: now),
                                     content: ActivityContent(state: state, staleDate: nil))) != nil else { return false }
        began[String(timer.id)] = now
        return true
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
