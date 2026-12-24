import Foundation
import UserNotifications

/// Reminder notifications this phone sends by itself (local notifications: no
/// Apple push service, so they work with a free developer account).
///
/// They are timed from the tracker's state: the rinse reminder `rinse_after`
/// minutes after the last bottle (until marked rinsed), the bath reminder at
/// bath time each day (skipped when a bath is logged that day) and, if turned
/// on, a next-feed reminder `feed_interval` minutes after the last bottle or nursing, and
/// the morning pet-feeding reminder (at `pet_time` and an hour later, skipped
/// once the pet is marked fed that day), and its second feeding a set number
/// of hours after the first was marked. A medicine with a limit ("no sooner than
/// every X hours", typed by the family) and its reminder on gets one when the
/// limit has passed.
/// The schedule is rebuilt whenever the app opens or goes to the background,
/// whenever something is logged in the app, and when iOS gives the app a
/// background refresh.
enum Reminders {
    /// `others` is not timed: someone sharing the log added something.
    enum Kind: String, CaseIterable { case rinse, bath, feed, pet, medicine, others }

    /// Plan values the page sends (resolved to the baby's age defaults).
    struct Plan: Codable {
        var baby: Int?
        var name = "Baby"
        var rinseAfter = 75      // minutes
        var bath = "18:30"
        var feedInterval = 180   // minutes
    }

    // MARK: preferences (this phone only)

    private static let defaults = UserDefaults.standard

    static func isOn(_ kind: Kind) -> Bool {
        // rinse and bath default to on; the feed reminder to off
        defaults.object(forKey: "notify.\(kind.rawValue)") as? Bool ?? (kind != .feed)
    }

    static func set(_ kind: Kind, on: Bool) {
        defaults.set(on, forKey: "notify.\(kind.rawValue)")
    }

    static var plan: Plan {
        get { (defaults.data(forKey: "notify.plan")).flatMap { try? JSONDecoder().decode(Plan.self, from: $0) } ?? Plan() }
        set { defaults.set(try? JSONEncoder().encode(newValue), forKey: "notify.plan") }
    }

    /// Updates the stored plan from a message sent by the page.
    static func update(from message: [String: Any]) {
        guard let baby = (message["baby"] as? NSNumber)?.intValue else { return }
        var p = plan
        p.baby = baby
        if let name = message["name"] as? String { p.name = name }
        if let v = (message["rinse_after"] as? NSNumber)?.intValue, v > 0, v <= 1440 { p.rinseAfter = v }
        if let v = message["bath"] as? String, v.contains(":") { p.bath = v }
        if let v = (message["feed_interval"] as? NSNumber)?.intValue, v > 0, v <= 1440 { p.feedInterval = v }
        plan = p
    }

    // MARK: permission

    static func permission() async -> String {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "granted"
        case .denied: return "denied"
        default: return "ask"
        }
    }

    /// Shows iOS's "Allow notifications?" question, which iOS does only once. Called when
    /// someone switches a reminder on or taps Allow in Settings, never on opening the app.
    @discardableResult
    static func requestPermissionIfNeeded() async -> String {
        let now = await permission()
        guard now == "ask", Kind.allCases.contains(where: isOn) else { return now }
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        return await permission()
    }

    // MARK: scheduling

    private static let idPrefix = "bt."

    /// Fetches the latest state and replaces this app's pending reminders.
    static func refresh() async {
        let center = UNUserNotificationCenter.current()
        let config = ConfigStore.load()
        guard AppMode.isLocal || config != nil else {
            await removeAll()
            return
        }
        guard await permission() == "granted" else { return }
        let p = plan
        let state: [String: Any]
        do {
            if AppMode.isLocal {
                state = try LocalAPI.state(p.baby.map { ["baby_id": String($0)] } ?? [:])
            } else {
                state = try await TrackerAPI.state(config!, babyID: p.baby)
            }
        } catch {
            return // keep what's scheduled; try again next time
        }
        let requests = build(state: state, plan: p, now: Date())
        await removeAll()
        for r in requests { try? await center.add(r) }
    }

    static func removeAll() async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(idPrefix) }
        center.removePendingNotificationRequests(withIdentifiers: ids)
    }

    static func build(state: [String: Any], plan p: Plan, now: Date) -> [UNNotificationRequest] {
        let babies = state["babies"] as? [[String: Any]] ?? []
        let babyID = (state["baby_id"] as? NSNumber)?.intValue
        let baby = babies.first { ($0["id"] as? NSNumber)?.intValue == babyID } ?? [:]
        let name = baby["name"] as? String ?? p.name
        let settings = baby["settings"] as? [String: Any] ?? [:]
        let last = state["last"] as? [String: Any] ?? [:]
        let bottle = time(last["bottle"], "start")
        let lastBath = time(last["bath"], "start")
        var out: [UNNotificationRequest] = []

        // `elapsed`: so many hours after something, which stays that long when the phone
        // changes time zone or the clocks change. The others are at a time of day.
        func add(_ id: String, _ title: String, _ body: String, at date: Date, elapsed: Bool = false) {
            guard date > now else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = .default
            content.threadIdentifier = "baby-tracker"
            let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
            let trigger = elapsed ? UNTimeIntervalNotificationTrigger(timeInterval: date.timeIntervalSince(now), repeats: false)
                : UNCalendarNotificationTrigger(dateMatching: parts, repeats: false)
            out.append(UNNotificationRequest(identifier: idPrefix + id, content: content, trigger: trigger))
        }

        // rinse: once per bottle, unless it was marked rinsed after that bottle
        if isOn(.rinse), let bottle {
            let rinsedAt = time(settings, "rinsed_at")
            if !(rinsedAt.map { $0 >= bottle } ?? false) {
                add("rinse", "Rinse the bottle", "It's been \(duration(p.rinseAfter)) since \(name)'s last bottle.",
                    at: bottle.addingTimeInterval(Double(p.rinseAfter) * 60), elapsed: true)
            }
        }
        // next feed
        if isOn(.feed), let fed = Snapshot.lastMilkFeed(state) {
            add("feed", "Feed due", "It's been \(duration(p.feedInterval)) since \(name)'s last \(fed == bottle ? "bottle" : "feed").",
                at: fed.addingTimeInterval(Double(p.feedInterval) * 60), elapsed: true)
        }
        // medicine: when a limit someone typed has passed. It says what is known, not that a dose is due.
        if isOn(.medicine) {
            for m in LocalAPI.medicineReminders(state, after: now).prefix(10) {
                let given = Calendar.current.isDate(m.last, inSameDayAs: m.at) ? m.last.formatted(date: .omitted, time: .shortened)
                    : m.last.formatted(.dateTime.weekday(.abbreviated).hour().minute())
                add("med-" + m.key, "\(m.name): \(duration(Int((m.hours * 60).rounded()))) passed",
                    "Since the last dose for \(name) this iPhone knows of, at \(given). Open Naplet to check for a newer one.", at: m.at, elapsed: true)
            }
        }
        // pet: each morning at pet_time, again an hour later, unless marked fed that day
        let prefs = state["prefs"] as? [String: Any] ?? [:]
        if isOn(.pet), let petTime = prefs["pet_time"] as? String {
            let hm = petTime.split(separator: ":").compactMap { Int($0) }
            let pet = (prefs["pet_name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "the pet"
            let fedAt = time(prefs, "pet_fed_at")
            let cal = Calendar.current
            if hm.count == 2 {
                for offset in 0..<7 {
                    guard let day = cal.date(byAdding: .day, value: offset, to: cal.startOfDay(for: now)),
                          let at = cal.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: day) else { continue }
                    if let fedAt, fedAt >= day { continue }
                    let key = cal.dateComponents([.year, .month, .day], from: day)
                    let id = "pet-\(key.year ?? 0)-\(key.month ?? 0)-\(key.day ?? 0)"
                    add(id, "Feed \(pet)", "Time for \(pet)'s breakfast.", at: at)
                    add(id + "-again", "Still need to feed \(pet)?", "\(pet.prefix(1).uppercased() + pet.dropFirst()) hasn't been marked fed yet.",
                        at: at.addingTimeInterval(3600))
                }
            }
            // the second feeding: a set number of hours after the first was marked fed,
            // again an hour later, unless that one is marked too
            if let due = LocalAPI.petSecondDue(prefs) {
                add("pet-second", "Feed \(pet) again", "Time for \(pet)'s second feeding.", at: due, elapsed: true)
                add("pet-second-again", "Still need to feed \(pet)?",
                    "\(pet.prefix(1).uppercased() + pet.dropFirst())'s second feeding hasn't been marked yet.", at: due.addingTimeInterval(3600), elapsed: true)
            }
        }
        // bath: today (unless already bathed) and the next 6 days, in case the app isn't opened
        if isOn(.bath) {
            let hm = p.bath.split(separator: ":").compactMap { Int($0) }
            let cal = Calendar.current
            if hm.count == 2 {
                for offset in 0..<7 {
                    guard let day = cal.date(byAdding: .day, value: offset, to: cal.startOfDay(for: now)),
                          let at = cal.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: day) else { continue }
                    if let lastBath, cal.isDate(lastBath, inSameDayAs: day) { continue }
                    let key = cal.dateComponents([.year, .month, .day], from: day)
                    add("bath-\(key.year ?? 0)-\(key.month ?? 0)-\(key.day ?? 0)", "Bath time", "It's time for \(name)'s bath.", at: at)
                }
            }
        }
        return out
    }

    private static func time(_ entry: Any?, _ key: String) -> Date? {
        guard let ms = ((entry as? [String: Any])?[key] as? NSNumber)?.doubleValue,
              ms >= 946_684_800_000, ms < 4_102_444_800_000 else { return nil }
        return Date(timeIntervalSince1970: ms / 1000)
    }

    private static func duration(_ minutes: Int) -> String {
        let h = minutes / 60, m = minutes % 60
        if h == 0 { return "\(m) min" }
        return m == 0 ? "\(h) h" : "\(h) h \(m) min"
    }
}

/// Shows reminders as banners even while the app is open.
final class NotificationPresenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationPresenter()

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }
}
