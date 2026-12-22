import CryptoKit
import Foundation
import WidgetKit

/// "Copy my server's log": reads everything from the paired add-on (the server
/// is only read) and puts it in the on-phone database.
enum ServerImport {
    private static let page = 10_000

    static func run() async -> [String: Any] {
        guard let config = ConfigStore.load() else {
            return ["ok": false, "message": "This phone isn't paired with a server"]
        }
        let delegate = PinningDelegate(config: config)
        let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        func get(_ path: String, _ query: [String: String] = [:]) async throws -> Any {
            var url = config.url.appendingPathComponent(path)
            if !query.isEmpty { url.append(queryItems: query.map { URLQueryItem(name: $0.key, value: $0.value) }) }
            var request = URLRequest(url: url, timeoutInterval: 60)
            request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
            let (data, response) = try await session.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
            return try JSONSerialization.jsonObject(with: data)
        }

        do {
            guard let state = try await get("api/state") as? [String: Any],
                  let babies = state["babies"] as? [[String: Any]] else { throw URLError(.badServerResponse) }
            var entries: [[String: Any]] = [], appointments: [[String: Any]] = []
            for baby in babies {
                guard let id = (baby["id"] as? NSNumber)?.int64Value else { continue }
                // newest first, a page at a time
                var seen = Set<Int64>(), to: Int64?
                while true {
                    var query = ["baby_id": String(id), "limit": String(page)]
                    if let to { query["to"] = String(to) }
                    guard let list = try await get("api/entries", query) as? [[String: Any]] else { throw URLError(.badServerResponse) }
                    let new = list.filter { e in (e["id"] as? NSNumber).map { seen.insert($0.int64Value).inserted } ?? false }
                    entries += new
                    guard list.count == page, !new.isEmpty,
                          let oldest = (list.last?["start"] as? NSNumber)?.int64Value else { break }
                    to = oldest + 1
                }
                appointments += try await get("api/appointments", ["baby_id": String(id)]) as? [[String: Any]] ?? []
            }
            // the same server gives the same salt on every phone and every run
            let digest = SHA256.hash(data: Data((config.pin ?? config.url.absoluteString).utf8))
            let salt = digest.prefix(4).reduce(Int64(0)) { ($0 << 8) | Int64($1) } % ((1 << 20) - 1) + 1
            let r = try ImportStore.apply(to: .shared, salt: salt, babies: babies, entries: entries, appointments: appointments,
                                          prefs: state["prefs"] as? [String: Any], foods: state["foods"] as? [Any])
            CloudSync.shared.push()
            WidgetCenter.shared.reloadAllTimelines()
            if r == ImportStore.Result() { return ["ok": true, "message": "Nothing new on the server"] }
            return ["ok": true, "message": "Copied \(r.babies) child\(r.babies == 1 ? "" : "ren"), \(r.entries) entries, \(r.appointments) appointments"]
        } catch is URLError {
            return ["ok": false, "message": "Couldn't reach your server. Are you home or on the VPN?"]
        } catch {
            return ["ok": false, "message": "Couldn't copy: \(error.localizedDescription)"]
        }
    }
}
