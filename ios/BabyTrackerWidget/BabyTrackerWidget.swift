import SwiftUI
import WidgetKit

// MARK: timeline

struct SinceEntry: TimelineEntry {
    let date: Date
    let snapshot: Snapshot?
    let configured: Bool
    let offline: Bool   // couldn't reach the server; showing the last known data
}

/// Remembers the last good snapshot, so the widget still shows the right
/// times when the Pi can't be reached (e.g. away from home without the VPN).
enum SnapshotCache {
    private static let key = "lastSnapshot"
    static func load() -> Snapshot? {
        guard let data = UserDefaults.standard.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(Snapshot.self, from: data)
    }
    static func save(_ snapshot: Snapshot) {
        if let data = try? JSONEncoder().encode(snapshot) { UserDefaults.standard.set(data, forKey: key) }
    }
    static func clear() { UserDefaults.standard.removeObject(forKey: key) }
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> SinceEntry {
        SinceEntry(date: Date(), snapshot: .sample, configured: true, offline: false)
    }

    func getSnapshot(in context: Context, completion: @escaping (SinceEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
            return
        }
        Task { completion(await fetch().first ?? placeholder(in: context)) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SinceEntry>) -> Void) {
        Task {
            let entries = await fetch()
            // Ask for fresh data in 15 minutes (iOS may wait longer); the
            // per-minute entries keep the "time since" counting until then.
            let refresh = Date().addingTimeInterval(15 * 60)
            completion(Timeline(entries: entries, policy: .after(refresh)))
        }
    }

    /// Fetches the latest state and makes one entry per minute for the next hour.
    private func fetch() async -> [SinceEntry] {
        var snapshot: Snapshot?
        var offline = false
        if AppMode.isLocal {
            // Naplet on its own: read the phone's database (always "reachable")
            snapshot = (try? LocalAPI.state([:])).map { Snapshot(state: $0) }
        } else {
            guard let config = ConfigStore.load() else {
                SnapshotCache.clear()
                return [SinceEntry(date: Date(), snapshot: nil, configured: false, offline: false)]
            }
            snapshot = SnapshotCache.load()
            offline = true
            if let fresh = try? await TrackerAPI.snapshot(config) {
                snapshot = fresh
                offline = false
                SnapshotCache.save(fresh)
            }
        }
        let now = Date()
        let minute = (now.timeIntervalSince1970 / 60).rounded(.down) * 60
        var entries = [SinceEntry(date: now, snapshot: snapshot, configured: true, offline: offline)]
        for i in 1...60 {
            let date = Date(timeIntervalSince1970: minute + Double(i) * 60)
            entries.append(SinceEntry(date: date, snapshot: snapshot, configured: true, offline: offline))
        }
        return entries
    }
}

// MARK: views

private extension Color {
    /// The sleep colour, dark or light enough to read on its own tint.
    static let sleep = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.78, green: 0.66, blue: 1, alpha: 1) : UIColor(red: 0.40, green: 0.20, blue: 0.70, alpha: 1) })
    /// Small print. The system's .secondary is too faint for it on the grey cards.
    static let quiet = Color.primary.opacity(0.7)
}

struct SinceWidgetView: View {
    let entry: SinceEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        content
            .containerBackground(for: .widget) { Color(.systemBackground) }
    }

    @ViewBuilder
    private var content: some View {
        if !entry.configured {
            notSetUp
        } else if let snap = entry.snapshot {
            switch family {
            case .systemMedium: medium(snap)
            case .accessoryRectangular: rectangular(snap)
            case .accessoryInline: inline(snap)
            default: small(snap)
            }
        } else {
            unavailable
        }
    }

    private func since(_ date: Date?) -> String {
        guard let date else { return "—" }
        return Since.text(from: date, to: entry.date)
    }
    /// "Feed 2h ago", "Feed just now", "Feed: none yet"
    private func line(_ label: String, _ date: Date?) -> some View {
        let text = since(date)
        return Text(date == nil ? "\(label): none yet" : text == "just now" ? "\(label) \(text)" : "\(label) \(text) ago")
            .accessibilityLabel("\(label) \(spoken(date))")
    }
    private func spoken(_ date: Date?, ago: Bool = true) -> String { Since.spoken(from: date, to: entry.date, ago: ago) }

    /// The running sleep, if any: icon, label and time ("Asleep 1h 5m", or "Awake 12m" during a night wake).
    private func sleepNow(_ s: Snapshot) -> (icon: String, label: String, from: Date, detail: String)? {
        guard let start = s.sleepingSince else { return nil }
        if let woke = s.nightWakeSince { return ("👀", "Night wake", woke, "asleep since \(clock(start))") }
        return ("😴", "Asleep", start, "since \(clock(start))")
    }

    private func clock(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }

    // Home Screen, small: feed and diaper, plus the sleep (in purple) while one
    // is running, or the time awake. Spacers share out the height so the
    // widget is filled top to bottom.
    private func small(_ s: Snapshot) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            header(s)
            Spacer(minLength: 2)
            if let sleep = sleepNow(s) {
                tile(sleep.icon, sleep.label, sleep.from, ago: false).foregroundStyle(Color.sleep)
                Spacer(minLength: 2)
                tile("🍼", "Feed", s.feed?.time, compact: true)
                Spacer(minLength: 2)
                tile("🧷", "Diaper", s.diaper?.time, compact: true)
            } else {
                tile("🍼", "Feed", s.feed?.time)
                Spacer(minLength: 2)
                tile("🧷", "Diaper", s.diaper?.time)
                if s.awakeSince != nil {
                    Spacer(minLength: 2)
                    tile("☀️", "Awake", s.awakeSince, ago: false, compact: true).foregroundStyle(Color.quiet)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    // Home Screen, medium: feed, diaper and sleep as three cards that fill the
    // widget, with details. The sleep card is purple, as on the small widget.
    private func medium(_ s: Snapshot) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            header(s)
            HStack(spacing: 8) {
                column("🍼", "Feed", s.feed?.time, s.feed?.detail)
                column("🧷", "Diaper", s.diaper?.time, s.diaper?.detail)
                if let sleep = sleepNow(s) {
                    column(sleep.icon, sleep.label, sleep.from, ago: false, sleep.detail, tint: .sleep)
                } else {
                    column("☀️", "Awake", s.awakeSince, ago: false, s.awakeSince == nil ? nil : "since last sleep")
                }
            }
            .frame(maxHeight: .infinity)
        }
    }

    // Lock Screen
    private func rectangular(_ s: Snapshot) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            if let sleep = sleepNow(s) {
                Text("\(sleep.icon) \(sleep.label) \(since(sleep.from))").font(.headline).widgetAccentable()
                    .accessibilityLabel("\(s.babyName), \(sleep.label), \(spoken(sleep.from, ago: false))")
            } else {
                Text(s.babyName).font(.headline).widgetAccentable()
            }
            line("Feed", s.feed?.time)
            line("Diaper", s.diaper?.time)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func inline(_ s: Snapshot) -> some View {
        if let sleep = sleepNow(s) {
            Text("\(sleep.icon) \(since(sleep.from)) · 🍼 \(since(s.feed?.time))")
                .accessibilityLabel("\(sleep.label) \(spoken(sleep.from, ago: false)). Feed \(spoken(s.feed?.time))")
        } else {
            Text("🍼 \(since(s.feed?.time)) · 🧷 \(since(s.diaper?.time))")
                .accessibilityLabel("Feed \(spoken(s.feed?.time)). Diaper \(spoken(s.diaper?.time))")
        }
    }

    private func header(_ s: Snapshot) -> some View {
        HStack(spacing: 4) {
            Text(s.babyName).font(.caption.weight(.semibold)).foregroundStyle(Color.quiet).lineLimit(1)
            Spacer(minLength: 0)
            if entry.offline {
                Image(systemName: "wifi.slash").font(.caption2).foregroundStyle(Color.quiet)
                    .accessibilityLabel("Not connected. These are the last known times.")
            }
        }
    }

    private func tile(_ icon: String, _ label: String, _ from: Date?, ago: Bool = true, compact: Bool = false) -> some View {
        Group {
            if compact {
                // one line, so a big tile and two of these fit in the small widget
                HStack(spacing: 4) {
                    Text(icon).font(.caption)
                    Text(since(from)).font(.headline).minimumScaleFactor(0.7).lineLimit(1)
                    Spacer(minLength: 0)
                }
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    Text("\(icon) \(label)").font(.caption).opacity(0.85)
                    Text(since(from)).font(.title2.weight(.bold)).minimumScaleFactor(0.6).lineLimit(1)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label) \(spoken(from, ago: ago))")
    }

    private func column(_ icon: String, _ label: String, _ from: Date?, ago: Bool = true, _ detail: String?, tint: Color? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(icon) \(label)").font(.caption).foregroundStyle(tint ?? .quiet).lineLimit(1)
            Spacer(minLength: 0)
            Text(since(from)).font(.title2.weight(.bold)).foregroundStyle(tint ?? .primary)
                .minimumScaleFactor(0.6).lineLimit(1)
            if let detail, !detail.isEmpty {
                Text(detail).font(.caption2).foregroundStyle(Color.quiet).lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background((tint ?? Color.secondary).opacity(tint == nil ? 0.12 : 0.18),
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([label, spoken(from, ago: ago), detail ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
    }

    private var notSetUp: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Naplet").font(.headline)
            Text("Open the app to connect it to your tracker.").font(.caption).foregroundStyle(Color.quiet)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var unavailable: some View {
        VStack(alignment: .leading, spacing: 4) {
            Image(systemName: "wifi.slash").accessibilityHidden(true)
            Text("Can't reach the tracker").font(.caption).foregroundStyle(Color.quiet)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: widget

struct SinceLastWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "SinceLast", provider: Provider()) { entry in
            SinceWidgetView(entry: entry)
        }
        .configurationDisplayName("Since last")
        .description("Time since the last feed and diaper change, and the sleep in progress.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
    }
}

@main
struct BabyTrackerWidgets: WidgetBundle {
    var body: some Widget {
        SinceLastWidget()
        TimerActivityWidget()
    }
}
