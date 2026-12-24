import Foundation

/// Puts a server's log into the on-phone database. Ids are made from the
/// server's ids, so copying again adds what's new instead of doubling up, and
/// keeps whatever was changed or deleted on the phone since.
enum ImportStore {
    struct Result: Equatable {
        var babies = 0, entries = 0, appointments = 0
    }

    /// `salt` identifies the server (1 ..< 2^20), keeping ids below 2^53.
    static func localID(_ salt: Int64, _ serverID: Int64) -> Int64 {
        (salt << 32) | (serverID & 0xFFFF_FFFF)
    }

    private static func int(_ v: Any?) -> Int64? { (v as? NSNumber)?.int64Value }

    private static func json(_ v: Any, or fallback: String) -> String {
        guard JSONSerialization.isValidJSONObject(v), let d = try? JSONSerialization.data(withJSONObject: v) else { return fallback }
        return String(decoding: d, as: UTF8.self)
    }

    static func apply(to db: LocalStore, salt: Int64, babies: [[String: Any]], entries: [[String: Any]],
                      appointments: [[String: Any]], prefs: [String: Any]?, foods: [Any]?) throws -> Result {
        try db.exec("CREATE TABLE IF NOT EXISTS imported (name TEXT PRIMARY KEY)")
        let before = Set(try db.query("SELECT name FROM imported").compactMap { $0["name"] as? String })
        func existing(_ table: String) throws -> [Int64: Int64] {
            let column = table == "babies" ? "0" : "updated_at"
            var out: [Int64: Int64] = [:]
            for r in try db.query("SELECT id, \(column) AS u FROM \(table)") {
                out[r["id"] as! Int64] = r["u"] as? Int64 ?? 0
            }
            return out
        }
        let haveBabies = try existing("babies"), haveEntries = try existing("entries"), haveAppts = try existing("appointments")
        var result = Result()
        var here = Set(haveBabies.keys)
        // A row the server got from a phone ("Keep my server up to date") says
        // which one it is there (uid), so it comes back as itself, not as a copy.
        func local(_ row: [String: Any], _ sid: Int64) -> Int64 {
            if let uid = int(row["uid"]), uid > 0, uid < 1 << 53 { return uid }
            return localID(salt, sid)
        }
        var babyIDs: [Int64: Int64] = [:]   // the server's number for a child -> the phone's
        for b in babies {
            if let sid = int(b["id"]) { babyIDs[sid] = local(b, sid) }
        }

        try db.transaction { run in
            func mark(_ name: String) throws { try run("INSERT OR IGNORE INTO imported (name) VALUES (?)", [name]) }

            for b in babies {
                guard let sid = int(b["id"]), let name = b["name"] as? String else { continue }
                let id = local(b, sid), key = "b\(id)"
                if haveBabies[id] == nil, !before.contains(key) {
                    try run("INSERT INTO babies (id, name, birth, created_at, settings) VALUES (?,?,?,?,?)",
                            [id, name, b["birth"] as? String, int(b["created_at"]) ?? 0,
                             json(b["settings"] ?? [String: Any](), or: "{}")])
                    here.insert(id)
                    result.babies += 1
                }
                try mark(key)
            }

            // one row: insert it, or update it if the server's copy is newer
            func merge(_ table: String, _ prefix: String, _ have: [Int64: Int64], _ row: [String: Any],
                       _ columns: [String], _ values: [Any?]) throws -> Bool {
                guard let sid = int(row["id"]), let sbaby = int(row["baby_id"]) else { return false }
                let id = local(row, sid), baby = babyIDs[sbaby] ?? localID(salt, sbaby), key = "\(prefix)\(id)"
                guard here.contains(baby) else { return false }   // the child was removed on this phone
                if let updated = have[id] {
                    if (int(row["updated_at"]) ?? 0) <= updated { return false }
                    // not baby_id: each child's log is its own iCloud zone, and entries don't move between them
                    try run("UPDATE \(table) SET \(columns.map { "\"\($0)\" = ?" }.joined(separator: ", ")) WHERE id = ?",
                            values + [id])
                } else {
                    if before.contains(key) { return false }      // deleted on this phone
                    let all = ["id", "baby_id"] + columns
                    try run("INSERT INTO \(table) (\(all.map { "\"\($0)\"" }.joined(separator: ","))) "
                            + "VALUES (\(all.map { _ in "?" }.joined(separator: ",")))", [id, baby] + values)
                }
                try mark(key)
                return true
            }

            for e in entries {
                guard let type = e["type"] as? String, let start = int(e["start"]) else { continue }
                let values: [Any?] = [type, start, int(e["end"]), json(e["data"] ?? [String: Any](), or: "{}"),
                                      e["note"] as? String, e["created_by"] as? String,
                                      int(e["created_at"]) ?? 0, int(e["updated_at"]) ?? 0]
                if try merge("entries", "e", haveEntries, e,
                             ["type", "start", "end", "data", "note", "created_by", "created_at", "updated_at"], values) {
                    result.entries += 1
                }
            }
            for a in appointments {
                guard let title = a["title"] as? String, let start = int(a["start"]) else { continue }
                let values: [Any?] = [start, title, a["location"] as? String, a["notes"] as? String,
                                      a["created_by"] as? String, int(a["created_at"]) ?? 0, int(a["updated_at"]) ?? 0]
                if try merge("appointments", "a", haveAppts, a,
                             ["start", "title", "location", "notes", "created_by", "created_at", "updated_at"], values) {
                    result.appointments += 1
                }
            }

            // units, foods and the pet reminder: taken from the server the first time only
            if let prefs, !before.contains("s-prefs") {
                try run("INSERT OR REPLACE INTO settings (key, value) VALUES ('prefs', ?)", [json(prefs, or: "{}")])
                try mark("s-prefs")
            }
            if let foods, !before.contains("s-foods") {
                try run("INSERT OR REPLACE INTO settings (key, value) VALUES ('foods', ?)", [json(foods, or: "[]")])
                try mark("s-foods")
            }
        }
        return result
    }
}
