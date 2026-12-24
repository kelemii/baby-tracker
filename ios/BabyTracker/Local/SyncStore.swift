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
        /// Columns holding a JSON object, whose keys are merged one by one.
        var json: Set<String> = []
        var columns: [String] { text + int }
    }

    private static let tables = [
        Table(name: "babies", type: "Baby", prefix: "b", key: "id",
              text: ["name", "birth", "settings"], int: ["created_at", "deleted_at"], json: ["settings"]),
        Table(name: "entries", type: "Entry", prefix: "e", key: "id",
              text: ["type", "data", "note", "created_by", "author"],
              int: ["baby_id", "start", "end", "created_at", "updated_at", "deleted_at"], json: ["data"]),
        Table(name: "appointments", type: "Appointment", prefix: "a", key: "id",
              text: ["title", "location", "notes", "created_by", "author"], int: ["baby_id", "start", "created_at", "updated_at"]),
        Table(name: "settings", type: "Setting", prefix: "s-", key: "key", text: ["value"], int: [], json: ["value"]),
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

    /// The child a zone holds, or nil for the household zone.
    private static func baby(of zone: String) -> Int64? {
        zone.hasPrefix("baby-") ? Int64(zone.dropFirst(5)) : nil
    }

    /// Whether a record with these values may live in this zone. A zone holds
    /// one child and nothing else, so nobody who was given one child's log can
    /// reach another child's, or the household's settings, through it.
    private static func belongs(_ t: Table, _ key: Any, _ values: [String: Any], to zone: String) -> Bool {
        switch t.name {
        case "settings": return zone == household && ["prefs", "foods"].contains(key as? String ?? "")
        case "babies": return baby(of: zone) == key as? Int64
        default:
            guard let child = baby(of: zone) else { return false }
            return values["baby_id"] as? Int64 == child
        }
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
    /// False if a zone of that name is already shared by someone else: the same
    /// child can't be taken from two people.
    @discardableResult
    func setShared(_ zone: String, owner: String, writable: Bool? = nil, addOnly: Bool? = nil) throws -> Bool {
        try db.transaction { tx -> Bool in
            let row = try tx.one("SELECT owner, writable, addonly FROM sync_zones WHERE zone = ?", [zone])
            if let known = row?["owner"] as? String, known != owner { return false }
            let w = writable ?? (row.map { $0["writable"] as? Int64 == 1 } ?? true)
            let a = addOnly ?? (row?["addonly"] as? Int64 == 1)
            if let row, row["writable"] as? Int64 == (w ? 1 : 0), row["addonly"] as? Int64 == (a ? 1 : 0) { return true }
            try tx("INSERT OR REPLACE INTO sync_zones (zone, owner, writable, addonly) VALUES (?, ?, ?, ?)", [zone, owner, w, a])
            return true
        }
    }

    // MARK: what to upload

    struct Pending {
        var zones: [CKRecordZone.ID] = []          // zones that must exist
        var deletedZones: [CKRecordZone.ID] = []   // a child removed for good
        var saves: [CKRecord.ID] = []
        var deletes: [CKRecord.ID] = []
        /// Shared zones with changes this person may not upload (view only).
        var refused: [CKRecordZone.ID] = []
    }

    /// `shared`: the changes for children shared with this person, otherwise
    /// those for this person's own.
    func pending(shared: Bool = false) throws -> Pending {
        let theirs = sharedZones()
        if shared {
            var p = Pending()
            var refused = Set<String>()
            for r in try db.query("SELECT name, zone, deleted FROM sync_outbox") {
                let name = r["name"] as! String, zone = r["zone"] as! String
                guard let z = theirs[zone] else { continue }
                if !z.writable { refused.insert(zone); continue }
                let id = CKRecord.ID(recordName: name, zoneID: Self.zoneID(zone, owner: z.owner))
                if r["deleted"] as! Int64 == 0 { p.saves.append(id) } else { p.deletes.append(id) }
            }
            p.refused = refused.sorted().map { Self.zoneID($0, owner: theirs[$0]!.owner) }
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

    /// True while nothing of this phone's is known to be in iCloud.
    var neverSynced: Bool {
        (try? db.one("SELECT 1 FROM sync_meta LIMIT 1")) == nil
    }

    // MARK: row -> record

    /// The record to upload, or nil if there is nothing to upload for it: the
    /// row is gone, or it has no change waiting (uploading it anyway would
    /// stamp an old version as the newest and could undo someone's edit).
    func record(for id: CKRecord.ID) -> CKRecord? {
        let name = id.recordName, zone = id.zoneID.zoneName
        guard let (t, key) = Self.table(for: name),
              let waiting = try? db.one("SELECT modified FROM sync_outbox WHERE name = ? AND zone = ? AND deleted = 0", [name, zone]),
              let row = try? db.one("SELECT * FROM \(t.name) WHERE \(t.key) = ?", [key]),
              Self.belongs(t, key, row, to: zone) else { return nil }
        // start from what the server last gave us, so it can tell an update from a clash
        let record = storedRecord(name, zone) ?? CKRecord(recordType: t.type, recordID: id)
        for c in t.text { record.encryptedValues["v_" + c] = row[c] as? String }
        for c in t.int { record.encryptedValues["v_" + c] = row[c] as? Int64 }
        record["modified"] = waiting["modified"] as? Int64 ?? Int64(Date().timeIntervalSince1970 * 1000)
        return record
    }

    /// A record's values by column, as the database would hold them.
    private static func values(_ t: Table, _ record: CKRecord) -> [String: Any] {
        var out: [String: Any] = [:]
        for c in t.text { let v: String? = record.encryptedValues["v_" + c]; out[c] = v ?? NSNull() }
        for c in t.int { let v: Int64? = record.encryptedValues["v_" + c]; out[c] = v ?? NSNull() }
        return out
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

    /// Keeps what iCloud holds for a record: its bookkeeping, and its values
    /// (the "base" that later tells which side changed which field).
    private func remember(_ record: CKRecord, _ t: Table, _ tx: LocalStore.Tx) throws {
        let base = (try? JSONSerialization.data(withJSONObject: Self.values(t, record))).map { String(decoding: $0, as: UTF8.self) }
        try tx("INSERT OR REPLACE INTO sync_meta (name, zone, fields, base) VALUES (?, ?, ?, ?)",
               [record.recordID.recordName, record.recordID.zoneID.zoneName, Self.systemFields(record), base])
    }

    func forget(_ id: CKRecord.ID) {
        _ = try? db.run("DELETE FROM sync_meta WHERE name = ? AND zone = ?", [id.recordName, id.zoneID.zoneName])
    }

    /// After switching accounts, nothing is known about the server.
    func forgetServer() { _ = try? db.run("DELETE FROM sync_meta") }

    // MARK: results of an upload

    func saved(_ records: [CKRecord]) throws {
        try db.transaction { tx in
            for r in records {
                guard let (t, _) = Self.table(for: r.recordID.recordName) else { continue }
                try remember(r, t, tx)
                // unless it changed again while it was on its way
                try tx("DELETE FROM sync_outbox WHERE name = ? AND zone = ? AND deleted = 0 AND modified <= ?",
                       [r.recordID.recordName, r.recordID.zoneID.zoneName, r["modified"] as? Int64 ?? 0])
            }
        }
    }

    func deleted(_ ids: [CKRecord.ID]) throws {
        try db.transaction { tx in
            for id in ids {
                let key: [Any?] = [id.recordName, id.zoneID.zoneName]
                try tx("DELETE FROM sync_outbox WHERE name = ? AND zone = ? AND deleted = 1", key)
                try tx("DELETE FROM sync_meta WHERE name = ? AND zone = ?", key)
            }
        }
    }

    func deletedZone(_ zone: String) throws {
        try db.transaction { tx in
            try tx("DELETE FROM sync_outbox WHERE zone = ? AND deleted = 1", [zone])
            try tx("DELETE FROM sync_meta WHERE zone = ?", [zone])
        }
    }

    // MARK: a different iCloud

    /// The server knows nothing about this phone: forget the bookkeeping, drop
    /// other people's children (they have to invite again) and upload the rest.
    func moveToNewServer() throws {
        for zone in sharedZones().keys { try applyZoneDeletion(zone) }
        try db.transaction { tx in
            try tx("DELETE FROM sync_meta")
            try tx("DELETE FROM sync_outbox")
            try SyncSchema.markAll(tx)
        }
    }

    /// Another account signed in on this phone: one family's log is never
    /// uploaded to another account by itself, and other people's children go.
    func otherAccount() throws {
        for zone in sharedZones().keys { try applyZoneDeletion(zone) }
        try db.transaction { tx in
            try tx("DELETE FROM sync_meta")
            try tx("DELETE FROM sync_outbox")
        }
    }

    /// iCloud no longer has this zone but the log on this phone is good (the
    /// person reset their encrypted iCloud data): send all of it again.
    func reupload(zone: String) throws {
        try db.transaction { tx in
            try tx("DELETE FROM sync_meta WHERE zone = ?", [zone])
            try SyncSchema.markAll(tx, zone: zone)
        }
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
            // most records of a first sync are old: decide that before looking anything up
            func sane(_ v: Int64?) -> Int64 { min(max(v ?? 0, 0), LocalAPI.maxMS) }   // as apply() will store them
            let created = sane(r.encryptedValues["v_created_at"])
            let updated = sane(r.encryptedValues["v_updated_at"])
            guard now - max(created, updated) < recent,
                  let (t, key) = Self.table(for: r.recordID.recordName) else { continue }
            let baby: Int64? = r.encryptedValues["v_baby_id"]
            let child = baby.flatMap { try? db.one("SELECT name FROM babies WHERE id = ?", [$0]) }?["name"] as? String ?? "Baby"
            let author: String = r.encryptedValues["v_author"] ?? ""
            let by: String = r.encryptedValues["v_created_by"] ?? ""
            let who = by.isEmpty ? "Someone" : by
            let type: String = r.encryptedValues["v_type"] ?? ""
            let end: Int64? = r.encryptedValues["v_end"]
            let mine = !author.isEmpty && author == AppMode.userID
            let binned: Int64? = r.encryptedValues["v_deleted_at"]
            if binned != nil { continue } // a deletion is not news
            if let row = try? db.one("SELECT * FROM \(t.name) WHERE id = ?", [key]) {
                if type == "sleep", row["end"] is NSNull, end != nil, now - updated < recent {
                    out.append(News(child: child, text: "\(child) is up: the sleep was ended"))
                }
                continue
            }
            guard !mine, !author.isEmpty, now - created < recent else { continue }
            if r.recordType == "Appointment" {
                out.append(News(child: child, text: "\(who) added an appointment"))
                continue
            }
            let data: String = r.encryptedValues["v_data"] ?? ""
            let what: String
            switch type {
            case "feed": what = data.contains("\"solids\"") ? "logged solids" : "logged a bottle"
            case "nursing": what = end == nil ? "started nursing" : "logged nursing"
            case "pumping": what = "logged pumping"
            case "diaper": what = "logged a diaper"
            case "sleep": what = end == nil ? "started a sleep" : "logged a sleep"
            case "growth": what = "logged a measurement"
            case "medicine": what = "logged medicine"
            case "vaccine": what = "added a vaccine"
            case "milestone": what = "added a milestone"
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

    private static func dict(_ v: Any?) -> [String: Any]? {
        guard let s = v as? String, let d = s.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
    }

    /// The same value, however it is written (JSON key order, NSNull or nothing).
    private static func same(_ a: Any?, _ b: Any?) -> Bool {
        func plain(_ v: Any?) -> Any? { v is NSNull ? nil : v }
        switch (plain(a), plain(b)) {
        case (nil, nil): return true
        case (let x as Int64, let y as Int64): return x == y
        case (let x as String, let y as String):
            if x == y { return true }
            guard let dx = dict(x), let dy = dict(y) else { return false }
            return (dx as NSDictionary).isEqual(dy)
        case (let x?, let y?):
            // parts of a JSON value
            guard JSONSerialization.isValidJSONObject([x]), JSONSerialization.isValidJSONObject([y]),
                  let dx = try? JSONSerialization.data(withJSONObject: [x], options: [.sortedKeys]),
                  let dy = try? JSONSerialization.data(withJSONObject: [y], options: [.sortedKeys]) else { return false }
            return dx == dy
        default: return false
        }
    }

    /// The wakes of a night's sleep (or a nursing's turns), which two people may
    /// both have added to (one wake each, on two phones). Merged one by one; each
    /// is known by when it started. nil if either list isn't one of these.
    private static func mergeWakes(base: Any?, local: Any?, server: Any?, localIsLater: Bool) -> [[String: Any]]? {
        func keyed(_ v: Any?) -> [Int64: [String: Any]]? {
            guard let list = v as? [Any] else { return nil }
            var out: [Int64: [String: Any]] = [:]
            for item in list {
                guard let w = item as? [String: Any], let start = (w["start"] as? NSNumber)?.int64Value else { return nil }
                out[start] = w
            }
            return out
        }
        guard let l = keyed(local), let s = keyed(server) else { return nil }
        let b = keyed(base) ?? [:]
        var out = s
        for (k, mine) in l {
            let theirs = s[k], before = b[k]
            if same(mine, theirs) || same(mine, before) { continue }   // not changed here (if they removed it, it stays removed)
            if same(theirs, before) || localIsLater { out[k] = mine }  // added or changed here
        }
        for (k, before) in b where l[k] == nil {
            // removed here
            if let theirs = s[k], same(theirs, before) || localIsLater { out[k] = nil }
        }
        return out.keys.sorted().map { out[$0]! }
    }

    /// Two phones changed the same row. Each field goes to whoever changed it;
    /// a field both changed goes to the later change. `base` is the row as
    /// iCloud held it before either change. Columns holding a JSON object (an
    /// entry's details, a child's plan settings, the units) are merged key by
    /// key the same way, so one person marking the bottle rinsed doesn't undo
    /// the other's new bedtime; and a sleep's wakes and a nursing's turns one by one.
    private static func merge(_ t: Table, base: [String: Any], local: [String: Any], server: [String: Any],
                              localIsLater: Bool) -> [String: Any] {
        var out = server
        for c in t.columns {
            let b = base[c], l = local[c], s = server[c]
            if same(l, s) || same(l, b) { continue }          // nothing changed here: iCloud's value
            if same(s, b) { out[c] = l ?? NSNull(); continue } // only this phone changed it
            if c == "updated_at", let x = l as? Int64, let y = s as? Int64 { out[c] = max(x, y); continue }
            if t.json.contains(c), let lj = dict(l), let sj = dict(s) {
                let bj = dict(b) ?? [:]
                var merged = sj
                for k in Set(lj.keys).union(bj.keys) {
                    let lv = lj[k], sv = sj[k], bv = bj[k]
                    if same(lv, sv) || same(lv, bv) { continue }
                    if same(sv, bv) { merged[k] = lv; continue }          // nil removes the key
                    if k == "wakes" || k == "turns", let both = mergeWakes(base: bv, local: lv, server: sv, localIsLater: localIsLater) {
                        merged[k] = both
                    } else if localIsLater {
                        merged[k] = lv
                    }
                }
                if let d = try? JSONSerialization.data(withJSONObject: merged) {
                    out[c] = String(decoding: d, as: UTF8.self)
                    continue
                }
            }
            if localIsLater { out[c] = l ?? NSNull() }
        }
        return out
    }

    /// Applies records fetched from iCloud. A row this phone changed too, with
    /// the change not uploaded yet, is merged field by field (see `merge`); if
    /// the row was never synced before, the later change wins whole.
    ///
    /// A record that can never be stored (no name, a child's id that doesn't
    /// fit its zone) is skipped, so it can't hold up the others. Anything else
    /// that goes wrong fails the whole batch, and nothing of it is kept.
    func apply(_ records: [CKRecord], deletions: [CKRecord.ID]) throws {
        // children first, so their entries have someone to belong to
        let ordered = records.sorted { ($0.recordType == "Baby" ? 0 : 1) < ($1.recordType == "Baby" ? 0 : 1) }
        try db.transaction { tx in
            try tx("UPDATE sync_flags SET applying = 1")
            for record in ordered {
                do {
                    try apply(record, tx)
                } catch let error as LocalStore.Failure where error.isRejectedValue {
                    continue
                }
            }
            for id in deletions {
                let name = id.recordName, zone = id.zoneID.zoneName
                guard let (t, key) = Self.table(for: name) else { continue }
                // only what belongs to that zone: a row of another child stays
                switch t.name {
                case "settings":
                    if zone == Self.household { try tx("DELETE FROM settings WHERE key = ?", [key]) }
                case "babies":
                    if Self.baby(of: zone) == key as? Int64 { try tx("DELETE FROM babies WHERE id = ?", [key]) }
                default:
                    if let child = Self.baby(of: zone) {
                        let had = try tx.one("SELECT 1 FROM \(t.name) WHERE id = ? AND baby_id = ?", [key, child]) != nil
                        try tx("DELETE FROM \(t.name) WHERE id = ? AND baby_id = ?", [key, child])
                        if had, t.name == "appointments", let id = key as? Int64 { try SyncSchema.mirrorGone(tx, appointment: id) }
                    }
                }
                try tx("DELETE FROM sync_outbox WHERE name = ? AND zone = ?", [name, zone])
                try tx("DELETE FROM sync_meta WHERE name = ? AND zone = ?", [name, zone])
            }
            try tx("UPDATE sync_flags SET applying = 0")
        }
    }

    private func apply(_ record: CKRecord, _ tx: LocalStore.Tx) throws {
        let name = record.recordID.recordName, zone = record.recordID.zoneID.zoneName
        guard let (t, key) = Self.table(for: name), t.type == record.recordType else { return }
        let server = Self.values(t, record)
        guard Self.belongs(t, key, server, to: zone) else { return }
        let local = try tx.one("SELECT * FROM \(t.name) WHERE \(t.key) = ?", [key])
        // a row of another child is never changed through this zone
        if let local, !Self.belongs(t, key, local, to: zone) { return }
        let base = Self.dict(try tx.one("SELECT base FROM sync_meta WHERE name = ? AND zone = ?", [name, zone])?["base"])
        let waiting = try tx.one("SELECT deleted, modified FROM sync_outbox WHERE name = ? AND zone = ?", [name, zone])
        let serverModified = record["modified"] as? Int64 ?? 0
        try remember(record, t, tx)

        var row = server
        var stillToUpload = false
        if let waiting {
            let localIsLater = (waiting["modified"] as? Int64 ?? 0) > serverModified
            if waiting["deleted"] as? Int64 == 1 || local == nil {
                if localIsLater { return }     // deleted here after that change: stays deleted, and the delete is sent
            } else if let local, let base {
                row = Self.merge(t, base: base, local: local, server: server, localIsLater: localIsLater)
                stillToUpload = t.columns.contains { !Self.same(row[$0], server[$0]) }
            } else if localIsLater {
                return                         // never synced before: this phone's later change wins whole
            }
        }

        // What the tables insist on and the screens rely on. Records come from
        // other people's phones: nothing in them is taken on trust. (A kind of
        // entry this version doesn't know is kept; a newer version may have made it.)
        func time(_ v: Any?) -> Bool { (v as? Int64).map { $0 >= LocalAPI.minMS && $0 < LocalAPI.maxMS } ?? false }
        func tooLong(_ c: String, _ limit: Int) -> Bool { (row[c] as? String).map { $0.utf8.count > limit } ?? false }
        // times the app does sums with: an absurd one would stop it
        for c in ["created_at", "updated_at", "deleted_at"] {
            if let v = row[c] as? Int64, v < 0 || v >= LocalAPI.maxMS { row[c] = v < 0 ? 0 : LocalAPI.maxMS - 1 }
        }
        switch t.name {
        case "babies":
            guard row["name"] is String, !tooLong("name", 1000), !tooLong("settings", 100_000) else { return }
            if Self.dict(row["settings"]) == nil { row["settings"] = "{}" }
        case "entries":
            guard let type = row["type"] as? String, !type.isEmpty, type.utf8.count <= 20,
                  type.utf8.allSatisfy({ ($0 >= 97 && $0 <= 122) || $0 == 95 }),   // a-z and _
                  time(row["start"]), row["end"] is NSNull || time(row["end"]),
                  !tooLong("data", 200_000), !tooLong("note", 20_000), !tooLong("created_by", 1000) else { return }
            if Self.dict(row["data"]) == nil { row["data"] = "{}" }
            // the child's own record may not have arrived yet
            try tx("INSERT OR IGNORE INTO babies (id, name, created_at) VALUES (?, 'Baby', 0)", [row["baby_id"]])
        case "appointments":
            guard row["title"] is String, time(row["start"]), !tooLong("title", 1000), !tooLong("location", 2000),
                  !tooLong("notes", 20_000), !tooLong("created_by", 1000) else { return }
            try tx("INSERT OR IGNORE INTO babies (id, name, created_at) VALUES (?, 'Baby', 0)", [row["baby_id"]])
        default:
            guard let text = row["value"] as? String, text.utf8.count <= 1_000_000, let d = text.data(using: .utf8),
                  let value = try? JSONSerialization.jsonObject(with: d),
                  key as? String == "foods" ? value is [Any] : value is [String: Any] else { return }
        }
        let all = [t.key] + t.columns
        let quoted = all.map { "\"\($0)\"" }
        try tx("INSERT INTO \(t.name) (\(quoted.joined(separator: ","))) VALUES (\(all.map { _ in "?" }.joined(separator: ","))) "
               + "ON CONFLICT(\"\(t.key)\") DO UPDATE SET \(quoted.dropFirst().map { "\($0) = excluded.\($0)" }.joined(separator: ", "))",
               [key] + t.columns.map { row[$0] })
        if stillToUpload {
            // the merged row is newer than what iCloud has
            try tx("UPDATE sync_outbox SET modified = MAX(modified, ?) WHERE name = ? AND zone = ?", [serverModified + 1, name, zone])
        } else {
            try tx("DELETE FROM sync_outbox WHERE name = ? AND zone = ?", [name, zone])
        }
    }

    /// A child's zone was removed on another phone.
    func applyZoneDeletion(_ zone: String) throws {
        guard let baby = Self.baby(of: zone) else { return }
        try db.transaction { tx in
            try tx("UPDATE sync_flags SET applying = 1")
            try tx("DELETE FROM entries WHERE baby_id = ?", [baby])
            try tx("DELETE FROM appointments WHERE baby_id = ?", [baby])
            try tx("DELETE FROM babies WHERE id = ?", [baby])
            try tx("DELETE FROM sync_outbox WHERE zone = ?", [zone])
            try tx("DELETE FROM sync_meta WHERE zone = ?", [zone])
            try tx("DELETE FROM sync_zones WHERE zone = ?", [zone])
            try tx("UPDATE sync_flags SET applying = 0")
        }
    }

    // MARK: changes iCloud will not take (view only)

    /// The records with a change waiting in a zone.
    func changes(in zone: CKRecordZone.ID) -> [CKRecord.ID] {
        ((try? db.query("SELECT name FROM sync_outbox WHERE zone = ?", [zone.zoneName])) ?? [])
            .compactMap { $0["name"] as? String }.map { CKRecord.ID(recordName: $0, zoneID: zone) }
    }

    /// Undoes a change this person was not allowed to make: the owner's version
    /// comes back, or (nil) what was added here goes.
    func revert(_ id: CKRecord.ID, to record: CKRecord?) throws {
        try db.run("DELETE FROM sync_outbox WHERE name = ? AND zone = ?", [id.recordName, id.zoneID.zoneName])
        if let record {
            try apply([record], deletions: [])
        } else if !id.recordName.hasPrefix("b") {
            // never a whole child: only an entry or appointment added here
            try apply([], deletions: [id])
        }
    }
}
