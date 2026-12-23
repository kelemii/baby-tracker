import Foundation
import SQLite3

/// The on-phone database: the same tables as the add-on's (minus paired
/// phones), so the bundled web screens get exactly the answers they expect.
/// Every call runs on one lock; the database is small and calls are quick.
///
/// The app and its widget are two processes with the same file open. The app
/// owns it: it creates the tables and makes every change. The widget opens it
/// read-only.
final class LocalStore {
    static let shared = LocalStore()

    private var db: OpaquePointer?
    private let lock = NSLock()
    private let url: URL
    private let readOnly: Bool
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    struct Failure: Error, CustomStringConvertible {
        let description: String
        /// SQLite's result code (SQLITE_BUSY, SQLITE_CONSTRAINT, ...).
        var code: Int32 = SQLITE_ERROR

        /// The statement itself can never work (a value the table doesn't
        /// accept), as opposed to the database being busy or unreachable.
        var isRejectedValue: Bool {
            [SQLITE_CONSTRAINT, SQLITE_MISMATCH, SQLITE_TOOBIG, SQLITE_RANGE].contains(code & 0xff)
        }
    }

    /// In the app group's folder, so the widget reads the same database.
    static var fileURL: URL {
        #if !os(iOS)
        // the tests in ios/tests use a throwaway file
        if let path = ProcessInfo.processInfo.environment["NAPLET_DB"] { return URL(fileURLWithPath: path) }
        #endif
        let dir = AppMode.groupFolder
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("naplet.sqlite")
    }

    /// True inside the widget (an app extension).
    static var isExtension: Bool { Bundle.main.bundleURL.pathExtension == "appex" }

    init(url: URL = LocalStore.fileURL, readOnly: Bool = LocalStore.isExtension) {
        self.url = url
        self.readOnly = readOnly
        lock.lock(); defer { lock.unlock() }
        // If this fails (the phone has not been unlocked since it was switched
        // on, so the file can't be read yet), the next call tries again.
        try? open()
    }

    deinit { sqlite3_close(db) }

    /// Opens the database if it isn't open yet. Call with the lock held.
    private func open() throws {
        if db != nil { return }
        var handle: OpaquePointer?
        let flags = (readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE) | SQLITE_OPEN_FULLMUTEX
        let rc = sqlite3_open_v2(url.path, &handle, flags, nil)
        guard rc == SQLITE_OK, let handle else {
            sqlite3_close(handle)
            throw Failure(description: "can't open the database", code: rc)
        }
        // The app and the widget can touch the file at the same moment: wait
        // for the other one instead of failing straight away.
        sqlite3_busy_timeout(handle, 5000)
        db = handle
        do {
            try execute("PRAGMA foreign_keys = ON")
            if !readOnly { try setUp() }
        } catch {
            sqlite3_close(handle)
            db = nil
            throw error
        }
    }

    /// Creates what is missing. Call with the lock held.
    private func setUp() throws {
        // The database holds the family's log: keep it out of reach while the
        // phone is locked, except that a running app can keep using it.
        #if os(iOS)
        try? (url as NSURL).setResourceValue(URLFileProtection.completeUntilFirstUserAuthentication, forKey: .fileProtectionKey)
        #endif
        try execute("PRAGMA journal_mode = WAL")
        try execute("""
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
            CREATE INDEX IF NOT EXISTS ix_entries_baby_type_start ON entries(baby_id, type, start);
            CREATE INDEX IF NOT EXISTS ix_entries_baby_end ON entries(baby_id, end, start);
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
        let tx = Tx(store: self)
        // added after the first version of these tables
        for table in ["entries", "appointments"] { try tx.addColumn(table, "author", "TEXT") }
        // A deleted entry is hidden at once and kept for 30 days ("Recently
        // deleted"). Only the deleted ones are in the index, so it stays tiny.
        try tx.addColumn("entries", "deleted_at", "INTEGER")
        try tx.exec("CREATE INDEX IF NOT EXISTS ix_entries_deleted ON entries(baby_id, deleted_at) WHERE deleted_at IS NOT NULL")
        try SyncSchema.install(tx)
    }

    // MARK: running statements

    /// Statements run while the store's lock is already held: inside
    /// `transaction`, where they are all saved or none is.
    struct Tx {
        fileprivate let store: LocalStore

        func callAsFunction(_ sql: String, _ args: [Any?] = []) throws { _ = try store.rows(sql, args) }
        func query(_ sql: String, _ args: [Any?] = []) throws -> [[String: Any]] { try store.rows(sql, args) }
        func one(_ sql: String, _ args: [Any?] = []) throws -> [String: Any]? { try store.rows(sql, args).first }
        /// Several statements that take no arguments.
        func exec(_ sql: String) throws { try store.execute(sql) }

        func addColumn(_ table: String, _ column: String, _ type: String) throws {
            if try !query("PRAGMA table_info(\(table))").contains(where: { $0["name"] as? String == column }) {
                try exec("ALTER TABLE \(table) ADD COLUMN \(column) \(type)")
            }
        }
    }

    /// Runs one or more statements that take no arguments.
    func exec(_ sql: String) throws {
        lock.lock(); defer { lock.unlock() }
        try open()
        try execute(sql)
    }

    /// Rows as dictionaries (column name to Int64, Double, String or NSNull).
    func query(_ sql: String, _ args: [Any?] = []) throws -> [[String: Any]] {
        lock.lock(); defer { lock.unlock() }
        try open()
        return try rows(sql, args)
    }

    func one(_ sql: String, _ args: [Any?] = []) throws -> [String: Any]? {
        try query(sql, args).first
    }

    /// Runs a change and returns the id of the row it added (if any).
    @discardableResult
    func run(_ sql: String, _ args: [Any?] = []) throws -> Int64 {
        lock.lock(); defer { lock.unlock() }
        try open()
        _ = try rows(sql, args)
        return sqlite3_last_insert_rowid(db)
    }

    /// Several changes as one: all of them, or none. Nothing else reads or
    /// writes through this store until it is done, so what the body reads is
    /// still true when it writes. BEGIN IMMEDIATE takes the write lock at the
    /// start, so the widget's process can't get in between either.
    func transaction<T>(_ body: (_ tx: Tx) throws -> T) throws -> T {
        lock.lock(); defer { lock.unlock() }
        try open()
        _ = try rows("BEGIN IMMEDIATE", [])
        do {
            let result = try body(Tx(store: self))
            _ = try rows("COMMIT", [])
            return result
        } catch {
            _ = try? rows("ROLLBACK", [])
            throw error
        }
    }

    /// Call with the lock held.
    private func execute(_ sql: String) throws {
        var err: UnsafeMutablePointer<CChar>?
        let rc = sqlite3_exec(db, sql, nil, nil, &err)
        if rc != SQLITE_OK {
            let msg = err.map { String(cString: $0) } ?? "database error"
            sqlite3_free(err)
            throw Failure(description: msg, code: rc)
        }
    }

    /// Call with the lock held.
    private func rows(_ sql: String, _ args: [Any?]) throws -> [[String: Any]] {
        guard db != nil else { throw Failure(description: "the database is not open", code: SQLITE_CANTOPEN) }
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
        Failure(description: String(cString: sqlite3_errmsg(db)), code: sqlite3_extended_errcode(db))
    }
}
