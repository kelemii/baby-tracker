import CloudKit
import Foundation
import UserNotifications
var fails = 0
func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { fails += 1 } }
func call(_ m: String, _ p: String, _ b: Any? = nil) -> LocalAPI.Reply {
    // round-trip through JSON like the page's postMessage does
    let body = b.map { try! JSONSerialization.jsonObject(with: JSONSerialization.data(withJSONObject: $0)) }
    let r = LocalAPI.handle(method: m, path: p, body: body)
    _ = try! JSONSerialization.data(withJSONObject: ["d": r.body]) // must be sendable to the page
    return r
}
let now = Int64(Date().timeIntervalSince1970 * 1000)
var r = call("POST", "babies", ["name": "Theo", "birth": "2026-06-14"])
check(r.status == 201, "add baby")
let baby = (r.body as! [String: Any])["id"] as! Int64
r = call("POST", "entries", ["baby_id": baby, "type": "feed", "start": now - 60000, "data": ["method": "bottle", "amount": 118, "contents": "formula"]])
check(r.status == 201, "add bottle")
let feed = (r.body as! [String: Any])["id"] as! Int64
check(((r.body as! [String: Any])["end"] as? Int64) == now - 60000, "a bottle is a single moment")
r = call("POST", "entries", ["baby_id": baby, "type": "sleep", "start": now - 3600000, "end": NSNull(), "data": ["wakes": []]])
check(r.status == 201, "start a sleep timer")
let sleep = (r.body as! [String: Any])["id"] as! Int64
r = call("GET", "state?baby_id=\(baby)")
let st = r.body as! [String: Any]
check((st["active"] as! [Any]).count == 1, "the sleep shows as in progress")
check(((st["last"] as! [String: Any])["feed"] as? [String: Any])?["id"] as? Int64 == feed, "last feed is the bottle")
r = call("PUT", "entries/\(sleep)", ["end": now])
check(r.status == 200 && ((r.body as! [String: Any])["end"] as? Int64) == now, "stop the sleep")
r = call("PUT", "entries/\(sleep)", ["end": now - 7200000])
check(r.status == 400, "end before start is refused")
r = call("POST", "entries", ["baby_id": baby, "type": "feed", "start": 5])
check(r.status == 400, "a time in seconds is refused")
r = call("POST", "import", ["baby_id": baby, "entries": [["type": "diaper", "start": now - 1000, "data": ["kind": "wet"]], ["type": "diaper", "start": now - 1000, "data": ["kind": "wet"]], ["type": "bogus", "start": now]]])
let im = r.body as! [String: Any]
check(im["added"] as? Int == 1 && im["duplicates"] as? Int == 1 && im["rejected"] as? Int == 1, "import adds 1, skips 1 duplicate, rejects 1")
r = call("GET", "entries?baby_id=\(baby)&limit=10")
check((r.body as! [Any]).count == 3, "three entries listed")
r = call("DELETE", "entries/\(feed)")
check(r.status == 200 && (call("GET", "entries?baby_id=\(baby)").body as! [Any]).count == 2, "delete the bottle")
r = call("PUT", "prefs", ["volume": "ml", "pet_time": "07:30", "pet_name": "Rex"])
check((r.body as! [String: Any])["volume"] as? String == "ml", "change units and pet reminder")
r = call("PUT", "schedule/\(baby)", ["bedtime": "19:30", "naps": 3])
check((r.body as! [String: Any])["naps"] as? Int64 == 3, "plan settings")
r = call("POST", "appointments", ["baby_id": baby, "title": "6-month checkup", "start": now + 86400000])
check(r.status == 201, "add an appointment")
r = call("DELETE", "babies/\(baby)?confirm=wrong")
check(r.status == 400, "deleting needs the name")
r = call("DELETE", "babies/\(baby)?confirm=theo")
check(r.status == 200, "delete the baby (restorable)")
check(((call("GET", "state").body as! [String: Any])["babies"] as! [Any]).isEmpty, "deleted baby is hidden")
check((call("GET", "entries?baby_id=\(baby)").body as! [Any]).isEmpty && (call("GET", "appointments?baby_id=\(baby)").body as! [Any]).isEmpty
      && (try! String(contentsOf: LocalAPI.exportCSV(babyID: baby), encoding: .utf8)).components(separatedBy: "\r\n").filter { !$0.isEmpty }.count == 1,
      "and so are its entries, appointments and export, also when asked for by number")
r = call("POST", "restore/\(baby)")
check(r.status == 200 && ((call("GET", "state").body as! [String: Any])["babies"] as! [Any]).count == 1, "restore brings it back")
let csv = try! String(contentsOf: LocalAPI.exportCSV(babyID: baby), encoding: .utf8)
check(csv.hasPrefix("id,type,start_utc") && csv.components(separatedBy: "\r\n").count == 4, "export has a header and 2 rows")

// ---------- iCloud sync, between two phones ----------
let a = SyncStore(db: .shared)
let otherURL = URL(fileURLWithPath: LocalStore.fileURL.path + ".b")
let other = LocalStore(url: otherURL)
let b = SyncStore(db: other)
func count(_ db: LocalStore, _ table: String) -> Int64 { (try! db.one("SELECT COUNT(*) AS n FROM \(table)"))!["n"] as! Int64 }
func upload() -> [CKRecord] {
    let p = try! a.pending()
    return p.saves.compactMap { a.record(for: $0) }
}
var p = try! a.pending()
check(p.zones.contains { $0.zoneName == "baby-\(baby)" } && p.zones.contains { $0.zoneName == "household" }, "a zone per child and one for the household")
var sent = upload()
check(sent.count == p.saves.count && sent.count >= 5, "every change becomes a record")
try! b.apply(sent, deletions: [])
func keptCount(_ db: LocalStore) -> Int64 { (try! db.one("SELECT COUNT(*) AS n FROM entries WHERE deleted_at IS NULL"))!["n"] as! Int64 }
check(count(other, "babies") == 1 && keptCount(other) == 2 && count(other, "appointments") == 1, "the other phone gets the child, entries and appointment")
check(count(other, "entries") == 3 && (try! other.one("SELECT deleted_at FROM entries WHERE id = ?", [feed]))?["deleted_at"] is Int64, "and the bottle deleted earlier, as deleted")
check(b.waiting == 0, "received changes are not sent back")
try! a.saved(sent)
try! a.deleted(try! a.pending().deletes)
check(a.waiting == 0, "nothing left to upload")

r = call("PUT", "entries/\(sleep)", ["note": "from phone A"])
check(a.waiting == 1, "an edit is queued")
let fromA = upload()
Thread.sleep(forTimeInterval: 0.05)
try! other.run("UPDATE entries SET note = 'newer on B' WHERE id = ?", [sleep])
try! b.apply(fromA, deletions: [])
check((try! other.one("SELECT note FROM entries WHERE id = ?", [sleep]))!["note"] as? String == "newer on B", "the later change wins a clash")
try! a.saved(fromA)

r = call("DELETE", "entries/\(sleep)")
p = try! a.pending()
check(p.deletes.isEmpty && p.saves.map(\.recordName) == ["e\(sleep)"], "deleting an entry is queued as a change")
try! b.apply(upload(), deletions: [])
check(keptCount(other) == 1 && count(other, "entries") == 3, "the other phone hides it too, and keeps it for Recently deleted")
// removing it for good (as happens after 30 days)
try! LocalStore.shared.run("DELETE FROM entries WHERE id = ?", [sleep])
p = try! a.pending()
check(p.deletes.map(\.recordName) == ["e\(sleep)"], "a removal for good is queued")
try! b.apply([], deletions: p.deletes)
check(count(other, "entries") == 2, "and reaches the other phone")
try! a.deleted(p.deletes)

try! LocalStore.shared.run("DELETE FROM entries WHERE baby_id = ?", [baby])
try! LocalStore.shared.run("DELETE FROM appointments WHERE baby_id = ?", [baby])
try! LocalStore.shared.run("DELETE FROM babies WHERE id = ?", [baby])
p = try! a.pending()
check(p.deletedZones.map(\.zoneName) == ["baby-\(baby)"] && p.deletes.isEmpty, "removing a child for good removes its zone")
try! b.applyZoneDeletion("baby-\(baby)")
check(count(other, "babies") == 0 && count(other, "entries") == 0, "and the other phone removes the child")

// ---------- copying a server's log ----------
let sb: [[String: Any]] = [["id": 1, "name": "Theo", "birth": "2026-06-14", "created_at": 5, "settings": ["bedtime": "19:30"]]]
var se: [[String: Any]] = [
    ["id": 1, "baby_id": 1, "type": "feed", "start": now - 5000, "end": now - 5000, "data": ["method": "bottle", "amount": 100], "updated_at": 10],
    ["id": 2, "baby_id": 1, "type": "sleep", "start": now - 9000, "end": NSNull(), "data": ["wakes": []], "note": NSNull(), "updated_at": 10],
]
let sa: [[String: Any]] = [["id": 1, "baby_id": 1, "title": "Checkup", "start": now + 1000, "updated_at": 10]]
func copy() -> ImportStore.Result {
    try! ImportStore.apply(to: .shared, salt: 7, babies: sb, entries: se, appointments: sa, prefs: ["volume": "oz"], foods: [])
}
check(copy() == ImportStore.Result(babies: 1, entries: 2, appointments: 1), "a server's log is copied")
check(copy() == ImportStore.Result(), "copying again doubles nothing")
let copied = ImportStore.localID(7, 1)
let cs = call("GET", "state?baby_id=\(copied)").body as! [String: Any]
check((cs["active"] as! [Any]).count == 1 && (cs["appointments"] as! [Any]).count == 1, "the running sleep and appointment arrive")
_ = call("DELETE", "entries/\(copied)")
se[1]["updated_at"] = 4_000_000_000_000; se[1]["note"] = "edited on server"
check(copy() == ImportStore.Result(babies: 0, entries: 1, appointments: 0), "server edits come over; phone deletes stay deleted")
check(try! a.pending().saves.contains { $0.recordName == "e\(ImportStore.localID(7, 2))" }, "copied entries are queued for iCloud")

// ---------- a child shared with someone else ----------
try! LocalStore.shared.run("DELETE FROM sync_outbox")
try! a.setShared("baby-\(copied)", owner: "someone", writable: true)
r = call("POST", "entries", ["baby_id": copied, "type": "diaper", "start": now, "data": ["kind": "wet"]])
check(r.status == 201, "with edit access they can log")
check(try! a.pending(shared: true).saves.first?.zoneID.ownerName == "someone" && a.pending().saves.isEmpty, "and it goes to the owner's zone, not their own")
r = call("DELETE", "babies/\(copied)?confirm=theo")
check(r.status == 403, "only the owner can delete the child")
try! a.setShared("baby-\(copied)", owner: "someone", writable: false)
for (m, path, body) in [("POST", "entries", ["baby_id": copied, "type": "diaper", "start": now] as [String: Any]),
                        ("PUT", "entries/\(ImportStore.localID(7, 2))", ["note": "x"]),
                        ("PUT", "schedule/\(copied)", ["naps": 1]),
                        ("POST", "import", ["baby_id": copied, "entries": []])] {
    check(call(m, path, body).status == 403, "view only refuses \(m) \(path.prefix(8))")
}
let shownBaby = ((call("GET", "state").body as! [String: Any])["babies"] as! [[String: Any]]).first { $0["id"] as? Int64 == copied }
check(shownBaby?["readonly"] as? Bool == true, "the screens are told it is view only")
check(try! a.pending(shared: true).saves.isEmpty, "nothing is uploaded from a view-only phone")

// ---------- add only ----------
AppMode.userID = "grandma"
try! a.setShared("baby-\(copied)", owner: "someone", writable: true, addOnly: true)
let theirsID = ImportStore.localID(7, 2)
r = call("POST", "entries", ["baby_id": copied, "type": "diaper", "start": now, "data": ["kind": "wet"]])
check(r.status == 201, "add only can add")
let mine = (r.body as! [String: Any])["id"] as! Int64
check(call("PUT", "entries/\(mine)", ["baby_id": copied, "note": "mine"]).status == 200, "and change their own")
check(call("PUT", "entries/\(theirsID)", ["baby_id": copied, "note": "x"]).status == 403, "but not someone else's note")
check(call("DELETE", "entries/\(theirsID)").status == 403, "or delete it")
check(call("PUT", "entries/\(theirsID)", ["id": theirsID, "baby_id": copied, "end": now, "data": ["wakes": []]]).status == 200, "they can end a running sleep")
check(call("PUT", "entries/\(theirsID)", ["baby_id": copied, "end": NSNull(), "data": ["wakes": []]]).status == 403, "but not reopen a finished one")
check(call("PUT", "schedule/\(copied)", ["rinsed_at": now]).status == 200, "they can mark bottles rinsed")
check(call("PUT", "schedule/\(copied)", ["naps": 1]).status == 403, "but not change plan settings")
check(call("DELETE", "entries/\(mine)").status == 200, "and delete their own")
try! a.setShared("baby-\(copied)", owner: "someone")
check(try! LocalAPI.sharedAccess(copied)!.addOnly, "a later sync keeps the role")
try! a.setShared("baby-\(copied)", owner: "someone", addOnly: false)
check(call("DELETE", "entries/\(theirsID)").status == 200, "full access can delete anything")

// ---------- the pet reminder, shared with a child ----------
try! LocalStore.shared.run("DELETE FROM sync_zones")
_ = call("PUT", "prefs", ["pet_time": "07:30", "pet_name": "Rex"])
func petPrefs() -> [String: Any] { (call("GET", "state?baby_id=\(copied)").body as! [String: Any])["prefs"] as! [String: Any] }
try! LocalAPI.setPetShared(true, babyID: copied)
check(try! LocalAPI.isPetShared(copied) && petPrefs()["pet_name"] as? String == "Rex", "the pet goes into the shared child's log")
check(call("PUT", "prefs", ["pet_time": "08:00"]).status == 200 && petPrefs()["pet_time"] as? String == "08:00", "the owner's edits reach the shared copy")
try! a.setShared("baby-\(copied)", owner: "someone", writable: true, addOnly: true)
check(call("PUT", "prefs", ["pet_fed_at": now]).status == 200 && (petPrefs()["pet_fed_at"] as? NSNumber)?.int64Value == now, "add only can mark the pet fed")
check(call("PUT", "prefs", ["pet_name": "x"]).status == 403, "but not rename it")
check(call("PUT", "prefs", ["pet_fed2_at": now]).status == 200 && (petPrefs()["pet_fed2_at"] as? NSNumber)?.int64Value == now, "add only can mark the second feeding too")
check(call("PUT", "prefs", ["pet_again_hours": 6]).status == 403, "but not change when it is")
try! a.setShared("baby-\(copied)", owner: "someone", writable: false, addOnly: false)
check(call("PUT", "prefs", ["pet_fed_at": now]).status == 403, "view only can't mark it fed")
check(call("PUT", "prefs", ["pet_fed2_at": now]).status == 403, "nor the second feeding")
try! LocalStore.shared.run("DELETE FROM sync_zones")
check(call("PUT", "prefs", ["pet_again_hours": "12"]).status == 200 && (petPrefs()["pet_again_hours"] as? NSNumber)?.doubleValue == 12, "the owner sets a second feeding, and it reaches the shared copy")
try! LocalAPI.setPetShared(false, babyID: copied)
check(!(try! LocalAPI.isPetShared(copied)) && petPrefs()["pet_name"] as? String == "Rex", "unsharing keeps the owner's pet")
check((petPrefs()["pet_again_hours"] as? NSNumber)?.doubleValue == 12, "and its second feeding")

// ---------- the pet's second feeding ----------
do {
    let bad: [Any] = ["soon", 0.5, 24, -3, "NaN", true, [12]]
    check(bad.allSatisfy { call("PUT", "prefs", ["pet_again_hours": $0]).status == 400 }, "a second feeding must be 1 to 23 hours after the first")
    check(call("PUT", "prefs", ["pet_again_hours": 10.5]).status == 200 && (petPrefs()["pet_again_hours"] as? NSNumber)?.doubleValue == 10.5, "half hours are fine")
    check(call("PUT", "prefs", ["pet_fed2_at": now + 3_600_000]).status == 400, "the second feeding can't be marked in the future")
    let offs: [Any] = ["", 0, NSNull()]
    check(offs.allSatisfy { _ = call("PUT", "prefs", ["pet_again_hours": 12]); return call("PUT", "prefs", ["pet_again_hours": $0]).status == 200 && petPrefs()["pet_again_hours"] == nil },
          "empty or 0 turns it off again")

    // when it is due: worked out in a fixed time zone, from 7:10 on a morning in June
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "America/New_York")!
    let fed = cal.date(from: DateComponents(year: 2026, month: 6, day: 10, hour: 7, minute: 10))!
    let ms = { (d: Date) in Int64(d.timeIntervalSince1970 * 1000) }
    var p: [String: Any] = ["pet_time": "07:00", "pet_again_hours": 12, "pet_fed_at": ms(fed)]
    check(LocalAPI.petSecondDue(p, calendar: cal) == fed.addingTimeInterval(12 * 3600), "the second feeding is due 12 hours after the first was marked fed")
    p["pet_fed2_at"] = ms(fed.addingTimeInterval(11 * 3600))
    check(LocalAPI.petSecondDue(p, calendar: cal) == nil, "not once it is marked fed, also when that was early")
    p["pet_fed2_at"] = ms(fed.addingTimeInterval(-86_400))
    check(LocalAPI.petSecondDue(p, calendar: cal) != nil, "yesterday's mark doesn't count for today")
    p["pet_fed2_at"] = nil
    p["pet_again_hours"] = nil
    check(LocalAPI.petSecondDue(p, calendar: cal) == nil, "none when it isn't set")
    p["pet_again_hours"] = 12; p["pet_fed_at"] = nil
    check(LocalAPI.petSecondDue(p, calendar: cal) == nil, "none before the first feeding is marked")
    p["pet_fed_at"] = ms(fed); p["pet_time"] = nil
    check(LocalAPI.petSecondDue(p, calendar: cal) == nil, "none when the pet reminder is off")
    // a late first feeding: the second would land where tomorrow's reminder takes over (from 4:00)
    p["pet_time"] = "07:00"; p["pet_fed_at"] = ms(fed.addingTimeInterval(9 * 3600)) // 16:10
    check(LocalAPI.petSecondDue(p, calendar: cal) == nil, "none when it would run into the next morning's reminder")
    p["pet_again_hours"] = 11.5 // 03:40, just before
    check(LocalAPI.petSecondDue(p, calendar: cal) == fed.addingTimeInterval((9 + 11.5) * 3600), "but one that ends before it is kept, also past midnight")
    p["pet_again_hours"] = "12"; p["pet_fed_at"] = ms(fed)
    check(LocalAPI.petSecondDue(p, calendar: cal) == nil, "a setting that is not a number, as another app might write it, gives none")
}

// ---------- telling the others ----------
try! LocalStore.shared.run("DELETE FROM sync_zones")
let news0 = SyncStore(db: LocalStore(url: URL(fileURLWithPath: LocalStore.fileURL.path + ".c")))
AppMode.userID = "tina"; AppMode.userName = "Tina"
r = call("POST", "entries", ["baby_id": copied, "type": "diaper", "start": now, "data": ["kind": "wet"]])
let tinas = (r.body as! [String: Any])["id"] as! Int64
let rec = a.record(for: CKRecord.ID(recordName: "e\(tinas)", zoneID: SyncStore.zoneID("baby-\(copied)")))!
AppMode.userID = "me"
check(news0.news(in: [rec]).first?.text == "Tina logged a diaper", "someone else's new entry is news")
check(news0.news(in: [rec], now: now + 7_200_000).isEmpty, "an old one arriving late is not")
check(a.news(in: [rec]).isEmpty, "nor is one already on this phone")
for (type, end, data, text) in [("nursing", NSNull() as Any, ["turns": [["side": "left", "start": now]]] as [String: Any], "Tina started nursing"),
                                ("vaccine", now, ["name": "MMR"], "Tina added a vaccine"), ("milestone", now, ["name": "First smile"], "Tina added a milestone"),
                                ("nursing", now, [:], "Tina logged nursing"), ("pumping", now, ["left": 60], "Tina logged pumping")] {
    AppMode.userID = "tina"
    r = call("POST", "entries", ["baby_id": copied, "type": type, "start": now, "end": end, "data": data])
    let id = (r.body as! [String: Any])["id"] as! Int64
    let one = a.record(for: CKRecord.ID(recordName: "e\(id)", zoneID: SyncStore.zoneID("baby-\(copied)")))!
    AppMode.userID = "me"
    check(news0.news(in: [one]).first?.text == text, "news of nursing and pumping: " + text)
    try! LocalStore.shared.run("DELETE FROM entries WHERE id = ?", [id])
}
AppMode.userID = "tina"
check(news0.news(in: [rec]).isEmpty, "nor your own from another device")
AppMode.userName = ""

// ---------- moving from the test iCloud to the real one ----------
let samples = SyncStore.sampleRecords(zone: SyncStore.zoneID("schema"))
check(samples.map(\.recordType) == ["Baby", "Entry", "Appointment", "Setting"], "a sample of every record type")
let ownBefore = count(.shared, "entries")
try! LocalStore.shared.run("INSERT INTO babies (id, name, created_at) VALUES (42, 'Theirs', 1)")
try! a.setShared("baby-42", owner: "someone")
try! a.moveToNewServer()
check((try! LocalStore.shared.one("SELECT 1 FROM babies WHERE id = 42")) == nil, "someone else's child is dropped until they invite again")
check(count(.shared, "entries") == ownBefore && a.waiting > 0, "own log is kept and queued to upload")
check(try! a.pending().deletes.isEmpty, "and nothing is queued for deletion")

// ---------- two people saving the same entry on one log ----------
func row(_ db: LocalStore, _ table: String, _ id: Int64) -> [String: Any]? { try! db.one("SELECT * FROM \(table) WHERE id = ?", [id]) }
AppMode.userID = "me"
r = call("POST", "entries", ["baby_id": copied, "type": "sleep", "start": now - 600_000, "end": NSNull(), "data": ["wakes": []]])
let night = (r.body as! [String: Any])["id"] as! Int64, seenAt = (r.body as! [String: Any])["updated_at"] as! Int64
r = call("PUT", "entries/\(night)", ["data": ["wakes": [["start": now - 300_000, "end": now - 240_000]]], "seen": seenAt])
check(r.status == 200 && (r.body as! [String: Any])["updated_at"] as! Int64 > seenAt, "a save from an up-to-date screen goes through")
r = call("PUT", "entries/\(night)", ["end": now, "data": ["wakes": []], "seen": seenAt])
check(r.status == 409, "a save from a screen that missed a change is refused")
check((LocalAPI.storedDict(row(.shared, "entries", night)!["data"])["wakes"] as? [Any])?.count == 1, "so the wake someone else logged is still there")
check(call("PUT", "entries/\(night)", ["end": now]).status == 200, "a screen that sends no version still saves")
r = call("POST", "babies", ["name": "Second"])
let second = (r.body as! [String: Any])["id"] as! Int64
check(call("PUT", "entries/\(night)", ["baby_id": second, "note": "x"]).status == 400
      && row(.shared, "entries", night)!["baby_id"] as? Int64 == copied, "an entry can't be moved to another child")
check(call("PUT", "entries/\(night)", ["baby_id": copied, "note": "x"]).status == 200, "sending its own child changes nothing")

// what a time window returns
_ = call("POST", "entries", ["baby_id": second, "type": "sleep", "start": now - 9_000_000, "end": now - 8_000_000])   // over before
_ = call("POST", "entries", ["baby_id": second, "type": "sleep", "start": now - 7_000_000, "end": now - 1000])        // ends inside
_ = call("POST", "entries", ["baby_id": second, "type": "tummy", "start": now - 6_000_000, "end": NSNull()])          // still running
_ = call("POST", "entries", ["baby_id": second, "type": "diaper", "start": now - 500, "data": ["kind": "wet"]])       // inside
let window = call("GET", "entries?baby_id=\(second)&from=\(now - 5000)").body as! [[String: Any]]
check(window.map { $0["type"] as! String } == ["diaper", "tummy", "sleep"], "a day's list has what started, ended or is still running in it, newest first")
check((call("GET", "entries?baby_id=\(second)&from=\(now - 5000)&type=sleep&to=\(now)").body as! [Any]).count == 1, "and can be narrowed by kind and end")

// importing again only has to look at the days the file covers
_ = call("POST", "import", ["baby_id": second, "entries": [["type": "diaper", "start": now - 500, "data": ["kind": "wet"]],
                                                           ["type": "diaper", "start": "\(now - 400)", "data": ["kind": "dry"]]]])
let reimport = call("POST", "import", ["baby_id": second, "entries": [["type": "diaper", "start": "\(now - 400)", "data": ["kind": "dry"]],
                                                                      ["type": "bath", "start": now - 300]]]).body as! [String: Any]
check(reimport["added"] as? Int == 1 && reimport["duplicates"] as? Int == 1, "an import still skips what is already there")

// export: exact times, and text that can't break the file
try! LocalStore.shared.run("INSERT INTO entries (id, baby_id, type, start, end, data, note, created_by, created_at, updated_at) VALUES (777, ?, 'note', 1780000000001, 1780000000001, '{}', ?, ?, 1, 1)",
                           [second, "line one\r\nline two", "=cmd"])
let exported = try! String(contentsOf: LocalAPI.exportCSV(babyID: second), encoding: .utf8)
check(exported.contains("777,note,2026-05-28T20:26:40.001Z,2026-05-28T20:26:40.001Z,{},\"line one\r\nline two\",'=cmd\r\n"), "an export keeps every millisecond and quotes a note with a line break")
_ = call("DELETE", "entries/777")

// details that aren't JSON (they could arrive from another phone) don't stop the app
try! LocalStore.shared.run("INSERT INTO entries (id, baby_id, type, start, end, data, created_at, updated_at) VALUES (778, ?, 'feed', ?, ?, 'not json', 1, 1)", [second, now + 1000, now + 1000])
try! LocalStore.shared.run("INSERT INTO entries (id, baby_id, type, start, end, data, created_at, updated_at) VALUES (779, ?, 'growth', ?, ?, '{\"weight\":', 1, 1)", [second, now + 1000, now + 1000])
check(call("GET", "state?baby_id=\(second)").status == 200 && call("GET", "entries?baby_id=\(second)").status == 200, "an entry with broken details doesn't blank the app")
_ = call("DELETE", "entries/778"); _ = call("DELETE", "entries/779")
check(call("PUT", "schedule/\(second)", ["pet": NSNull()]).status == 400 && call("PUT", "schedule/\(second)", ["bedtime": "19:30\n"]).status == 400
      && call("PUT", "schedule/\(second)", ["bedtime": NSNull()]).status == 200, "plan settings take only the plan's own settings, exactly written")

// ---------- recently deleted ----------
r = call("POST", "entries", ["baby_id": second, "type": "feed", "start": now - 7_000, "data": ["method": "bottle", "amount": 60]])
let binned = (r.body as! [String: Any])["id"] as! Int64, binnedAt = (r.body as! [String: Any])["updated_at"] as! Int64
func listed(_ q: String) -> [Int64] { (call("GET", "entries?baby_id=\(second)\(q)").body as! [Any]).compactMap { ($0 as? [String: Any])?["id"] as? Int64 } }
let binnedBefore = (call("GET", "state?baby_id=\(second)").body as! [String: Any])["deleted_entries"] as? Int64 ?? -1
let gone = call("DELETE", "entries/\(binned)")
check(gone.status == 200 && ((gone.body as! [String: Any])["restore_until"] as? Int64 ?? 0) > now + 29 * 86_400_000, "deleting an entry says until when it can be brought back")
check(!listed("").contains(binned) && !listed("&from=\(now - 60_000)").contains(binned), "a deleted entry is gone from the lists")
let homeAfter = call("GET", "state?baby_id=\(second)").body as! [String: Any]
check(((homeAfter["last"] as! [String: Any])["bottle"] as? [String: Any])?["id"] as? Int64 != binned && homeAfter["deleted_entries"] as? Int64 == binnedBefore + 1, "and from the Home cards, and it is counted as recently deleted")
let bin = call("GET", "entries?baby_id=\(second)&deleted=1").body as! [Any]
let first = bin.first as? [String: Any]
check(bin.count == Int(binnedBefore) + 1 && first?["id"] as? Int64 == binned && (first?["data"] as? [String: Any])?["amount"] != nil
      && first?["restore_until"] as? Int64 == (first?["deleted_at"] as? Int64 ?? 0) + 30 * 86_400_000, "it waits in Recently deleted, newest first and whole")
check(call("PUT", "entries/\(binned)", ["note": "x"]).status == 404, "and can't be edited there")
check(!(try! String(contentsOf: LocalAPI.exportCSV(babyID: second), encoding: .utf8)).contains("\(binned),"), "nor is it exported")
let back = call("POST", "undelete/\(binned)"), backBody = back.body as? [String: Any]
check(back.status == 200 && backBody?["id"] as? Int64 == binned && backBody?["deleted_at"] is NSNull
      && (backBody?["updated_at"] as? Int64 ?? 0) > binnedAt && listed("").contains(binned), "bringing it back gives the same entry, as a new version")
check(call("POST", "undelete/\(binned)").status == 200 && call("POST", "undelete/12345").status == 404, "twice is harmless; one that never existed can't be brought back")
_ = call("DELETE", "entries/\(binned)")
check(!(try! LocalAPI.purgeDeleted()) && row(.shared, "entries", binned) != nil, "a deleted entry is kept for 30 days")
try! LocalStore.shared.run("UPDATE entries SET deleted_at = ? WHERE id = ?", [now - 31 * 86_400_000, binned])
_ = call("GET", "state"); _ = call("GET", "entries?baby_id=\(second)&deleted=1")
check(row(.shared, "entries", binned) != nil, "showing the log never removes it for good")
check(try! LocalAPI.purgeDeleted() && row(.shared, "entries", binned) == nil
      && (try! a.pending()).deletes.contains { $0.recordName == "e\(binned)" }, "sync does after 30 days, and then it is removed from iCloud too")

// add only, with the id written oddly
AppMode.userID = "grandma"
try! a.setShared("baby-\(copied)", owner: "someone", writable: true, addOnly: true)
try! LocalStore.shared.run("UPDATE entries SET author = 'mum' WHERE id = ?", [night])
check(call("DELETE", "entries/%20\(night)").status == 403 && row(.shared, "entries", night)?["deleted_at"] is NSNull, "add only can't get round the check with an oddly written id")
check(call("PUT", "entries/%20\(night)", ["note": "x"]).status == 403, "nor for a change")
// what a person may delete they may bring back, and nothing else
r = call("POST", "entries", ["baby_id": copied, "type": "note", "start": now - 100, "note": "grandma's"])
let hers = (r.body as! [String: Any])["id"] as! Int64
check(call("DELETE", "entries/\(hers)").status == 200 && call("POST", "undelete/\(hers)").status == 200, "add only can delete and bring back what they added")
try! LocalStore.shared.run("UPDATE entries SET deleted_at = ? WHERE id = ?", [now, night])
check(call("POST", "undelete/\(night)").status == 403 && !(row(.shared, "entries", night)?["deleted_at"] is NSNull), "but not bring back what someone else's entry")
try! a.setShared("baby-\(copied)", owner: "someone", writable: false, addOnly: false)
check(call("POST", "undelete/\(night)").status == 403 && call("DELETE", "entries/\(hers)").status == 403, "view only can neither delete nor bring back")
try! a.setShared("baby-\(copied)", owner: "someone", writable: true, addOnly: false)
check(call("POST", "undelete/\(night)").status == 200 && call("DELETE", "entries/\(hers)").status == 200, "full access can do both, for anything")
try! LocalStore.shared.run("UPDATE entries SET deleted_at = ? WHERE id = ?", [now - 31 * 86_400_000, hers])
_ = try! LocalAPI.purgeDeleted()
check(row(.shared, "entries", hers) != nil, "in a log shared with them, removing for good is left to its owner")
try! LocalStore.shared.run("DELETE FROM sync_zones")

// removing a deleted child for good
try! LocalStore.shared.run("UPDATE babies SET deleted_at = 1 WHERE id = ?", [second])
_ = call("GET", "state")
check(row(.shared, "babies", second) != nil, "showing the log never removes a deleted child for good")
check(try! LocalAPI.purgeDeleted() && row(.shared, "babies", second) == nil && count(.shared, "entries") > 0, "sync does, 30 days after it was deleted")

// ---------- two phones change the same things ----------
func phone(_ tag: String) -> (LocalStore, SyncStore) {
    let db = LocalStore(url: URL(fileURLWithPath: LocalStore.fileURL.path + "." + tag), readOnly: false)
    return (db, SyncStore(db: db))
}
/// Uploads what is waiting on a phone, as iCloud would take it.
func push(_ s: SyncStore) -> [CKRecord] {
    let recs = try! s.pending().saves.compactMap { s.record(for: $0) }
    try! s.saved(recs)
    return recs
}
func entryData(_ db: LocalStore, _ id: Int64) -> [String: Any] { LocalAPI.storedDict(row(db, "entries", id)!["data"]) }
let (xdb, x) = phone("x"), (ydb, y) = phone("y")
let began = now - 3_600_000
try! xdb.run("INSERT INTO babies (id, name, created_at, settings) VALUES (5, 'Mia', 1, '{\"naps\":3}')")
try! xdb.run("INSERT INTO entries (id, baby_id, type, start, end, data, created_at, updated_at) VALUES (50, 5, 'sleep', ?, NULL, '{\"wakes\":[]}', ?, ?)", [began, began, began])
try! y.apply(push(x), deletions: [])
check(count(ydb, "entries") == 1 && x.waiting == 0 && y.waiting == 0, "two phones start with the same sleep")
check(x.record(for: CKRecord.ID(recordName: "e50", zoneID: SyncStore.zoneID("baby-5"))) == nil, "an entry with no change waiting is never uploaded again")

// one adds a note; the other, not having seen that, ends the sleep
try! xdb.run("UPDATE entries SET note = 'restless', updated_at = ? WHERE id = 50", [now - 1000])
try! ydb.run("UPDATE entries SET end = ?, updated_at = ? WHERE id = 50", [now, now])
try! y.apply(push(x), deletions: [])
var e = row(ydb, "entries", 50)!
check(e["note"] as? String == "restless" && e["end"] as? Int64 == now && e["updated_at"] as? Int64 == now, "a note from one phone and an end time from the other are both kept")
check(y.waiting == 1, "and the merged entry still goes up")
try! x.apply(push(y), deletions: [])
e = row(xdb, "entries", 50)!
check(e["note"] as? String == "restless" && e["end"] as? Int64 == now && x.waiting == 0 && y.waiting == 0, "the first phone ends up with the same")

// one marks the bottles rinsed, the other changes the plan
try! xdb.run("UPDATE babies SET settings = '{\"naps\":3,\"rinsed_at\":123}' WHERE id = 5")
try! ydb.run("UPDATE babies SET settings = '{\"naps\":2,\"bedtime\":\"19:00\"}' WHERE id = 5")
try! y.apply(push(x), deletions: [])
try! x.apply(push(y), deletions: [])
let plan = LocalAPI.storedDict(row(xdb, "babies", 5)!["settings"])
check((plan["rinsed_at"] as? NSNumber)?.intValue == 123 && (plan["naps"] as? NSNumber)?.intValue == 2 && plan["bedtime"] as? String == "19:00"
      && (LocalAPI.storedDict(row(ydb, "babies", 5)!["settings"]) as NSDictionary).isEqual(plan), "plan settings changed on two phones are merged setting by setting")

// a limit for one medicine on each phone: both are kept
try! xdb.run("UPDATE babies SET settings = json_set(settings, '$.\"med:tylenol\"', json('{\"hours\":6,\"remind\":true}')) WHERE id = 5")
try! ydb.run("UPDATE babies SET settings = json_set(settings, '$.\"med:vitamin d\"', json('{\"hours\":24,\"remind\":false}')) WHERE id = 5")
try! y.apply(push(x), deletions: [])
try! x.apply(push(y), deletions: [])
for db in [xdb, ydb] {
    let s = LocalAPI.storedDict(row(db, "babies", 5)!["settings"])
    check((s["med:tylenol"] as? [String: Any])?["remind"] as? Bool == true && s["med:vitamin d"] != nil, "limits set for two medicines on two phones are both kept")
}

// each logs a wake in the same night
let wake1 = began + 600_000, wake2 = began + 1_200_000
try! xdb.run("UPDATE entries SET data = ? WHERE id = 50", ["{\"wakes\":[{\"start\":\(wake1),\"end\":\(wake1 + 60_000)}]}"])
try! ydb.run("UPDATE entries SET data = ? WHERE id = 50", ["{\"wakes\":[{\"start\":\(wake2)}]}"])
try! y.apply(push(x), deletions: [])
try! x.apply(push(y), deletions: [])
var wakes = entryData(xdb, 50)["wakes"] as? [[String: Any]] ?? []
check(wakes.count == 2 && (wakes.first?["start"] as? NSNumber)?.int64Value == wake1 && (entryData(ydb, 50)["wakes"] as? [Any])?.count == 2, "two wakes logged on two phones are both kept")
// one ends the second wake while the other removes the first
try! xdb.run("UPDATE entries SET data = ? WHERE id = 50", ["{\"wakes\":[{\"start\":\(wake1),\"end\":\(wake1 + 60_000)},{\"start\":\(wake2),\"end\":\(wake2 + 5000)}]}"])
try! ydb.run("UPDATE entries SET data = ? WHERE id = 50", ["{\"wakes\":[{\"start\":\(wake2)}]}"])
try! y.apply(push(x), deletions: [])
try! x.apply(push(y), deletions: [])
wakes = entryData(xdb, 50)["wakes"] as? [[String: Any]] ?? []
check(wakes.count == 1 && (wakes.first?["end"] as? NSNumber)?.int64Value == wake2 + 5000 && (entryData(ydb, 50)["wakes"] as? [Any])?.count == 1, "ending one wake and removing another both hold")

// a nursing: one phone switches to the other side while the other, not having seen that, stops it
let nurse1 = began, nurse2 = began + 600_000
try! xdb.run("INSERT INTO entries (id, baby_id, type, start, end, data, created_at, updated_at) VALUES (51, 5, 'nursing', ?, NULL, ?, ?, ?)",
             [nurse1, "{\"turns\":[{\"side\":\"left\",\"start\":\(nurse1),\"end\":null}]}", nurse1, nurse1])
try! y.apply(push(x), deletions: [])
try! xdb.run("UPDATE entries SET data = ? WHERE id = 51", ["{\"turns\":[{\"side\":\"left\",\"start\":\(nurse1),\"end\":\(nurse2)},{\"side\":\"right\",\"start\":\(nurse2),\"end\":null}]}"])
try! ydb.run("UPDATE entries SET end = ? WHERE id = 51", [nurse2 + 300_000])
try! y.apply(push(x), deletions: [])
try! x.apply(push(y), deletions: [])
for db in [xdb, ydb] {
    let turns = entryData(db, 51)["turns"] as? [[String: Any]] ?? []
    check(turns.map { $0["side"] as? String } == ["left", "right"] && row(db, "entries", 51)!["end"] as? Int64 == nurse2 + 300_000, "a side switched on one phone and Stop on the other are both kept")
}
// both switch at once: both turns are kept, in order
try! xdb.run("UPDATE entries SET data = ? WHERE id = 51", ["{\"turns\":[{\"side\":\"left\",\"start\":\(nurse1),\"end\":\(nurse2)},{\"side\":\"right\",\"start\":\(nurse2),\"end\":null},{\"side\":\"left\",\"start\":\(nurse2 + 60_000)}]}"])
try! ydb.run("UPDATE entries SET data = ? WHERE id = 51", ["{\"turns\":[{\"side\":\"left\",\"start\":\(nurse1),\"end\":\(nurse2)},{\"side\":\"right\",\"start\":\(nurse2),\"end\":null},{\"side\":\"left\",\"start\":\(nurse2 + 90_000)}]}"])
try! y.apply(push(x), deletions: [])
try! x.apply(push(y), deletions: [])
let allTurns = (entryData(xdb, 51)["turns"] as? [[String: Any]] ?? []).compactMap { ($0["start"] as? NSNumber)?.int64Value }
check(allTurns == [nurse1, nurse2, nurse2 + 60_000, nurse2 + 90_000] && (entryData(ydb, 51)["turns"] as? [Any])?.count == 4, "a turn added on each of two phones: both are kept, in order")
try! xdb.run("DELETE FROM entries WHERE id = 51"); try! ydb.run("DELETE FROM entries WHERE id = 51")
_ = push(x); _ = push(y)
let gone51 = [CKRecord.ID(recordName: "e51", zoneID: SyncStore.zoneID("baby-5"))]
try! x.deleted(gone51); try! y.deleted(gone51)

// the same field on both: the later change
try! xdb.run("UPDATE entries SET note = 'first' WHERE id = 50")
Thread.sleep(forTimeInterval: 0.05)
try! ydb.run("UPDATE entries SET note = 'second' WHERE id = 50")
try! y.apply(push(x), deletions: [])
try! x.apply(push(y), deletions: [])
check(row(xdb, "entries", 50)!["note"] as? String == "second" && row(ydb, "entries", 50)!["note"] as? String == "second" && x.waiting + y.waiting == 0, "when both change the same field the later change wins on both phones")
try! ydb.run("UPDATE entries SET note = 'earlier' WHERE id = 50")
Thread.sleep(forTimeInterval: 0.05)
try! xdb.run("UPDATE entries SET note = 'later' WHERE id = 50")
try! y.apply(push(x), deletions: [])
check(row(ydb, "entries", 50)!["note"] as? String == "later" && y.waiting == 0, "whichever phone uploads first")

// deleted on one phone, edited on the other
try! xdb.run("INSERT INTO entries (id, baby_id, type, start, end, data, created_at, updated_at) VALUES (52, 5, 'note', ?, ?, '{}', 1, 1)", [now, now])
try! y.apply(push(x), deletions: [])
try! ydb.run("DELETE FROM entries WHERE id = 52")
Thread.sleep(forTimeInterval: 0.05)
try! xdb.run("UPDATE entries SET note = 'still needed' WHERE id = 52")
try! y.apply(push(x), deletions: [])
check(row(ydb, "entries", 52)?["note"] as? String == "still needed" && (try! y.pending().deletes.isEmpty), "an entry edited after someone else deleted it comes back")

// ---------- what arrives from other phones is checked ----------
try! xdb.run("INSERT INTO babies (id, name, created_at) VALUES (6, 'Leo', 1)")
try! xdb.run("INSERT INTO entries (id, baby_id, type, start, end, data, created_at, updated_at) VALUES (60, 6, 'note', ?, ?, '{}', 1, 1)", [now, now])
_ = push(x)
let theirZone = SyncStore.zoneID("baby-5", owner: "someone")
func arriving(_ name: String, _ type: String, _ values: [String: Any], zone: CKRecordZone.ID = theirZone, modified: Int64 = now + 60_000) -> CKRecord {
    let rec = CKRecord(recordType: type, recordID: CKRecord.ID(recordName: name, zoneID: zone))
    for (k, v) in values {
        if let text = v as? String { rec.encryptedValues["v_" + k] = text } else if let n = v as? Int64 { rec.encryptedValues["v_" + k] = n }
    }
    rec["modified"] = modified
    return rec
}
let five: Int64 = 5, six: Int64 = 6
try! x.apply([
    arriving("e60", "Entry", ["baby_id": five, "type": "note", "start": now, "end": now, "note": "taken"]),       // another child's entry
    arriving("e61", "Entry", ["baby_id": six, "type": "note", "start": now, "end": now]),                        // into another child
    arriving("b6", "Baby", ["name": "Gone", "deleted_at": Int64(1)]),                                             // another child
    arriving("s-prefs", "Setting", ["value": "{\"volume\":\"x\"}"]),                                              // the household's settings
    arriving("e62", "Entry", ["baby_id": five, "type": "<img src=x>", "start": now, "end": now]),                 // not a kind of entry
    arriving("e63", "Entry", ["baby_id": five, "type": "note"]),                                                  // no time
    arriving("e64", "Entry", ["baby_id": five, "type": "note", "start": Int64(12), "end": Int64(12)]),            // a time in 1970
    arriving("e65", "Entry", ["baby_id": five, "type": "note", "start": now, "end": now, "data": "[1]"]),         // details that aren't an object
    arriving("e66", "Entry", ["baby_id": five, "type": "pumping", "start": now, "end": now, "data": "{\"ml\":90}"]), // from a newer version
    arriving("b5", "Baby", ["name": "Mia", "settings": "not json", "created_at": Int64.min]),
    arriving("e67", "Entry", ["baby_id": five, "type": "note", "start": now, "end": now, "created_at": Int64.max, "updated_at": Int64.min]),
], deletions: [CKRecord.ID(recordName: "e60", zoneID: theirZone), CKRecord.ID(recordName: "b6", zoneID: theirZone)])
check(row(xdb, "entries", 60)?["baby_id"] as? Int64 == 6 && row(xdb, "entries", 60)?["note"] is NSNull && row(xdb, "entries", 61) == nil
      && row(xdb, "babies", 6)?["name"] as? String == "Leo" && row(xdb, "babies", 6)?["deleted_at"] is NSNull,
      "a record in one child's log can't change or delete another child's")
check(count(xdb, "settings") == 0, "nor the household's settings")
check(row(xdb, "entries", 62) == nil && row(xdb, "entries", 63) == nil && row(xdb, "entries", 64) == nil, "records the screens couldn't show are left out")
check(row(xdb, "entries", 65)?["data"] as? String == "{}" && row(xdb, "babies", 5)?["settings"] as? String == "{}", "broken details arrive empty")
check(row(xdb, "entries", 66)?["type"] as? String == "pumping", "and the rest of the batch still arrives, also a kind a newer version added")
check(row(xdb, "babies", 5)?["created_at"] as? Int64 == 0 && row(xdb, "entries", 67)?["updated_at"] as? Int64 == 0
      && (row(xdb, "entries", 67)?["created_at"] as? Int64 ?? 0) < LocalAPI.maxMS, "times that would overflow a sum are brought into range")

// ---------- view only: what was changed anyway is undone ----------
try! y.setShared("baby-5", owner: "someone", writable: false)
try! ydb.run("UPDATE entries SET note = 'not allowed' WHERE id = 50")
try! ydb.run("INSERT INTO entries (id, baby_id, type, start, end, data, created_at, updated_at) VALUES (51, 5, 'note', ?, ?, '{}', 1, 1)", [now, now])
let held = try! y.pending(shared: true)
check(held.saves.isEmpty && held.refused == [theirZone] && y.waiting == 2, "view-only changes are not uploaded, and not forgotten either")
check(Set(y.changes(in: theirZone).map(\.recordName)) == ["e50", "e51"], "they are listed")
try! y.revert(CKRecord.ID(recordName: "e50", zoneID: theirZone),
              to: arriving("e50", "Entry", ["baby_id": five, "type": "sleep", "start": began, "end": now, "note": "the owner's", "data": "{}"], modified: 5))
try! y.revert(CKRecord.ID(recordName: "e51", zoneID: theirZone), to: nil)
try! y.revert(CKRecord.ID(recordName: "b5", zoneID: theirZone), to: nil)
check(row(ydb, "entries", 50)?["note"] as? String == "the owner's" && row(ydb, "entries", 51) == nil && y.waiting == 0, "the owner's version comes back and what was added goes")
check(row(ydb, "babies", 5) != nil, "never the child itself")
check(!(try! y.setShared("baby-5", owner: "somebody else")), "the same child can't be taken from a second person")

// ---------- iCloud lost its copy, or belongs to someone else now ----------
try! x.reupload(zone: "baby-5")
let again = try! x.pending().saves.map(\.recordName)
check(again.contains("b5") && again.contains("e50") && !again.contains("e60") && row(xdb, "entries", 50) != nil, "after an iCloud data reset the child's log is kept and sent again")
check((try! xdb.one("SELECT modified FROM sync_outbox WHERE name = 'e52'"))?["modified"] as? Int64 == row(xdb, "entries", 52)?["updated_at"] as? Int64,
      "stamped with when each entry was really changed")
try! x.apply([arriving("e52", "Entry", ["baby_id": five, "type": "note", "start": now, "end": now, "note": "newer in iCloud"], zone: SyncStore.zoneID("baby-5"))], deletions: [])
check(row(xdb, "entries", 52)?["note"] as? String == "newer in iCloud", "so a newer copy in iCloud is not overwritten by it")
let kept = count(xdb, "entries")
try! x.otherAccount()
try! y.otherAccount()
check(count(xdb, "entries") == kept && x.waiting == 0 && x.neverSynced, "another iCloud account: the log stays on the phone and nothing is uploaded by itself")
check(count(ydb, "babies") == 0 && y.sharedZones().isEmpty, "and children other people shared are removed until they invite again")

// ---------- a delete travels as a change, and can be undone from any phone ----------
let (pdb, pp) = phone("p"), (qdb, qq) = phone("q")
try! pdb.run("INSERT INTO babies (id, name, created_at) VALUES (8, 'Noa', 1)")
try! pdb.run("INSERT INTO entries (id, baby_id, type, start, end, data, author, created_at, updated_at) VALUES (80, 8, 'diaper', ?, ?, '{\"kind\":\"wet\"}', 'dad', ?, ?)", [now - 5000, now - 5000, now - 5000, now - 5000])
try! qq.apply(push(pp), deletions: [])
try! pdb.run("UPDATE entries SET deleted_at = ?, updated_at = ? WHERE id = 80", [now - 3000, now - 3000])
let binnedRecord = push(pp)
let sentDeleted: Int64? = binnedRecord.first?.encryptedValues["v_deleted_at"]
check(binnedRecord.count == 1 && sentDeleted == now - 3000 && (try! pp.pending()).deletes.isEmpty, "deleting an entry uploads a change, not a removal")
check(qq.news(in: binnedRecord).isEmpty, "nobody is notified of a deletion")
// meanwhile the other phone, not knowing, added a note
try! qdb.run("UPDATE entries SET note = 'rash', updated_at = ? WHERE id = 80", [now - 2000])
try! qq.apply(binnedRecord, deletions: [])
var both = row(qdb, "entries", 80)!
check(both["deleted_at"] as? Int64 == now - 3000 && both["note"] as? String == "rash", "a delete on one phone and an edit on the other: deleted, with the edit kept inside")
try! pp.apply(push(qq), deletions: [])
try! qdb.run("UPDATE entries SET deleted_at = NULL, updated_at = ? WHERE id = 80", [now - 1000])
try! pp.apply(push(qq), deletions: [])
both = row(pdb, "entries", 80)!
check(both["deleted_at"] is NSNull && both["note"] as? String == "rash" && pp.waiting == 0 && qq.waiting == 0, "bringing it back on one phone brings it back on the other")
check(SyncStore.sampleRecords(zone: SyncStore.zoneID("schema")).contains { $0.recordType == "Entry" && ($0.encryptedValues["v_deleted_at"] as Int64?) != nil },
      "the sample records that teach iCloud its fields include an entry's deleted time")

// ---------- copies of the log kept on the phone ----------
check(call("GET", "backups").status == 404, "the widget, which has no backups, answers 'not found'")
LocalAPI.backups = Backup.route
try? FileManager.default.removeItem(at: Backup.folder)
try! LocalStore.shared.run("DELETE FROM sync_zones")
AppMode.userID = "me"
func newChild(_ name: String) -> Int64 { (call("POST", "babies", ["name": name]).body as! [String: Any])["id"] as! Int64 }
func addNote(_ baby: Int64, _ start: Int64, _ text: String) -> Int64 {
    (call("POST", "entries", ["baby_id": baby, "type": "note", "start": start, "note": text]).body as! [String: Any])["id"] as! Int64
}
func note(_ id: Int64) -> String? { row(.shared, "entries", id)?["note"] as? String }
func child(_ reply: LocalAPI.Reply, _ id: Int64) -> [String: Any]? {
    ((reply.body as? [String: Any])?["children"] as? [[String: Any]])?.first { $0["id"] as? Int64 == id }
}
let ida = newChild("Ida")
let lost = addNote(ida, now - 50_000, "one"), edited = addNote(ida, now - 40_000, "two"), oldBin = addNote(ida, now - 30_000, "three")
let laterBin = addNote(ida, now - 25_000, "five")
_ = call("DELETE", "entries/\(oldBin)")
let visit = (call("POST", "appointments", ["baby_id": ida, "title": "Checkup", "start": now + 86_400_000]).body as! [String: Any])["id"] as! Int64
let ole = newChild("Ole"), oleNote = addNote(ole, now - 60_000, "ole's")
// a child someone else shares with this person, in full
try! LocalStore.shared.run("INSERT INTO babies (id, name, created_at) VALUES (77, 'Theirs', 1)")
try! LocalStore.shared.run("INSERT INTO entries (id, baby_id, type, start, end, data, author, created_at, updated_at) VALUES (770, 77, 'note', ?, ?, '{}', 'them', 1, 1)", [now - 9000, now - 9000])
try! a.setShared("baby-77", owner: "someone", writable: true, addOnly: false)

r = call("POST", "backups")
let made = (r.body as! [String: Any])["backups"] as! [[String: Any]]
check(r.status == 200 && made.count == 1 && made[0]["kind"] as? String == "manual" && (made[0]["entries"] as? Int64 ?? 0) >= 5
      && (made[0]["size"] as? Int64 ?? 0) > 4096, "a copy of the log is made on request, and says how much is in it")
let copyName = made[0]["name"] as! String
func backupFiles() -> [String] { ((try? FileManager.default.contentsOfDirectory(atPath: Backup.folder.path)) ?? []).sorted() }
check(backupFiles() == [copyName], "it is one file, with nothing left lying beside it")

// since the copy: one entry lost outright, one changed, one deleted, one added; an appointment and a child gone
try! LocalStore.shared.run("DELETE FROM entries WHERE id = ?", [lost])
_ = call("PUT", "entries/\(edited)", ["note": "two, corrected"])
_ = call("DELETE", "entries/\(laterBin)")
let added = addNote(ida, now - 20_000, "four")
_ = call("DELETE", "appointments/\(visit)")
try! LocalStore.shared.run("DELETE FROM babies WHERE id = ?", [ole])
try! LocalStore.shared.run("DELETE FROM entries WHERE id = 770")
_ = try! a.pending(); try! a.saved(upload()); try! a.deleted((try! a.pending()).deletes)

var look = call("GET", "backups/\(copyName)")
var c = child(look, ida)
check(look.status == 200 && c?["missing"] as? Int64 == 1 && c?["changed"] as? Int64 == 1 && c?["binned"] as? Int64 == 1
      && c?["appointments"] as? Int64 == 1 && c?["added"] as? Bool == false, "looking at a copy says what restoring it would bring back")
check(child(look, ole)?["added"] as? Bool == true && child(look, ole)?["missing"] as? Int64 == 1, "and that a child who is gone would be added again")
check(row(.shared, "entries", lost) == nil && backupFiles() == [copyName], "looking changes nothing")

r = call("POST", "backups/\(copyName)/restore", ["changed": false])
check(r.status == 200 && note(lost) == "one" && (row(.shared, "entries", lost)?["updated_at"] as? Int64 ?? 0) >= now, "restoring brings back the lost entry, the same one")
check(note(edited) == "two, corrected" && note(added) == "four", "an entry changed since stays as it is now, and one added since stays")
check(!(row(.shared, "entries", oldBin)?["deleted_at"] is NSNull) && !(row(.shared, "entries", laterBin)?["deleted_at"] is NSNull),
      "entries in Recently deleted are left there")
check(row(.shared, "appointments", visit) != nil && row(.shared, "babies", ole)?["name"] as? String == "Ole" && note(oleNote) == "ole's",
      "the appointment and the child who was gone are back")
check(row(.shared, "entries", 770)?["author"] as? String == "them", "in a log shared in full, what was lost is brought back too")
let queued = Set((try! a.pending()).saves.map(\.recordName))
check(queued.isSuperset(of: ["e\(lost)", "a\(visit)", "b\(ole)", "e\(oleNote)"]), "what was brought back is uploaded like any other change")
check(Backup.list().contains { $0.kind == "before-restore" }, "a copy of how it was is taken before restoring")
c = child(call("GET", "backups/\(copyName)"), ida)
check(c?["missing"] as? Int64 == 0 && c?["changed"] as? Int64 == 1, "restoring twice adds nothing twice")
r = call("POST", "backups/\(copyName)/restore", ["changed": true])
check(note(edited) == "two" && note(added) == "four" && child(call("GET", "backups/\(copyName)"), ida)?["changed"] as? Int64 == 0,
      "asked to, it also puts changed entries back as they were")

// who may restore what
try! LocalStore.shared.run("DELETE FROM entries WHERE id = 770")
try! a.setShared("baby-77", owner: "someone", writable: true, addOnly: true)
check((child(call("GET", "backups/\(copyName)"), 77)?["skipped"] as? String ?? "").contains("full access"), "add only can't restore a shared log from a copy")
_ = call("POST", "backups/\(copyName)/restore", ["changed": true])
check(row(.shared, "entries", 770) == nil, "and nothing of it is restored")
try! LocalStore.shared.run("DELETE FROM entries WHERE id = ?", [lost])
try! LocalStore.shared.run("UPDATE babies SET deleted_at = ? WHERE id = ?", [now, ida])
_ = call("POST", "backups/\(copyName)/restore")
check(row(.shared, "entries", lost) == nil && (child(call("GET", "backups/\(copyName)"), ida)?["skipped"] as? String ?? "").contains("deleted"),
      "a deleted child's log is not restored behind its back")
try! LocalStore.shared.run("UPDATE babies SET deleted_at = NULL WHERE id = ?", [ida])
// they stop sharing: the child goes from the phone, and from the copies
try! LocalStore.shared.run("DELETE FROM babies WHERE id = 77")
try! LocalStore.shared.run("DELETE FROM sync_zones")
check(child(call("GET", "backups/\(copyName)"), 77) == nil, "a child someone took back is not offered for restoring")
_ = call("POST", "backups/\(copyName)/restore")
check(row(.shared, "babies", 77) == nil, "nor restored")
Backup.tidy()
do {
    let copy = LocalStore(url: Backup.folder.appendingPathComponent(copyName), readOnly: true)
    check(count(copy, "babies") > 0 && (try! copy.one("SELECT 1 FROM babies WHERE id = 77")) == nil && (try! copy.one("SELECT 1 FROM entries WHERE baby_id = 77")) == nil,
          "and is taken out of the copies as well, which keep everything else")
}
check(backupFiles().allSatisfy { $0.hasSuffix(".sqlite") }, "reading copies leaves no stray files")

// names are never paths
check(call("GET", "backups/..%2F..%2Ftest.sqlite").status == 404 && call("GET", "backups/auto-1.sqlite").status == 404
      && call("POST", "backups/manual-0000000000001-1.sqlite/restore").status == 404, "only copies this app made can be named")

// the daily copy, and how many are kept
try? FileManager.default.removeItem(at: Backup.folder)
let dayMS: Int64 = 86_400_000, base = (now / (7 * dayMS)) * 7 * dayMS - 60 * dayMS
check(Backup.runIfDue(now: base) && !Backup.runIfDue(now: base + 3_600_000) && Backup.runIfDue(now: base + 21 * 3_600_000),
      "the daily copy is made once a day, not on every launch")
try? FileManager.default.removeItem(at: Backup.folder)
for d in 0..<45 { _ = Backup.runIfDue(now: base + Int64(d) * dayMS + 1000) }
let dailies = Backup.list().filter { $0.kind == "auto" }.map { ($0.at - base) / dayMS }
check(Array(dailies.prefix(7)) == [44, 43, 42, 41, 40, 39, 38], "the last 7 days are kept")
check(dailies.count <= 12 && dailies.count >= 10 && dailies.last! <= 14 && dailies.dropFirst(7).allSatisfy { $0 % 7 == 4 },   // (day 4 of this run is the first day of a week)
      "and the first copy of each of the last 5 weeks: \(dailies)")
for i in 0..<5 { try! Backup.make("manual", now: now + Int64(i)) }
Backup.tidy()
check(Backup.list().filter { $0.kind == "manual" }.count == 3, "of the copies made by hand, the newest 3 are kept")
let empty = LocalStore(url: URL(fileURLWithPath: LocalStore.fileURL.path + ".empty"))
check((try! empty.one("SELECT 1 FROM babies")) == nil, "(a new, empty database)")
try? FileManager.default.removeItem(at: Backup.folder)
LocalAPI.backups = nil

// ---------- the list of changes for the person's own server ----------
let mdb = LocalStore(url: URL(fileURLWithPath: LocalStore.fileURL.path + ".mirror"), readOnly: false)
_ = try! mdb.run("INSERT INTO babies (id, name, created_at) VALUES (11, 'Ada', 1)")
_ = try! mdb.run("INSERT INTO entries (id, baby_id, type, start, end, data, created_at, updated_at) VALUES (21, 11, 'diaper', ?, ?, '{\"kind\":\"wet\"}', 5, 5)", [now, now])
check(MirrorStore.waiting(mdb) == 0 && (try! MirrorStore.batch(mdb, salt: 7)) == nil, "nothing is listed for the server while the switch is off")
try! MirrorStore.setOn(mdb, true)
var mb = try! MirrorStore.batch(mdb, salt: 7)!
let mEntries = mb.body["entries"] as! [[String: Any]], mBabies = mb.body["babies"] as! [[String: Any]]
check(mEntries.count == 1 && (mEntries[0]["data"] as? [String: Any])?["kind"] as? String == "wet" && mEntries[0]["deleted_at"] is NSNull
      && mBabies.count == 1 && mBabies[0]["changed"] as? Bool == true && mb.body["salt"] as? Int64 == 7
      && JSONSerialization.isValidJSONObject(mb.body), "switching on lists the whole log, as one request the server can read")
// a change made while that request is on its way must not be ticked off with it
_ = try! mdb.run("UPDATE entries SET note = 'x', updated_at = 6 WHERE id = 21")
try! MirrorStore.sent(mdb, mb.seqs)
check(MirrorStore.waiting(mdb) == 1, "a change made during a send stays on the list")
mb = try! MirrorStore.batch(mdb, salt: 7)!
check((mb.body["entries"] as! [[String: Any]])[0]["note"] as? String == "x" && (mb.body["babies"] as! [[String: Any]])[0]["changed"] as? Bool == false,
      "and goes with the next request; the child goes along to say whose it is")
try! MirrorStore.sent(mdb, mb.seqs)
check(MirrorStore.waiting(mdb) == 0 && (try! MirrorStore.batch(mdb, salt: 7)) == nil, "what the server has is ticked off")
// what arrives from iCloud is passed on too
try! mdb.transaction { tx in
    try tx("UPDATE sync_flags SET applying = 1")
    try tx("UPDATE entries SET deleted_at = 9, updated_at = 9 WHERE id = 21")
    try tx("UPDATE sync_flags SET applying = 0")
}
mb = try! MirrorStore.batch(mdb, salt: 7)!
check((mb.body["entries"] as! [[String: Any]])[0]["deleted_at"] as? Int64 == 9, "a delete that arrives from iCloud is passed on, as a delete that can be undone")
try! MirrorStore.sent(mdb, mb.seqs)
// a shared log taken away from this phone must never empty the server
_ = try! mdb.run("INSERT INTO appointments (id, baby_id, start, title) VALUES (31, 11, 5, 'Checkup')")
try! MirrorStore.sent(mdb, try! MirrorStore.batch(mdb, salt: 7)!.seqs)
for t in ["entries WHERE baby_id", "appointments WHERE baby_id", "babies WHERE id"] { _ = try! mdb.run("DELETE FROM \(t) = 11") }
check(MirrorStore.waiting(mdb) == 0, "rows that vanish outright are not reported to the server")
// "Copy my server's log" after the server has had rows from a phone
let ub: [[String: Any]] = [["id": 90, "uid": 4242, "name": "Uma", "created_at": 1]]
let ue: [[String: Any]] = [["id": 91, "uid": 4343, "baby_id": 90, "type": "diaper", "start": now, "end": now, "data": ["kind": "wet"], "created_at": 1, "updated_at": 1],
                           ["id": 92, "baby_id": 90, "type": "diaper", "start": now + 1, "end": now + 1, "data": ["kind": "wet"], "created_at": 1, "updated_at": 1]]
_ = try! ImportStore.apply(to: mdb, salt: 7, babies: ub, entries: ue, appointments: [], prefs: nil, foods: nil)
check((try! mdb.one("SELECT baby_id FROM entries WHERE id = 4343"))?["baby_id"] as? Int64 == 4242
      && (try! mdb.one("SELECT baby_id FROM entries WHERE id = ?", [ImportStore.localID(7, 92)]))?["baby_id"] as? Int64 == 4242
      && MirrorStore.waiting(mdb) == 3, "a row the server got from a phone is copied back as itself, and what was copied is listed")
try! MirrorStore.setOn(mdb, false)
check(MirrorStore.waiting(mdb) == 0 && !MirrorStore.isOn(mdb), "switching off forgets the list")
// through the screens' own routes
try! MirrorStore.setOn(.shared, true)
try! MirrorStore.sent(.shared, (try! MirrorStore.batch(.shared, salt: 7, limit: 100_000))?.seqs ?? [])
let mBaby = (call("POST", "babies", ["name": "Mira"]).body as! [String: Any])["id"] as! Int64
let mAppt = (call("POST", "appointments", ["baby_id": mBaby, "title": "Checkup", "start": now + 1000]).body as! [String: Any])["id"] as! Int64
_ = call("PUT", "prefs", ["volume": "oz"])
mb = try! MirrorStore.batch(.shared, salt: 7)!
check((mb.body["appointments"] as! [[String: Any]]).contains { $0["id"] as? Int64 == mAppt } && mb.body["prefs"] is [String: Any]
      && (mb.body["babies"] as! [[String: Any]]).contains { $0["id"] as? Int64 == mBaby && $0["changed"] as? Bool == true },
      "what is done on the screens is listed: a child, an appointment, the units")
try! MirrorStore.sent(.shared, mb.seqs)
check(call("DELETE", "appointments/\(mAppt)").status == 200 && (try! MirrorStore.batch(.shared, salt: 7))?.body["gone_appointments"] as? [Int64] == [mAppt],
      "a deleted appointment is reported as gone")
check(((call("GET", "state").body as! [String: Any])["server"] as? [String: Any])?["on"] as? Bool == false, "the screens are told whether the server is kept up to date")
try! MirrorStore.setOn(.shared, false)
_ = call("DELETE", "babies/\(mBaby)?confirm=mira")

// ---------- nursing and pumping ----------
AppMode.userID = "me"
let nBaby = (call("POST", "babies", ["name": "Nia"]).body as! [String: Any])["id"] as! Int64
func nurse(_ type: String, _ data: Any, start: Int64 = now - 3_600_000, end: Any = NSNull()) -> LocalAPI.Reply {
    call("POST", "entries", ["baby_id": nBaby, "type": type, "start": start, "end": end, "data": data])
}
func nState() -> [String: Any] { call("GET", "state?baby_id=\(nBaby)").body as! [String: Any] }
let h1 = now - 3_600_000
r = nurse("nursing", ["turns": [["side": "left", "start": h1, "end": NSNull()]]])
let nursing = (r.body as! [String: Any])["id"] as! Int64
check(r.status == 201 && (nState()["active"] as! [Any]).count == 1, "a nursing can be running")
check(Snapshot(state: nState()).feed?.detail == "Nursing now", "the widget shows it as the feed")
check(abs((Snapshot.lastMilkFeed(nState())?.timeIntervalSince1970 ?? 0) * 1000 - Double(h1)) < 1, "and the next feed is counted from its start")
for bad: Any in [["turns": "x"], ["turns": [5]], ["turns": [["side": "left"]]], ["turns": [["side": ["l"], "start": h1]]],
                 ["turns": [["side": "left", "start": h1, "end": "x"]]], ["turns": Array(repeating: ["start": h1], count: 101)]] as [Any] {
    check(nurse("nursing", bad).status == 400, "nursing details that make no sense are refused")
}
for bad: Any in [["left": -1], ["right": 5001], ["amount": "lots"]] as [Any] { check(nurse("pumping", bad).status == 400, "and pumping amounts") }
// someone who may only add can switch sides and stop it, as with a sleep
try! a.setShared("baby-\(nBaby)", owner: "someone", writable: true, addOnly: true)
try! LocalStore.shared.run("UPDATE entries SET author = 'mum' WHERE id = ?", [nursing])
AppMode.userID = "grandma"
let nTurns: [[String: Any]] = [["side": "left", "start": h1, "end": h1 + 600_000], ["side": "right", "start": h1 + 720_000, "end": h1 + 1_200_000]]
check(call("PUT", "entries/\(nursing)", ["data": ["turns": nTurns]]).status == 200 && call("PUT", "entries/\(nursing)", ["end": h1 + 1_200_000]).status == 200, "add only can switch sides and end a running nursing")
check(call("PUT", "entries/\(nursing)", ["end": now]).status == 403, "but not change it afterwards")
try! LocalStore.shared.run("DELETE FROM sync_zones WHERE zone = ?", ["baby-\(nBaby)"])
AppMode.userID = "me"
check(Snapshot(state: nState()).feed?.detail == "Nursing 18m, right last", "the widget leaves the pause out and says the side: \(Snapshot(state: nState()).feed?.detail ?? "-")")
r = nurse("pumping", ["left": 60, "right": 75.5])
check(r.status == 201 && (r.body as! [String: Any])["end"] is Int64 && ((nState()["last"] as! [String: Any])["pumping"] as? [String: Any]) != nil, "pumping is an amount, not a timer")
_ = nurse("feed", ["method": "solids", "food": "Pear"], start: now - 60_000)
check(Snapshot(state: nState()).feed?.detail != "Nursing 18m, right last" && (Snapshot.lastMilkFeed(nState())?.timeIntervalSince1970 ?? 0) * 1000 < Double(h1) + 1, "solids are the widget's last feed, but do not move the next one")
_ = nurse("feed", ["method": "bottle", "amount": 100], start: now - 30_000)
check(abs((Snapshot.lastMilkFeed(nState())?.timeIntervalSince1970 ?? 0) * 1000 - Double(now - 30_000)) < 1, "a bottle does")
// the switches
func nSettings() -> [String: Any] { (nState()["babies"] as! [[String: Any]]).first { $0["id"] as? Int64 == nBaby }!["settings"] as! [String: Any] }
check(nSettings()["nursing"] == nil && call("PUT", "schedule/\(nBaby)", ["nursing": false]).status == 200 && (nSettings()["nursing"] as? Bool) == false && nSettings()["pumping"] == nil, "nursing can be switched off for a child, pumping stays on")
check(call("PUT", "schedule/\(nBaby)", ["pumping": 0]).status == 400 && call("PUT", "schedule/\(nBaby)", ["pumping": "no"]).status == 400, "only true or false is taken")
do {
    let two: [[String: Any]] = [["amount": 118.294, "contents": "formula"], ["amount": 90, "contents": "breastmilk"]]
    func put(_ k: String, _ v: Any) -> Int { call("PUT", "schedule/\(nBaby)", [k: v]).status }
    check(put("quick_bottles", two) == 200 && put("quick_solids", [" Banana ", "Peas"]) == 200
          && nSettings()["quick_bottles"] as? NSArray == two as NSArray && nSettings()["quick_solids"] as? [String] == ["Banana", "Peas"], "quick options are kept for the child")
    let bad: [Any] = [[], two + two, "x", [7], [["contents": "formula"]], [["amount": 0, "contents": "formula"]], [["amount": true, "contents": "formula"]], [["amount": 90, "contents": "tea"]]]
    check(bad.allSatisfy { put("quick_bottles", $0) == 400 }, "only one or two real bottles are taken")
    let badFoods: [Any] = ["common", [String](), [" "], [5], [String](repeating: "x", count: 11), [String](repeating: "x", count: 201), 7, true]
    check(badFoods.dropLast(3).allSatisfy { put("quick_solids", $0) == 400 } && put("quick_solids", 7) == 400 && put("quick_solids", [String(repeating: "x", count: 201)]) == 400, "and one to ten foods")
    check(put("quick_solids", "recent") == 200 && put("quick_solids", NSNull()) == 200 && put("quick_bottles", NSNull()) == 200 && nSettings()["quick_solids"] == nil, "or the latest, or the usual")
    _ = call("POST", "entries", ["baby_id": nBaby, "type": "feed", "start": now - 2000, "data": ["method": "solids", "food": "Peas"]])
    _ = call("POST", "entries", ["baby_id": nBaby, "type": "feed", "start": now - 1000, "data": ["method": "bottle", "amount": 90, "contents": "formula"]])
    let lasts = (call("GET", "state?baby_id=\(nBaby)").body as! [String: Any])["last"] as! [String: Any]
    check(((lasts["solids"] as? [String: Any])?["data"] as? [String: Any])?["food"] as? String == "Peas", "the last solids are found behind a later bottle")
}
check(call("PUT", "schedule/\(nBaby)", ["nursing": NSNull()]).status == 200 && nSettings()["nursing"] == nil, "and null puts it back to on")
_ = call("DELETE", "babies/\(nBaby)?confirm=nia")

// ---------- medicine timing ----------
let dBaby = (call("POST", "babies", ["name": "Dot"]).body as! [String: Any])["id"] as! Int64
func dose(_ name: String, _ start: Int64, _ amount: String = "1 ml") -> Int64 {
    (call("POST", "entries", ["baby_id": dBaby, "type": "medicine", "start": start, "data": ["name": name, "dose": amount]]).body as! [String: Any])["id"] as! Int64
}
func dState() -> [String: Any] { call("GET", "state?baby_id=\(dBaby)").body as! [String: Any] }
let h: Int64 = 3_600_000
_ = dose("Tylenol", now - 5 * h); _ = dose(" TYLENOL ", now - 2 * h, "2.5 ml"); _ = dose("Vitamin  D", now - 3 * h); _ = dose("Old", now - 31 * 24 * h)
let binnedDose = dose("tylenol", now - h)
_ = call("DELETE", "entries/\(binnedDose)")
let meds = dState()["medicines"] as! [[String: Any]]
check(meds.map { $0["key"] as! String } == ["tylenol", "vitamin d"] && meds[0]["dose"] as? String == "2.5 ml" && meds[0]["name"] as? String == "TYLENOL", "the last dose of each medicine, however its name is written")
check(call("PUT", "schedule/\(dBaby)", ["med:tylenol": ["hours": 6, "remind": true], "med:vitamin d": ["hours": 24]]).status == 200, "a limit is kept per medicine")
for (k, v) in [("med:", ["hours": 6]), ("med:Tylenol", ["hours": 6]), ("med:a", 6), ("med:a", [:] as [String: Any]), ("med:a", ["hours": "6"]), ("med:a", ["hours": 0]),
               ("med:a", ["hours": 337]), ("med:a", ["hours": 6, "remind": 1])] as [(String, Any)] {
    check(call("PUT", "schedule/\(dBaby)", [k: v]).status == 400, "a limit that makes no sense is refused")
}
check(call("PUT", "schedule/\(dBaby)", Dictionary(uniqueKeysWithValues: (0..<101).map { ("med:m\($0)", ["hours": 6]) })).status == 400, "and so are far too many")
let nowDate = Date(timeIntervalSince1970: Double(now) / 1000)
var due = LocalAPI.medicineReminders(dState(), after: nowDate)
check(due.count == 1 && due[0].name == "TYLENOL" && abs(due[0].at.timeIntervalSince(nowDate) - 4 * 3600) < 1, "a reminder is timed from the last dose, only for a medicine that has it on")
do {
    // home, then three time zones east: "6h passed" must not come 3 hours early
    let home = NSTimeZone.default
    NSTimeZone.default = TimeZone(identifier: "America/Los_Angeles")!
    let real = Date()
    _ = call("PUT", "schedule/\(dBaby)", ["med:tylenol": ["hours": 6, "remind": true]])
    let all = Reminders.build(state: dState(), plan: Reminders.Plan(), now: real)
    NSTimeZone.default = TimeZone(identifier: "America/New_York")!
    let med = all.first { $0.identifier == "bt.med-\(dBaby)-tylenol" }
    let fires = (med?.trigger as? UNTimeIntervalNotificationTrigger)?.nextTriggerDate() ?? (med?.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate()
    check(fires.map { abs($0.timeIntervalSince(real) - 4 * 3600) < 60 } == true, "a medicine reminder keeps its hours when the phone changes time zone")
    check(all.first { $0.identifier.hasPrefix("bt.bath") }?.trigger is UNCalendarNotificationTrigger, "bath time stays a time of day")
    NSTimeZone.default = home

    // another child is open in the app
    let other = (call("POST", "babies", ["name": "Eve"]).body as! [String: Any])["id"] as! Int64
    let open = call("GET", "state?baby_id=\(other)").body as! [String: Any]
    check(Reminders.otherChildren(open) == [Int(dBaby)] && !Reminders.otherChildren(dState()).contains(Int(dBaby)), "the children with a medicine reminder that are not open are found")
    let meds = Reminders.build(state: open, others: [dState()], plan: Reminders.Plan(), now: Date()).filter { $0.identifier.hasPrefix("bt.med-") }
    check(meds.count == 1 && meds[0].identifier == "bt.med-\(dBaby)-tylenol" && meds[0].content.body.contains("for Dot"), "a medicine reminder also comes for a child that is not open, with that child's name")
    _ = call("DELETE", "babies/\(other)?confirm=eve")
}
_ = dose("Tylenol", now - 60_000)
due = LocalAPI.medicineReminders(dState(), after: nowDate)
check(due.count == 1 && abs(due[0].at.timeIntervalSince(nowDate) - (6 * 3600 - 60)) < 1, "a newer dose moves it")
check(LocalAPI.medicineReminders(dState(), after: nowDate.addingTimeInterval(7 * 3600)).isEmpty, "none once it has passed")
check(LocalAPI.medicineReminders(["babies": 5, "medicines": [["key": 1]]], after: nowDate).isEmpty && LocalAPI.medicineReminders([:], after: nowDate).isEmpty, "nor from an older server's answer")
try! a.setShared("baby-\(dBaby)", owner: "someone", writable: true, addOnly: true)
check(call("PUT", "schedule/\(dBaby)", ["med:tylenol": NSNull()]).status == 403, "add only can't change a limit")
try! LocalStore.shared.run("DELETE FROM sync_zones WHERE zone = ?", ["baby-\(dBaby)"])
check(call("PUT", "schedule/\(dBaby)", ["med:tylenol": NSNull()]).status == 200 && LocalAPI.medicineReminders(dState(), after: nowDate).isEmpty, "a limit that is removed reminds no more")
AppMode.syncedAt = nowDate
check((dState()["synced_at"] as? Int64).map { abs($0 - now) < 2 } == true, "the screens are told when iCloud last answered")
AppMode.syncedAt = nil
check(dState()["synced_at"] as? Int64 == 0, "or that it never has")
_ = call("DELETE", "babies/\(dBaby)?confirm=dot")

// ---------- vaccines and milestones ----------
let vBaby = (call("POST", "babies", ["name": "Vi"]).body as! [String: Any])["id"] as! Int64
func record(_ type: String, _ data: [String: Any]) -> LocalAPI.Reply { call("POST", "entries", ["baby_id": vBaby, "type": type, "start": now, "data": data]) }
let shot: [String: Any] = ["name": "MMR", "dose": "1st", "date": "2026-03-14", "provider": "Main St", "lot": "A1"]
r = record("vaccine", shot)
check(r.status == 201 && ((r.body as! [String: Any])["data"] as! NSDictionary).isEqual(shot) && record("milestone", ["name": "First smile", "date": "2026-03-14"]).status == 201, "a vaccine and a milestone are saved")
check((call("GET", "entries?baby_id=\(vBaby)&from=0&type=vaccine").body as! [Any]).count == 1, "and listed by kind, from any time")
for (type, bad) in [("vaccine", ["name": 5]), ("vaccine", ["lot": ["a"]]), ("vaccine", ["date": "14/3/2026"]), ("milestone", ["date": 20260314]), ("milestone", ["name": String(repeating: "x", count: 201)])] as [(String, [String: Any])] {
    check(record(type, bad).status == 400, "details that make no sense are refused")
}
_ = call("DELETE", "babies/\(vBaby)?confirm=vi")

// ---------- the widget's view of the database ----------
let widget = LocalStore(url: URL(fileURLWithPath: LocalStore.fileURL.path + ".x"), readOnly: true)
check(((try? widget.one("SELECT COUNT(*) AS n FROM entries"))??["n"] as? Int64) == kept && (try? widget.run("DELETE FROM entries")) == nil
      && count(xdb, "entries") == kept, "the widget can read the log but not change it")
let missing = LocalStore(url: URL(fileURLWithPath: LocalStore.fileURL.path + ".none"), readOnly: true)
check((try? missing.query("SELECT 1")) == nil && !FileManager.default.fileExists(atPath: LocalStore.fileURL.path + ".none"), "and makes no database of its own when there is none")

quickLogChecks()

// ---------- settings changed here while a change from iCloud is stored ----------
do {
    let kid = (call("POST", "babies", ["name": "Wren"]).body as! [String: Any])["id"] as! Int64
    let store = LocalStore.shared
    func settings() -> [String: Any] {
        ((call("GET", "state?baby_id=\(kid)").body as! [String: Any])["babies"] as! [[String: Any]]).first { $0["id"] as? Int64 == kid }!["settings"] as! [String: Any]
    }
    /// Both at the same moment, many times; how often one of the two was lost.
    func lost(_ times: Int, _ here: @escaping (Int) -> Void, _ iCloud: @escaping (Int) -> Void, _ kept: (Int) -> Bool) -> Int {
        (0..<times).filter { i in
            DispatchQueue.concurrentPerform(iterations: 2) { $0 == 0 ? here(i) : iCloud(i) }
            return !kept(i)
        }.count
    }
    func theirs(_ key: String, _ value: Int) { try! store.run("UPDATE babies SET settings = json_set(settings, ?, ?) WHERE id = ?", ["$.\(key)", value, kid]) }

    var n = lost(300, { _ = LocalAPI.handle(method: "PUT", path: "schedule/\(kid)", body: ["med:iron": ["hours": $0 + 1, "remind": true] as [String: Any]]) },
                 { theirs("rinsed_at", $0 + 1) },
                 { ((settings()["med:iron"] as? [String: Any])?["hours"] as? NSNumber)?.intValue == $0 + 1 && (settings()["rinsed_at"] as? NSNumber)?.intValue == $0 + 1 })
    check(n == 0, "a medicine limit set here and a change from iCloud are both kept (\(n) of 300 were not)")

    _ = call("PUT", "prefs", ["volume": "oz"])
    n = lost(300, { _ = LocalAPI.handle(method: "PUT", path: "prefs", body: ["formula_kcal_oz": 10 + $0 % 20]) },
             { try! store.run("UPDATE settings SET value = json_set(value, '$.breastmilk_kcal_oz', ?) WHERE key = 'prefs'", [10 + $0 % 20]) },
             { i in let p = try! LocalAPI.prefs(); return ["formula_kcal_oz", "breastmilk_kcal_oz"].allSatisfy { (p[$0] as? NSNumber)?.intValue == 10 + i % 20 } })
    check(n == 0, "so are a preference and one from iCloud (\(n) of 300 were not)")

    _ = call("PUT", "prefs", ["pet_name": "Rex", "pet_time": "07:00"])
    n = lost(300, { try! LocalAPI.setPetShared($0 % 2 == 0, babyID: kid) }, { theirs("rinsed_at", $0 + 1) },
             { (settings()["rinsed_at"] as? NSNumber)?.intValue == $0 + 1 && (settings()["pet"] != nil) == ($0 % 2 == 0) })
    check(n == 0, "and sharing the pet reminder loses nothing (\(n) of 300 did)")
    try! LocalAPI.setPetShared(true, babyID: kid)
    n = lost(300, { _ = LocalAPI.handle(method: "PUT", path: "prefs", body: ["pet_fed_at": now - 1000 + Int64($0)]) }, { theirs("rinsed_at", $0 + 1) },
             { (settings()["rinsed_at"] as? NSNumber)?.intValue == $0 + 1 && ((settings()["pet"] as? [String: Any])?["pet_fed_at"] as? NSNumber)?.int64Value == now - 1000 + Int64($0) })
    check(n == 0, "nor does marking a shared pet fed (\(n) of 300 did)")
    try! LocalAPI.setPetShared(false, babyID: kid)
    _ = call("PUT", "prefs", ["pet_name": "", "pet_time": ""])
    _ = call("DELETE", "babies/\(kid)?confirm=wren")
}

// ---------- asking for notifications ----------
do {
    let own = UserDefaults.standard, keys = ["notify.allowed"] + Reminders.Kind.allCases.map { "notify.\($0.rawValue)" }
    func clean() { keys.forEach { own.removeObject(forKey: $0) } }
    var allowed = "ask", answer = "granted", asked = 0, seen = true
    Reminders.status = { allowed }
    Reminders.question = { asked += 1; allowed = answer }
    Reminders.onScreen = { seen }
    func wait(_ work: @escaping () async -> Void) { let done = DispatchSemaphore(value: 0); Task.detached { await work(); done.signal() }; done.wait() }
    func opens(medicine: Bool = false) -> Int { asked = 0; wait { _ = await Reminders.askAgain(medicine: medicine) }; return asked }

    clean()
    check(opens() == 0, "opening the app the first time asks nothing")
    check(opens(medicine: true) == 1 && allowed == "granted", "a medicine reminder that someone else switched on asks")
    allowed = "ask" // a new iPhone: the switches came along, what iOS allows did not
    seen = false
    check(opens() == 0 && opens(medicine: true) == 0, "but never while the app is not on screen")
    seen = true
    check(opens() == 1, "on a new iPhone, someone who had allowed notifications is asked again")
    allowed = "ask"; answer = "denied"
    check(opens() == 1 && opens() == 0 && opens(medicine: true) == 0, "and after a no, not once more")
    clean(); allowed = "ask"; answer = "granted"
    Reminders.set(.feed, on: true)
    check(opens() == 1, "so is someone who had switched a reminder on")
    clean(); allowed = "ask"
    Reminders.Kind.allCases.forEach { Reminders.set($0, on: false) }
    check(opens() == 0, "with every reminder off, opening asks nothing")
    asked = 0
    wait { await Reminders.requestPermission() }
    check(asked == 1 && allowed == "granted", "but Allow in Settings always does")
    allowed = "ask"
    check(opens() == 0, "nor does a new iPhone when every reminder is off")
    clean()
}

// ---------- iCloud switched off ----------
do {
    let own = UserDefaults.standard
    defer { ["cloudOn", "cloudCatchUp"].forEach { own.removeObject(forKey: $0) } }
    own.removeObject(forKey: "cloudOn")
    check(AppMode.cloudOn, "iCloud is on unless someone switches it off")
    let mine = newChild("Mine"), theirs = newChild("Theirs")
    let sync = SyncStore(db: .shared)
    try! sync.setShared("baby-\(theirs)", owner: "them", writable: true)
    let before = (call("POST", "entries", ["baby_id": theirs, "type": "note", "start": now, "note": "before"]).body as! [String: Any])["id"] as! Int64
    AppMode.cloudOn = false
    let state = call("GET", "state?baby_id=\(theirs)").body as! [String: Any]
    func kid(_ id: Int64) -> [String: Any] { (state["babies"] as! [[String: Any]]).first { $0["id"] as? Int64 == id }! }
    check(state["cloud"] as? Bool == false && kid(theirs)["readonly"] as? Bool == true && kid(mine)["readonly"] == nil, "off: the screens are told, and only a log shared with this person is view only")
    let no = call("POST", "entries", ["baby_id": theirs, "type": "note", "start": now])
    check(no.status == 403 && ((no.body as! [String: Any])["error"] as! String).hasPrefix("iCloud is off"), "off: adding to it is refused, and says why")
    check(call("PUT", "entries/\(before)", ["note": "x"]).status == 403 && call("DELETE", "entries/\(before)").status == 403
          && call("PUT", "schedule/\(theirs)", ["naps": 2]).status == 403 && note(before) == "before", "nor can anything in it be changed")
    let waiting = sync.waiting
    let own1 = addNote(mine, now, "while off")
    check(sync.waiting == waiting + 1 && note(own1) == "while off", "off: a child of one's own is logged as ever, and the change waits for iCloud")
    AppMode.cloudOn = true
    check(call("PUT", "entries/\(before)", ["note": "after"]).status == 200, "on again: the shared log can be changed as before")

    // a new phone: nothing waits for iCloud before the first child, so switching it off then sends nothing
    let (_, new) = phone("new")
    check(new.waiting == 0 && (try! new.pending().saves.isEmpty) && new.neverSynced, "before the first child nothing waits to be sent to iCloud")

    // a phone with iCloud off for a while, and one that went on
    let (adb, a) = phone("off"), (bdb, b) = phone("on")
    try! adb.run("INSERT INTO babies (id, name, created_at) VALUES (6, 'Ada', 1)")
    for (id, text) in [(60, "one"), (61, "two"), (62, "three")] {
        try! adb.run("INSERT INTO entries (id, baby_id, type, start, end, data, note, created_at, updated_at) VALUES (?, 6, 'note', ?, ?, '{}', ?, 1, 1)", [id, now, now, text])
    }
    try! b.apply(push(a), deletions: [])
    // off: nothing is uploaded or applied on this one
    try! adb.run("INSERT INTO entries (id, baby_id, type, start, end, data, note, created_at, updated_at) VALUES (63, 6, 'note', ?, ?, '{}', 'here', ?, ?)", [now, now, now, now])
    try! adb.run("UPDATE entries SET note = 'one, here' WHERE id = 60")
    try! adb.run("UPDATE entries SET deleted_at = ? WHERE id = 62", [now])
    try! bdb.run("INSERT INTO entries (id, baby_id, type, start, end, data, note, created_at, updated_at) VALUES (64, 6, 'note', ?, ?, '{}', 'there', ?, ?)", [now, now, now, now])
    try! bdb.run("UPDATE entries SET start = ? WHERE id = 60", [now - 5000])
    let there = push(b)
    // on again: iCloud's changes come down, this phone's go up
    try! a.apply(there, deletions: [])
    try! b.apply(push(a), deletions: [])
    for (db, name) in [(adb, "the phone that was off"), (bdb, "the other")] {
        let all = try! db.query("SELECT id FROM entries ORDER BY id").map { $0["id"] as! Int64 }
        check(all == [60, 61, 62, 63, 64] && row(db, "entries", 60)!["note"] as? String == "one, here" && row(db, "entries", 60)!["start"] as? Int64 == now - 5000
              && row(db, "entries", 62)!["deleted_at"] as? Int64 == now, "after switching it on again nothing is lost or doubled, on \(name)")
    }
    check(a.waiting == 0 && b.waiting == 0, "and nothing is left to send")
    // the child was removed from iCloud meanwhile: the log here is sent again instead of going too
    try! a.reupload(zone: "baby-6")
    check(keptCount(adb) == 4 && (try! a.pending().saves.count) == 6, "a log that iCloud no longer has is kept and sent again, all of it")
}

print(fails == 0 ? "ALL PASSED" : "\(fails) FAILED")
exit(fails == 0 ? 0 : 1)
