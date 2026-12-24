import CryptoKit
import Foundation
import Security

/// Where the tracker lives and how this phone signs in to it.
struct ServerConfig: Equatable {
    var url: URL        // e.g. https://192.168.20.10:8443
    var token: String   // per-phone token created in Home Assistant
    var pin: String?    // SHA-256 of the server's self-signed certificate (hex)

    /// Parses the setup link from Home Assistant:
    /// babytracker://pair?url=https://…&token=bt_…&pin=<hex>
    init?(pairingLink text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let comps = URLComponents(string: trimmed),
              comps.scheme?.lowercased() == "babytracker",
              comps.host?.lowercased() == "pair" else { return nil }
        let items = comps.queryItems ?? []
        func value(_ name: String) -> String? { items.first(where: { $0.name == name })?.value }

        guard let address = value("url"),
              let url = URL(string: address.hasSuffix("/") ? String(address.dropLast()) : address),
              url.scheme?.lowercased() == "https", url.host != nil,
              let token = value("token"), token.hasPrefix("bt_"), token.count < 100 else { return nil }
        let pin = value("pin")?.lowercased()
        if let pin, pin.count != 64 || !pin.allSatisfy({ $0.isHexDigit }) { return nil }
        self.init(url: url, token: token, pin: pin)
    }

    init(url: URL, token: String, pin: String?) {
        self.url = url
        self.token = token
        self.pin = pin
    }

    /// The page to open: the server root with a trailing slash.
    var homeURL: URL { URL(string: url.absoluteString + "/")! }

    /// A number that stands for this server (1 ..< 2^20) in the ids of what was
    /// copied from it: the same on every phone and every time.
    var salt: Int64 {
        let digest = SHA256.hash(data: Data((pin ?? url.absoluteString).utf8))
        return digest.prefix(4).reduce(Int64(0)) { ($0 << 8) | Int64($1) } % ((1 << 20) - 1) + 1
    }
}

/// Keeps the config in the Keychain (this device only, never in backups), in a
/// keychain group shared by the app and its widget.
enum ConfigStore {
    /// "<team prefix>.<bundle id>.shared", filled in at build time (Info.plist).
    private static let accessGroup = Bundle.main.object(forInfoDictionaryKey: "BTKeychainGroup") as? String

    private static let base: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "baby-tracker",
        kSecAttrAccount as String: "server",
    ]

    private static var shared: [String: Any] {
        var q = base
        if let accessGroup { q[kSecAttrAccessGroup as String] = accessGroup }
        return q
    }

    static func load() -> ServerConfig? {
        if let data = read(shared) { return decode(data) }
        // Setups saved by version 1.0 of the app, before the widget existed,
        // live in the app's own keychain group: move them to the shared one.
        if accessGroup != nil, let data = read(base), let config = decode(data) {
            save(config)
            return config
        }
        return nil
    }

    static func save(_ config: ServerConfig) {
        var dict = ["url": config.url.absoluteString, "token": config.token]
        if let pin = config.pin { dict["pin"] = pin }
        guard let data = try? JSONSerialization.data(withJSONObject: dict) else { return }
        clear()
        var attrs = shared
        attrs[kSecValueData as String] = data
        attrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        if SecItemAdd(attrs as CFDictionary, nil) == errSecMissingEntitlement {
            // unsigned simulator builds have no keychain groups
            attrs.removeValue(forKey: kSecAttrAccessGroup as String)
            SecItemAdd(attrs as CFDictionary, nil)
        }
    }

    static func clear() {
        SecItemDelete(base as CFDictionary) // no group: removes it from every group we can see
    }

    private static func read(_ query: [String: Any]) -> Data? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess else { return nil }
        return item as? Data
    }

    private static func decode(_ data: Data) -> ServerConfig? {
        guard let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: String],
              let address = dict["url"], let url = URL(string: address),
              let token = dict["token"] else { return nil }
        return ServerConfig(url: url, token: token, pin: dict["pin"])
    }
}

/// Certificate checks shared by the web view and the connection test.
enum Trust {
    /// If the phone was paired with a certificate fingerprint (the add-on's
    /// self-signed certificate), accept that exact certificate and nothing
    /// else: not even one that iOS would normally trust. A different
    /// certificate means the phone has to be paired again.
    /// If it was paired without one (the server has a real certificate, e.g.
    /// Let's Encrypt), iOS's normal checks decide.
    static func evaluate(_ challenge: URLAuthenticationChallenge, config: ServerConfig)
        -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host.lowercased() == config.url.host?.lowercased() else {
            return (.performDefaultHandling, nil)
        }
        guard let pin = config.pin else {
            return (.performDefaultHandling, nil)
        }
        if let trust = space.serverTrust,
           let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
           let leaf = chain.first {
            let der = SecCertificateCopyData(leaf) as Data
            let hex = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
            if hex == pin {
                return (.useCredential, URLCredential(trust: trust))
            }
        }
        return (.cancelAuthenticationChallenge, nil)
    }
}

/// URLSession delegate applying the same certificate rules.
final class PinningDelegate: NSObject, URLSessionDelegate {
    let config: ServerConfig
    init(config: ServerConfig) { self.config = config }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let (disposition, credential) = Trust.evaluate(challenge, config: config)
        completionHandler(disposition, credential)
    }
}
