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
}

/// Keeps the config in the Keychain (this device only, never in backups).
enum ConfigStore {
    private static let base: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "baby-tracker",
        kSecAttrAccount as String: "server",
    ]

    static func load() -> ServerConfig? {
        var query = base
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: String],
              let address = dict["url"], let url = URL(string: address),
              let token = dict["token"] else { return nil }
        return ServerConfig(url: url, token: token, pin: dict["pin"])
    }

    static func save(_ config: ServerConfig) {
        var dict = ["url": config.url.absoluteString, "token": config.token]
        if let pin = config.pin { dict["pin"] = pin }
        guard let data = try? JSONSerialization.data(withJSONObject: dict) else { return }
        clear()
        var attrs = base
        attrs[kSecValueData as String] = data
        attrs[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(attrs as CFDictionary, nil)
    }

    static func clear() {
        SecItemDelete(base as CFDictionary)
    }
}

/// Certificate checks shared by the web view and the connection test.
enum Trust {
    /// Accept the server if its certificate matches the pinned fingerprint from
    /// pairing (self-signed certificate). Otherwise fall back to iOS's normal
    /// checks, which accept a real certificate (e.g. Let's Encrypt) and refuse
    /// anything else.
    static func evaluate(_ challenge: URLAuthenticationChallenge, config: ServerConfig)
        -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = space.serverTrust,
              space.host.lowercased() == config.url.host?.lowercased() else {
            return (.performDefaultHandling, nil)
        }
        if let pin = config.pin,
           let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
           let leaf = chain.first {
            let der = SecCertificateCopyData(leaf) as Data
            let hex = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
            if hex == pin {
                return (.useCredential, URLCredential(trust: trust))
            }
        }
        return (.performDefaultHandling, nil)
    }
}
