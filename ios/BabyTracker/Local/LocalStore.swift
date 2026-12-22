import Foundation
import SQLite3

/// The on-phone database: the same tables as the add-on's (minus paired
/// phones), so the bundled web screens get exactly the answers they expect.
/// Every call runs on one lock; the database is small and calls are quick.
final class LocalStore {
    static let shared = LocalStore()

    private var db: OpaquePointer?
    private let lock = NSLock()
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    struct Failure: Error, CustomStringConvertible {
        let description: String
    }

    /// In the app group's folder, so the widget reads the same database.
    static var fileURL: URL {
        #if os(macOS)
        // the tests in ios/tests use a throwaway file
        if let path = ProcessInfo.processInfo.environment["NAPLET_DB"] { return URL(fileURLWithPath: path) }
        #endif
        let dir = AppMode.groupFolder
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("naplet.sqlite")
    }

    init(url: URL = LocalStore.fileURL) {
        guard sqlite3_open_v2(url.path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else {
            fatalError("can't open the database")
        }
        // The database holds the family's log: keep it out of reach while the
        // phone is locked, except that a running app can keep using it.
        #if os(iOS)
        try? (url as NSURL).setResourceValue(URLFileProtection.completeUntilFirstUserAuthentication, forKey: .fileProtectionKey)
        #endif
        try? exec("""
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            CREATE TABLE IF NOT EXISTS babies (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                birth TEXT,
                created_at INTEGER,
                settings TEXT NOT NULL DEFAULT '{}',
                deleted_at INTEGER
            );
            CREATE TABLE IF NOT EXISTS entries (
                id INTEGER PRIMARY KEY,
                baby_id INTEGER NOT NULL REFERENCES babies(id) ON DELETE CASCADE,
                type TEXT NOT NULL,
                start INTEGER NOT NULL,
                end INTEGER,
                data TEXT NOT NULL DEFAULT '{}',
                note TEXT,
                created_by TEXT,
                created_at INTEGER,
                updated_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS ix_entries_baby_start ON entries(baby_id, start);
            CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE IF NOT EXISTS appointments (
                id INTEGER PRIMARY KEY,
                baby_id INTEGER NOT NULL REFERENCES babies(id) ON DELETE CASCADE,
                start INTEGER NOT NULL,
                title TEXT NOT NULL,
                location TEXT,
                notes TEXT,
                created_by TEXT,
                created_at INTEGER,
                updated_at INTEGER
            );
            CREATE INDEX IF NOT EXISTS ix_appt_baby_start ON appointments(baby_id, start);
            """)
        // added after the first version of these tables
        for table in ["entries", "appointments"] { addColumn(table, "author", "TEXT") }
        do { try SyncSchema.install(in: self) } catch { assertionFailure("sync tables: \(error)") }
    }

    deinit { sqlite3_close(db) }

    func addColumn(_ table: String, _ column: String, _ type: String) {
        let have = (try? query("PRAGMA table_info(\(table))")) ?? []
        if !have.contains(where: { $0["name"] as? String == column }) {
            try? exec("ALTER TABLE \(table) ADD COLUMN \(column) \(type)")
        }
    }

    // MARK: running statements

    /// Runs one or more statements that take no arguments.
    func exec(_ sql: String) throws {
        lock.lock(); defer { lock.unlock() }
        var err: UnsafeMutablePointer<CChar>?
        if sqlite3_exec(db, sql, nil, nil, &err) != SQLITE_OK {
            let msg = err.map { String(cString: $0) } ?? "database error"
            sqlite3_free(err)
            throw Failure(description: msg)
        }
    }

    /// Rows as dictionaries (column name to Int64, Double, String or NSNull).
    func query(_ sql: String, _ args: [Any?] = []) throws -> [[String: Any]] {
        lock.lock(); defer { lock.unlock() }
        return try rows(sql, args)
    }

    func one(_ sql: String, _ args: [Any?] = []) throws -> [String: Any]? {
        try query(sql, args).first
    }

    /// Runs a change and returns the id of the row it added (if any).
    @discardableResult
    func run(_ sql: String, _ args: [Any?] = []) throws -> Int64 {
        lock.lock(); defer { lock.unlock() }
        _ = try rows(sql, args)
        return sqlite3_last_insert_rowid(db)
    }

    /// Several changes as one: all of them, or none.
    func transaction(_ body: (_ run: (String, [Any?]) throws -> Void) throws -> Void) throws {
        lock.lock(); defer { lock.unlock() }
        _ = try rows("BEGIN", [])
        do {
            try body { sql, args in _ = try self.rows(sql, args) }
            _ = try rows("COMMIT", [])
        } catch {
            _ = try? rows("ROLLBACK", [])
            throw error
        }
    }

    private func rows(_ sql: String, _ args: [Any?]) throws -> [[String: Any]] {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { throw lastError() }
        defer { sqlite3_finalize(stmt) }
        for (i, arg) in args.enumerated() {
            let idx = Int32(i + 1)
            switch arg {
            case nil, is NSNull: sqlite3_bind_null(stmt, idx)
            case let v as Int: sqlite3_bind_int64(stmt, idx, Int64(v))
            case let v as Int64: sqlite3_bind_int64(stmt, idx, v)
            case let v as Double: sqlite3_bind_double(stmt, idx, v)
            case let v as Bool: sqlite3_bind_int64(stmt, idx, v ? 1 : 0)
            case let v as String: sqlite3_bind_text(stmt, idx, v, -1, Self.transient)
            default: sqlite3_bind_text(stmt, idx, "\(arg!)", -1, Self.transient)
            }
        }
        var out: [[String: Any]] = []
        while true {
            let rc = sqlite3_step(stmt)
            if rc == SQLITE_DONE { break }
            guard rc == SQLITE_ROW else { throw lastError() }
            var row: [String: Any] = [:]
            for c in 0..<sqlite3_column_count(stmt) {
                let name = String(cString: sqlite3_column_name(stmt, c))
                switch sqlite3_column_type(stmt, c) {
                case SQLITE_INTEGER: row[name] = sqlite3_column_int64(stmt, c)
                case SQLITE_FLOAT: row[name] = sqlite3_column_double(stmt, c)
                case SQLITE_TEXT: row[name] = String(cString: sqlite3_column_text(stmt, c))
                default: row[name] = NSNull()
                }
            }
            out.append(row)
        }
        return out
    }

    private func lastError() -> Failure {
        Failure(description: String(cString: sqlite3_errmsg(db)))
    }
}
