import CloudKit
import Foundation

/// Turns database rows into CloudKit records and back. Each child has a zone of
/// their own ("baby-<id>"), so one child can be shared without the others;
/// units and the food list live in the "household" zone. Everything about the
/// family is stored in encrypted fields.
struct SyncStore {
    let db: LocalStore

    static let household = "household"

    private struct Table {
        let name: String, type: String, prefix: String, key: String
        let text: [String], int: [String]
    }

    private static let tables = [
        Table(name: "babies", type: "Baby", prefix: "b", key: "id",
              text: ["name", "birth", "settings"], int: ["created_at", "deleted_at"]),
        Table(name: "entries", type: "Entry", prefix: "e", key: "id",
              text: ["type", "data", "note", "created_by", "author"], int: ["baby_id", "start", "end", "created_at", "updated_at"]),
        Table(name: "appointments", type: "Appointment", prefix: "a", key: "id",
              text: ["title", "location", "notes", "created_by", "author"], int: ["baby_id", "start", "created_at", "updated_at"]),
        Table(name: "settings", type: "Setting", prefix: "s-", key: "key", text: ["value"], int: []),
    ]

    private static func table(for name: String) -> (Table, Any)? {
        for t in tables where name.hasPrefix(t.prefix) {
            let rest = String(name.dropFirst(t.prefix.count))
            if t.key == "key" { return (t, rest) }
            if let id = Int64(rest) { return (t, id) }
        }
        return nil
    }

    static func zoneID(_ zone: String, owner: String = CKCurrentUserDefaultName) -> CKRecordZone.ID {
        CKRecordZone.ID(zoneName: zone, ownerName: owner)
    }

    // MARK: children shared with this person (their zones belong to someone else)

    func sharedZones() -> [String: (owner: String, writable: Bool)] {
        var out: [String: (owner: String, writable: Bool)] = [:]
        for r in (try? db.query("SELECT zone, owner, writable FROM sync_zones")) ?? [] {
            out[r["zone"] as! String] = (r["owner"] as! String, r["writable"] as? Int64 == 1)
        }
        return out
    }

    /// Remembers a zone someone shared. What isn't given is kept as it was.
    func setShared(_ zone: String, owner: String, writable: Bool? = nil, addOnly: Bool? = nil) throws {
        let row = try db.one("SELECT writable, addonly FROM sync_zones WHERE zone = ?", [zone])
        let w = writable ?? (row.map { $0["writable"] as? Int64 == 1 } ?? true)
        let a = addOnly ?? (row?["addonly"] as? Int64 == 1)
        try db.run("INSERT OR REPLACE INTO sync_zones (zone, owner, writable, addonly) VALUES (?, ?, ?, ?)", [zone, owner, w, a])
    }

    /// Drops changes that may not be uploaded (view only).
    func discardChanges(in zone: String) throws {
        try db.run("DELETE FROM sync_outbox WHERE zone = ?", [zone])
    }

    // MARK: what to upload

    struct Pending {
        var zones: [CKRecordZone.ID] = []          // zones that must exist
        var deletedZones: [CKRecordZone.ID] = []   // a child removed for good
        var saves: [CKRecord.ID] = []
        var deletes: [CKRecord.ID] = []
    }

    /// `shared`: the changes for children shared with this person, otherwise
    /// those for this person's own.
    func pending(shared: Bool = false) throws -> Pending {
        let theirs = sharedZones()
        if shared {
            var p = Pending()
            for r in try db.query("SELECT name, zone, deleted FROM sync_outbox") {
                let name = r["name"] as! String, zone = r["zone"] as! String
                guard let z = theirs[zone] else { continue }
                if !z.writable { try discardChanges(in: zone); continue }
                let id = CKRecord.ID(recordName: name, zoneID: Self.zoneID(zone, owner: z.owner))
                if r["deleted"] as! Int64 == 0 { p.saves.append(id) } else { p.deletes.append(id) }
            }
            return p
        }
        var p = Pending()
        // a removed child takes its whole zone with it
        for r in try db.query("SELECT zone FROM sync_outbox WHERE deleted = 1 AND name LIKE 'b%'") {
            let zone = r["zone"] as! String
            if theirs[zone] != nil { continue }
            p.deletedZones.append(Self.zoneID(zone))
            try db.run("DELETE FROM sync_outbox WHERE zone = ? AND name NOT LIKE 'b%'", [zone])
        }
        var zones = Set<String>()
        for r in try db.query("SELECT name, zone, deleted FROM sync_outbox") {
            let name = r["name"] as! String, zone = r["zone"] as! String
            if theirs[zone] != nil { continue }
            let id = CKRecord.ID(recordName: name, zoneID: Self.zoneID(zone))
            if r["deleted"] as! Int64 == 0 {
                zones.insert(zone)
                p.saves.append(id)
            } else if !(name.hasPrefix("b") && zone.hasPrefix("baby-")) {
                p.deletes.append(id)
            }
        }
        p.zones = zones.map { Self.zoneID($0) }
        return p
    }

    var waiting: Int {
        Int((try? db.one("SELECT COUNT(*) AS n FROM sync_outbox"))?["n"] as? Int64 ?? 0)
    }

    // MARK: row -> record

    /// The record to upload, or nil if the row is gone.
    func record(for id: CKRecord.ID) -> CKRecord? {
        let name = id.recordName, zone = id.zoneID.zoneName
        guard let (t, key) = Self.table(for: name),
              let row = try? db.one("SELECT * FROM \(t.name) WHERE \(t.key) = ?", [key]) else { return nil }
        // start from what the server last gave us, so it can tell an update from a clash
        let record = storedRecord(name, zone) ?? CKRecord(recordType: t.type, recordID: id)
        for c in t.text { record.encryptedValues["v_" + c] = row[c] as? String }
        for c in t.int { record.encryptedValues["v_" + c] = row[c] as? Int64 }
        record["modified"] = modified(name, zone) ?? Int64(Date().timeIntervalSince1970 * 1000)
        return record
    }

    private func modified(_ name: String, _ zone: String) -> Int64? {
        (try? db.one("SELECT modified FROM sync_outbox WHERE name = ? AND zone = ?", [name, zone]))?["modified"] as? Int64
    }

    // MARK: CloudKit bookkeeping

    private func storedRecord(_ name: String, _ zone: String) -> CKRecord? {
        guard let text = (try? db.one("SELECT fields FROM sync_meta WHERE name = ? AND zone = ?", [name, zone]))?["fields"] as? String,
              let data = Data(base64Encoded: text),
              let coder = try? NSKeyedUnarchiver(forReadingFrom: data) else { return nil }
        coder.requiresSecureCoding = true
        defer { coder.finishDecoding() }
        return CKRecord(coder: coder)
    }

    private static func systemFields(_ record: CKRecord) -> String {
        let coder = NSKeyedArchiver(requiringSecureCoding: true)
        record.encodeSystemFields(with: coder)
        return coder.encodedData.base64EncodedString()
    }

    private func remember(_ record: CKRecord, _ run: (String, [Any?]) throws -> Void) throws {
        try run("INSERT OR REPLACE INTO sync_meta (name, zone, fields) VALUES (?, ?, ?)",
                [record.recordID.recordName, record.recordID.zoneID.zoneName, Self.systemFields(record)])
    }

    func forget(_ id: CKRecord.ID) {
        _ = try? db.run("DELETE FROM sync_meta WHERE name = ? AND zone = ?", [id.recordName, id.zoneID.zoneName])
    }

    /// After signing out or switching accounts, nothing is known about the server.
    func forgetServer() { _ = try? db.run("DELETE FROM sync_meta") }

    // MARK: results of an upload

    func saved(_ records: [CKRecord]) throws {
        try db.transaction { run in
            for r in records {
                try remember(r, run)
                // unless it changed again while it was on its way
                try run("DELETE FROM sync_outbox WHERE name = ? AND zone = ? AND deleted = 0 AND modified <= ?",
                        [r.recordID.recordName, r.recordID.zoneID.zoneName, r["modified"] as? Int64 ?? 0])
            }
        }
    }

    func deleted(_ ids: [CKRecord.ID]) throws {
        try db.transaction { run in
            for id in ids {
                let key: [Any?] = [id.recordName, id.zoneID.zoneName]
                try run("DELETE FROM sync_outbox WHERE name = ? AND zone = ? AND deleted = 1", key)
                try run("DELETE FROM sync_meta WHERE name = ? AND zone = ?", key)
            }
        }
    }

    func deletedZone(_ zone: String) throws {
        try db.run("DELETE FROM sync_outbox WHERE zone = ? AND deleted = 1", [zone])
        try db.run("DELETE FROM sync_meta WHERE zone = ?", [zone])
    }

    // MARK: a different iCloud

    /// The server knows nothing about this phone: forget the bookkeeping, drop
    /// other people's children (they have to invite again) and upload the rest.
    func moveToNewServer() throws {
        for zone in sharedZones().keys { try applyZoneDeletion(zone) }
        try db.run("DELETE FROM sync_meta")
        try db.run("DELETE FROM sync_outbox")
        try SyncSchema.markAll(in: db)
    }

    /// One record of each kind with every field filled in. Saved once to the
    /// test iCloud so the whole layout exists before it is published.
    static func sampleRecords(zone: CKRecordZone.ID) -> [CKRecord] {
        tables.map { t in
            let record = CKRecord(recordType: t.type, recordID: CKRecord.ID(recordName: "schema-\(t.type)", zoneID: zone))
            for c in t.text { record.encryptedValues["v_" + c] = "x" }
            for c in t.int { record.encryptedValues["v_" + c] = Int64(1) }
            record["modified"] = Int64(1)
            return record
        }
    }

    // MARK: what someone else just did

    struct News: Equatable {
        var child: String
        var text: String
    }

    /// What in these fetched records is new and someone else's, worth telling
    /// this person about. Call before apply().
    func news(in records: [CKRecord], now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) -> [News] {
        var out: [News] = []
        let recent: Int64 = 3_600_000 // old entries arriving on a first sync are not news
        for r in records where r.recordType == "Entry" || r.recordType == "Appointment" {
            guard let (t, key) = Self.table(for: r.recordID.recordName) else { continue }
            let baby: Int64? = r.encryptedValues["v_baby_id"]
            let child = baby.flatMap { try? db.one("SELECT name FROM babies WHERE id = ?", [$0]) }?["name"] as? String ?? "Baby"
            let author: String = r.encryptedValues["v_author"] ?? ""
            let by: String = r.encryptedValues["v_created_by"] ?? ""
            let who = by.isEmpty ? "Someone" : by
            let type: String = r.encryptedValues["v_type"] ?? ""
            let end: Int64? = r.encryptedValues["v_end"]
            let mine = !author.isEmpty && author == AppMode.userID
            if let row = try? db.one("SELECT * FROM \(t.name) WHERE id = ?", [key]) {
                let updated: Int64 = r.encryptedValues["v_updated_at"] ?? 0
                if type == "sleep", row["end"] is NSNull, end != nil, now - updated < recent {
                    out.append(News(child: child, text: "\(child) is up: the sleep was ended"))
                }
                continue
            }
            let created: Int64 = r.encryptedValues["v_created_at"] ?? 0
            guard !mine, !author.isEmpty, now - created < recent else { continue }
            if r.recordType == "Appointment" {
                out.append(News(child: child, text: "\(who) added an appointment"))
                continue
            }
            let data: String = r.encryptedValues["v_data"] ?? ""
            let what: String
            switch type {
            case "feed": what = data.contains("\"solids\"") ? "logged solids" : "logged a bottle"
            case "diaper": what = "logged a diaper"
            case "sleep": what = end == nil ? "started a sleep" : "logged a sleep"
            case "growth": what = "logged a measurement"
            case "medicine": what = "logged medicine"
            case "temp": what = "logged a temperature"
            case "tummy": what = "logged tummy time"
            case "bath": what = "logged a bath"
            default: what = "added a note"
            }
            out.append(News(child: child, text: "\(who) \(what)"))
        }
        return out
    }

    // MARK: changes from iCloud

    /// Applies records fetched from iCloud. Where this phone has a newer change
    /// that hasn't been uploaded yet, the phone's version is kept.
    func apply(_ records: [CKRecord], deletions: [CKRecord.ID]) throws {
        var waiting: [String: Int64] = [:]
        for r in try db.query("SELECT name, zone, modified FROM sync_outbox") {
            waiting["\(r["zone"]!)/\(r["name"]!)"] = r["modified"] as? Int64
        }
        // children first, so their entries have someone to belong to
        let ordered = records.sorted { ($0.recordType == "Baby" ? 0 : 1) < ($1.recordType == "Baby" ? 0 : 1) }
        try db.transaction { run in
            try run("UPDATE sync_flags SET applying = 1", [])
            for record in ordered {
                let name = record.recordID.recordName, zone = record.recordID.zoneID.zoneName
                guard let (t, key) = Self.table(for: name) else { continue }
                try remember(record, run)
                if let local = waiting["\(zone)/\(name)"], local > (record["modified"] as? Int64 ?? 0) { continue }
                let columns = t.text + t.int
                var values: [Any?] = [key]
                for c in t.text { let v: String? = record.encryptedValues["v_" + c]; values.append(v) }
                for c in t.int { let v: Int64? = record.encryptedValues["v_" + c]; values.append(v) }
                if let at = columns.firstIndex(of: "baby_id"), let baby = values[at + 1] as? Int64 {
                    // the child's own record may not have arrived yet
                    try run("INSERT OR IGNORE INTO babies (id, name, created_at) VALUES (?, 'Baby', 0)", [baby])
                }
                if t.name == "babies", values[1] == nil { continue }
                let all = [t.key] + columns
                let quoted = all.map { "\"\($0)\"" }
                try run("INSERT INTO \(t.name) (\(quoted.joined(separator: ","))) VALUES (\(all.map { _ in "?" }.joined(separator: ","))) "
                        + "ON CONFLICT(\"\(t.key)\") DO UPDATE SET \(quoted.dropFirst().map { "\($0) = excluded.\($0)" }.joined(separator: ", "))",
                        values)
                try run("DELETE FROM sync_outbox WHERE name = ? AND zone = ?", [name, zone])
            }
            for id in deletions {
                let name = id.recordName, zone = id.zoneID.zoneName
                guard let (t, key) = Self.table(for: name) else { continue }
                try run("DELETE FROM \(t.name) WHERE \(t.key) = ?", [key])
                try run("DELETE FROM sync_outbox WHERE name = ? AND zone = ?", [name, zone])
                try run("DELETE FROM sync_meta WHERE name = ? AND zone = ?", [name, zone])
            }
            try run("UPDATE sync_flags SET applying = 0", [])
        }
    }

    /// A child's zone was removed on another phone.
    func applyZoneDeletion(_ zone: String) throws {
        guard zone.hasPrefix("baby-"), let baby = Int64(zone.dropFirst(5)) else { return }
        try db.transaction { run in
            try run("UPDATE sync_flags SET applying = 1", [])
            try run("DELETE FROM entries WHERE baby_id = ?", [baby])
            try run("DELETE FROM appointments WHERE baby_id = ?", [baby])
            try run("DELETE FROM babies WHERE id = ?", [baby])
            try run("DELETE FROM sync_outbox WHERE zone = ?", [zone])
            try run("DELETE FROM sync_meta WHERE zone = ?", [zone])
            try run("DELETE FROM sync_zones WHERE zone = ?", [zone])
            try run("UPDATE sync_flags SET applying = 0", [])
        }
    }
}
