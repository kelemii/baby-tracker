import Foundation

/// Copies of the log, kept on this iPhone.
///
/// Once a day the app saves a complete copy of its database next to the
/// original. iCloud sync is not a backup: a mistake or a fault on one phone
/// is copied to all of them. These copies are what is left when that happens.
/// They are in the app's own storage, so they are part of the iPhone's own
/// backup, and they go when the app is deleted. Nothing is sent anywhere.
///
/// Restoring never replaces the database. It puts back entries that are in
/// the copy and no longer exist, as ordinary changes that sync like any
/// other, and takes a fresh copy first.
enum Backup {
    struct Info {
        let name: String
        /// auto (the daily one), manual, before-restore, before-join
        let kind: String
        let at: Int64
        /// Entries in it that were not deleted.
        let entries: Int64
        let size: Int64
    }

    struct Failure: Error { let message: String }

    static var db: LocalStore { .shared }
    private static let busy = NSLock()
    private static let day: Int64 = 86_400_000
    /// How many of each kind are kept. The daily ones: the newest 7, and the
    /// first of each of the last 5 weeks.
    static let keepDaily = 7, keepWeekly = 5, keepOther = 3
    private static let pattern = try! NSRegularExpression(pattern: "^(auto|manual|before-restore|before-join)-([0-9]{13})-([0-9]{1,9})\\.sqlite$")
    /// What went wrong the last time a copy could not be made, for Settings.
    private(set) static var lastError: String?

    static var folder: URL {
        LocalStore.fileURL.deletingLastPathComponent().appendingPathComponent("Backups", isDirectory: true)
    }

    private static func parse(_ name: String) -> (kind: String, at: Int64, entries: Int64)? {
        guard let m = pattern.firstMatch(in: name, range: NSRange(name.startIndex..., in: name)),
              let kind = Range(m.range(at: 1), in: name), let at = Range(m.range(at: 2), in: name),
              let n = Range(m.range(at: 3), in: name) else { return nil }
        return (String(name[kind]), Int64(name[at]) ?? 0, Int64(name[n]) ?? 0)
    }

    /// The file of a copy, by its name. Only names this code made are
    /// accepted: a name is never a path.
    private static func file(_ name: String) throws -> URL {
        guard parse(name) != nil else { throw LocalAPI.BadRequest("unknown backup", status: 404) }
        let url = folder.appendingPathComponent(name)
        guard FileManager.default.fileExists(atPath: url.path) else { throw LocalAPI.BadRequest("That backup is no longer kept", status: 404) }
        return url
    }

    /// Newest first.
    static func list() -> [Info] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return names.compactMap { name -> Info? in
            guard let p = parse(name) else { return nil }
            return Info(name: name, kind: p.kind, at: p.at, entries: p.entries, size: size(of: folder.appendingPathComponent(name)))
        }.sorted { $0.at > $1.at }
    }

    // MARK: making copies

    /// Saves a complete copy of the database as it is now, and checks that
    /// the copy can be read before keeping it.
    @discardableResult
    static func make(_ kind: String, now: Int64 = LocalAPI.nowMS()) throws -> Info {
        busy.lock(); defer { busy.unlock() }
        let fm = FileManager.default
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        let tmp = folder.appendingPathComponent("copy.tmp")
        try? fm.removeItem(at: tmp)
        defer { try? fm.removeItem(at: tmp) }
        // a consistent copy, made by SQLite itself while the app keeps working
        try db.run("VACUUM INTO ?", [tmp.path])
        var entries: Int64 = 0
        do {
            let copy = LocalStore(url: tmp, readOnly: true)
            guard try copy.one("PRAGMA quick_check")?.values.first as? String == "ok" else { throw Failure(message: "the copy could not be read back") }
            let columns = try copy.query("PRAGMA table_info(entries)").compactMap { $0["name"] as? String }
            entries = try copy.one("SELECT COUNT(*) AS n FROM entries" + (columns.contains("deleted_at") ? " WHERE deleted_at IS NULL" : ""))?["n"] as? Int64 ?? 0
        }
        var at = now
        var name = "\(kind)-\(stamp(at))-\(entries).sqlite"
        while fm.fileExists(atPath: folder.appendingPathComponent(name).path) { at += 1; name = "\(kind)-\(stamp(at))-\(entries).sqlite" }
        guard parse(name) != nil else { throw Failure(message: "unknown kind of backup") }
        let url = folder.appendingPathComponent(name)
        try fm.moveItem(at: tmp, to: url)
        #if os(iOS)
        // like the database: unreadable until the phone has been unlocked once
        try? (url as NSURL).setResourceValue(URLFileProtection.completeUntilFirstUserAuthentication, forKey: .fileProtectionKey)
        #endif
        return Info(name: name, kind: kind, at: at, entries: entries, size: size(of: url))
    }

    /// (Only the size is asked for: nothing here reads a file's dates.)
    private static func size(of url: URL) -> Int64 {
        Int64((try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0)
    }

    private static func stamp(_ ms: Int64) -> String {
        let s = String(max(0, ms))
        return String(repeating: "0", count: max(0, 13 - s.count)) + s
    }

    /// Makes the daily copy if the last one is most of a day old. Call when
    /// the app comes to the front, off the main thread. True if one was made.
    @discardableResult
    static func runIfDue(now: Int64 = LocalAPI.nowMS()) -> Bool {
        guard !LocalStore.isExtension else { return false }
        if let last = list().first(where: { $0.kind == "auto" }), now - last.at < 20 * 3_600_000, now >= last.at { return false }
        do {
            // nothing to keep before the first child is added
            guard try db.one("SELECT 1 FROM babies LIMIT 1") != nil else { return false }
            try make("auto", now: now)
            lastError = nil
            tidy()
            return true
        } catch {
            lastError = (error as? Failure)?.message ?? "the copy could not be saved (is the iPhone's storage full?)"
            return false
        }
    }

    /// Removes the copies that are no longer kept, and from the others the
    /// log of any child that someone else shared and has since taken back.
    static func tidy() {
        busy.lock(); defer { busy.unlock() }
        let all = list()
        var keep = Set<String>()
        let daily = all.filter { $0.kind == "auto" }
        daily.prefix(keepDaily).forEach { keep.insert($0.name) }
        // the first copy of each week: it stays the same one for as long as that week is kept
        var firstOfWeek: [Int64: Info] = [:]
        for b in daily { firstOfWeek[b.at / (7 * day)] = b }   // newest first, so the last one written is the oldest
        for week in firstOfWeek.keys.sorted(by: >).prefix(keepWeekly) { keep.insert(firstOfWeek[week]!.name) }
        for kind in ["manual", "before-restore", "before-join"] {
            all.filter { $0.kind == kind }.prefix(keepOther).forEach { keep.insert($0.name) }
        }
        for b in all where !keep.contains(b.name) { try? FileManager.default.removeItem(at: folder.appendingPathComponent(b.name)) }
        for b in all where keep.contains(b.name) { try? forgetReturned(b.name) }
    }

    /// A child someone else shared with this person is removed from the phone
    /// when they stop sharing. It is removed from the copies as well.
    private static func forgetReturned(_ name: String) throws {
        try attached(name) {
            guard try db.one("SELECT 1 FROM bak.sqlite_master WHERE type='table' AND name='sync_zones'") != nil else { return }
            let gone = try db.query("SELECT zone FROM bak.sync_zones WHERE zone LIKE 'baby-%' AND CAST(substr(zone, 6) AS INTEGER) NOT IN (SELECT id FROM main.babies)")
            guard !gone.isEmpty else { return }
            try db.run("PRAGMA bak.secure_delete = ON")
            try db.transaction { run in
                for z in gone {
                    guard let zone = z["zone"] as? String, let id = Int64(zone.dropFirst(5)) else { continue }
                    try run("DELETE FROM bak.entries WHERE baby_id = ?", [id])
                    try run("DELETE FROM bak.appointments WHERE baby_id = ?", [id])
                    try run("DELETE FROM bak.babies WHERE id = ?", [id])
                    try run("DELETE FROM bak.sync_zones WHERE zone = ?", [zone])
                }
            }
        }
    }

    /// Runs `body` with the copy readable as the database "bak" on the app's
    /// own connection. Call with `busy` held.
    private static func attached<T>(_ name: String, _ body: () throws -> T) throws -> T {
        let url = try file(name)
        try db.run("ATTACH DATABASE ? AS bak", [url.path])
        defer { _ = try? db.run("DETACH DATABASE bak") }
        return try body()
    }

    // MARK: restoring

    private struct Child {
        let id: Int64
        let name: String
        /// Why nothing of this child is restored; nil if it can be.
        var skipped: String?
        /// Not on the phone any more: restoring adds the child again.
        var added = false
        var missing: Int64 = 0, changed: Int64 = 0, binned: Int64 = 0, appointments: Int64 = 0
    }

    private static func columns(_ schema: String, _ table: String) throws -> [String] {
        try db.query("PRAGMA \(schema).table_info(\(table))").compactMap { $0["name"] as? String }
    }

    /// An entry as it is in the copy differs from the one on the phone.
    private static let differs = "(b.type IS NOT e.type OR b.start IS NOT e.start OR b.end IS NOT e.end OR b.data IS NOT e.data OR b.note IS NOT e.note)"

    /// What restoring this copy would do, child by child. Call inside attached().
    private static func survey() throws -> [Child] {
        let hasZones = try db.one("SELECT 1 FROM bak.sqlite_master WHERE type='table' AND name='sync_zones'") != nil
        // entries that were already deleted when the copy was made are not brought back
        let kept = try columns("bak", "entries").contains("deleted_at") ? "b.deleted_at IS NULL" : "1=1"
        var out: [Child] = []
        for b in try db.query("SELECT id, name, deleted_at FROM bak.babies ORDER BY created_at, id") {
            guard let id = b["id"] as? Int64 else { continue }
            var c = Child(id: id, name: b["name"] as? String ?? "Baby")
            let live = try db.one("SELECT deleted_at FROM main.babies WHERE id = ?", [id])
            let wasShared = hasZones ? try db.one("SELECT 1 FROM bak.sync_zones WHERE zone = ?", ["baby-\(id)"]) != nil : false
            if live == nil {
                // someone else's child that is no longer shared, or one that was already deleted then
                if wasShared || !(b["deleted_at"] is NSNull) { continue }
                c.added = true
            } else if !(live?["deleted_at"] is NSNull) {
                c.skipped = "This child was deleted. Restore the child first, under Recently deleted in Settings."
            } else if let access = try LocalAPI.sharedAccess(id), !access.writable || access.addOnly {
                c.skipped = AppMode.cloudOn ? "Shared with you: only someone with full access can restore it."
                    : "Shared with you: it can't be changed while iCloud is off."
            }
            if c.skipped == nil {
                func count(_ sql: String) throws -> Int64 { try db.one(sql, [id])?["n"] as? Int64 ?? 0 }
                c.missing = try count("SELECT COUNT(*) AS n FROM bak.entries b WHERE b.baby_id = ? AND \(kept) AND NOT EXISTS (SELECT 1 FROM main.entries e WHERE e.id = b.id)")
                c.binned = try count("SELECT COUNT(*) AS n FROM bak.entries b JOIN main.entries e ON e.id = b.id WHERE b.baby_id = ? AND \(kept) AND e.deleted_at IS NOT NULL")
                c.changed = try count("SELECT COUNT(*) AS n FROM bak.entries b JOIN main.entries e ON e.id = b.id WHERE b.baby_id = ? AND \(kept) AND e.deleted_at IS NULL AND e.baby_id = b.baby_id AND \(differs)")
                c.appointments = try count("SELECT COUNT(*) AS n FROM bak.appointments b WHERE b.baby_id = ? AND NOT EXISTS (SELECT 1 FROM main.appointments a WHERE a.id = b.id)")
            }
            out.append(c)
        }
        return out
    }

    private static func describe(_ children: [Child]) -> [[String: Any]] {
        children.map {
            ["id": $0.id, "name": $0.name, "skipped": $0.skipped.map { $0 as Any } ?? NSNull(), "added": $0.added,
             "missing": $0.missing, "changed": $0.changed, "binned": $0.binned, "appointments": $0.appointments]
        }
    }

    /// What restoring this copy would bring back. Changes nothing.
    static func preview(_ name: String) throws -> [String: Any] {
        busy.lock(); defer { busy.unlock() }
        guard let p = parse(name) else { throw LocalAPI.BadRequest("unknown backup", status: 404) }
        return ["name": name, "at": p.at, "children": describe(try attached(name) { try survey() })]
    }

    /// Puts back what is in the copy and no longer exists: entries and
    /// appointments that are gone, and a child that is gone with them. With
    /// `changed`, entries that were changed since are also put back as they
    /// were. Entries added since the copy stay. Entries in Recently deleted
    /// are left there. A fresh copy is taken first.
    static func restore(_ name: String, changed: Bool, now: Int64 = LocalAPI.nowMS()) throws -> [String: Any] {
        _ = try file(name)
        let before = try make("before-restore", now: now)
        busy.lock(); defer { busy.unlock() }
        let done: [Child] = try attached(name) {
            let children = try survey()
            let entryCols = try columns("bak", "entries").filter(Set(try columns("main", "entries")).contains)
            let apptCols = try columns("bak", "appointments").filter(Set(try columns("main", "appointments")).contains)
            let babyCols = try columns("bak", "babies").filter(Set(try columns("main", "babies")).contains)
            let kept = entryCols.contains("deleted_at") ? "b.deleted_at IS NULL" : "1=1"
            func list(_ cols: [String]) -> String { cols.map { "\"\($0)\"" }.joined(separator: ", ") }
            // restored rows count as changed now, so they are uploaded like anything else
            func values(_ cols: [String]) -> String { cols.map { $0 == "updated_at" ? "?" : "b.\"\($0)\"" }.joined(separator: ", ") }
            try db.transaction { run in
                for c in children where c.skipped == nil {
                    if c.added {
                        try run("INSERT INTO main.babies (\(list(babyCols))) SELECT \(list(babyCols)) FROM bak.babies WHERE id = ?", [c.id])
                    }
                    let stamped: [Any?] = entryCols.contains("updated_at") ? [now, c.id] : [c.id]
                    try run("INSERT INTO main.entries (\(list(entryCols))) SELECT \(values(entryCols)) FROM bak.entries b WHERE b.baby_id = ? AND \(kept) "
                            + "AND NOT EXISTS (SELECT 1 FROM main.entries e WHERE e.id = b.id)", stamped)
                    let apptStamped: [Any?] = apptCols.contains("updated_at") ? [now, c.id] : [c.id]
                    try run("INSERT INTO main.appointments (\(list(apptCols))) SELECT \(values(apptCols)) FROM bak.appointments b WHERE b.baby_id = ? "
                            + "AND NOT EXISTS (SELECT 1 FROM main.appointments a WHERE a.id = b.id)", apptStamped)
                    guard changed else { continue }
                    for r in try run.query("SELECT b.id, b.type, b.start, b.end, b.data, b.note FROM bak.entries b JOIN main.entries e ON e.id = b.id "
                                           + "WHERE b.baby_id = ? AND \(kept) AND e.deleted_at IS NULL AND e.baby_id = b.baby_id AND \(differs)", [c.id]) {
                        try run("UPDATE main.entries SET type = ?, start = ?, end = ?, data = ?, note = ?, updated_at = MAX(?, COALESCE(updated_at, 0) + 1) WHERE id = ?",
                                [r["type"], r["start"], r["end"], r["data"], r["note"], now, r["id"]])
                    }
                }
            }
            return children
        }
        return ["ok": true, "children": describe(done), "changed": changed, "before": before.name]
    }

    // MARK: the screens' requests

    static func overview() -> [String: Any] {
        let all = list()
        return ["backups": all.map { ["name": $0.name, "kind": $0.kind, "at": $0.at, "entries": $0.entries, "size": $0.size] as [String: Any] },
                "last": all.first(where: { $0.kind == "auto" }).map { $0.at as Any } ?? NSNull(),
                "error": lastError.map { $0 as Any } ?? NSNull(),
                "keep_daily": keepDaily, "keep_weekly": keepWeekly]
    }

    /// GET backups · POST backups (copy now) · GET backups/<name> (what a
    /// restore would do) · POST backups/<name>/restore {changed}
    static func route(_ method: String, _ args: [String], _ body: [String: Any]) throws -> LocalAPI.Reply {
        do {
            switch (method, args.count) {
            case ("GET", 0): return LocalAPI.Reply(status: 200, body: overview())
            case ("POST", 0):
                try make("manual")
                tidy()
                return LocalAPI.Reply(status: 200, body: overview())
            case ("GET", 1): return LocalAPI.Reply(status: 200, body: try preview(args[0]))
            case ("POST", 2) where args[1] == "restore":
                return LocalAPI.Reply(status: 200, body: try restore(args[0], changed: body["changed"] as? Bool == true))
            default: return LocalAPI.Reply(status: 404, body: ["error": "not found"])
            }
        } catch let e as Failure {
            return LocalAPI.Reply(status: 500, body: ["error": "The backup could not be made: \(e.message)"])
        } catch let e as LocalStore.Failure {
            return LocalAPI.Reply(status: 500, body: ["error": "The backup could not be used (\(e.description))"])
        }
    }
}
