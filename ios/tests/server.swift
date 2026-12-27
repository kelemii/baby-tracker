import Foundation

@main
enum ServerChecks {
    static var fails = 0
    static func check(_ ok: Bool, _ what: String) { print(ok ? "ok  " : "FAIL", what); if !ok { fails += 1 } }
    static func said(_ r: ServerAPI.Reply) -> String { (r.body as? [String: Any])?["error"] as? String ?? "" }

    static func main() async {
        let config = ServerConfig(pairingLink: CommandLine.arguments[1])!
        let api = ServerAPI(config)

        // the same requests as on the phone
        var r = await api.handle(method: "POST", path: "babies", body: ["name": "Mia"])
        let baby = ((r.body as? [String: Any])?["id"] as? NSNumber)?.int64Value ?? 0
        check(r.status == 201 && baby > 0 && r.problem == nil, "a change goes to the server and its answer comes back")
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        r = await api.handle(method: "POST", path: "entries", body: ["baby_id": baby, "type": "feed", "start": now,
                                                                     "data": ["method": "bottle", "contents": "formula", "amount": 118.294] as [String: Any]])
        check(r.status == 201, "an entry is logged on the server")
        r = await api.handle(method: "GET", path: "state?baby_id=\(baby)", body: nil)
        let state = r.body as? [String: Any] ?? [:]
        let bottle = (state["last"] as? [String: Any])?["bottle"] as? [String: Any]
        check((bottle?["data"] as? [String: Any])?["amount"] as? Double == 118.294 && bottle?["created_by"] as? String == "Test phone"
              && state["version"] is String && state["local"] == nil && state["direct"] as? Bool == true, "and read back, with the server's version")
        r = await api.handle(method: "GET", path: "entries?baby_id=\(baby)&from=0&limit=2000", body: nil)
        check((r.body as? [Any])?.count == 1, "a list arrives as a list")
        r = await api.handle(method: "POST", path: "entries", body: ["baby_id": baby, "type": "nonsense", "start": now])
        check(r.status == 400 && !said(r).isEmpty && r.problem == nil, "a refusal comes with the server's own words")
        r = await api.handle(method: "GET", path: "devices", body: nil)
        check(r.status == 403 && r.problem == nil, "pairing phones stays inside Home Assistant")
        let file = try? await api.exportCSV(babyID: baby)
        check(file?.lastPathComponent == "baby-tracker-mia.csv" && ((try? String(contentsOf: file!, encoding: .utf8)) ?? "").contains("bottle"), "the export is a file, with the server's name for it")

        // nothing but the server's /api/
        for bad in ["../auth", "a/../../b", "%2e%2e/auth", "/auth", "", "a//b", "a\\..\\b", "state#x"] {
            check(ServerAPI.url(config, bad) == nil, "not sent: \"\(bad)\"")
        }
        check(ServerAPI.url(config, "babies/1?confirm=A%20%2F%20B")?.absoluteString == config.url.absoluteString + "/api/babies/1?confirm=A%20%2F%20B", "an ordinary address is left as it is")

        // the certificate
        let wrong = ServerAPI(ServerConfig(url: config.url, token: config.token, pin: String(repeating: "0", count: 64)))
        r = await wrong.handle(method: "POST", path: "babies", body: ["name": "Nobody"])
        check(r.status == 0 && r.problem == .wrongCertificate && said(r).contains("nothing was sent"), "another certificate than the one paired with: refused, and it says so")
        let unpinned = ServerAPI(ServerConfig(url: config.url, token: config.token, pin: nil))
        r = await unpinned.handle(method: "GET", path: "state", body: nil)
        check(r.status == 0 && r.problem?.isOffline == true, "without a pin, a certificate iOS doesn't trust is refused")
        r = await api.handle(method: "GET", path: "state", body: nil)
        check((r.body as? [String: Any]).flatMap { $0["babies"] as? [Any] }?.count == 1, "and nothing had reached the server")

        // no connection
        let away = ServerAPI(ServerConfig(url: URL(string: "https://127.0.0.1:9")!, token: config.token, pin: config.pin))
        r = await away.handle(method: "GET", path: "state", body: nil)
        check(r.status == 0 && r.problem?.isOffline == true && said(r).contains("VPN"), "no connection: says to check it")
        r = await away.handle(method: "POST", path: "entries", body: ["baby_id": 1])
        check(said(r).contains("nothing was saved"), "a change that can't have been sent: says nothing was saved")
        check(ServerAPI.explain(URLError(.timedOut), changing: true).contains("Check whether"), "one that may have been: says to check")

        // a phone that was removed: one request, not ten (which would lock the network out)
        let gone = ServerAPI(ServerConfig(url: config.url, token: "bt_removed", pin: config.pin))
        r = await gone.handle(method: "GET", path: "state", body: nil)
        check(r.status == 401 && r.problem == .unauthorized, "a phone that was removed is told so")
        for _ in 0..<15 { r = await gone.handle(method: "GET", path: "state", body: nil) }
        check(r.problem == .unauthorized, "and does not go on asking")
        r = await api.handle(method: "GET", path: "health", body: nil)
        check(r.status == 200, "so this network is not locked out")
        for _ in 0..<10 { gone.retry(); r = await gone.handle(method: "GET", path: "state", body: nil) }
        check(r.problem == .unauthorized || r.problem == .blocked, "trying again asks the server again")
        r = await gone.handle(method: "GET", path: "state", body: nil)

        print(fails == 0 ? "ALL PASSED" : "\(fails) FAILED")
        exit(fails == 0 ? 0 : 1)
    }
}
