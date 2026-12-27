import Foundation

/// What keeps the screens from the person's own server.
enum ServerProblem: Equatable {
    case offline(String)
    case unauthorized       // this phone was removed in Home Assistant
    case blocked            // too many failed sign-ins from this network
    case wrongCertificate   // the server's certificate is not the one this phone was paired with

    var isOffline: Bool {
        if case .offline = self { return true }
        return false
    }
}

/// Answers the screens' requests from the paired server, as LocalAPI answers
/// them from the phone's database: the same paths, the same kind of answer. The
/// app sends them itself, so the page never sees the phone's token, and every
/// connection goes by the certificate rules in Trust. Nothing is kept here: without a
/// connection there is no log.
final class ServerAPI {
    struct Reply {
        /// The HTTP status; 0 if there was no answer.
        var status: Int
        var body: Any
        var problem: ServerProblem?
    }

    /// Checks the certificate, and follows no redirects: the token is for this server only.
    private final class Guard: NSObject, URLSessionTaskDelegate {
        let config: ServerConfig
        private let lock = NSLock()
        private var refused = false
        init(_ config: ServerConfig) { self.config = config }

        /// Whether the last certificate seen was not the one this phone was paired with.
        var refusedCertificate: Bool { lock.lock(); defer { lock.unlock() }; return refused }

        func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            let (disposition, credential) = Trust.evaluate(challenge, config: config)
            lock.lock(); refused = disposition == .cancelAuthenticationChallenge; lock.unlock()
            completionHandler(disposition, credential)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    let config: ServerConfig
    private let rules: Guard
    private let session: URLSession
    private let lock = NSLock()
    /// Set when the server turned this phone away. Asking again and again would only get
    /// the network locked out for an hour (see direct.py), so nothing more is sent.
    private var turnedAway: Reply?

    init(_ config: ServerConfig) {
        self.config = config
        rules = Guard(config)
        let c = URLSessionConfiguration.ephemeral
        c.httpShouldSetCookies = false
        c.httpCookieAcceptPolicy = .never
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.httpMaximumConnectionsPerHost = 4 // the server takes 8 from one address
        session = URLSession(configuration: c, delegate: rules, delegateQueue: nil)
    }

    deinit { session.finishTasksAndInvalidate() }

    /// "Try again" was tapped.
    func retry() { lock.lock(); turnedAway = nil; lock.unlock() }

    /// method: GET/POST/PUT/DELETE; path: what follows "api/", query string included.
    func handle(method: String, path: String, body: Any?) async -> Reply {
        let (reply, data, _) = await send(method, path, body)
        guard let data else { return reply }
        let json = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        if (200..<300).contains(reply.status) {
            return json.map { Reply(status: reply.status, body: $0) } ?? Reply(status: 502, body: ["error": "Your server's answer couldn't be read"])
        }
        let said = (json as? [String: Any])?["error"] as? String
        // (the scan has its own 401 and 429, with a text of its own)
        if reply.status == 401, said == nil || said == "unauthorized" {
            return turnAway(Reply(status: 401, body: ["error": "This phone was signed out"], problem: .unauthorized))
        }
        if reply.status == 429, said == nil || said == "too many attempts" {
            return turnAway(Reply(status: 429, body: ["error": "Your server doesn't answer this network for now"], problem: .blocked))
        }
        return Reply(status: reply.status, body: json as? [String: Any] ?? ["error": "Your server answered with an error (\(reply.status))"])
    }

    /// The child's log as a file, named as the server names it.
    func exportCSV(babyID: Int64) async throws -> URL {
        let (reply, data, response) = await send("GET", "export.csv?baby_id=\(babyID)", nil)
        guard reply.status == 200, let data else { throw Failure((reply.body as? [String: Any])?["error"] as? String ?? "Your server answered with an error (\(reply.status))") }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        // the name comes from the server: keep only its last part, so it stays inside `dir`
        let name = ((response?.suggestedFilename ?? "") as NSString).lastPathComponent
        let file = dir.appendingPathComponent(name.isEmpty || name == ".." || name == "/" ? "naplet.csv" : name)
        try data.write(to: file, options: .atomic)
        return file
    }

    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    /// The address for a request of the page. nil for anything that would leave the server's /api/.
    static func url(_ config: ServerConfig, _ path: String) -> URL? {
        let route = path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""
        guard !route.isEmpty, !path.contains("#"), let plain = route.removingPercentEncoding,
              !plain.contains("\\"), !plain.split(separator: "/", omittingEmptySubsequences: false).contains(where: { ["", ".", ".."].contains($0) }) else { return nil }
        return URL(string: config.url.absoluteString + "/api/" + path)
    }

    private func turnAway(_ reply: Reply) -> Reply {
        lock.lock(); turnedAway = reply; lock.unlock()
        return reply
    }

    private func known() -> Reply? { lock.lock(); defer { lock.unlock() }; return turnedAway }

    /// The answer as it came, or (without data) why there is none.
    private func send(_ method: String, _ path: String, _ body: Any?) async -> (Reply, Data?, URLResponse?) {
        if let known = known() { return (known, nil, nil) }
        let method = method.uppercased()
        guard ["GET", "POST", "PUT", "DELETE"].contains(method), let url = Self.url(config, path) else {
            return (Reply(status: 404, body: ["error": "not found"]), nil, nil)
        }
        // reading a photo of notes takes the server a while, and an import can be large
        let slow = method == "POST" && ["scan", "import"].contains(path)
        var request = URLRequest(url: url, timeoutInterval: slow ? 200 : 20)
        request.httpMethod = method
        request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
        if let body {
            guard JSONSerialization.isValidJSONObject(body), let data = try? JSONSerialization.data(withJSONObject: body) else {
                return (Reply(status: 400, body: ["error": "expected an object"]), nil, nil)
            }
            request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        do {
            let (data, response) = try await session.data(for: request)
            return (Reply(status: (response as? HTTPURLResponse)?.statusCode ?? 0, body: [String: Any]()), data, response)
        } catch {
            if rules.refusedCertificate {
                return (Reply(status: 0, body: ["error": "This isn't the server this iPhone was paired with, so nothing was sent to it."], problem: .wrongCertificate), nil, nil)
            }
            return (Reply(status: 0, body: ["error": Self.explain(error, changing: method != "GET")],
                          problem: .offline(error.localizedDescription)), nil, nil)
        }
    }

    /// A change may have arrived although its answer did not: only say that nothing was
    /// saved when it can't have been sent.
    static func explain(_ error: Error, changing: Bool) -> String {
        let never: Set<URLError.Code> = [.cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .notConnectedToInternet,
                                         .dataNotAllowed, .internationalRoamingOff, .secureConnectionFailed, .serverCertificateUntrusted,
                                         .serverCertificateHasBadDate, .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid]
        guard changing else { return "Can't reach your server. If you're away from home, check the VPN is connected." }
        if let e = error as? URLError, never.contains(e.code) {
            return "Can't reach your server, so nothing was saved. If you're away from home, check the VPN is connected."
        }
        return "Your server didn't answer. Check whether this was saved before you try again."
    }
}
