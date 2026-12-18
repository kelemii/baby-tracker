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
        guard let config = ConfigStore.load() else {
            SnapshotCache.clear()
            return [SinceEntry(date: Date(), snapshot: nil, configured: false, offline: false)]
        }
        var snapshot = SnapshotCache.load()
        var offline = true
        if let fresh = try? await TrackerAPI.snapshot(config) {
            snapshot = fresh
            offline = false
            SnapshotCache.save(fresh)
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

    // Home Screen, small: feed and diaper
    private func small(_ s: Snapshot) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            header(s)
            tile("🍼", "Feed", since(s.feed?.time))
            tile("🧷", "Diaper", since(s.diaper?.time))
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // Home Screen, medium: feed, diaper and sleep, with details
    private func medium(_ s: Snapshot) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            header(s)
            HStack(alignment: .top, spacing: 12) {
                column("🍼", "Feed", since(s.feed?.time), s.feed?.detail)
                column("🧷", "Diaper", since(s.diaper?.time), s.diaper?.detail)
                if let start = s.sleepingSince {
                    column("😴", "Asleep", since(start), "in progress")
                } else {
                    column("☀️", "Awake", since(s.awakeSince), s.awakeSince == nil ? nil : "since last sleep")
                }
            }
            Spacer(minLength: 0)
        }
    }

    // Lock Screen
    private func rectangular(_ s: Snapshot) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(s.babyName).font(.headline).widgetAccentable()
            Text("Feed \(since(s.feed?.time)) ago")
            Text("Diaper \(since(s.diaper?.time)) ago")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func inline(_ s: Snapshot) -> some View {
        Text("🍼 \(since(s.feed?.time)) · 🧷 \(since(s.diaper?.time))")
    }

    private func header(_ s: Snapshot) -> some View {
        HStack(spacing: 4) {
            Text(s.babyName).font(.caption.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1)
            Spacer(minLength: 0)
            if entry.offline {
                Image(systemName: "wifi.slash").font(.caption2).foregroundStyle(.secondary)
            }
        }
    }

    private func tile(_ icon: String, _ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text("\(icon) \(label)").font(.caption).foregroundStyle(.secondary)
            Text(value).font(.title3.weight(.bold)).minimumScaleFactor(0.7).lineLimit(1)
        }
    }

    private func column(_ icon: String, _ label: String, _ value: String, _ detail: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(icon) \(label)").font(.caption).foregroundStyle(.secondary)
            Text(value).font(.title3.weight(.bold)).minimumScaleFactor(0.7).lineLimit(1)
            if let detail, !detail.isEmpty {
                Text(detail).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var notSetUp: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Baby Tracker").font(.headline)
            Text("Open the app to connect it to your tracker.").font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var unavailable: some View {
        VStack(alignment: .leading, spacing: 4) {
            Image(systemName: "wifi.slash")
            Text("Can't reach the tracker").font(.caption).foregroundStyle(.secondary)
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
        .description("Time since the last feed and diaper change.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
    }
}

@main
struct BabyTrackerWidgets: WidgetBundle {
    var body: some Widget {
        SinceLastWidget()
    }
}
