import Foundation

/// What the widget shows: the latest feed, diaper and sleep for one baby.
struct Snapshot: Codable, Equatable {
    struct Event: Codable, Equatable {
        var time: Date
        var detail: String
    }

    var babyName: String
    var feed: Event?
    var diaper: Event?
    var sleepingSince: Date?   // a sleep timer is running
    var nightWakeSince: Date?  // woke during that sleep and not back asleep yet
    var awakeSince: Date?      // end of the last sleep

    static let sample = Snapshot(
        babyName: "Baby",
        feed: Event(time: Date().addingTimeInterval(-2 * 3600 - 14 * 60), detail: "4 oz Formula"),
        diaper: Event(time: Date().addingTimeInterval(-45 * 60), detail: "Wet"),
        sleepingSince: nil,
        nightWakeSince: nil,
        awakeSince: Date().addingTimeInterval(-70 * 60))
}

extension Snapshot {
    /// Builds a snapshot from the server's GET /api/state answer.
    init(state root: [String: Any]) {
        let babies = root["babies"] as? [[String: Any]] ?? []
        let babyID = (root["baby_id"] as? NSNumber)?.intValue
        babyName = babies.first(where: { ($0["id"] as? NSNumber)?.intValue == babyID })?["name"] as? String ?? "Baby"

        let last = root["last"] as? [String: Any] ?? [:]
        let prefs = root["prefs"] as? [String: Any] ?? [:]
        let ounces = (prefs["volume"] as? String ?? "oz") == "oz"

        let feedEntry = last["feed"] as? [String: Any]
        feed = Snapshot.time(feedEntry, "start").map {
            Event(time: $0, detail: Snapshot.feedDetail(feedEntry?["data"] as? [String: Any] ?? [:], ounces: ounces))
        }
        let diaperEntry = last["diaper"] as? [String: Any]
        diaper = Snapshot.time(diaperEntry, "start").map {
            Event(time: $0, detail: Snapshot.diaperDetail(diaperEntry?["data"] as? [String: Any] ?? [:]))
        }
        let active = root["active"] as? [[String: Any]] ?? []
        let sleep = active.first(where: { $0["type"] as? String == "sleep" })
        sleepingSince = Snapshot.time(sleep, "start")
        let wakes = (sleep?["data"] as? [String: Any])?["wakes"] as? [[String: Any]] ?? []
        nightWakeSince = wakes.last.flatMap { $0["end"] is NSNumber ? nil : Snapshot.time($0, "start") }
        awakeSince = sleepingSince == nil ? Snapshot.time(last["sleep"] as? [String: Any], "end") : nil
    }

    private static func time(_ entry: [String: Any]?, _ key: String) -> Date? {
        // between 2000 and 2100, as the app itself only ever stores
        guard let ms = (entry?[key] as? NSNumber)?.doubleValue, ms >= 946_684_800_000, ms < 4_102_444_800_000 else { return nil }
        return Date(timeIntervalSince1970: ms / 1000)
    }

    private static func feedDetail(_ data: [String: Any], ounces: Bool) -> String {
        guard data["method"] as? String == "bottle" else { return "Solids" }
        var parts: [String] = []
        // only a sensible amount: converting a huge number to Int would stop the widget
        if let ml = (data["amount"] as? NSNumber)?.doubleValue, ml >= 0, ml < 100_000 {
            parts.append(ounces ? "\((ml / 29.5735 * 10).rounded() / 10) oz".replacingOccurrences(of: ".0 ", with: " ")
                                : "\(Int(ml.rounded())) ml")
        }
        let contents = ["formula": "Formula", "breastmilk": "Milk", "mixed": "Mixed"]
        if let c = data["contents"] as? String, let name = contents[c] { parts.append(name) }
        return parts.isEmpty ? "Bottle" : parts.joined(separator: " ")
    }

    private static func diaperDetail(_ data: [String: Any]) -> String {
        let kinds = ["wet": "Wet", "dirty": "Dirty", "mixed": "Wet + dirty", "dry": "Dry"]
        return kinds[data["kind"] as? String ?? ""] ?? ""
    }
}

enum TrackerAPI {
    /// Fetches GET /api/state with the phone's token, using the same
    /// certificate pinning as the app. Without a baby ID the server picks the
    /// first baby.
    static func state(_ config: ServerConfig, babyID: Int? = nil) async throws -> [String: Any] {
        let delegate = PinningDelegate(config: config)
        let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        var url = config.url.appendingPathComponent("api/state")
        if let babyID { url.append(queryItems: [URLQueryItem(name: "baby_id", value: String(babyID))]) }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw URLError(.badServerResponse)
        }
        return root
    }

    static func snapshot(_ config: ServerConfig) async throws -> Snapshot {
        Snapshot(state: try await state(config))
    }
}

/// "2h 14m" style durations, shared by the widget's views.
enum Since {
    static func text(from date: Date, to now: Date) -> String {
        let minutes = max(0, Int(now.timeIntervalSince(date) / 60))
        if minutes < 1 { return "just now" }
        if minutes < 60 { return "\(minutes)m" }
        let hours = minutes / 60
        if hours < 24 { return minutes % 60 == 0 ? "\(hours)h" : "\(hours)h \(minutes % 60)m" }
        return "\(hours / 24)d \(hours % 24)h"
    }
}
