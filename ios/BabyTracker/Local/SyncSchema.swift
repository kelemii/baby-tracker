import Foundation

/// What iCloud sync needs from the database: a list of changes waiting to be
/// uploaded, kept by triggers so no write (the app's or the widget's) can be
/// missed, and the CloudKit bookkeeping for each record.
enum SyncSchema {
    static let now = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)"

    /// table, record name prefix, id column, zone (SQL, with %@ for NEW or OLD)
    static let tables: [(table: String, prefix: String, id: String, zone: String)] = [
        ("babies", "b", "id", "'baby-' || %@.id"),
        ("entries", "e", "id", "'baby-' || %@.baby_id"),
        ("appointments", "a", "id", "'baby-' || %@.baby_id"),
        ("settings", "s-", "key", "'household'"),
    ]

    private static func mark(_ prefix: String, _ id: String, _ zone: String, _ row: String, deleted: Int) -> String {
        let name = "'\(prefix)' || \(row).\(id)"
        let z = zone.replacingOccurrences(of: "%@", with: row)
        return "DELETE FROM sync_outbox WHERE name = \(name) AND zone = \(z); "
            + "INSERT INTO sync_outbox (name, zone, deleted, modified) VALUES (\(name), \(z), \(deleted), \(now));"
    }

    static func install(in db: LocalStore) throws {
        let first = try db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_outbox'") == nil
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
        try db.exec(sql)
        db.addColumn("sync_zones", "addonly", "INTEGER NOT NULL DEFAULT 0")
        // data logged before sync existed gets uploaded too
        if first { try markAll(in: db) }
    }

    /// Puts everything on the phone in the upload list.
    static func markAll(in db: LocalStore) throws {
        for t in tables {
            let z = t.zone.replacingOccurrences(of: "%@", with: t.table)
            let only = t.table == "settings" ? " WHERE key IN ('prefs', 'foods')" : ""
            try db.run("INSERT OR REPLACE INTO sync_outbox (name, zone, deleted, modified) "
                + "SELECT '\(t.prefix)' || \(t.id), \(z), 0, \(now) FROM \(t.table)\(only)")
        }
    }
}
