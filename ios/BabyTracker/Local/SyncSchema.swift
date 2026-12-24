import Foundation

/// What iCloud sync needs from the database: a list of changes waiting to be
/// uploaded, kept by triggers so no write can be missed, and the CloudKit
/// bookkeeping for each record.
enum SyncSchema {
    static let now = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)"

    /// table, record name prefix, id column, zone (SQL, with %@ for NEW or OLD),
    /// and when the row itself was last changed (SQL, with %@ for the table)
    static let tables: [(table: String, prefix: String, id: String, zone: String, changed: String)] = [
        ("babies", "b", "id", "'baby-' || %@.id", "0"),
        ("entries", "e", "id", "'baby-' || %@.baby_id", "COALESCE(%@.updated_at, %@.created_at, 0)"),
        ("appointments", "a", "id", "'baby-' || %@.baby_id", "COALESCE(%@.updated_at, %@.created_at, 0)"),
        ("settings", "s-", "key", "'household'", "0"),
    ]

    private static func mark(_ prefix: String, _ id: String, _ zone: String, _ row: String, deleted: Int) -> String {
        let name = "'\(prefix)' || \(row).\(id)"
        let z = zone.replacingOccurrences(of: "%@", with: row)
        return "DELETE FROM sync_outbox WHERE name = \(name) AND zone = \(z); "
            + "INSERT INTO sync_outbox (name, zone, deleted, modified) VALUES (\(name), \(z), \(deleted), \(now));"
    }

    static func install(_ tx: LocalStore.Tx) throws {
        let first = try tx.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_outbox'") == nil
        var sql = """
            CREATE TABLE IF NOT EXISTS sync_flags (id INTEGER PRIMARY KEY CHECK (id = 1), applying INTEGER NOT NULL);
            INSERT OR IGNORE INTO sync_flags VALUES (1, 0);
            CREATE TABLE IF NOT EXISTS sync_zones (zone TEXT PRIMARY KEY, owner TEXT NOT NULL, writable INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS sync_outbox (name TEXT NOT NULL, zone TEXT NOT NULL, deleted INTEGER NOT NULL,
                modified INTEGER NOT NULL, PRIMARY KEY (name, zone));
            CREATE TABLE IF NOT EXISTS sync_meta (name TEXT NOT NULL, zone TEXT NOT NULL, fields TEXT NOT NULL,
                PRIMARY KEY (name, zone));

            """
        // changes that arrive from iCloud are not sent back (applying = 1)
        let quiet = "(SELECT applying FROM sync_flags) = 0"
        for t in tables {
            for (event, row, deleted) in [("INSERT", "NEW", 0), ("UPDATE", "NEW", 0), ("DELETE", "OLD", 1)] {
                let only = t.table == "settings" ? " AND \(row).key IN ('prefs', 'foods')" : ""
                sql += "CREATE TRIGGER IF NOT EXISTS sync_\(t.table)_\(event.lowercased()) AFTER \(event) ON \(t.table) "
                    + "WHEN \(quiet)\(only) BEGIN \(mark(t.prefix, t.id, t.zone, row, deleted: deleted)) END;\n"
            }
        }
        try tx.exec(sql)
        // a transaction that was cut short can't leave this set, but a set flag
        // would silently stop every upload, so make sure
        try tx("UPDATE sync_flags SET applying = 0 WHERE applying <> 0")
        try tx.addColumn("sync_zones", "addonly", "INTEGER NOT NULL DEFAULT 0")
        // what iCloud last held for the record, to tell which side changed what
        try tx.addColumn("sync_meta", "base", "TEXT")
        try installMirror(tx)
        // data logged before sync existed gets uploaded too
        if first { try markAll(tx) }
    }

    // MARK: the list of changes for the person's own server (see ServerMirror)

    /// kind, table, id column, and which rows count
    static let mirrored: [(kind: String, table: String, id: String, only: String)] = [
        ("b", "babies", "id", ""),
        ("e", "entries", "id", ""),
        ("a", "appointments", "id", ""),
        ("s", "settings", "key", " AND NEW.key IN ('prefs', 'foods')"),
    ]

    /// Unlike the iCloud list above, this one also notes what arrives from
    /// iCloud: the server should hear what every phone logged, from whichever
    /// phone gets home first. Nothing is noted while the switch is off.
    ///
    /// A row that disappears is not noted. Entries and children are deleted by
    /// marking them (deleted_at), which is a change like any other; a row that
    /// vanishes outright may mean a shared log was taken away from this phone,
    /// and that must never empty the server. The one thing deleted outright by
    /// a person is an appointment: see `mirrorGone`.
    static func installMirror(_ tx: LocalStore.Tx) throws {
        var sql = """
            CREATE TABLE IF NOT EXISTS mirror_flags (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL);
            INSERT OR IGNORE INTO mirror_flags VALUES (1, 0);
            CREATE TABLE IF NOT EXISTS mirror_outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id NOT NULL,
                gone INTEGER NOT NULL DEFAULT 0, UNIQUE (kind, id));

            """
        for m in mirrored {
            for event in ["INSERT", "UPDATE"] {
                // delete, then insert: the row gets a new, higher number, so a
                // send that is under way can't tick off this newer change
                sql += "CREATE TRIGGER IF NOT EXISTS mirror_\(m.table)_\(event.lowercased()) AFTER \(event) ON \(m.table) "
                    + "WHEN (SELECT enabled FROM mirror_flags) = 1\(m.only) BEGIN "
                    + "DELETE FROM mirror_outbox WHERE kind = '\(m.kind)' AND id = NEW.\(m.id); "
                    + "INSERT INTO mirror_outbox (kind, id) VALUES ('\(m.kind)', NEW.\(m.id)); END;\n"
            }
        }
        try tx.exec(sql)
    }

    /// An appointment was deleted by someone (here, or on another phone).
    static func mirrorGone(_ tx: LocalStore.Tx, appointment id: Int64) throws {
        guard try tx.one("SELECT 1 FROM mirror_flags WHERE enabled = 1") != nil else { return }
        try tx("DELETE FROM mirror_outbox WHERE kind = 'a' AND id = ?", [id])
        try tx("INSERT INTO mirror_outbox (kind, id, gone) VALUES ('a', ?, 1)", [id])
    }

    /// Puts everything on the phone (or everything in one zone) in the upload
    /// list. What is already waiting keeps its place. The time recorded is when
    /// the row was really last changed, not now: if iCloud holds a newer
    /// version of something, that one is kept.
    static func markAll(_ tx: LocalStore.Tx, zone: String? = nil) throws {
        for t in tables {
            let z = t.zone.replacingOccurrences(of: "%@", with: t.table)
            let changed = t.changed.replacingOccurrences(of: "%@", with: t.table)
            var filter = t.table == "settings" ? ["key IN ('prefs', 'foods')"] : []
            if zone != nil { filter.append("\(z) = ?") }
            try tx("INSERT OR IGNORE INTO sync_outbox (name, zone, deleted, modified) "
                + "SELECT '\(t.prefix)' || \(t.id), \(z), 0, \(changed) FROM \(t.table)"
                + (filter.isEmpty ? "" : " WHERE " + filter.joined(separator: " AND ")), zone.map { [$0] } ?? [])
        }
    }

    static func markAll(in db: LocalStore, zone: String? = nil) throws {
        try db.transaction { try markAll($0, zone: zone) }
    }
}
