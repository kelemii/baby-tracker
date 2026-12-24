import Foundation

/// "Keep my server up to date": what is waiting to be sent to the person's own
/// server, and what one request to it carries. The list itself is kept by
/// triggers (see SyncSchema.installMirror), so no change can be missed.
enum MirrorStore {
    /// Rows in one request. Small enough to send over a slow VPN in a moment.
    static let batchSize = 300

    static func isOn(_ db: LocalStore) -> Bool {
        (try? db.one("SELECT 1 FROM mirror_flags WHERE enabled = 1")) != nil
    }

    /// Switching on lists everything on the phone, newest entries first, so the
    /// server learns the whole log. Sending something it already has changes
    /// nothing there. Switching off forgets the list.
    static func setOn(_ db: LocalStore, _ on: Bool) throws {
        try db.transaction { tx in
            try tx("UPDATE mirror_flags SET enabled = ?", [on ? 1 : 0])
            try tx("DELETE FROM mirror_outbox")
            guard on else { return }
            try tx("INSERT INTO mirror_outbox (kind, id) SELECT 'b', id FROM babies ORDER BY id")
            try tx("INSERT INTO mirror_outbox (kind, id) SELECT 's', key FROM settings WHERE key IN ('prefs', 'foods')")
            try tx("INSERT INTO mirror_outbox (kind, id) SELECT 'a', id FROM appointments ORDER BY start DESC")
            try tx("INSERT INTO mirror_outbox (kind, id) SELECT 'e', id FROM entries ORDER BY start DESC, id DESC")
        }
    }

    static func waiting(_ db: LocalStore) -> Int {
        Int((try? db.one("SELECT COUNT(*) AS n FROM mirror_outbox"))?["n"] as? Int64 ?? 0)
    }

    struct Batch {
        var body: [String: Any]
        /// the list rows this request covers, to tick off once the server has it
        var seqs: [Int64]
    }

    private static func object(_ text: Any?) -> Any? {
        guard let s = text as? String, let v = try? JSONSerialization.jsonObject(with: Data(s.utf8)) else { return nil }
        return v
    }

    /// The oldest waiting changes as one request, or nil if nothing waits.
    /// `salt` tells the server which ids were copied from it (see ImportStore).
    static func batch(_ db: LocalStore, salt: Int64, limit: Int = batchSize) throws -> Batch? {
        try db.transaction { tx -> Batch? in
            let rows = try tx.query("SELECT seq, kind, id, gone FROM mirror_outbox ORDER BY seq LIMIT ?", [limit])
            guard !rows.isEmpty else { return nil }
            var ids: [String: [Int64]] = [:], gone: [Int64] = [], settings: [String] = []
            for r in rows {
                let kind = r["kind"] as? String ?? ""
                if kind == "s" {
                    if let key = r["id"] as? String { settings.append(key) }
                } else if let id = r["id"] as? Int64 {
                    if kind == "a", (r["gone"] as? Int64 ?? 0) != 0 { gone.append(id) } else { ids[kind, default: []].append(id) }
                }
            }
            func load(_ table: String, _ kind: String) throws -> [[String: Any]] {
                guard let list = ids[kind], !list.isEmpty else { return [] }
                // the ids come from the database itself and are whole numbers
                return try tx.query("SELECT * FROM \(table) WHERE id IN (\(list.map(String.init).joined(separator: ",")))")
            }
            var body: [String: Any] = ["salt": salt]
            // Every child goes along every time (there are only a few), so the
            // server can always tell whose an entry is. "changed" marks the
            // ones whose own details are part of this request.
            let changed = Set(ids["b"] ?? [])
            body["babies"] = try tx.query("SELECT id, name, birth, created_at, settings, deleted_at FROM babies ORDER BY id").map { b -> [String: Any] in
                var b = b
                b["settings"] = object(b["settings"]) as? [String: Any] ?? [String: Any]()
                b["changed"] = (b["id"] as? Int64).map(changed.contains) ?? false
                return b
            }
            let columns = ["id", "baby_id", "type", "start", "end", "data", "note", "created_by", "created_at", "updated_at", "deleted_at"]
            body["entries"] = try load("entries", "e").map { e -> [String: Any] in
                var out: [String: Any] = [:]
                for c in columns { out[c] = e[c] ?? NSNull() }
                out["data"] = object(e["data"]) as? [String: Any] ?? [String: Any]()
                return out
            }
            let apptColumns = ["id", "baby_id", "start", "title", "location", "notes", "created_by", "created_at", "updated_at"]
            body["appointments"] = try load("appointments", "a").map { a -> [String: Any] in
                var out: [String: Any] = [:]
                for c in apptColumns { out[c] = a[c] ?? NSNull() }
                return out
            }
            if !gone.isEmpty { body["gone_appointments"] = gone }
            for key in settings {
                guard let value = object(try tx.one("SELECT value FROM settings WHERE key = ?", [key])?["value"]) else { continue }
                if key == "prefs", value is [String: Any] { body["prefs"] = value }
                if key == "foods", value is [Any] { body["foods"] = value }
            }
            return Batch(body: body, seqs: rows.compactMap { $0["seq"] as? Int64 })
        }
    }

    /// The server has these. A row changed again since has a new number and stays.
    static func sent(_ db: LocalStore, _ seqs: [Int64]) throws {
        guard !seqs.isEmpty else { return }
        _ = try db.run("DELETE FROM mirror_outbox WHERE seq IN (\(seqs.map(String.init).joined(separator: ",")))")
    }
}

/// Sends the waiting changes to the paired server whenever the phone can reach
/// it: at home, or away with the VPN on. Only the phone sends; the server only
/// takes in. iCloud stays what the family's phones share through.
final class ServerMirror {
    static let shared = ServerMirror()

    private let lock = NSLock()
    private var busy = false, again = false
    private var pending: DispatchWorkItem?

    /// What the screens show under "Keep my server up to date".
    static var state: [String: Any] {
        ["host": AppMode.serverHost, "on": AppMode.mirrorOn, "status": AppMode.mirrorStatus]
    }

    /// The switch in Settings.
    func setOn(_ on: Bool) {
        AppMode.mirrorOn = on
        AppMode.mirrorStatus = on ? "Sending the log to your server…" : ""
        try? MirrorStore.setOn(.shared, on)
        if on { kick(after: 0) }
    }

    /// At launch: the switch is a setting, the list lives in the database, and
    /// either can be replaced without the other (a restored phone, a new log).
    func start() {
        let db = LocalStore.shared
        if MirrorStore.isOn(db) != AppMode.mirrorOn { try? MirrorStore.setOn(db, AppMode.mirrorOn) }
        kick()
    }

    /// Something may have changed: send soon. Many calls close together make one send.
    func kick(after seconds: Double = 2) {
        guard AppMode.mirrorOn, AppMode.isLocal else { return }
        lock.lock()
        pending?.cancel()
        let item = DispatchWorkItem { Task { await ServerMirror.shared.run() } }
        pending = item
        lock.unlock()
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + seconds, execute: item)
    }

    /// Sends everything waiting, one request after another. If a send is under
    /// way already, it goes round once more instead of starting a second one.
    func run() async {
        guard begin() else { return }
        repeat {
            let before = AppMode.mirrorStatus
            await sendAll()
            if AppMode.mirrorStatus != before { told() }
        } while more()
    }

    private func begin() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if busy { again = true; return false }
        busy = true
        return true
    }

    private func more() -> Bool {
        lock.lock(); defer { lock.unlock() }
        if again { again = false; return true }
        busy = false
        return false
    }

    private func sendAll() async {
        guard AppMode.mirrorOn, AppMode.isLocal else { return }
        guard let config = ConfigStore.load() else {
            AppMode.mirrorStatus = "This iPhone isn't paired with a server"
            return
        }
        let db = LocalStore.shared
        let delegate = PinningDelegate(config: config)
        let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        var limit = MirrorStore.batchSize, dropped = 0, sentAny = false
        while true {
            guard AppMode.mirrorOn else { return }
            let batch: MirrorStore.Batch?
            do { batch = try MirrorStore.batch(db, salt: config.salt, limit: limit) } catch { return }
            guard let batch else {
                // nothing was waiting and the line already says so: leave its time alone
                if !sentAny, dropped == 0, AppMode.mirrorStatus.hasPrefix("Up to date") { return }
                let time = Date().formatted(date: .omitted, time: .shortened)
                AppMode.mirrorStatus = dropped == 0 ? "Up to date at \(time)"
                    : "Up to date at \(time). Your server would not take \(dropped) change\(dropped == 1 ? "" : "s")."
                return
            }
            let (status, skipped) = await post(batch.body, to: config, with: session)
            switch status {
            case 200:
                // rows the server found it can't store are not sent again: they
                // would be refused every time. The status line counts them.
                try? MirrorStore.sent(db, batch.seqs)
                sentAny = true
                dropped += skipped
            case 400, 413, 422:
                // The server refuses the request as a whole. Find the row it
                // can't take by sending one at a time, and leave that one out:
                // it could never be sent, and would hold up everything after it.
                if limit > 1 { limit = 1; continue }
                try? MirrorStore.sent(db, batch.seqs)
                dropped += 1
                limit = MirrorStore.batchSize
            case 404:
                return stop("Your server needs the Naplet add-on 1.17 or newer")
            case 401, 403:
                return stop("Your server no longer accepts this iPhone. Pair it again in Home Assistant.")
            case 0:
                let n = MirrorStore.waiting(db)
                return stop("Waiting to reach your server (\(n) change\(n == 1 ? "" : "s"))")
            case let code:
                return stop("Your server answered with an error (\(code)). Trying again later.")
            }
        }
    }

    private func stop(_ status: String) {
        AppMode.mirrorStatus = status
    }

    /// Lets an open Settings page show the new status line.
    private func told() {
        DispatchQueue.main.async { NotificationCenter.default.post(name: ServerMirror.changed, object: nil) }
    }
    static let changed = Notification.Name("napletMirrorChanged")

    /// The HTTP status (0 if the server couldn't be reached), and how many rows
    /// the server said it left out.
    private func post(_ body: [String: Any], to config: ServerConfig, with session: URLSession) async -> (Int, Int) {
        guard JSONSerialization.isValidJSONObject(body),
              let data = try? JSONSerialization.data(withJSONObject: body) else { return (400, 0) }
        var request = URLRequest(url: config.url.appendingPathComponent("api/mirror"), timeoutInterval: 12)
        request.httpMethod = "POST"
        request.httpBody = data
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        guard let (answer, response) = try? await session.data(for: request) else { return (0, 0) }
        let skipped = ((try? JSONSerialization.jsonObject(with: answer)) as? [String: Any])?["skipped"] as? [Any]
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, skipped?.count ?? 0)
    }
}
