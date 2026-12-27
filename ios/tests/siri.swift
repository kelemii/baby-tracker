import Foundation
#if canImport(JavaScriptCore)
import JavaScriptCore
#endif

/// Siri, Shortcuts and the Live Activity (Shared/QuickLog.swift): what they log,
/// what they refuse, and that they stop and switch timers as the screens do.
func quickLogChecks() {
    AppMode.isLocal = true
    AppMode.userID = "me"

    /// Runs one of QuickLog's async calls here and now.
    func run<T>(_ body: @escaping () async throws -> T) -> Result<T, Error> {
        let done = DispatchSemaphore(value: 0)
        var out: Result<T, Error>!
        Task.detached {
            do { out = .success(try await body()) } catch { out = .failure(error) }
            done.signal()
        }
        done.wait()
        return out
    }
    func said(_ r: Result<String, Error>) -> String { (try? r.get()) ?? "" }
    func refused(_ r: Result<String, Error>, _ part: String) -> Bool {
        if case .failure(let e) = r { return e.localizedDescription.contains(part) }
        return false
    }
    func newChild(_ name: String) -> Int64 { (call("POST", "babies", ["name": name]).body as! [String: Any])["id"] as! Int64 }
    func child(_ id: Int64) -> QuickLog.Child { try! run { try await QuickLog.children() }.get().first { $0.id == id }! }
    func state(_ id: Int64) -> [String: Any] { call("GET", "state?baby_id=\(id)").body as! [String: Any] }
    func active(_ id: Int64) -> [[String: Any]] { state(id)["active"] as! [[String: Any]] }
    func last(_ id: Int64, _ type: String) -> [String: Any] { (state(id)["last"] as! [String: Any])[type] as? [String: Any] ?? [:] }

    let q = newChild("Quinn"), q2 = newChild("Remy")
    let kid = child(q)
    check(kid.nursing && kid.pumping, "Siri: a child's switches are on when nothing is stored")

    var r = run { try await QuickLog.bottle(kid, amount: 4, unit: "oz", contents: "formula") }
    let bottle = last(q, "bottle")["data"] as? [String: Any]
    check(said(r) == "Logged 4 oz of formula for Quinn." && abs((bottle?["amount"] as? Double ?? 0) - 118.294) < 0.001
          && QuickLog.lastContents(state(q)) == "formula", "Siri: a bottle in ounces is stored in mL")
    r = run { try await QuickLog.bottle(kid, amount: 90.5, unit: "ml", contents: "breastmilk") }
    check(said(r).contains("90.5 ml of milk") && (last(q, "bottle")["data"] as? [String: Any])?["amount"] as? Double == 90.5, "Siri: and in mL")
    for bad in [0, -1, 500, Double.infinity, .nan] {
        check(refused(run { try await QuickLog.bottle(kid, amount: bad, unit: "oz", contents: "formula") }, "doesn't look right"), "Siri: an amount of \(bad) is refused")
    }
    r = run { try await QuickLog.diaper(kid, kind: "mixed") }
    check(said(r).contains("wet and dirty") && (last(q, "diaper")["data"] as? [String: Any])?["kind"] as? String == "mixed", "Siri: a diaper")
    r = run { try await QuickLog.pumping(kid, amount: 3, unit: "oz") }
    check(said(r).contains("3 oz pumped") && !last(q, "pumping").isEmpty, "Siri: pumping")

    // sleep
    r = run { try await QuickLog.startSleep(kid) }
    check(said(r).hasPrefix("Started sleep") && active(q).count == 1, "Siri: starts a sleep")
    check(refused(run { try await QuickLog.startSleep(kid) }, "already asleep") && active(q).count == 1, "Siri: but not a second one")
    _ = run { try await QuickLog.startSleep(child(q2)) }
    check((try? run { try await QuickLog.running() }.get().map(\.child.name).sorted()) == ["Quinn", "Remy"], "Siri: finds the timers of every child")
    let sleeping = try! run { try await QuickLog.running() }.get().first { $0.child.id == q }!
    r = run { try await QuickLog.stop(sleeping) }
    check(said(r).contains("Quinn slept") && active(q).isEmpty && active(q2).count == 1, "Siri: stops the sleep of that child only")
    check(refused(run { try await QuickLog.stop(sleeping) }, "already stopped"), "a Stop button left on the Lock Screen does nothing twice")

    // nursing, and the switches
    r = run { try await QuickLog.nurse(kid, side: "left") }
    check(said(r).hasPrefix("Started nursing on the left") && active(q).count == 1, "Siri: starts nursing")
    check(said(run { try await QuickLog.nurse(kid, side: "left") }).contains("already nursing") && active(q).count == 1, "Siri: asking again changes nothing")
    check(said(run { try await QuickLog.nurse(kid, side: "right") }).contains("now on the right") && active(q).count == 1, "Siri: the other side goes on in the same entry")
    _ = call("PUT", "schedule/\(q)", ["nursing": false, "pumping": false])
    let off = child(q)
    check(!off.nursing && !off.pumping, "Siri: sees that the switches are off")
    check(refused(run { try await QuickLog.pumping(off, amount: 3, unit: "oz") }, "switched off for Quinn"), "Siri: no pumping when it is switched off")
    let id = QuickLog.int(active(q)[0]["id"])!
    let changed = try? run { try await QuickLog.nurse(id, child: off, side: "right", pause: true) }.get()
    check(changed == true && QuickLog.timerState(active(q)[0], now: now).phase == "paused", "a nursing that runs can still be paused after that")
    let nursing = try! run { try await QuickLog.find(id) }.get()
    check(said(run { try await QuickLog.stop(nursing) }).contains("nursed") && active(q).isEmpty, "and stopped")
    check(refused(run { try await QuickLog.nurse(off, side: "left") }, "switched off for Quinn") && active(q).isEmpty, "Siri: but no new one is started")

    // someone changes the entry while a button is being answered
    _ = call("PUT", "schedule/\(q)", ["nursing": NSNull()])
    _ = run { try await QuickLog.startSleep(kid) }
    let shared = QuickLog.int(active(q)[0]["id"])!
    try! LocalStore.shared.run("INSERT OR REPLACE INTO sync_zones (zone, owner, writable, addonly) VALUES (?, 'mum', 1, 1)", ["baby-\(q)"])
    try! LocalStore.shared.run("UPDATE entries SET author = 'mum' WHERE id = ?", [shared])
    let theirs = try! run { try await QuickLog.find(shared) }.get()
    check(said(run { try await QuickLog.stop(theirs) }).hasPrefix("Stopped"), "with add-only access a sleep someone else started can be stopped")
    try! LocalStore.shared.run("UPDATE sync_zones SET writable = 0 WHERE zone = ?", ["baby-\(q)"])
    check(refused(run { try await QuickLog.diaper(kid, kind: "wet") }, "view this log"), "with view-only access Siri logs nothing")
    try! LocalStore.shared.run("DELETE FROM sync_zones WHERE zone = ?", ["baby-\(q)"])

    // the page, Siri and a Live Activity button can all write at the same moment
    let q4 = newChild("Ash"), ash = child(q4)
    var both = 0, twice = 0
    for i in 0..<200 {
        let e = call("POST", "entries", ["baby_id": q4, "type": "note", "start": now, "note": "n"]).body as! [String: Any]
        let lock = NSLock()
        var saves = 0
        DispatchQueue.concurrentPerform(iterations: 2) { n in
            let r = LocalAPI.handle(method: "PUT", path: "entries/\(e["id"]!)", body: ["note": "\(i) \(n)", "seen": e["updated_at"]!])
            if r.status == 200 { lock.lock(); saves += 1; lock.unlock() }
        }
        if saves != 1 { both += 1 }
    }
    check(both == 0, "of two saves from the same version only one is taken (\(both) of 200 were not)")
    for i in 0..<100 {
        let group = DispatchGroup()
        for _ in 0..<2 {
            group.enter()
            Task.detached {
                _ = i % 2 == 0 ? try? await QuickLog.startSleep(ash) : try? await QuickLog.nurse(ash, side: "left")
                group.leave()
            }
        }
        group.wait()
        if active(q4).count != 1 { twice += 1 }
        for e in active(q4) { _ = call("DELETE", "entries/\(e["id"]!)") }
    }
    // the buttons on a Live Activity that shows something old
    var refreshed = 0
    QuickLog.saved = { refreshed += 1 }
    func failed(_ r: Result<Void, Error>) -> Bool { if case .failure = r { return true }; return false }
    _ = run { try await QuickLog.nurse(ash, side: "right") }
    let feeding = QuickLog.int(active(q4)[0]["id"])!
    refreshed = 0
    check(!failed(run { try await QuickLog.sideButton(feeding, side: "left", pause: true) }) && refreshed == 1
          && QuickLog.timerState(active(q4)[0], now: QuickLog.ms(Date())).phase == "right", "Pause left does not pause the right side, and shows what is so now")
    check(!failed(run { try await QuickLog.sideButton(feeding, side: "right", pause: false) }) && refreshed == 2, "a side that is in use already only refreshes it")
    check(!failed(run { try await QuickLog.sideButton(feeding, side: "right", pause: true) }) && refreshed == 3
          && QuickLog.timerState(active(q4)[0], now: QuickLog.ms(Date())).phase == "paused", "Pause right pauses, and refreshes once")
    check(!failed(run { try await QuickLog.stopButton(feeding) }) && refreshed == 4 && active(q4).isEmpty, "Stop stops, and refreshes once")
    check(failed(run { try await QuickLog.stopButton(feeding) }) && failed(run { try await QuickLog.sideButton(feeding, side: "left", pause: false) }) && refreshed == 6,
          "a button for a timer that was stopped elsewhere fails, and still refreshes")
    // Awake and Back asleep, on a sleep
    _ = run { try await QuickLog.startSleep(ash) }
    let asleep = QuickLog.int(active(q4)[0]["id"])!
    func phase() -> String { QuickLog.timerState(active(q4)[0], now: QuickLog.ms(Date())).phase }
    func wakes() -> Int { ((active(q4)[0]["data"] as? [String: Any])?["wakes"] as? [Any])?.count ?? 0 }
    refreshed = 0
    check(!failed(run { try await QuickLog.wakeButton(asleep, awake: true) }) && phase() == "awake" && wakes() == 1 && refreshed == 1, "Awake logs a night wake, and the sleep goes on")
    check(!failed(run { try await QuickLog.wakeButton(asleep, awake: true) }) && phase() == "awake" && wakes() == 1 && refreshed == 2, "a second tap on Awake only refreshes")
    check(!failed(run { try await QuickLog.wakeButton(asleep, awake: false) }) && phase() == "asleep" && wakes() == 1 && refreshed == 3, "Back asleep ends the wake")
    check(!failed(run { try await QuickLog.wakeButton(asleep, awake: false) }) && phase() == "asleep" && refreshed == 4, "and a second tap on it only refreshes")
    // both parents tap at the same moment
    var rounds = 0
    for _ in 0..<50 {
        for awake in [true, false] {
            DispatchQueue.concurrentPerform(iterations: 2) { _ in _ = run { try await QuickLog.wakeButton(asleep, awake: awake) } }
        }
        rounds += 1
    }
    check(phase() == "asleep" && wakes() == 1 + rounds, "two phones tapping at once log one wake (\(wakes() - 1) for \(rounds))")
    _ = run { try await QuickLog.stop(all: try await QuickLog.running().filter { $0.id == asleep }) }
    refreshed = 0
    check(failed(run { try await QuickLog.wakeButton(asleep, awake: true) }) && refreshed == 1 && active(q4).isEmpty, "Awake on a sleep that was stopped elsewhere fails, refreshes, and does not start it again")
    QuickLog.saved = nil
    // two phones each started a sleep
    for m in [30, 10] as [Int64] { _ = call("POST", "entries", ["baby_id": q4, "type": "sleep", "start": now - m * 60_000]) }
    let two = try! run { try await QuickLog.running() }.get().filter { $0.child.id == q4 }
    let end = said(run { try await QuickLog.stop(all: two) })
    check(two.count == 2 && active(q4).isEmpty && end.contains("30 minutes") && end.contains("2 sleep timers"), "Siri: Stop sleep leaves no second one running, and says so: " + end)
    func told(_ status: Int, _ method: String, server: Bool) -> String { do { _ = try QuickLog.answer(status, nil, method, server: server); return "" } catch { return error.localizedDescription } }
    check(told(500, "POST", server: false).contains("Unlock") && told(502, "POST", server: true).contains("Your server answered with an error (502). Check")
          && told(500, "GET", server: true).contains("nothing was logged"), "a server's error is not blamed on a locked iPhone")
    check(twice == 0, "two starts at once make one timer (\(twice) of 100 did not)")

    // vaccines, milestones and medicine limits live in the same log and the same settings
    let q3 = newChild("Sky")
    for (type, data) in [("vaccine", ["name": "MMR", "date": "2026-12-01"]), ("milestone", ["name": "First step", "date": "2026-12-02"]), ("medicine", ["name": "Vitamin D", "dose": "1 drop"])] {
        check(call("POST", "entries", ["baby_id": q3, "type": type, "start": now - 60_000, "end": now - 60_000, "data": data]).status == 201, "a \(type) is logged")
    }
    _ = call("POST", "entries", ["baby_id": q3, "type": "tummy", "start": now - 60_000])
    check(active(q3).count == 1 && (try? run { try await QuickLog.running() }.get().contains { $0.child.id == q3 }) == false, "Live Activity: only sleep and nursing count as its timers")
    _ = call("PUT", "schedule/\(q3)", ["med:vitamin d": ["hours": 24, "remind": true] as [String: Any], "pumping": false])
    let sky = child(q3)
    check(sky.nursing && !sky.pumping, "Siri: reads the switches next to a medicine limit")
    check(said(run { try await QuickLog.startSleep(sky) }).hasPrefix("Started sleep") && active(q3).count == 2, "Siri: starts a sleep next to them")
    _ = run { try await QuickLog.stop(try await QuickLog.running().first { $0.child.id == q3 }!) }
    let kept = (state(q3)["babies"] as! [[String: Any]]).first { $0["id"] as? Int64 == q3 }?["settings"] as? [String: Any]
    check(kept?["med:vitamin d"] != nil && active(q3).count == 1, "Siri: and leaves the limit and the other timer alone")

    let noon = Date(timeIntervalSince1970: 1_800_000_000)
    check([0, 61, 3_600, 8_040, 90_000].map { Since.spoken(from: noon, to: noon.addingTimeInterval($0)) } == ["just now", "1 minute ago", "1 hour ago", "2 hours 14 minutes ago", "1 day 1 hour ago"]
          && Since.spoken(from: nil, to: noon) == "none yet" && Since.spoken(from: noon, to: noon, ago: false) == "less than a minute", "the widget's times are read out in words")

    // what a Live Activity shows
    let t0: Int64 = 1_800_000_000_000, min: Int64 = 60_000
    func at(_ m: Int64) -> Int64 { t0 + m * min }
    func turn(_ side: Any, _ a: Int64, _ b: Int64?) -> [String: Any] { ["side": side, "start": at(a), "end": b.map(at) ?? NSNull() as Any] }
    func entry(_ type: String, _ key: String, _ list: [Any]) -> [String: Any] {
        ["id": Int64(7), "type": type, "start": t0, "end": NSNull(), "data": [key: list, "kept": "yes"]]
    }
    var s = QuickLog.timerState(entry("nursing", "turns", [turn("left", 0, 5), turn("right", 8, nil)]), now: at(10))
    check(s.phase == "right" && s.since == Date(timeIntervalSince1970: Double(at(3)) / 1000) && s.paused == nil, "Live Activity: the clock leaves pauses out")
    s = QuickLog.timerState(entry("nursing", "turns", [turn("left", 0, 5)]), now: at(10))
    check(s.phase == "paused" && s.paused == 300, "Live Activity: and stands still while paused")
    let night = entry("sleep", "wakes", [["start": at(20), "end": at(30)], ["start": at(60), "end": NSNull()]])
    s = QuickLog.timerState(night, now: at(70))
    check(s.phase == "awake" && s.since == Date(timeIntervalSince1970: Double(at(60)) / 1000), "Live Activity: a night wake counts from the wake")
    check(QuickLog.asleep(night, now: at(70)) == 50 * min && QuickLog.length(65 * min) == "1 hour 5 minutes", "the time asleep leaves wakes out")

    // which sleeps get one, and when it is started again
    func hour(_ h: Int, _ m: Int = 0) -> [String: Any] {
        ["type": "sleep", "start": QuickLog.ms(Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 2, hour: h, minute: m))!)]
    }
    let ownKeys = ["sleep", "nursing", "from", "until"].map { "lockScreen.\($0)" }
    ownKeys.forEach { UserDefaults.standard.removeObject(forKey: $0) }
    let nursed: [String: Any] = ["type": "nursing", "start": hour(13)["start"]!]
    check([19, 23, 0, 5].allSatisfy { QuickLog.onLockScreen(hour($0)) } && ![6, 13].contains { QuickLog.onLockScreen(hour($0)) } && !QuickLog.onLockScreen(hour(18, 59))
          && QuickLog.onLockScreen(nursed), "Live Activity: unless changed, for a sleep from 7 PM to 6 AM, and any nursing")
    func set(_ change: [String: Any]) { var s = AppMode.lockScreen; s.update(from: change); AppMode.lockScreen = s }
    set(["from": "18:30"])
    check(QuickLog.onLockScreen(hour(18, 30)) && !QuickLog.onLockScreen(hour(18, 29)) && QuickLog.onLockScreen(hour(5, 59)) && !QuickLog.onLockScreen(hour(6)), "Live Activity: from the time that was set, to the minute, past midnight")
    set(["from": "12:00", "until": "15:15"])
    check(QuickLog.onLockScreen(hour(12)) && QuickLog.onLockScreen(hour(15, 14)) && ![11, 16, 23, 0].contains { QuickLog.onLockScreen(hour($0)) }, "Live Activity: or within one day")
    set(["until": "12:00"])
    check((0..<24).allSatisfy { QuickLog.onLockScreen(hour($0)) }, "Live Activity: the same time twice is the whole day")
    set(["from": "", "until": "25:00", "sleep": "no"])
    check(AppMode.lockScreen == LockScreen(sleep: true, nursing: true, from: 720, until: 720), "Live Activity: what makes no sense changes nothing")
    set(["sleep": false])
    check(!(0..<24).contains { QuickLog.onLockScreen(hour($0)) } && QuickLog.onLockScreen(nursed), "Live Activity: no sleep when that is off, nursing still")
    set(["sleep": true, "nursing": false, "from": "00:00"])
    check(!QuickLog.onLockScreen(nursed) && QuickLog.onLockScreen(hour(11)) && !QuickLog.onLockScreen(hour(12)), "Live Activity: and the other way round")
    check(AppMode.lockScreen.forPage as NSDictionary == ["sleep": true, "nursing": false, "from": "00:00", "until": "12:00"], "Live Activity: the page is told what is set")
    ownKeys.forEach { UserDefaults.standard.removeObject(forKey: $0) }
    func again(_ hours: Double?, there: Bool) -> Bool { QuickLog.renews(began: hours.map { noon.addingTimeInterval(-$0 * 3600) }, there: there, now: noon) }
    check(!again(0.5, there: true) && again(1, there: true) && again(8.5, there: true) && again(nil, there: true), "Live Activity: a tap or opening the app starts it again after an hour")
    check(!again(2, there: false) && !again(7.9, there: false) && again(8, there: false), "Live Activity: one swiped away stays away; one iOS ended comes back")

    #if canImport(JavaScriptCore)
    // the same entries through the screens' own code
    let js = JSContext()!
    var broken: String?
    js.exceptionHandler = { _, e in broken = e?.toString() }
    let web = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../baby_tracker/app/static")
    js.evaluateScript("""
        var sent, NOW; Date.now = () => NOW;
        const MIN = 60000, toast = () => {}, say = () => {}, fmtDur = () => '', cap1 = (s) => s;
        const ownKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
        const onLatest = (e, f) => f(e), save = async (b) => { sent = b; return b; };
        """)
    for file in ["sleep.js", "nursing.js"] { js.evaluateScript(try! String(contentsOf: web.appendingPathComponent(file), encoding: .utf8)) }
    func same(_ e: [String: Any], _ script: String, _ mine: [String: Any]?) -> Bool {
        func text(_ o: [String: Any]) -> String { String(decoding: try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]), as: UTF8.self) }
        js.evaluateScript("sent = null; nurseTap = 0; NOW = \(at(70)); \(script.replacingOccurrences(of: "E", with: text(e)));")
        guard var theirs = js.evaluateScript("sent")?.toDictionary() as? [String: Any] else { return mine == nil && broken == nil }
        theirs.removeValue(forKey: "id")
        let a = text(theirs), b = mine.map(text) ?? "nothing"
        if a != b { print("     screens:", a, "\n     here:   ", b) }
        return a == b
    }
    let nursings: [[String: Any]] = [
        entry("nursing", "turns", [turn("left", 0, nil)]), entry("nursing", "turns", [turn("left", 0, 5), turn("right", 8, nil)]),
        entry("nursing", "turns", [turn("left", 0, 5)]), entry("nursing", "turns", []),
        entry("nursing", "turns", [turn("right", 6, nil), turn("left", 0, nil)]), // two phones each left one open
        entry("nursing", "turns", [turn(NSNull(), 0, 5), "junk", ["side": "left"], turn("up", 6, nil)]),
        entry("nursing", "turns", [["side": "left", "start": at(70) - 1000, "end": NSNull()]]), // a slip
    ]
    var ok = nursings.allSatisfy { same($0, "stopNursing(E)", QuickLog.stopChange($0, now: at(70))) }
    check(ok && broken == nil, "stopping a nursing stores what the screens store" + (broken.map { " (\($0))" } ?? ""))
    ok = nursings.allSatisfy { same($0, "nurseSide(E, 'right')", QuickLog.timerState($0, now: at(70)).phase == "right"
        ? QuickLog.nurseChange($0, side: nil, now: at(70)) : QuickLog.nurseChange($0, side: "right", now: at(70))) }
    check(ok && broken == nil, "and so do changing sides and pausing")
    let sleeps = [entry("sleep", "wakes", []), night, entry("sleep", "wakes", [["start": at(60), "end": NSNull()], ["start": at(20), "end": at(30)], ["end": at(3)]])]
    check(sleeps.allSatisfy { same($0, "markAwake(E)", QuickLog.wakeChange($0, awake: true, now: at(70)))
        && same($0, "markAsleep(E)", QuickLog.wakeChange($0, awake: false, now: at(70))) } && broken == nil, "and Awake and Back asleep")
    check(sleeps.allSatisfy { same($0, "stopSleep(E)", QuickLog.stopChange($0, now: at(70))) } && broken == nil, "and stopping a sleep")
    check(sleeps.allSatisfy { e in
        js.setObject(e, forKeyedSubscript: "e0" as NSString)
        return js.evaluateScript("NOW = \(at(70)); sleepStats(e0).asleep")?.toInt32() == Int32(QuickLog.asleep(e, now: at(70)))
    }, "and the time asleep is the same")
    #endif
}
