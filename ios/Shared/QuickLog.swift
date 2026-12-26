import Foundation

/// Logging without the screens: Siri, Shortcuts and the buttons on a Live
/// Activity. Everything goes through the same requests the screens make
/// (LocalAPI, or the paired server), so the same checks, sharing rules and sync
/// apply. How a sleep or a nursing is stopped follows static/sleep.js and
/// static/nursing.js: keep them in step.
enum QuickLog {
    /// Something the person has to be told; Siri reads it out.
    struct Problem: LocalizedError, CustomLocalizedStringResourceConvertible {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
        var localizedStringResource: LocalizedStringResource { "\(message)" }
    }

    /// Set by the app: what follows a save (widget, reminders, Live Activity, upload).
    static var saved: (() async -> Void)?

    // MARK: children

    struct Child: Equatable {
        let id: Int64
        let name: String
        /// The child's own switches (Settings, Edit baby). Not stored means on.
        let nursing: Bool, pumping: Bool

        init?(_ row: [String: Any]) {
            guard let id = QuickLog.int(row["id"]) else { return nil }
            let settings = row["settings"] as? [String: Any] ?? [:]
            self.id = id
            name = row["name"] as? String ?? "Baby"
            nursing = settings["nursing"] as? Bool != false
            pumping = settings["pumping"] as? Bool != false
        }
    }

    static func children() async throws -> [Child] { children(in: try await state()) }

    static func children(in state: [String: Any]) -> [Child] {
        (state["babies"] as? [[String: Any]] ?? []).compactMap(Child.init)
    }

    // MARK: logging one thing

    /// The unit bottles and pumping are shown in: "oz" or "ml".
    static func volumeUnit(_ state: [String: Any]) -> String {
        (state["prefs"] as? [String: Any])?["volume"] as? String == "ml" ? "ml" : "oz"
    }

    static func millilitres(_ amount: Double, _ unit: String) throws -> Double {
        let ml = unit == "ml" ? amount : amount * 29.5735
        guard ml.isFinite, ml > 0, ml <= 5000 else { throw Problem("That amount doesn't look right. Nothing was logged.") }
        return ml
    }

    static func amountText(_ amount: Double, _ unit: String) -> String {
        let r = (amount * 10).rounded() / 10
        return (r == r.rounded() ? String(Int(r)) : String(r)) + " " + unit
    }

    static func lastContents(_ state: [String: Any]) -> String? {
        let bottle = (state["last"] as? [String: Any])?["bottle"] as? [String: Any]
        let contents = (bottle?["data"] as? [String: Any])?["contents"] as? String
        return ["formula", "breastmilk", "mixed"].contains(contents ?? "") ? contents : nil
    }

    static func bottle(_ child: Child, amount: Double, unit: String, contents: String) async throws -> String {
        let ml = try millilitres(amount, unit)
        try await add(child, "feed", ["method": "bottle", "contents": contents, "amount": ml])
        let what = ["formula": "formula", "breastmilk": "milk", "mixed": "mixed milk"][contents] ?? "milk"
        return "Logged \(amountText(amount, unit)) of \(what) for \(child.name)."
    }

    static func diaper(_ child: Child, kind: String) async throws -> String {
        try await add(child, "diaper", ["kind": kind])
        let what = ["wet": "a wet diaper", "dirty": "a dirty diaper", "mixed": "a wet and dirty diaper", "dry": "a dry diaper"][kind] ?? "a diaper"
        return "Logged \(what) for \(child.name)."
    }

    static func pumping(_ child: Child, amount: Double, unit: String) async throws -> String {
        guard child.pumping else { throw off("Pumping", child) }
        try await add(child, "pumping", ["amount": try millilitres(amount, unit)])
        return "Logged \(amountText(amount, unit)) pumped for \(child.name)."
    }

    static func off(_ what: String, _ child: Child) -> Problem {
        Problem("\(what) is switched off for \(child.name). You can switch it on in Naplet's Settings, under Edit baby.")
    }

    private static func add(_ child: Child, _ type: String, _ data: [String: Any], running: Bool = false) async throws {
        let now = ms(Date())
        // `single`: refused (409) if one is running, also one started this very moment
        _ = try await send("POST", "entries", ["baby_id": child.id, "type": type, "start": now,
                                               "end": running ? NSNull() : now as Any, "data": data, "single": running])
        await saved?()
    }

    // MARK: timers

    /// A sleep or a nursing that is going on.
    struct Running {
        let entry: [String: Any]
        let child: Child
        var id: Int64 { QuickLog.int(entry["id"]) ?? 0 }
        var type: String { entry["type"] as? String ?? "" }
    }

    /// What a Live Activity shows. It holds moments, not durations, so it stays
    /// the same (and needs no update) until something really changes.
    struct TimerState: Codable, Hashable {
        /// asleep, awake (a night wake), left, right, nursing (side not noted), paused
        var phase: String
        /// The clock counts up from here...
        var since: Date
        /// ...unless it stands still: the seconds nursed so far.
        var paused: Double?
        var started: Date
    }

    /// The sleeps and nursings going on now, for every child.
    static func running() async throws -> [Running] {
        let first = try await state()
        let shown = int(first["baby_id"])
        var out: [Running] = []
        for child in children(in: first) {
            let state = child.id == shown ? first : try await self.state(child.id)
            out += running(in: state, child)
        }
        return out
    }

    static func running(in state: [String: Any], _ child: Child) -> [Running] {
        (state["active"] as? [[String: Any]] ?? [])
            .filter { ["sleep", "nursing"].contains($0["type"] as? String) && time($0["start"]) != nil && int($0["id"]) != nil }
            .map { Running(entry: $0, child: child) }
    }

    static func startSleep(_ child: Child) async throws -> String {
        if let on = running(in: try await state(child.id), child).first(where: { $0.type == "sleep" }) {
            throw Problem("\(child.name) is already asleep in the log, since \(clock(on.entry["start"])).")
        }
        do {
            try await add(child, "sleep", ["wakes": [Any]()], running: true)
        } catch let e as Refused where e.status == 409 {
            throw Problem("\(child.name) is already asleep in the log.")
        }
        return "Started sleep for \(child.name)."
    }

    /// Starts nursing on a side, or goes on with that side if a nursing is running.
    static func nurse(_ child: Child, side: String) async throws -> String {
        for attempt in 1...2 {
            if let on = running(in: try await state(child.id), child).first(where: { $0.type == "nursing" }) {
                let changed = try await nurse(on.id, child: child, side: side)
                return changed ? "\(child.name) is now on the \(side)." : "\(child.name) is already nursing on the \(side)."
            }
            guard child.nursing else { throw off("Nursing", child) }
            do {
                try await add(child, "nursing", ["turns": [["side": side, "start": ms(Date()), "end": NSNull()] as [String: Any]]], running: true)
                return "Started nursing on the \(side) for \(child.name)."
            } catch let e as Refused where e.status == 409 && attempt == 1 {
                continue // someone else started one just now: go on with that
            }
        }
        throw Problem("Someone else just changed this. Open Naplet to check.")
    }

    /// Changes the side of a running nursing, or pauses it if `pause` and that side
    /// is the one in use. False if it was that way already, so a second tap does nothing.
    @discardableResult
    static func nurse(_ id: Int64, child: Child, side: String, pause: Bool = false) async throws -> Bool {
        try await change(id, child) { pause ? pauseChange($0, side: side, now: ms(Date())) : nurseChange($0, side: side, now: ms(Date())) } != nil
    }

    /// Stops a sleep or a nursing, and says what was logged.
    static func stop(_ timer: Running) async throws -> String {
        let done = try await change(timer.id, timer.child) { stopChange($0, now: ms(Date())) } ?? timer.entry
        let end = int(done["end"]) ?? ms(Date()), start = int(done["start"]) ?? end
        guard timer.type == "nursing" else { return "Stopped. \(timer.child.name) slept \(length(asleep(done, now: end)))." }
        let turns = self.turns(done, now: end)
        return "Stopped. \(timer.child.name) nursed \(length(turns.isEmpty ? end - start : turns.reduce(0) { $0 + $1.end - $1.start }))."
    }

    /// Stops every one of them (two phones may each have started a sleep), so that
    /// none is left running unnoticed.
    static func stop(all timers: [Running]) async throws -> String {
        var said: [String] = [], failed: Error?
        for timer in timers {
            do { said.append(try await stop(timer)) } catch { failed = error }
        }
        guard let first = said.first else { throw failed ?? Problem("That timer was already stopped.") }
        let what = timers[0].type
        if failed != nil { throw Problem("One \(what) timer was stopped, but another may still be running. Open Naplet to check.") }
        return said.count == 1 ? first : first + " There were \(said.count) \(what) timers running, and all of them are stopped now. Check them in History."
    }

    /// The Stop button on a Live Activity.
    static func stopButton(_ id: Int64) async throws {
        try await button { _ = try await stop(try await find(id)); return true }
    }

    /// A side's button on a Live Activity. `pause`: the button showed that side in use.
    static func sideButton(_ id: Int64, side: String, pause: Bool) async throws {
        try await button { try await nurse(id, child: try await find(id).child, side: side, pause: pause) }
    }

    /// The button on the Live Activity of a sleep: awake (a night wake begins) or
    /// back asleep (it ends). The sleep itself goes on.
    static func wakeButton(_ id: Int64, awake: Bool) async throws {
        try await button {
            try await change(id, try await find(id).child) { wakeChange($0, awake: awake, now: ms(Date())) } != nil
        }
    }

    /// What is on the Lock Screen may be old. When a button there finds nothing to
    /// do, or fails, nothing is saved: then it still has to show what is so now.
    private static func button(_ work: () async throws -> Bool) async throws {
        do {
            if try await work() { return } // saving has refreshed it
        } catch {
            await saved?()
            throw error
        }
        await saved?()
    }

    /// For the buttons on a Live Activity, which know only the entry's number.
    static func find(_ id: Int64) async throws -> Running {
        guard let timer = try await running().first(where: { $0.id == id }) else { throw Problem("That timer was already stopped.") }
        return timer
    }

    /// Applies a change to the entry as it is now. If someone changed it in
    /// between, it is worked out again from their version.
    private static func change(_ id: Int64, _ child: Child, _ make: ([String: Any]) -> [String: Any]?) async throws -> [String: Any]? {
        for attempt in 1...3 {
            guard let entry = running(in: try await state(child.id), child).first(where: { $0.id == id })?.entry else {
                throw Problem("That timer was already stopped.")
            }
            guard var body = make(entry) else { return nil }
            if let seen = int(entry["updated_at"]) { body["seen"] = seen }
            do {
                let result = try await send("PUT", "entries/\(id)", body) as? [String: Any]
                await saved?()
                return result
            } catch let e as Refused where e.status == 409 && attempt < 3 {
                continue
            }
        }
        return nil
    }

    // MARK: the rules (no requests: see ios/tests)

    struct Turn: Equatable {
        var side: String?
        var start: Int64, end: Int64
        var open: Bool
    }

    /// The turns in order, none running into the next one or past the end.
    static func turns(_ entry: [String: Any], now: Int64) -> [Turn] {
        guard let first = int(entry["start"]) else { return [] }
        let stop = int(entry["end"]) ?? now
        let list = objects(entry, "turns")
        return list.enumerated().map { i, t in
            let start = max(first, int(t["start"])!)
            let next = i + 1 < list.count ? int(list[i + 1]["start"])! : stop
            let end = min(stop, int(t["end"]) ?? stop, next)
            let side = t["side"] as? String
            return Turn(side: side == "left" || side == "right" ? side : nil, start: start, end: max(start, end),
                        open: int(entry["end"]) == nil && int(t["end"]) == nil && i == list.count - 1)
        }
    }

    private static func stored(_ turns: [Turn]) -> [[String: Any]] {
        turns.map { ["side": $0.side as Any? ?? NSNull(), "start": $0.start, "end": $0.open ? NSNull() : $0.end as Any] }
    }

    private static func closed(_ turns: [Turn]) -> [Turn] {
        turns.map { var t = $0; t.open = false; return t }
    }

    /// nil when there is nothing to change.
    static func nurseChange(_ entry: [String: Any], side: String?, now: Int64) -> [String: Any]? {
        let turns = self.turns(entry, now: now), open = turns.first { $0.open }
        if side == nil ? open == nil : open?.side == side { return nil }
        var list = closed(turns)
        if let side {
            list.removeAll { $0.end - $0.start < 3000 } // on for a moment only: a slip
            list.append(Turn(side: side, start: now, end: now, open: true))
        }
        return ["data": data(entry, "turns", stored(list))]
    }

    /// Pauses `side`. nil if that side isn't the one in use (any more).
    static func pauseChange(_ entry: [String: Any], side: String, now: Int64) -> [String: Any]? {
        turns(entry, now: now).first { $0.open }?.side == side ? nurseChange(entry, side: nil, now: now) : nil
    }

    /// Begins a night wake, or ends the one going on. nil if it was that way already.
    static func wakeChange(_ entry: [String: Any], awake: Bool, now: Int64) -> [String: Any]? {
        var wakes = objects(entry, "wakes")
        let open = wakes.last.map { int($0["end"]) == nil } ?? false
        guard awake != open else { return nil }
        if awake {
            wakes.append(["start": now, "end": NSNull()])
        } else {
            wakes[wakes.count - 1]["end"] = now
        }
        return ["data": data(entry, "wakes", wakes)]
    }

    /// Whether a timer gets a Live Activity: every nursing, and a sleep that starts
    /// between 7 PM and 6 AM. A nap doesn't.
    static func onLockScreen(_ entry: [String: Any], calendar: Calendar = .current) -> Bool {
        guard entry["type"] as? String == "sleep" else { return true }
        guard let start = time(entry["start"]) else { return false }
        let hour = calendar.component(.hour, from: start)
        return hour >= 19 || hour < 6
    }

    /// iOS ends a Live Activity 8 hours after it was started, which is less than a
    /// night, and changing it doesn't extend that. So a sleep gets a new one when the
    /// app may start one (it is open, or a button was tapped) and the last is an hour
    /// old. One that is gone after less than 8 hours was swiped away: that stays so.
    /// `began`: nil if it was started by a version that didn't note it.
    static func renews(began: Date?, there: Bool, now: Date) -> Bool {
        guard let began else { return there }
        return now.timeIntervalSince(began) >= (there ? 3600 : 8 * 3600)
    }

    /// Stopping while awake, or while paused, ends it when the sleep or the last side ended.
    static func stopChange(_ entry: [String: Any], now: Int64) -> [String: Any] {
        let start = int(entry["start"]) ?? now
        if entry["type"] as? String == "nursing" {
            let turns = closed(self.turns(entry, now: now))
            return ["end": max(start, turns.last?.end ?? now), "data": data(entry, "turns", stored(turns))]
        }
        var wakes = objects(entry, "wakes"), end = max(now, start)
        if let last = wakes.last, int(last["end"]) == nil {
            end = max(start, int(last["start"])!)
            wakes.removeLast()
        }
        return ["end": end, "data": data(entry, "wakes", wakes)]
    }

    static func timerState(_ entry: [String: Any], now: Int64) -> TimerState {
        let start = int(entry["start"]) ?? now, started = date(start)
        if entry["type"] as? String == "nursing" {
            let turns = self.turns(entry, now: now)
            guard !turns.isEmpty else { return TimerState(phase: "nursing", since: started, started: started) }
            let before = turns.filter { !$0.open }.reduce(0) { $0 + $1.end - $1.start }
            guard let open = turns.first(where: { $0.open }) else {
                return TimerState(phase: "paused", since: started, paused: Double(before) / 1000, started: started)
            }
            return TimerState(phase: open.side ?? "nursing", since: date(open.start - before), started: started)
        }
        if let wake = objects(entry, "wakes").last, int(wake["end"]) == nil {
            return TimerState(phase: "awake", since: date(int(wake["start"])!), started: started)
        }
        return TimerState(phase: "asleep", since: started, started: started)
    }

    /// The sleep without its wakes, in milliseconds.
    static func asleep(_ entry: [String: Any], now: Int64) -> Int64 {
        let end = int(entry["end"]) ?? now
        guard var at = int(entry["start"]) else { return 0 }
        var total: Int64 = 0
        for wake in objects(entry, "wakes") {
            let from = max(at, min(int(wake["start"])!, end))
            total += from - at
            at = max(from, min(end, int(wake["end"]) ?? now))
        }
        return total + max(0, end - at)
    }

    /// data.wakes or data.turns: only the ones that have a time, in order.
    private static func objects(_ entry: [String: Any], _ key: String) -> [[String: Any]] {
        ((entry["data"] as? [String: Any])?[key] as? [Any] ?? []).compactMap { $0 as? [String: Any] }
            .filter { int($0["start"]) != nil }.sorted { int($0["start"])! < int($1["start"])! }
    }

    private static func data(_ entry: [String: Any], _ key: String, _ list: [[String: Any]]) -> [String: Any] {
        var data = entry["data"] as? [String: Any] ?? [:]
        data[key] = list
        return data
    }

    // MARK: numbers and times

    static func int(_ v: Any?) -> Int64? {
        guard let d = (v as? NSNumber)?.doubleValue, d.isFinite, abs(d) < 9e18 else { return nil }
        return (v as? NSNumber)?.int64Value
    }
    static func ms(_ d: Date) -> Int64 { Int64(d.timeIntervalSince1970 * 1000) }
    private static func date(_ ms: Int64) -> Date { Date(timeIntervalSince1970: Double(ms) / 1000) }
    private static func time(_ v: Any?) -> Date? { int(v).map(date) }
    private static func clock(_ v: Any?) -> String { (time(v) ?? Date()).formatted(date: .omitted, time: .shortened) }

    /// "1 hour 5 minutes", for Siri to say.
    static func length(_ ms: Int64) -> String {
        let minutes = Int((Double(ms) / 60_000).rounded())
        guard minutes > 0 else { return "less than a minute" }
        let h = minutes / 60, m = minutes % 60
        return [h > 0 ? "\(h) hour\(h == 1 ? "" : "s")" : "", m > 0 ? "\(m) minute\(m == 1 ? "" : "s")" : ""]
            .filter { !$0.isEmpty }.joined(separator: " ")
    }

    // MARK: requests

    struct Refused: LocalizedError, CustomLocalizedStringResourceConvertible {
        let status: Int, message: String
        var errorDescription: String? { message }
        var localizedStringResource: LocalizedStringResource { "\(message)" }
    }

    /// Whether there is a log to write to at all.
    static var ready: Bool { AppMode.isLocal || ConfigStore.load() != nil }

    static func state(_ child: Int64? = nil) async throws -> [String: Any] {
        guard let state = try await send("GET", "state" + (child.map { "?baby_id=\($0)" } ?? ""), nil) as? [String: Any] else {
            throw Problem("Naplet couldn't read the log.")
        }
        return state
    }

    private static func send(_ method: String, _ path: String, _ body: [String: Any]?) async throws -> Any {
        if AppMode.isLocal {
            let reply = LocalAPI.handle(method: method, path: path, body: body)
            return try answer(reply.status, reply.body, method)
        }
        guard let config = ConfigStore.load(), let url = URL(string: config.url.absoluteString + "/api/" + path) else {
            throw Problem("Open Naplet and set it up first.")
        }
        let session = URLSession(configuration: .ephemeral, delegate: PinningDelegate(config: config), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        var request = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = method
        request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        do {
            let (data, response) = try await session.data(for: request)
            return try answer((response as? HTTPURLResponse)?.statusCode ?? 0, try? JSONSerialization.jsonObject(with: data), method, server: true)
        } catch is URLError {
            // a change may have arrived although its answer did not
            throw Problem(method == "GET" ? "Naplet couldn't reach your server, so nothing was logged."
                : "Your server didn't answer. Check in Naplet whether this was logged before trying again.")
        }
    }

    static func answer(_ status: Int, _ body: Any?, _ method: String, server: Bool = false) throws -> Any {
        if (200..<300).contains(status), let body { return body }
        let said = (body as? [String: Any])?["error"] as? String
        switch status {
        case 401: throw Refused(status: status, message: "Your server no longer accepts this iPhone. Pair it again in Home Assistant.")
        case 500... where server:
            throw Refused(status: status, message: "Your server answered with an error (\(status))" + (method == "GET" ? ", so nothing was logged."
                : ". Check in Naplet whether this was logged before trying again."))
        case 500...: throw Refused(status: status, message: "Naplet couldn't open the log. Unlock your iPhone and try again.")
        default: throw Refused(status: status, message: said.map { $0.prefix(1).uppercased() + $0.dropFirst() + ($0.hasSuffix(".") ? "" : ".") } ?? "Naplet couldn't log that.")
        }
    }
}
