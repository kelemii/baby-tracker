import CloudKit
import Foundation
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
check(count(other, "babies") == 1 && count(other, "entries") == 2 && count(other, "appointments") == 1, "the other phone gets the child, entries and appointment")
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
check(p.deletes.map(\.recordName) == ["e\(sleep)"], "a delete is queued")
try! b.apply([], deletions: p.deletes)
check(count(other, "entries") == 1, "the delete reaches the other phone")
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
try! a.setShared("baby-\(copied)", owner: "someone", writable: false, addOnly: false)
check(call("PUT", "prefs", ["pet_fed_at": now]).status == 403, "view only can't mark it fed")
try! LocalStore.shared.run("DELETE FROM sync_zones")
try! LocalAPI.setPetShared(false, babyID: copied)
check(!(try! LocalAPI.isPetShared(copied)) && petPrefs()["pet_name"] as? String == "Rex", "unsharing keeps the owner's pet")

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

print(fails == 0 ? "ALL PASSED" : "\(fails) FAILED")
exit(fails == 0 ? 0 : 1)
