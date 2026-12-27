import Foundation

/// The add-on's /api routes, answered on the phone from LocalStore. A port of
/// baby_tracker/app/server.py: same paths, same checks, same answers, so the
/// bundled web screens work unchanged. Keep the two in step.
///
/// Where the phone differs on purpose: ids are random, an entry can't be moved
/// to another child (each child's log is a separate iCloud zone), and children
/// deleted 30 days ago are removed by CloudSync, not while answering a request.
enum LocalAPI {
    struct Reply {
        var status: Int
        var body: Any
    }

    struct BadRequest: Error {
        let message: String
        var status = 400
        init(_ message: String, status: Int = 400) { self.message = message; self.status = status }
    }

    static let types: Set<String> = ["feed", "nursing", "pumping", "diaper", "sleep", "growth", "medicine", "vaccine", "milestone", "temp", "tummy", "bath", "note"]
    static let timerTypes: Set<String> = ["sleep", "tummy", "nursing"]
    static let minMS: Int64 = 946_684_800_000, maxMS: Int64 = 4_102_444_800_000
    static let maxDataBytes = 20_000, maxNote = 2000, maxImport = 100_000
    static let keepDeletedMS: Int64 = 30 * 86_400_000
    static let defaultPrefs: [String: Any] = ["volume": "oz", "weight": "lb", "length": "in", "temp": "F",
                                              "formula_kcal_oz": 20, "breastmilk_kcal_oz": 20]
    static let foodUnits: Set<String> = ["tbsp", "tsp", "oz", "g", "cup", "piece", "pouch", "jar"]
    static let defaultFoods: [[String: Any]] = [
        ["id": "f1", "name": "Infant oatmeal cereal (dry)", "unit": "tbsp", "kcal": 15],
        ["id": "f2", "name": "Avocado, mashed", "unit": "tbsp", "kcal": 24],
        ["id": "f3", "name": "Banana, mashed", "unit": "tbsp", "kcal": 13],
        ["id": "f4", "name": "Sweet potato puree", "unit": "tbsp", "kcal": 11],
        ["id": "f5", "name": "Carrot puree", "unit": "tbsp", "kcal": 5],
        ["id": "f6", "name": "Pea puree", "unit": "tbsp", "kcal": 9],
        ["id": "f7", "name": "Butternut squash puree", "unit": "tbsp", "kcal": 6],
        ["id": "f8", "name": "Applesauce, unsweetened", "unit": "tbsp", "kcal": 6],
        ["id": "f9", "name": "Pear puree", "unit": "tbsp", "kcal": 7],
        ["id": "f10", "name": "Whole-milk yogurt, plain", "unit": "tbsp", "kcal": 9],
        ["id": "f11", "name": "Scrambled egg", "unit": "tbsp", "kcal": 22],
        ["id": "f12", "name": "Chicken puree", "unit": "tbsp", "kcal": 20],
        ["id": "f13", "name": "Peanut butter (thinned)", "unit": "tsp", "kcal": 31],
        ["id": "f14", "name": "Blueberries, mashed", "unit": "tbsp", "kcal": 5],
        ["id": "f15", "name": "Puffs", "unit": "piece", "kcal": 0.5],
    ]
    // \A and \z: the whole text ("$" would also match before a final line break)
    static let timeRE = try! NSRegularExpression(pattern: "\\A([01][0-9]|2[0-3]):[0-5][0-9]\\z")
    static let dateRE = try! NSRegularExpression(pattern: "\\A[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])\\z")

    /// Who is logging, as others see it.
    static var user: String { AppMode.userName }

    static var db: LocalStore { .shared }

    /// Answers the "backups" requests (see Backup.route). The app sets it at
    /// launch; the widget, which shares this file, has no backups.
    static var backups: ((_ method: String, _ args: [String], _ body: [String: Any]) throws -> Reply)?

    // MARK: dispatch

    /// method: GET/POST/PUT/DELETE; path: what follows "api/", query string included.
    static func handle(method: String, path: String, body: Any?) -> Reply {
        let comps = URLComponents(string: "x:/" + path)
        let parts = (comps?.path ?? "").split(separator: "/").map(String.init)
        var p: [String: String] = [:]
        for item in comps?.queryItems ?? [] { p[item.name] = item.value ?? "" }
        guard let name = parts.first else { return Reply(status: 404, body: ["error": "not found"]) }
        let args = Array(parts.dropFirst())
        let b = body as? [String: Any] ?? [:]
        if body != nil, !(body is [String: Any]) { return Reply(status: 400, body: ["error": "expected an object"]) }
        do {
            if let refusal = try refusal(method.uppercased(), name, args, b) { return refusal }
            switch (method.uppercased(), name, args.count) {
            case ("GET", "health", 0): return ok(["ok": true])
            case ("GET", "state", 0): return ok(try state(p))
            case ("POST", "entries", 0): return try addEntry(b)
            case ("PUT", "entries", 1): return try updateEntry(args[0], b)
            case ("GET", "entries", 0): return ok(try entries(p))
            case ("DELETE", "entries", 1): return ok(try deleteEntry(args[0]))
            case ("POST", "undelete", 1): return try undeleteEntry(args[0])
            case ("POST", "import", 0): return ok(try importEntries(b))
            case ("POST", "babies", 0): return Reply(status: 201, body: try addBaby(b))
            case ("PUT", "babies", 1): return try updateBaby(args[0], b)
            case ("DELETE", "babies", 1): return try deleteBaby(args[0], p)
            case ("POST", "restore", 1): return try restoreBaby(args[0])
            case ("PUT", "prefs", 0): return ok(try putPrefs(b))
            case ("PUT", "foods", 0): return ok(try putFoods(b))
            case ("PUT", "schedule", 1): return try putSchedule(args[0], b)
            case ("GET", "appointments", 0):
                return ok(try db.query("SELECT * FROM appointments WHERE baby_id=? AND \(live) ORDER BY start", [try asInt(p["baby_id"], "baby_id")]))
            case ("POST", "appointments", 0): return Reply(status: 201, body: try addAppointment(b))
            case ("PUT", "appointments", 1): return try updateAppointment(args[0], b)
            case ("DELETE", "appointments", 1):
                let id = try asInt(args[0], "id")
                try db.transaction { tx in
                    guard try tx.one("SELECT 1 FROM appointments WHERE id=? AND \(live)", [id]) != nil else { return }
                    try tx("DELETE FROM appointments WHERE id=?", [id])
                    try SyncSchema.mirrorGone(tx, appointment: id)
                }
                return ok(["ok": true])
            case ("GET", "scan", 0):
                // reading notes on the phone comes later; the page hides Scan meanwhile
                return ok(["available": false, "configured": false, "model": "on-device"])
            case (_, "backups", _):
                guard let backups else { return Reply(status: 404, body: ["error": "not found"]) }
                return try backups(method.uppercased(), args, b)
            case ("GET", "devices", _), ("POST", "devices", _), ("DELETE", "devices", _):
                return Reply(status: 403, body: ["error": "this app doesn't pair phones"])
            default:
                return Reply(status: 404, body: ["error": "not found"])
            }
        } catch let e as BadRequest {
            return Reply(status: e.status, body: ["error": e.message])
        } catch {
            return Reply(status: 500, body: ["error": "internal error"])
        }
    }

    private static func ok(_ body: Any) -> Reply { Reply(status: 200, body: body) }

    /// nil: this person's own child. Otherwise what they were allowed: `writable`
    /// false is view only; `addOnly` means they may add, and change only what
    /// they added. While iCloud is switched off it is view only for everyone: the log is its
    /// owner's, who would not get to see what is logged here, and if they stop sharing
    /// meanwhile it would be gone.
    static func sharedAccess(_ babyID: Int64, _ tx: LocalStore.Tx? = nil) throws -> (writable: Bool, addOnly: Bool)? {
        try rows(tx, "SELECT writable, addonly FROM sync_zones WHERE zone = ?", ["baby-\(babyID)"]).first
            .map { ($0["writable"] as? Int64 == 1 && AppMode.cloudOn, $0["addonly"] as? Int64 == 1) }
    }

    static var viewOnly: String {
        AppMode.cloudOn ? "You can view this log, but not change it"
            : "iCloud is off, so a log someone shares with you can only be viewed. Turn it on in Settings, under Data and backups"
    }

    /// Reads inside a transaction if there is one. Settings are kept as one JSON text,
    /// and iCloud changes them from a queue of its own: whatever reads that text to
    /// change a part of it reads and writes it in one transaction, or loses the other change.
    private static func rows(_ tx: LocalStore.Tx?, _ sql: String, _ args: [Any?] = []) throws -> [[String: Any]] {
        if let tx { return try tx.query(sql, args) }
        return try db.query(sql, args)
    }

    /// Changes a person a child was shared with may not make.
    private static func refusal(_ method: String, _ name: String, _ args: [String], _ b: [String: Any]) throws -> Reply? {
        guard method != "GET" else { return nil }
        // a shared pet reminder follows the child's permissions
        if name == "prefs", petKeys.contains(where: { b.keys.contains($0) }) {
            for pet in try sharedPets() {
                guard let access = try sharedAccess(pet.baby) else { continue }
                if !access.writable { return Reply(status: 403, body: ["error": viewOnly]) }
                if access.addOnly, b.keys.contains("pet_time") || b.keys.contains("pet_name") || b.keys.contains("pet_again_hours") {
                    return Reply(status: 403, body: ["error": "You can mark the pet fed, but not change the reminder"])
                }
            }
        }
        var baby: Int64?, row: [String: Any]?
        switch name {
        case "entries", "appointments", "undelete":
            if let first = args.first {
                // read the id exactly as the route will, or the two could disagree about which row is meant
                let id = try asInt(first, "id")
                row = try db.one("SELECT * FROM \(name == "appointments" ? name : "entries") WHERE id = ?", [id])
                baby = row?["baby_id"] as? Int64
            } else {
                baby = try? asInt(b["baby_id"], "baby_id")
            }
        case "import": baby = try? asInt(b["baby_id"], "baby_id")
        case "babies", "restore", "schedule": baby = try args.first.map { try asInt($0, "id") }
        default: break
        }
        func no(_ why: String) -> Reply { Reply(status: 403, body: ["error": why]) }
        // moving something into another child needs access to that one too
        if row != nil, let to = try? asInt(b["baby_id"], "baby_id"), to != baby, try sharedAccess(to) != nil {
            return no("You can't move this to another child")
        }
        guard let baby, let access = try sharedAccess(baby) else { return nil }
        if name == "babies", method == "DELETE" { return no("Only the person who shared this child can delete them") }
        if !access.writable { return no(viewOnly) }
        guard access.addOnly else { return nil }
        let refused = no("You can add to this log and change only what you added")
        switch name {
        case "entries", "appointments", "undelete": // (bringing back is allowed for what deleting is)
            guard !args.isEmpty else { return nil } // adding
            guard let row else { return nil }       // gone: the route says so
            let me = AppMode.userID
            if !me.isEmpty, row["author"] as? String == me { return nil }
            // whoever is looking after the baby can end a running sleep (or log a wake in it)
            if name == "entries", method == "PUT", row["end"] is NSNull, timerTypes.contains(row["type"] as? String ?? ""),
               Set(b.keys).isSubset(of: ["id", "baby_id", "end", "data", "seen"]) { return nil }
            return refused
        case "import": return nil
        case "schedule": return Set(b.keys).isSubset(of: ["rinsed_at", "wake_today"]) ? nil : refused
        default: return refused
        }
    }

    static let changedMessage = "Someone else just changed this. It has been updated here: check it and try again."

    static func nowMS() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    /// Everything the app can change belongs to a baby that has not been deleted.
    static let live = "baby_id IN (SELECT id FROM babies WHERE deleted_at IS NULL)"

    /// An entry that has not been deleted. Everything that shows or counts
    /// entries asks for this. (The widget can meet a database that this
    /// version of the app has not opened yet, without the column: until the
    /// app has run once, nothing counts as deleted.)
    static var kept: String {
        keptLock.lock(); defer { keptLock.unlock() }
        if !hasDeletedAt {
            hasDeletedAt = ((try? db.query("PRAGMA table_info(entries)")) ?? []).contains { $0["name"] as? String == "deleted_at" }
        }
        return hasDeletedAt ? "deleted_at IS NULL" : "1=1"
    }
    private static var hasDeletedAt = false
    private static let keptLock = NSLock()

    /// New ids are random (below 2^53, so JavaScript reads them exactly): phones
    /// that sync through iCloud then never hand out the same id twice.
    static func newID(_ table: String) throws -> Int64 {
        for _ in 0..<10 {
            let id = Int64.random(in: 1..<(1 << 53))
            if try db.one("SELECT 1 FROM \(table) WHERE id=?", [id]) == nil { return id }
        }
        throw BadRequest("couldn't make a new id", status: 500)
    }

    // MARK: JSON helpers

    static func jsonText(_ v: Any) throws -> String {
        guard JSONSerialization.isValidJSONObject(["v": v]),
              let data = try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed]),
              let s = String(data: data, encoding: .utf8) else { throw BadRequest("data is not valid JSON") }
        return s
    }

    static func storedDict(_ v: Any?) -> [String: Any] {
        guard let s = v as? String, let d = s.data(using: .utf8),
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [:] }
        return o
    }

    static func storedArray(_ v: Any?) -> [Any]? {
        guard let s = v as? String, let d = s.data(using: .utf8) else { return nil }
        return try? JSONSerialization.jsonObject(with: d) as? [Any]
    }

    static func entryDict(_ r: [String: Any]?) -> Any {
        guard var d = r else { return NSNull() }
        d["data"] = storedDict(d["data"])
        return d
    }

    static func babyDict(_ r: [String: Any]) -> [String: Any] {
        var d = r
        d["settings"] = storedDict(d["settings"])
        return d
    }

    static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    static func clean(_ s: String, max: Int) -> String {
        let noControl = s.unicodeScalars.map { $0.value < 0x20 || $0.value == 0x7f ? " " : String($0) }.joined()
        return String(noControl.trimmingCharacters(in: .whitespacesAndNewlines).prefix(max))
    }

    // MARK: validation

    static func isBool(_ v: Any) -> Bool {
        guard let n = v as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID()
    }

    static func number(_ v: Any?) -> Double? {
        guard let v, !(v is NSNull), !isBool(v), let n = v as? NSNumber else { return nil }
        let d = n.doubleValue
        return d.isFinite ? d : nil
    }

    static func asInt(_ v: Any?, _ name: String) throws -> Int64 {
        if let v, !isBool(v) {
            if let n = v as? NSNumber, n.doubleValue.isFinite, abs(n.doubleValue) < 9.2e18 { return Int64(n.doubleValue) }
            if let s = v as? String, let n = Int64(s.trimmingCharacters(in: .whitespaces)) { return n }
        }
        throw BadRequest("\(name) must be an integer")
    }

    static func asMS(_ v: Any?, _ name: String, allowNone: Bool = false) throws -> Int64? {
        if allowNone, v == nil || v is NSNull { return nil }
        let n = try asInt(v, name)
        guard n >= minMS, n < maxMS else { throw BadRequest("\(name) must be a time in milliseconds") }
        return n
    }

    static func checkNumber(_ v: Any?, _ name: String, _ lo: Double = 0, _ hi: Double = 1e7) throws {
        guard let v, !(v is NSNull) else { return }
        guard let d = number(v), d >= lo, d <= hi else {
            throw BadRequest("\(name) must be a number between \(fmt(lo)) and \(fmt(hi))")
        }
    }

    static func checkText(_ v: Any?, _ name: String, _ limit: Int = 200) throws {
        guard let v, !(v is NSNull) else { return }
        guard let s = v as? String, s.count <= limit else { throw BadRequest("\(name) must be text of at most \(limit) characters") }
    }

    private static func fmt(_ d: Double) -> String { d == d.rounded() ? String(Int64(d)) : String(d) }

    /// An entry's details, checked for the fields the screens and widget rely on.
    static func cleanData(_ type: String?, _ data: Any?) throws -> String {
        guard let data = data as? [String: Any] else { throw BadRequest("data must be an object") }
        switch type {
        case "feed":
            try checkText(data["method"], "method", 20)
            try checkText(data["contents"], "contents", 20)
            try checkText(data["food"], "food", 12_000)
            try checkNumber(data["kcal"], "kcal", 0, 100_000)
            if data["method"] as? String == "bottle" {
                try checkNumber(data["amount"], "amount", 0, 5000)
            } else if data["amount"] is String {
                try checkText(data["amount"], "amount", 40)
            } else {
                try checkNumber(data["amount"], "amount", 0, 100_000)
            }
            if let items = data["items"], !(items is NSNull) {
                guard let list = items as? [Any], list.count <= 50 else { throw BadRequest("items must be a list of at most 50 foods") }
                for it in list {
                    guard let f = it as? [String: Any], let n = f["name"] as? String,
                          !n.trimmingCharacters(in: .whitespaces).isEmpty else { throw BadRequest("each food needs a name") }
                    try checkText(n, "food name", 200)
                    try checkText(f["unit"], "food unit", 20)
                    if f["amount"] is String { try checkText(f["amount"], "food amount", 40) } else { try checkNumber(f["amount"], "food amount", 0, 100_000) }
                    for k in ["kcal", "ate", "tsp"] { try checkNumber(f[k], k, 0, 100_000) }
                }
            }
        case "diaper":
            try checkText(data["kind"], "kind", 20)
            try checkText(data["color"], "color", 20)
        case "sleep":
            if let wakes = data["wakes"], !(wakes is NSNull) {
                guard let list = wakes as? [Any], list.count <= 100 else { throw BadRequest("wakes must be a list of at most 100 wakes") }
                for w in list {
                    guard let d = w as? [String: Any], let s = d["start"], !(s is NSNull) else { throw BadRequest("each wake needs a start time") }
                    try checkNumber(s, "wake start", Double(minMS), Double(maxMS))
                    try checkNumber(d["end"], "wake end", Double(minMS), Double(maxMS))
                }
            }
        case "nursing":
            // turns: which side, from when to when (end is null on the side in use now)
            if let turns = data["turns"], !(turns is NSNull) {
                guard let list = turns as? [Any], list.count <= 100 else { throw BadRequest("turns must be a list of at most 100 turns") }
                for t in list {
                    guard let d = t as? [String: Any], let s = d["start"], !(s is NSNull) else { throw BadRequest("each turn needs a start time") }
                    try checkText(d["side"], "side", 10)
                    try checkNumber(s, "turn start", Double(minMS), Double(maxMS))
                    try checkNumber(d["end"], "turn end", Double(minMS), Double(maxMS))
                }
            }
        case "pumping":
            // mL; amount: the total, when the sides weren't measured
            for k in ["left", "right", "amount"] { try checkNumber(data[k], k, 0, 5000) }
        case "growth":
            for k in ["weight", "length", "head"] { try checkNumber(data[k], k, 0, 1_000_000) }
        case "medicine":
            try checkText(data["name"], "name")
            try checkText(data["dose"], "dose")
        case "vaccine", "milestone":
            for k in type == "vaccine" ? ["name", "dose", "provider", "lot"] : ["name"] { try checkText(data[k], k) }
            // the calendar day; start is only for sorting
            if let date = data["date"], !(date is NSNull) {
                guard let s = date as? String, matches(dateRE, s) else { throw BadRequest("date must look like 2026-03-14") }
            }
        case "temp":
            try checkNumber(data["value"], "value", -100, 1000)
        default: break
        }
        let text = try jsonText(data)
        guard text.utf8.count <= maxDataBytes else { throw BadRequest("data is too large") }
        return text
    }

    /// Checks an entry. With `partial` (an update) only the fields sent come back.
    static func cleanEntry(_ body: [String: Any], partial: Bool = false) throws -> [String: Any?] {
        var out: [String: Any?] = [:]
        if !partial || body["type"] != nil {
            guard let t = body["type"] as? String, types.contains(t) else { throw BadRequest("invalid type") }
            out["type"] = t
        }
        if !partial || body["baby_id"] != nil { out["baby_id"] = try asInt(body["baby_id"], "baby_id") }
        if !partial || body["start"] != nil { out["start"] = try asMS(body["start"], "start") }
        if body.keys.contains("end") { out["end"] = .some(try asMS(body["end"], "end", allowNone: true)) }
        if body.keys.contains("data") { out["data"] = try cleanData(out["type"] as? String ?? body["type"] as? String, body["data"]) }
        if body.keys.contains("note") {
            let n = body["note"]
            if let n, !(n is NSNull), !(n is String) { throw BadRequest("note must be text") }
            let s = n as? String ?? ""
            out["note"] = .some(s.isEmpty ? nil : String(s.prefix(maxNote)))
        }
        if let e = out["end"] as? Int64, let s = out["start"] as? Int64, e < s { throw BadRequest("end is before start") }
        return out
    }

    static func babyExists(_ id: Int64) throws -> Bool {
        try db.one("SELECT 1 FROM babies WHERE id=? AND deleted_at IS NULL", [id]) != nil
    }

    // MARK: settings

    // MARK: medicine

    /// "med:<name>" in a child's settings: no sooner than every `hours` for that
    /// medicine, as someone in the family typed it, and whether phones remind when
    /// it has passed. One key per medicine, so changes to two of them on two
    /// phones are both kept.
    static let medPrefix = "med:"
    static let maxMedLimits = 100
    static let maxQuickFoods = 10

    /// What makes two names the same medicine. The same rule is in medicine.js and server.py.
    static func medKey(_ name: Any?) -> String {
        (name as? String ?? "").precomposedStringWithCanonicalMapping.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }

    static func isMedSetting(_ k: String) -> Bool {
        let name = String(k.dropFirst(medPrefix.count))
        return k.hasPrefix(medPrefix) && !name.isEmpty && name.count <= 200 && medKey(name) == name
    }

    /// The last dose of each medicine given in the last 30 days, the latest first.
    static func recentMedicines(_ baby: Int64) throws -> [[String: Any]] {
        var seen = Set<String>(), out: [[String: Any]] = []
        for r in try db.query("SELECT * FROM entries WHERE baby_id=? AND type='medicine' AND start>=? AND \(kept) ORDER BY start DESC, id DESC LIMIT 2000",
                              [baby, nowMS() - 30 * 86_400_000]) {
            let d = storedDict(r["data"]), key = medKey(d["name"])
            guard !key.isEmpty, out.count < 50, seen.insert(key).inserted else { continue }
            out.append(["key": key, "id": r["id"]!, "name": (d["name"] as! String).trimmingCharacters(in: .whitespacesAndNewlines),
                        "start": r["start"]!, "dose": d["dose"] as? String ?? NSNull() as Any, "created_by": r["created_by"] ?? NSNull()])
        }
        return out
    }

    /// When the limits with a reminder run out, soonest first. Takes the
    /// GET /api/state answer, from this phone or from a server.
    static func medicineReminders(_ state: [String: Any], after now: Date) -> [(key: String, name: String, last: Date, hours: Double, at: Date)] {
        let babies = state["babies"] as? [[String: Any]] ?? []
        let id = number(state["baby_id"])
        let settings = babies.first { id != nil && number($0["id"]) == id }?["settings"] as? [String: Any] ?? [:]
        return (state["medicines"] as? [[String: Any]] ?? []).compactMap { m in
            guard let key = m["key"] as? String, let name = m["name"] as? String,
                  let start = number(m["start"]), start >= Double(minMS), start < Double(maxMS),
                  let limit = settings[medPrefix + key] as? [String: Any], limit["remind"] as? Bool == true,
                  let hours = number(limit["hours"]), hours >= 0.25, hours <= 336 else { return nil }
            let last = Date(timeIntervalSince1970: start / 1000), at = last.addingTimeInterval(hours * 3600)
            return at > now ? (key, name, last, hours, at) : nil
        }.sorted { $0.at < $1.at }
    }

    static let petKeys = ["pet_time", "pet_name", "pet_fed_at", "pet_again_hours", "pet_fed2_at"]

    /// When the pet's second feeding is due: a set number of hours after the first was
    /// marked fed. Nil when there is none, when it is already marked, or when it would
    /// fall where the next morning's reminder takes over (3 hours before that feeding).
    static func petSecondDue(_ prefs: [String: Any], calendar cal: Calendar = .current) -> Date? {
        guard let hours = number(prefs["pet_again_hours"]), hours >= 1, hours <= 23,
              let fedMS = number(prefs["pet_fed_at"]), fedMS > 0, fedMS < Double(maxMS),
              let t = prefs["pet_time"] as? String else { return nil }
        if let again = number(prefs["pet_fed2_at"]), again >= fedMS { return nil }
        let hm = t.split(separator: ":").compactMap { Int($0) }
        guard hm.count == 2 else { return nil }
        let fed = Date(timeIntervalSince1970: fedMS / 1000)
        let due = fed.addingTimeInterval(hours * 3600)
        guard let nextDay = cal.date(byAdding: .day, value: 1, to: cal.startOfDay(for: fed)),
              let morning = cal.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: nextDay),
              due < morning.addingTimeInterval(-3 * 3600) else { return nil }
        return due
    }

    /// Children whose log carries the pet reminder, so it's shared with their
    /// family: it lives in the child's settings as "pet".
    static func sharedPets(_ tx: LocalStore.Tx? = nil) throws -> [(baby: Int64, settings: [String: Any], pet: [String: Any])] {
        try rows(tx, "SELECT id, settings FROM babies WHERE deleted_at IS NULL ORDER BY created_at, id").compactMap {
            let settings = storedDict($0["settings"])
            guard let pet = settings["pet"] as? [String: Any] else { return nil }
            return ($0["id"] as! Int64, settings, pet)
        }
    }

    static func isPetShared(_ babyID: Int64) throws -> Bool {
        try sharedPets().contains { $0.baby == babyID }
    }

    /// Adds the pet reminder to a child's shared log, or takes it out again.
    static func setPetShared(_ on: Bool, babyID: Int64) throws {
        try db.transaction { tx in
            guard let r = try tx.one("SELECT settings FROM babies WHERE id = ?", [babyID]) else { return }
            var settings = storedDict(r["settings"])
            let current = try prefs(tx)
            if on {
                settings["pet"] = current.filter { petKeys.contains($0.key) }
            } else {
                // keep what the others marked
                var mine = try householdPrefs(tx)
                for k in petKeys { if let v = current[k] { mine[k] = v } }
                try tx("INSERT OR REPLACE INTO settings (key,value) VALUES ('prefs',?)", [try jsonText(mine)])
                settings.removeValue(forKey: "pet")
            }
            try tx("UPDATE babies SET settings = ? WHERE id = ?", [try jsonText(settings), babyID])
        }
    }

    /// This person's settings, with a shared pet reminder in place of their own.
    static func prefs(_ tx: LocalStore.Tx? = nil) throws -> [String: Any] {
        var p = try householdPrefs(tx)
        if let shared = try sharedPets(tx).first {
            for k in petKeys { p.removeValue(forKey: k) }
            // the pet's own fields and nothing else, each as this app would have saved it:
            // they come from a log other people can write to
            if let v = shared.pet["pet_time"] as? String, matches(timeRE, v) { p["pet_time"] = v }
            if let v = shared.pet["pet_name"] as? String, case let name = clean(v, max: 30), !name.isEmpty { p["pet_name"] = name }
            if let v = number(shared.pet["pet_fed_at"]), v > 0, v < Double(maxMS) { p["pet_fed_at"] = Int64(v) }
            if let v = number(shared.pet["pet_again_hours"]), v >= 1, v <= 23 { p["pet_again_hours"] = v }
            if let v = number(shared.pet["pet_fed2_at"]), v > 0, v < Double(maxMS) { p["pet_fed2_at"] = Int64(v) }
        }
        return p
    }

    static func householdPrefs(_ tx: LocalStore.Tx? = nil) throws -> [String: Any] {
        var p = defaultPrefs
        if let r = try rows(tx, "SELECT value FROM settings WHERE key='prefs'").first {
            p.merge(storedDict(r["value"])) { _, new in new }
        }
        return p
    }

    static func foods() throws -> [Any] {
        if let r = try db.one("SELECT value FROM settings WHERE key='foods'"),
           let list = storedArray(r["value"]), list.allSatisfy({ $0 is [String: Any] }) { return list }
        return defaultFoods
    }

    // MARK: routes

    /// Removes for good the children deleted more than 30 days ago; true if
    /// any were. With iCloud this removes them everywhere, so only CloudSync
    /// calls it, when this phone is up to date (see CloudSync.purge). Never
    /// from the widget.
    @discardableResult
    static func purgeDeleted() throws -> Bool {
        var any = false
        // Entries deleted more than 30 days ago, in this person's own logs (in
        // a log shared with them, its owner's phone removes them).
        let old = "deleted_at IS NOT NULL AND deleted_at<? AND 'baby-' || baby_id NOT IN (SELECT zone FROM sync_zones)"
        try db.transaction { run in
            let cutoff = nowMS() - keepDeletedMS
            guard try run.one("SELECT 1 FROM entries WHERE \(old) LIMIT 1", [cutoff]) != nil else { return }
            try run("DELETE FROM entries WHERE \(old)", [cutoff])
            any = true
        }
        for r in try db.query("SELECT id FROM babies WHERE deleted_at IS NOT NULL AND deleted_at<?", [nowMS() - keepDeletedMS]) {
            let id = r["id"] as! Int64
            if try sharedAccess(id) != nil { continue } // the owner removes it
            try db.transaction { run in
                // still deleted: it may have been restored a moment ago
                guard try run.one("SELECT 1 FROM babies WHERE id=? AND deleted_at IS NOT NULL", [id]) != nil else { return }
                try run("DELETE FROM entries WHERE baby_id=?", [id])
                try run("DELETE FROM appointments WHERE baby_id=?", [id])
                try run("DELETE FROM babies WHERE id=?", [id])
                any = true
            }
        }
        return any
    }

    static func state(_ p: [String: String]) throws -> [String: Any] {
        let babies: [[String: Any]] = try db.query("SELECT * FROM babies WHERE deleted_at IS NULL ORDER BY created_at, id").map {
            var d = babyDict($0)
            if let access = try sharedAccess($0["id"] as! Int64) {
                d["shared"] = true; d["readonly"] = !access.writable; d["addonly"] = access.addOnly
            }
            return d
        }
        let deleted: [[String: Any]] = try db.query(
            "SELECT b.id, b.name, b.deleted_at, (SELECT COUNT(*) FROM entries e WHERE e.baby_id=b.id AND \(kept)) AS n " +
            "FROM babies b WHERE b.deleted_at IS NOT NULL ORDER BY b.deleted_at DESC").map {
            ["id": $0["id"]!, "name": $0["name"]!, "deleted_at": $0["deleted_at"]!,
             "restore_until": ($0["deleted_at"] as! Int64) &+ keepDeletedMS, "entries": $0["n"]!]
        }
        var babyID: Int64? = nil
        if let s = p["baby_id"], !s.isEmpty { babyID = try asInt(s, "baby_id") }
        let ids = babies.compactMap { $0["id"] as? Int64 }
        if babyID == nil || !ids.contains(babyID!) { babyID = ids.first }
        var active: [Any] = [], last: [String: Any] = [:], medicines: [Any] = [], appts: [Any] = [], binned: Int64 = 0
        if let id = babyID {
            let kept = self.kept
            active = try db.query("SELECT * FROM entries WHERE baby_id=? AND end IS NULL AND \(kept) ORDER BY start", [id]).map(entryDict)
            for t in ["feed", "nursing", "pumping", "diaper", "sleep", "bath"] {
                last[t] = entryDict(try db.one("SELECT * FROM entries WHERE baby_id=? AND type=? AND end IS NOT NULL AND \(kept) ORDER BY start DESC LIMIT 1", [id, t]))
            }
            if kept != "1=1" {
                binned = try db.one("SELECT COUNT(*) AS n FROM entries WHERE baby_id=? AND deleted_at IS NOT NULL", [id])?["n"] as? Int64 ?? 0
            }
            for method in ["bottle", "solids"] {
                last[method] = entryDict(try db.one("SELECT * FROM entries WHERE baby_id=? AND type='feed' AND end IS NOT NULL AND \(kept) AND CASE WHEN json_valid(data) THEN json_extract(data,'$.method') END=? ORDER BY start DESC LIMIT 1", [id, method]))
            }
            last["weight"] = entryDict(try db.one("SELECT * FROM entries WHERE baby_id=? AND type='growth' AND \(kept) AND CASE WHEN json_valid(data) THEN json_extract(data,'$.weight') END IS NOT NULL ORDER BY start DESC LIMIT 1", [id]))
            medicines = try recentMedicines(id)
            appts = try db.query("SELECT * FROM appointments WHERE baby_id=? AND start>=? ORDER BY start LIMIT 50", [id, nowMS() - 3_600_000])
        }
        return ["babies": babies, "deleted_babies": deleted, "baby_id": babyID.map { $0 as Any } ?? NSNull(),
                "prefs": try prefs(), "foods": try foods(), "appointments": appts, "active": active, "last": last, "medicines": medicines, "deleted_entries": binned,
                // "direct" hides what only makes sense inside Home Assistant (pairing phones, Remove now)
                "user": user, "direct": true, "local": true, "sync": AppMode.syncStatus, "cloud": AppMode.cloudOn, "synced_at": Int64((AppMode.syncedAt?.timeIntervalSince1970 ?? 0) * 1000),
                "server": ["host": AppMode.serverHost, "on": AppMode.mirrorOn, "status": AppMode.mirrorStatus], "my_name": AppMode.userName, "now": nowMS()]
    }

    static func entries(_ p: [String: String]) throws -> [Any] {
        let baby = try asInt(p["baby_id"], "baby_id")
        if let d = p["deleted"], !d.isEmpty {
            // "Recently deleted": newest deletion first
            let access = try sharedAccess(baby)
            return try db.query("SELECT * FROM entries WHERE baby_id=? AND deleted_at IS NOT NULL AND \(live) ORDER BY deleted_at DESC, id DESC LIMIT 2000", [baby]).map {
                var d = entryDict($0) as! [String: Any]
                d["restore_until"] = ($0["deleted_at"] as? Int64 ?? 0) &+ keepDeletedMS
                // whether this person may bring it back (the same rule as for deleting it)
                if let access {
                    d["can_restore"] = access.writable && (!access.addOnly || ($0["author"] as? String).map { !$0.isEmpty && $0 == AppMode.userID } == true)
                } else { d["can_restore"] = true }
                return d
            }
        }
        let shown = "\(kept) AND \(live)"
        var sql = "SELECT * FROM entries WHERE baby_id=? AND \(shown)"
        var args: [Any?] = [baby]
        if let f = p["from"], !f.isEmpty {
            // also entries that started earlier but were still running at `from`.
            // Written as three lookups: "start>=? OR end IS NULL OR end>=?" in one
            // makes SQLite read the child's whole log on every refresh.
            // (The + keeps SQLite on the index that finds each kind quickly.)
            let v = try asInt(f, "from")
            var more = "", extra: [Any?] = []
            if let t = p["to"], !t.isEmpty { more += " AND +start<?"; extra.append(try asInt(t, "to")) }
            if let t = p["type"], !t.isEmpty { more += " AND +type=?"; extra.append(t) }
            sql = "SELECT * FROM entries WHERE id IN ("
                + "SELECT id FROM entries WHERE baby_id=? AND start>=?\(more.replacingOccurrences(of: "+", with: "")) "
                + "UNION SELECT id FROM entries WHERE baby_id=? AND end IS NULL\(more) "
                + "UNION SELECT id FROM entries WHERE baby_id=? AND end>=?\(more)) AND \(shown)"
            let first: [Any?] = [baby, v], running: [Any?] = [baby]
            args = first + extra
            args += running + extra
            args += first + extra
        } else {
            if let t = p["to"], !t.isEmpty { sql += " AND start<?"; args.append(try asInt(t, "to")) }
            if let t = p["type"], !t.isEmpty { sql += " AND type=?"; args.append(t) }
        }
        let limit = try asInt(p["limit"] ?? "2000", "limit")
        sql += " ORDER BY start DESC, id DESC LIMIT ?"; args.append(max(1, min(limit, 10000)))
        return try db.query(sql, args).map(entryDict)
    }

    /// `single`: a timer that is only started if none of its kind is running for this
    /// child, looked up and added as one (the page and Siri may both be asked at once).
    static func addEntry(_ b: [String: Any]) throws -> Reply {
        var e = try cleanEntry(b)
        let babyID = e["baby_id"] as! Int64
        guard try babyExists(babyID) else { throw BadRequest("unknown baby") }
        let type = e["type"] as! String
        if (e["end"] ?? nil) == nil, !timerTypes.contains(type) { e["end"] = e["start"] }
        let id = try newID("entries"), t = nowMS(), kept = self.kept
        let single = b["single"] as? Bool == true && (e["end"] ?? nil) == nil
        return try db.transaction { tx in
            if single, try tx.one("SELECT 1 FROM entries WHERE baby_id=? AND type=? AND end IS NULL AND \(kept)", [babyID, type]) != nil {
                return Reply(status: 409, body: ["error": "A \(type) timer is already running"])
            }
            try tx("INSERT INTO entries (id,baby_id,type,start,end,data,note,created_by,created_at,updated_at,author) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                   [id, babyID, type, e["start"]!, e["end"] ?? nil, (e["data"] ?? nil) ?? "{}", e["note"] ?? nil, user, t, t, AppMode.userID])
            return Reply(status: 201, body: entryDict(try tx.one("SELECT * FROM entries WHERE id=?", [id])))
        }
    }

    /// Checked and written as one: Siri, a Live Activity button and iCloud change
    /// entries too, each from a queue of its own.
    static func updateEntry(_ idText: String, _ body: [String: Any]) throws -> Reply {
        let id = try asInt(idText, "id"), shown = "\(live) AND \(kept)"
        return try db.transaction { tx in
            guard let cur = try tx.one("SELECT * FROM entries WHERE id=? AND \(shown)", [id]) else {
                return Reply(status: 404, body: ["error": "not found"])
            }
            var b = body
            // `seen`: the entry's updated_at as the screen had it. If someone changed
            // the entry since, saving would silently undo their change.
            if let seen = b.removeValue(forKey: "seen"), !(seen is NSNull),
               let at = cur["updated_at"] as? Int64, at != (try asInt(seen, "seen")) {
                return Reply(status: 409, body: ["error": changedMessage])
            }
            if b["data"] != nil, b["type"] == nil { b["type"] = cur["type"] }
            var e = try cleanEntry(b, partial: true)
            if let bid = e.removeValue(forKey: "baby_id") as? Int64, bid != cur["baby_id"] as? Int64 {
                let there = try tx.one("SELECT 1 FROM babies WHERE id=? AND deleted_at IS NULL", [bid]) != nil
                throw BadRequest(there ? "an entry can't be moved to another child" : "unknown baby")
            }
            guard !e.isEmpty else { throw BadRequest("nothing to update") }
            let start = e["start"] as? Int64 ?? cur["start"] as! Int64
            var end: Int64? = e.keys.contains("end") ? (e["end"] ?? nil) as? Int64 : cur["end"] as? Int64
            let type = e["type"] as? String ?? cur["type"] as! String
            if end == nil, !timerTypes.contains(type) { end = start; e["end"] = start }
            if let end, end < start { throw BadRequest("end is before start") }
            // always later than before, so `seen` can tell any two versions apart
            e["updated_at"] = max(nowMS(), (cur["updated_at"] as? Int64 ?? 0) + 1)
            let keys = Array(e.keys)
            try tx("UPDATE entries SET \(keys.map { "\($0)=?" }.joined(separator: ", ")) WHERE id=?",
                   keys.map { e[$0] ?? nil } + [id])
            return ok(entryDict(try tx.one("SELECT * FROM entries WHERE id=?", [id])))
        }
    }

    /// Hidden at once, kept for 30 days: see "Recently deleted" in History.
    static func deleteEntry(_ idText: String) throws -> [String: Any] {
        let id = try asInt(idText, "id"), t = nowMS()
        try db.run("UPDATE entries SET deleted_at=?, updated_at=MAX(?, COALESCE(updated_at, 0) + 1) WHERE id=? AND \(live) AND deleted_at IS NULL", [t, t, id])
        return ["ok": true, "restore_until": t + keepDeletedMS]
    }

    static func undeleteEntry(_ idText: String) throws -> Reply {
        let id = try asInt(idText, "id"), t = nowMS()
        try db.run("UPDATE entries SET deleted_at=NULL, updated_at=MAX(?, COALESCE(updated_at, 0) + 1) WHERE id=? AND \(live) AND deleted_at IS NOT NULL", [t, id])
        guard let r = try db.one("SELECT * FROM entries WHERE id=? AND \(live) AND deleted_at IS NULL", [id]) else {
            // gone for good after 30 days, or never there
            return Reply(status: 404, body: ["error": "This entry can no longer be brought back"])
        }
        return ok(entryDict(r))
    }

    static func importEntries(_ b: [String: Any]) throws -> [String: Any] {
        let babyID = try asInt(b["baby_id"], "baby_id")
        guard let items = b["entries"] as? [Any], items.count <= maxImport else {
            throw BadRequest("entries must be a list of at most \(maxImport)")
        }
        guard try babyExists(babyID) else { throw BadRequest("unknown baby") }
        func canonical(_ text: String) -> String {
            let o = storedDict(text)
            guard let d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return text }
            return String(decoding: d, as: UTF8.self)
        }
        func key(_ type: String, _ start: Int64, _ data: String, _ note: String?) -> String {
            "\(type)|\(start)|\(canonical(data))|\(type == "note" ? note ?? "" : "")"
        }
        // an entry can only repeat one that starts at the same time, so only the
        // stored entries within the file's own span of time are read
        let starts = items.compactMap { try? asInt(($0 as? [String: Any])?["start"], "start") }   // read as cleanEntry will
        var seen = Set(try db.query("SELECT type,start,data,note FROM entries WHERE baby_id=? AND start BETWEEN ? AND ? AND \(kept)",
                                    [babyID, starts.min() ?? 0, starts.max() ?? 0]).map {
            key($0["type"] as! String, $0["start"] as! Int64, $0["data"] as? String ?? "{}", $0["note"] as? String)
        })
        var rows: [[Any?]] = [], errors: [[String: Any]] = [], dupes = 0
        let t = nowMS(), who = (user + " (import)").trimmingCharacters(in: .whitespaces)
        for (i, item) in items.enumerated() {
            do {
                guard var d = item as? [String: Any] else { throw BadRequest("each entry must be an object") }
                d["baby_id"] = NSNumber(value: babyID)
                var e = try cleanEntry(d)
                let type = e["type"] as! String
                if (e["end"] ?? nil) == nil, !timerTypes.contains(type) { e["end"] = e["start"] }
                let data = ((e["data"] ?? nil) as? String) ?? "{}"
                let k = key(type, e["start"] as! Int64, data, (e["note"] ?? nil) as? String)
                if seen.contains(k) { dupes += 1; continue }
                seen.insert(k)
                rows.append([nil, babyID, type, e["start"]!, e["end"] ?? nil, data, e["note"] ?? nil, who, t, t])
            } catch let err as BadRequest {
                if errors.count < 200 { errors.append(["index": i, "error": err.message]) }
            }
        }
        try db.transaction { run in
            for var r in rows {
                r[0] = Int64.random(in: 1..<(1 << 53))
                try run("INSERT INTO entries (id,baby_id,type,start,end,data,note,created_by,created_at,updated_at,author) VALUES (?,?,?,?,?,?,?,?,?,?,?)", r + [AppMode.userID])
            }
        }
        return ["added": rows.count, "duplicates": dupes, "errors": errors, "rejected": items.count - rows.count - dupes]
    }

    static func babyFields(_ b: [String: Any]) throws -> (String, String?) {
        let name = clean(b["name"] as? String ?? "", max: 100)
        guard !name.isEmpty else { throw BadRequest("name is required") }
        let birth = (b["birth"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        if !birth.isEmpty, !matches(dateRE, birth) { throw BadRequest("birth must be a date like 2026-03-14") }
        return (name, birth.isEmpty ? nil : birth)
    }

    static func addBaby(_ b: [String: Any]) throws -> [String: Any] {
        let (name, birth) = try babyFields(b)
        let id = try newID("babies")
        try db.run("INSERT INTO babies (id,name,birth,created_at) VALUES (?,?,?,?)", [id, name, birth, nowMS()])
        return babyDict(try db.one("SELECT * FROM babies WHERE id=?", [id])!)
    }

    static func updateBaby(_ idText: String, _ b: [String: Any]) throws -> Reply {
        let id = try asInt(idText, "id")
        let (name, birth) = try babyFields(b)
        guard try babyExists(id) else { return Reply(status: 404, body: ["error": "not found"]) }
        try db.run("UPDATE babies SET name=?, birth=? WHERE id=?", [name, birth, id])
        return ok(["ok": true])
    }

    /// Hides the baby and its log, restorable for 30 days. The request repeats
    /// the baby's name, so a stray call deletes nothing.
    static func deleteBaby(_ idText: String, _ p: [String: String]) throws -> Reply {
        let id = try asInt(idText, "id")
        guard let row = try db.one("SELECT name, deleted_at FROM babies WHERE id=?", [id]) else {
            return Reply(status: 404, body: ["error": "not found"])
        }
        let name = (row["name"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        guard (p["confirm"] ?? "").trimmingCharacters(in: .whitespaces).caseInsensitiveCompare(name) == .orderedSame else {
            throw BadRequest("type the baby's name to confirm")
        }
        if p["forever"] == "1" { return Reply(status: 403, body: ["error": "a deleted baby is removed for good after 30 days"]) }
        var deletedAt = row["deleted_at"] as? Int64
        if deletedAt == nil {
            deletedAt = nowMS()
            try db.run("UPDATE babies SET deleted_at=? WHERE id=?", [deletedAt, id])
        }
        return ok(["ok": true, "restore_until": deletedAt! &+ keepDeletedMS])
    }

    static func restoreBaby(_ idText: String) throws -> Reply {
        let id = try asInt(idText, "id")
        guard try db.one("SELECT 1 FROM babies WHERE id=?", [id]) != nil else { return Reply(status: 404, body: ["error": "not found"]) }
        // only if it is deleted: a change to the child that changes nothing would still be uploaded
        try db.run("UPDATE babies SET deleted_at=NULL WHERE id=? AND deleted_at IS NOT NULL", [id])
        return ok(["ok": true])
    }

    static func putPrefs(_ b: [String: Any]) throws -> [String: Any] {
        return try db.transaction { tx in
            // the person's own settings, showing a shared pet so one field can change at a time
            var p = try prefs(tx)
            let allowed: [String: Set<String>] = ["volume": ["oz", "ml"], "weight": ["lb", "kg"], "length": ["in", "cm"], "temp": ["F", "C"]]
            for (k, opts) in allowed { if let v = b[k] as? String, opts.contains(v) { p[k] = v } }
            for k in ["formula_kcal_oz", "breastmilk_kcal_oz"] where b[k] != nil {
                guard let v = number(b[k]) ?? Double(b[k] as? String ?? "") else { throw BadRequest("\(k) must be a number") }
                guard v >= 5, v <= 40 else { throw BadRequest("\(k) should be between 5 and 40") }
                p[k] = v
            }
            if b.keys.contains("pet_time") {
                let v = (b["pet_time"] as? String ?? "").trimmingCharacters(in: .whitespaces)
                if !v.isEmpty, !matches(timeRE, v) { throw BadRequest("pet_time must look like 07:30") }
                if v.isEmpty { p.removeValue(forKey: "pet_time") } else { p["pet_time"] = v }
            }
            if b.keys.contains("pet_name") {
                let v = clean(b["pet_name"] as? String ?? "", max: 30)
                if v.isEmpty { p.removeValue(forKey: "pet_name") } else { p["pet_name"] = v }
            }
            if b.keys.contains("pet_fed_at") {
                let v = try asInt(b["pet_fed_at"], "pet_fed_at")
                guard v > 0, v <= nowMS() + 60_000 else { throw BadRequest("pet_fed_at must not be in the future") }
                p["pet_fed_at"] = v
            }
            // a second feeding, this many hours after the first was marked fed ("" or 0: none),
            // and when that one was marked
            if b.keys.contains("pet_again_hours") {
                let raw = b["pet_again_hours"]
                let text = (raw as? String)?.trimmingCharacters(in: .whitespaces)
                if raw == nil || raw is NSNull || text == "" || text == "0" || number(raw) == 0 {
                    p.removeValue(forKey: "pet_again_hours")
                } else {
                    guard let v = number(raw) ?? Double(text ?? "x"), v.isFinite else { throw BadRequest("pet_again_hours must be a number of hours") }
                    guard v >= 1, v <= 23 else { throw BadRequest("The second feeding should be 1 to 23 hours after the first") }
                    p["pet_again_hours"] = v
                }
            }
            if b.keys.contains("pet_fed2_at") {
                let v = try asInt(b["pet_fed2_at"], "pet_fed2_at")
                guard v > 0, v <= nowMS() + 60_000 else { throw BadRequest("pet_fed2_at must not be in the future") }
                p["pet_fed2_at"] = v
            }
            var own = p
            let shared = try sharedPets(tx)
            if !shared.isEmpty, petKeys.contains(where: { b.keys.contains($0) }) {
                let pet = p.filter { petKeys.contains($0.key) }
                for s in shared {
                    var settings = s.settings
                    settings["pet"] = pet
                    try tx("UPDATE babies SET settings = ? WHERE id = ?", [try jsonText(settings), s.baby])
                }
            }
            // someone else's pet doesn't become part of this person's own settings
            if try shared.contains(where: { try sharedAccess($0.baby, tx) != nil }) {
                let before = try householdPrefs(tx)
                for k in petKeys { own[k] = before[k] }
            }
            try tx("INSERT OR REPLACE INTO settings (key,value) VALUES ('prefs',?)", [try jsonText(own)])
            return try prefs(tx)
        }
    }

    static func putFoods(_ b: [String: Any]) throws -> [Any] {
        guard let list = b["foods"] as? [Any], list.count <= 500 else { throw BadRequest("foods must be a list") }
        var out: [[String: Any]] = []
        for (i, item) in list.enumerated() {
            guard let f = item as? [String: Any] else { throw BadRequest("each food must be an object") }
            let name = clean("\(f["name"] ?? "")", max: 60)
            guard let kcal = number(f["kcal"]) ?? Double(f["kcal"] as? String ?? "") else {
                throw BadRequest("\(name.isEmpty ? "food" : name): calories must be a number")
            }
            guard !name.isEmpty, let unit = f["unit"] as? String, foodUnits.contains(unit), kcal >= 0, kcal <= 2000 else {
                throw BadRequest("\(name.isEmpty ? "food" : name): needs a name, a unit and calories")
            }
            let id = (f["id"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "f\(nowMS())\(i)"
            out.append(["id": String(id.prefix(40)), "name": name, "unit": unit, "kcal": kcal])
        }
        try db.run("INSERT OR REPLACE INTO settings (key,value) VALUES ('foods',?)", [try jsonText(out)])
        return out
    }

    /// What can be switched off for a child (true or false; not stored means on).
    /// Off hides the buttons for it; what was logged stays and still counts.
    static let features: Set<String> = ["nursing", "pumping"]

    static func putSchedule(_ idText: String, _ b: [String: Any]) throws -> Reply {
        let id = try asInt(idText, "id")
        return try db.transaction { tx in
            guard let r = try tx.one("SELECT settings FROM babies WHERE id=? AND deleted_at IS NULL", [id]) else {
                return Reply(status: 404, body: ["error": "not found"])
            }
            var cur = storedDict(r["settings"])
            let ranges: [String: (Int64, Int64)] = ["wake_window": (10, 600), "nap_min": (10, 300), "feed_interval": (60, 480),
                                                    "naps": (0, 6), "solid_meals": (0, 4), "rinse_after": (5, 720)]
            for (k, v) in b {
                if v is NSNull || (v as? String) == "" {
                    // only the plan's own settings: the shared pet reminder is also kept in here
                    guard ranges[k] != nil || features.contains(k) || isMedSetting(k) || ["bedtime", "bath", "rinsed_at", "wake_today", "quick_bottles", "quick_solids"].contains(k) else { throw BadRequest("unknown setting \(k)") }
                    cur.removeValue(forKey: k)
                } else if k == "bedtime" || k == "bath" {
                    guard let s = v as? String, matches(timeRE, s) else { throw BadRequest("\(k) must look like 19:30") }
                    cur[k] = s
                } else if let (lo, hi) = ranges[k] {
                    let n = try asInt(v, k)
                    guard n >= lo, n <= hi else { throw BadRequest("\(k) must be between \(lo) and \(hi)") }
                    cur[k] = n
                } else if features.contains(k) {
                    guard isBool(v), let on = v as? Bool else { throw BadRequest("\(k) must be true or false") }
                    cur[k] = on
                } else if isMedSetting(k) {
                    guard let d = v as? [String: Any], let h = d["hours"], !(h is NSNull) else { throw BadRequest("a medicine limit needs hours") }
                    try checkNumber(h, "hours", 0.25, 336)
                    let remind = d["remind"] ?? false
                    guard isBool(remind) else { throw BadRequest("remind must be true or false") }
                    cur[k] = ["hours": h, "remind": remind]
                } else if k == "quick_bottles" {
                    // what holding a Log button on Home offers (static/quick.js), as in server.py
                    guard let list = v as? [[String: Any]], (1...2).contains(list.count) else { throw BadRequest("quick_bottles must be one or two bottles") }
                    cur[k] = try list.map { b -> [String: Any] in
                        guard let amount = number(b["amount"]), amount >= 1, amount <= 5000 else { throw BadRequest("amount must be a number between 1 and 5000") }
                        guard let contents = b["contents"] as? String, ["formula", "breastmilk", "mixed"].contains(contents) else {
                            throw BadRequest("contents must be formula, breastmilk or mixed")
                        }
                        return ["amount": b["amount"]!, "contents": contents]
                    }
                } else if k == "quick_solids" {
                    if v as? String == "recent" { cur[k] = "recent"; continue }
                    let names = (v as? [String] ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                    guard (1...maxQuickFoods).contains(names.count), names.allSatisfy({ !$0.isEmpty && $0.count <= 200 }) else {
                        throw BadRequest("quick_solids must be \"recent\" or 1 to \(maxQuickFoods) foods")
                    }
                    cur[k] = names
                } else if k == "rinsed_at" {
                    let n = try asInt(v, k)
                    guard n > 0, n <= nowMS() + 60_000 else { throw BadRequest("rinsed_at must not be in the future") }
                    cur[k] = n
                } else if k == "wake_today" {
                    guard let d = v as? [String: Any], let time = d["time"] as? String, let date = d["date"] as? String,
                          matches(timeRE, time), matches(dateRE, date) else { throw BadRequest("wake_today needs a date and time") }
                    cur[k] = ["date": date, "time": time]
                } else {
                    throw BadRequest("unknown setting \(k)")
                }
            }
            guard cur.keys.filter({ $0.hasPrefix(medPrefix) }).count <= maxMedLimits else { throw BadRequest("at most \(maxMedLimits) medicines can have a limit") }
            try tx("UPDATE babies SET settings=? WHERE id=?", [try jsonText(cur), id])
            return ok(cur)
        }
    }

    static func appointmentFields(_ b: [String: Any]) throws -> [String: Any?] {
        let title = String((b["title"] as? String ?? "").trimmingCharacters(in: .whitespaces).prefix(100))
        guard !title.isEmpty else { throw BadRequest("title is required") }
        var out: [String: Any?] = ["title": title, "start": try asMS(b["start"], "start")]
        for (k, n) in [("location", 200), ("notes", 2000)] {
            let v = String((b[k] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(n))
            out[k] = .some(v.isEmpty ? nil : v)
        }
        return out
    }

    static func addAppointment(_ b: [String: Any]) throws -> Any {
        let babyID = try asInt(b["baby_id"], "baby_id")
        guard try babyExists(babyID) else { throw BadRequest("unknown baby") }
        let a = try appointmentFields(b)
        let id = try newID("appointments"), t = nowMS()
        try db.run("INSERT INTO appointments (id,baby_id,start,title,location,notes,created_by,created_at,updated_at,author) VALUES (?,?,?,?,?,?,?,?,?,?)",
                   [id, babyID, a["start"]!, a["title"]!, a["location"] ?? nil, a["notes"] ?? nil, user, t, t, AppMode.userID])
        return try db.one("SELECT * FROM appointments WHERE id=?", [id]) ?? [:]
    }

    static func updateAppointment(_ idText: String, _ b: [String: Any]) throws -> Reply {
        let id = try asInt(idText, "id")
        let a = try appointmentFields(b)
        guard try db.one("SELECT id FROM appointments WHERE id=? AND \(live)", [id]) != nil else {
            return Reply(status: 404, body: ["error": "not found"])
        }
        try db.run("UPDATE appointments SET start=?, title=?, location=?, notes=?, updated_at=? WHERE id=?",
                   [a["start"]!, a["title"]!, a["location"] ?? nil, a["notes"] ?? nil, nowMS(), id])
        return ok(try db.one("SELECT * FROM appointments WHERE id=?", [id]) ?? [:])
    }

    // MARK: export

    /// The CSV file the add-on's Export gives, written to a temporary file.
    static func exportCSV(babyID: Int64) throws -> URL {
        let baby = try db.one("SELECT name FROM babies WHERE id=?", [babyID])
        // Looked at scalar by scalar: to Swift a Windows line break ("\r\n") is one
        // character, equal to neither "\r" nor "\n", and a comma followed by an
        // accent is not ",".
        func cell(_ s: String) -> String {
            s.unicodeScalars.contains(where: { $0 == "," || $0 == "\"" || $0 == "\n" || $0 == "\r" }) ? "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\"" : s
        }
        func text(_ v: Any?) -> String {
            let s = v as? String ?? ""
            guard let first = s.unicodeScalars.first else { return s }
            return ["=", "+", "-", "@", "\t", "\r"].contains(first) ? "'" + s : s
        }
        // One formatter for the whole file (one per cell took seconds on a long
        // log), and the milliseconds written from the whole number: as a fraction
        // of a second about half of them come out one millisecond early.
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd'T'HH:mm:ss"
        func iso(_ v: Any?) -> String {
            guard let ms = v as? Int64, ms >= 0, ms < 253_402_300_800_000 else { return "" }
            let part = ms % 1000
            return f.string(from: Date(timeIntervalSince1970: Double(ms / 1000))) + "." + String(repeating: "0", count: 3 - String(part).count) + "\(part)Z"
        }
        var lines = ["id,type,start_utc,end_utc,details,note,logged_by"]
        for r in try db.query("SELECT * FROM entries WHERE baby_id=? AND \(kept) AND \(live) ORDER BY start", [babyID]) {
            lines.append([String(describing: r["id"]!), r["type"] as? String ?? "", iso(r["start"]), iso(r["end"]),
                          r["data"] as? String ?? "{}", text(r["note"]), text(r["created_by"])].map(cell).joined(separator: ","))
        }
        let name = (baby?["name"] as? String ?? "export").lowercased()
            .replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        // earlier exports are not left lying around
        let exports = FileManager.default.temporaryDirectory.appendingPathComponent("exports", isDirectory: true)
        try? FileManager.default.removeItem(at: exports)
        let dir = exports.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent("naplet-\(name.isEmpty ? "export" : name).csv")
        try (lines.joined(separator: "\r\n") + "\r\n").write(to: url, atomically: true, encoding: .utf8)
        return url
    }
}
