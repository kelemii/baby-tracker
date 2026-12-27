import ActivityKit
import SwiftUI
import UIKit
import WebKit

/// Naplet with the log on the person's own server: the same screens as LocalScreen,
/// bundled in the app, with their requests answered by the server (see ServerAPI). Plus a
/// native screen for when that can't be reached or doesn't want this phone.
struct TrackerScreen: View {
    let config: ServerConfig
    @EnvironmentObject var model: AppModel
    @StateObject private var link: ServerLink
    @Environment(\.scenePhase) private var scenePhase

    init(config: ServerConfig) {
        self.config = config
        _link = StateObject(wrappedValue: ServerLink(config))
    }

    var body: some View {
        ZStack {
            Color(.systemBackground).ignoresSafeArea()
            AppWebView(link: link, attempt: link.attempt, covered: link.problem != nil).ignoresSafeArea()
            if let problem = link.problem {
                ProblemView(problem: problem, retry: { link.retry() }, reset: { model.forget() })
            }
        }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            // Coming back to the app after being offline: try again.
            if link.problem?.isOffline == true { link.retry() }
            else { NotificationCenter.default.post(name: CloudSync.changed, object: nil) } // the page asks for what is new
        }
    }
}

/// The connection behind the screens, and what is wrong with it.
@MainActor
final class ServerLink: ObservableObject {
    let api: ServerAPI
    @Published private(set) var problem: ServerProblem?
    /// Goes up when the page has to start again.
    @Published private(set) var attempt = 0
    /// The page has shown the log. From then on it says itself that the server can't be
    /// reached, and keeps what it has on screen.
    private var loaded = false

    init(_ config: ServerConfig) { api = ServerAPI(config) }

    func answered(_ reply: ServerAPI.Reply, path: String) {
        if (200..<300).contains(reply.status), path.hasPrefix("state") { loaded = true }
        guard let new = reply.problem, problem == nil, !(new.isOffline && loaded) else { return }
        problem = new
    }

    /// The page starts from nothing.
    func restarted() { loaded = false }

    func retry() {
        api.retry()
        loaded = false
        problem = nil
        attempt += 1
    }
}

struct ProblemView: View {
    let problem: ServerProblem
    let retry: () -> Void
    let reset: () -> Void
    @State private var confirmReset = false

    var body: some View {
        // scrolls when the text is set large, so the buttons can always be reached
        GeometryReader { screen in
            ScrollView { content.frame(maxWidth: .infinity, minHeight: screen.size.height) }
        }
        .background(Color(.systemBackground))
        .confirmationDialog("Forget this server on this phone?", isPresented: $confirmReset, titleVisibility: .visible) {
            Button("Forget and set up again", role: .destructive, action: reset)
        } message: {
            Text("You'll need a new setup link from Home Assistant.")
        }
    }

    private var content: some View {
        VStack(spacing: 16) {
            Image(systemName: icon)
                .font(.system(size: 48))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Text(title).font(.title2.bold()).multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)
            Text(message)
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            Button("Try again", action: retry)
                .buttonStyle(.borderedProminent)
                .padding(.top, 8)
            Button("Set up again…") { confirmReset = true }
                .padding(.top, 4)
        }
        .padding(32)
    }

    private var icon: String {
        switch problem {
        case .offline: return "wifi.exclamationmark"
        case .unauthorized: return "person.crop.circle.badge.xmark"
        case .blocked: return "hand.raised"
        case .wrongCertificate: return "lock.slash"
        }
    }
    private var title: String {
        switch problem {
        case .offline: return "Can't reach the tracker"
        case .unauthorized: return "This phone was signed out"
        case .blocked: return "Temporarily blocked"
        case .wrongCertificate: return "This isn't the server you paired with"
        }
    }
    private var message: String {
        switch problem {
        case .offline(let detail):
            return "If you're away from home, check the VPN is connected.\n\n\(detail)"
        case .unauthorized:
            return "This phone's access was removed in Home Assistant. Create a new setup link there and open it on this phone."
        case .blocked:
            return "Too many failed sign-in attempts came from this network. Try again in an hour."
        case .wrongCertificate:
            return "The server's certificate is different from the one this phone was paired with, so nothing was sent to it. If you reinstalled the add-on or changed its certificate, tap Set up again and pair with a new link from Home Assistant. Otherwise, check which network you're on."
        }
    }
}

/// Messages from the page. Only the screens bundled in the app may send them.
final class ScriptBridge: NSObject, WKScriptMessageHandlerWithReply {
    /// Whether the log is on this phone (and in iCloud), not on a server.
    private let local: Bool
    init(local: Bool) { self.local = local }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == LocalWeb.scheme,
              let body = message.body as? [String: Any],
              let type = body["type"] as? String else {
            replyHandler(nil, "not allowed")
            return
        }
        Task { @MainActor in
            switch type {
            case "changed":
                Reminders.update(from: body)
                await Reminders.refresh()
                await LiveTimers.refresh()
                replyHandler(true, nil)
            case "getNotify":
                replyHandler(await Self.status(), nil)
            case "setNotify":
                Reminders.update(from: body)
                if let key = body["key"] as? String, let kind = Reminders.Kind(rawValue: key) {
                    let on = body["on"] as? Bool ?? false
                    Reminders.set(kind, on: on)
                    if on { await Reminders.requestPermission() }
                }
                await Reminders.refresh()
                replyHandler(await Self.status(), nil)
            case "askNotify":
                Reminders.update(from: body)
                await Reminders.requestPermission()
                await Reminders.refresh()
                replyHandler(await Self.status(), nil)
            case "getLockScreen":
                replyHandler(Self.lockScreen(), nil)
            case "setLockScreen":
                var show = AppMode.lockScreen
                show.update(from: body)
                AppMode.lockScreen = show
                replyHandler(Self.lockScreen(), nil)
                await LiveTimers.refresh() // a timer that is running comes or goes now
            case "openSettings":
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    _ = await UIApplication.shared.open(url)
                }
                replyHandler(true, nil)
            case "leaveLocal" where local:
                // the data stays on the phone; this only switches what the app opens
                NotificationCenter.default.post(name: .napletLeaveLocal, object: nil)
                replyHandler(true, nil)
            case "useLocal" where !local:
                // the pairing is kept, so "Use my server" comes straight back
                NotificationCenter.default.post(name: .napletUseLocal, object: nil)
                replyHandler(true, nil)
            case "importServer" where local:
                replyHandler(await ServerImport.run(), nil)
            case "share" where local:
                replyHandler(await Sharing.shared.present(babyID: (body["baby"] as? NSNumber)?.int64Value ?? 0), nil)
            case "people" where local:
                replyHandler(Sharing.shared.presentPeople(babyID: (body["baby"] as? NSNumber)?.int64Value ?? 0), nil)
            case "setName" where local:
                AppMode.userName = body["name"] as? String ?? ""
                replyHandler(true, nil)
            case "setCloud" where local:
                await CloudSync.shared.setOn(body["on"] as? Bool ?? true)
                replyHandler(["on": AppMode.cloudOn], nil)
            case "setMirror" where local:
                ServerMirror.shared.setOn(body["on"] as? Bool ?? false)
                replyHandler(ServerMirror.state, nil)
            case "mirrorNow" where local:
                await ServerMirror.shared.run()
                replyHandler(ServerMirror.state, nil)
            case "caps":
                // what this build can do, so the page can offer it (older builds answer "unknown message")
                replyHandler(["camera": true, "pdf": true], nil)
            case "pdf":
                guard let web = message.webView else { return replyHandler(false, nil) }
                replyHandler(PagePDF.share(web, name: body["name"] as? String ?? ""), nil)
            default:
                replyHandler(nil, "unknown message")
            }
        }
    }

    private static func lockScreen() -> [String: Any] {
        AppMode.lockScreen.forPage.merging(["allowed": ActivityAuthorizationInfo().areActivitiesEnabled]) { $1 }
    }

    private static func status() async -> [String: Any] {
        var out: [String: Any] = ["permission": await Reminders.permission()]
        for kind in Reminders.Kind.allCases { out[kind.rawValue] = Reminders.isOn(kind) }
        return out
    }
}

/// The doctor summary: the page as it prints (the print rules in style.css leave
/// only the summary), made into a PDF and offered in the share sheet.
@MainActor
enum PagePDF {
    /// False if there was nothing to share.
    static func share(_ web: WKWebView, name: String) -> Bool {
        guard var top = web.window?.rootViewController else { return false }
        while let next = top.presentedViewController { top = next }
        let title = fileName(name)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = dir.appendingPathComponent(title + ".pdf")
        do {
            guard let data = render(web, title: title) else { return false }
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try data.write(to: file, options: .completeFileProtection)
        } catch { return false }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = web
        sheet.popoverPresentationController?.sourceRect = CGRect(x: web.bounds.midX, y: web.bounds.maxY - 60, width: 1, height: 1)
        // a health summary shouldn't stay behind in a temporary folder
        sheet.completionWithItemsHandler = { activity, completed, _, _ in
            if completed || activity == nil { try? FileManager.default.removeItem(at: dir) }
        }
        top.present(sheet, animated: true)
        return true
    }

    /// The baby's name is in it, which can hold anything someone typed.
    private static func fileName(_ name: String) -> String {
        let clean = name.components(separatedBy: CharacterSet(charactersIn: "/\\:").union(.controlCharacters).union(.newlines)).joined(separator: " ")
            .trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        return clean.isEmpty ? "Summary" : String(clean.prefix(80))
    }

    private static func render(_ web: WKWebView, title: String) -> Data? {
        let renderer = Pages(title: title)
        renderer.addPrintFormatter(web.viewPrintFormatter(), startingAtPageAt: 0)
        let count = renderer.numberOfPages
        guard count > 0 else { return nil }
        renderer.prepare(forDrawingPages: NSRange(location: 0, length: count))
        let format = UIGraphicsPDFRendererFormat()
        format.documentInfo = [kCGPDFContextTitle as String: title]
        return UIGraphicsPDFRenderer(bounds: renderer.paperRect, format: format).pdfData { pdf in
            for page in 0..<count {
                pdf.beginPage()
                renderer.drawPage(at: page, in: renderer.paperRect)
            }
        }
    }

    /// Letter where inches are used, A4 elsewhere, with the title and page number at the foot.
    private final class Pages: UIPrintPageRenderer {
        private let title: String
        private let paper = Locale.current.measurementSystem == .us
            ? CGRect(x: 0, y: 0, width: 612, height: 792) : CGRect(x: 0, y: 0, width: 595, height: 842)

        init(title: String) {
            self.title = title
            super.init()
            footerHeight = 20
        }

        override var paperRect: CGRect { paper }
        override var printableRect: CGRect { paper.insetBy(dx: 40, dy: 40) }

        override func drawFooterForPage(at index: Int, in footer: CGRect) {
            let text = "\(title)  ·  \(index + 1) / \(numberOfPages)" as NSString
            let look: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 9), .foregroundColor: UIColor.darkGray]
            text.draw(at: CGPoint(x: footer.minX, y: footer.maxY - text.size(withAttributes: look).height), withAttributes: look)
        }
    }
}

extension Notification.Name {
    static let napletLeaveLocal = Notification.Name("napletLeaveLocal")
    static let napletUseLocal = Notification.Name("napletUseLocal")
}
