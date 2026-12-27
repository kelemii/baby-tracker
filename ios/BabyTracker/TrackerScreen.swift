import ActivityKit
import SwiftUI
import UIKit
import WebKit

enum WebProblem: Equatable {
    case offline(String)
    case unauthorized
    case blocked
    case wrongCertificate   // the server's certificate is not the one this phone was paired with

    var isOffline: Bool {
        if case .offline = self { return true }
        return false
    }
}

/// The tracker itself: the add-on's web UI in a full-screen web view, plus a
/// native screen for when it can't be reached.
struct TrackerScreen: View {
    let config: ServerConfig
    @EnvironmentObject var model: AppModel
    @State private var problem: WebProblem?
    @State private var reloadToken = 0
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            Color(.systemBackground).ignoresSafeArea()
            TrackerWebView(config: config, problem: $problem, reloadToken: reloadToken)
                .ignoresSafeArea()
            if let problem {
                ProblemView(problem: problem,
                            retry: { self.problem = nil; reloadToken += 1 },
                            reset: { model.forget() })
            }
        }
        .onChange(of: scenePhase) { _, phase in
            // Coming back to the app after being offline: try again.
            if phase == .active, problem?.isOffline == true {
                problem = nil
                reloadToken += 1
            }
        }
    }
}

struct ProblemView: View {
    let problem: WebProblem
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

struct TrackerWebView: UIViewRepresentable {
    let config: ServerConfig
    @Binding var problem: WebProblem?
    let reloadToken: Int

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    /// Adds "Try it" above "Notifications on this phone" each time Settings is drawn.
    static let previewButtonScript = """
    (() => {
      const view = document.getElementById('view');
      if (!view) return;
      const add = () => {
        const notify = document.getElementById('notify');
        if (!notify || document.getElementById('useLocal')) return;
        const box = document.createElement('div');
        box.innerHTML = '<h2>This iPhone</h2><div class="card"><div class="settings-row">'
          + '<span>Use Naplet on this iPhone<div class="muted">Keeps the log on this iPhone and in iCloud. The log on your server is not changed.</div></span>'
          + '<button class="btn small" id="useLocal">Switch</button></div></div>';
        const heading = notify.previousElementSibling || notify;
        heading.before(...box.childNodes);
        document.getElementById('useLocal').addEventListener('click', () =>
          window.webkit.messageHandlers.bt.postMessage({ type: 'useLocal' }));
      };
      new MutationObserver(add).observe(view, { childList: true, subtree: true });
      add();
    })();
    """

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        // window.webkit.messageHandlers.bt: the page tells the app what changed
        // (to reschedule reminders) and reads/sets the reminder switches.
        configuration.userContentController.addScriptMessageHandler(
            ScriptBridge(host: config.url.host, port: config.url.port), contentWorld: .page, name: "bt")
        // Settings comes from the server, which may not offer the on-phone
        // preview yet, so the app adds that button itself.
        configuration.userContentController.addUserScript(
            WKUserScript(source: Self.previewButtonScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = .systemBackground
        web.scrollView.backgroundColor = .systemBackground
        web.allowsLinkPreview = false
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.pulledToRefresh(_:)), for: .valueChanged)
        web.scrollView.refreshControl = refresh
        context.coordinator.web = web
        context.coordinator.load()
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.parent = self
        if context.coordinator.loadedToken != reloadToken {
            context.coordinator.load()
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
        var parent: TrackerWebView
        weak var web: WKWebView?
        var loadedToken = -1
        private var downloadURL: URL?
        private var foregroundObserver: NSObjectProtocol?

        init(_ parent: TrackerWebView) {
            self.parent = parent
            super.init()
            foregroundObserver = NotificationCenter.default.addObserver(
                forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
            ) { [weak self] _ in self?.refreshPage() }
        }

        deinit {
            if let foregroundObserver { NotificationCenter.default.removeObserver(foregroundObserver) }
        }

        private var config: ServerConfig { parent.config }

        // MARK: loading

        func load() {
            guard let web else { return }
            loadedToken = parent.reloadToken
            let config = self.config
            var request = URLRequest(url: config.homeURL)
            // The server answers this with a sign-in cookie for the page's own
            // requests; the cookie set here covers the very first load too.
            request.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
            let properties: [HTTPCookiePropertyKey: Any] = [
                .name: "bt_token",
                .value: config.token,
                .domain: config.url.host ?? "",
                .path: "/",
                .secure: "TRUE",
                .expires: Date().addingTimeInterval(365 * 24 * 3600),
                .sameSitePolicy: HTTPCookieStringPolicy.sameSiteLax.rawValue,
                HTTPCookiePropertyKey("HttpOnly"): "TRUE",
            ]
            if let cookie = HTTPCookie(properties: properties) {
                web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak web] in
                    web?.load(request)
                }
            } else {
                web.load(request)
            }
        }

        /// Ask the page to fetch fresh data (it also refreshes itself every 20 s).
        func refreshPage(done: (() -> Void)? = nil) {
            guard let web, parent.problem == nil else { done?(); return }
            web.evaluateJavaScript("typeof refresh === 'function' ? (refresh(), true) : false") { [weak web] result, _ in
                if (result as? Bool) != true { web?.reload() }
                done?()
            }
        }

        @objc func pulledToRefresh(_ sender: UIRefreshControl) {
            refreshPage {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { sender.endRefreshing() }
            }
        }

        // MARK: navigation

        func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                     completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            let (disposition, credential) = Trust.evaluate(challenge, config: config)
            if disposition == .cancelAuthenticationChallenge {
                // the load now ends as "cancelled", which report() ignores: say why here
                parent.problem = .wrongCertificate
            }
            completionHandler(disposition, credential)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if action.shouldPerformDownload {
                decisionHandler(.download)
                return
            }
            guard let url = action.request.url else {
                decisionHandler(.allow)
                return
            }
            let sameServer = url.scheme == "https"
                && url.host?.lowercased() == config.url.host?.lowercased()
                && url.port == config.url.port
            if !sameServer, ["http", "https", "mailto", "tel", "maps"].contains(url.scheme ?? "") {
                // Links to anything else (e.g. a clinic's address) open outside the app.
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            if let http = response.response as? HTTPURLResponse {
                if response.isForMainFrame, http.statusCode == 401 {
                    parent.problem = .unauthorized
                    decisionHandler(.cancel)
                    return
                }
                if response.isForMainFrame, http.statusCode == 429 {
                    parent.problem = .blocked
                    decisionHandler(.cancel)
                    return
                }
                let disposition = http.value(forHTTPHeaderField: "Content-Disposition")?.lowercased() ?? ""
                if disposition.hasPrefix("attachment") || !response.canShowMIMEType {
                    decisionHandler(.download) // e.g. the CSV export
                    return
                }
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            report(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            report(error)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            webView.reload()
        }

        private func report(_ error: Error) {
            let e = error as NSError
            if e.domain == NSURLErrorDomain, e.code == NSURLErrorCancelled { return }
            if e.domain == "WebKitErrorDomain", e.code == 102 { return } // "frame load interrupted": a download or cancelled load
            if parent.problem == nil {
                parent.problem = .offline(error.localizedDescription)
            }
        }

        // MARK: downloads (CSV export) -> share sheet

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            // the name comes from the server: keep only its last part, so it stays inside `dir`
            let name = (suggestedFilename as NSString).lastPathComponent
            let destination = dir.appendingPathComponent(name.isEmpty || name == ".." ? "download" : name)
            downloadURL = destination
            completionHandler(destination)
        }

        func download(_ download: WKDownload, didReceive challenge: URLAuthenticationChallenge,
                      completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            let (disposition, credential) = Trust.evaluate(challenge, config: config)
            completionHandler(disposition, credential)
        }

        func downloadDidFinish(_ download: WKDownload) {
            guard let url = downloadURL, let web else { return }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = web
            present(sheet, from: web)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            guard let web else { return }
            let alert = UIAlertController(title: "Download failed", message: error.localizedDescription, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            present(alert, from: web)
        }

        // MARK: alert() / confirm() / prompt() from the page

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            if !present(alert, from: webView) { completionHandler() }
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            if !present(alert, from: webView) { completionHandler(false) }
        }

        func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                     defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping (String?) -> Void) {
            let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            alert.addTextField { $0.text = defaultText }
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(alert.textFields?.first?.text) })
            if !present(alert, from: webView) { completionHandler(nil) }
        }

        /// Presents over whatever is on screen. Returns false if it couldn't.
        @discardableResult
        private func present(_ controller: UIViewController, from view: UIView) -> Bool {
            guard var top = view.window?.rootViewController else { return false }
            while let next = top.presentedViewController { top = next }
            top.present(controller, animated: true)
            return true
        }
    }
}

/// Messages from the page (only from the paired server's own pages: same
/// scheme, host and port, so another service on the same machine doesn't count).
final class ScriptBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let host: String?
    private let port: Int
    private let localScheme: String?

    init(host: String?, port: Int?) {
        self.host = host?.lowercased()
        self.port = port ?? 443
        self.localScheme = nil
    }

    /// For the screens bundled in the app (Naplet used on its own).
    init(localScheme: String) {
        self.host = nil
        self.port = 0
        self.localScheme = localScheme
    }

    private func trusted(_ origin: WKSecurityOrigin) -> Bool {
        if let localScheme { return origin.protocol == localScheme }
        return origin.protocol == "https" && origin.host.lowercased() == host
            // WebKit reports 0 for a scheme's default port
            && (origin.port == 0 ? 443 : origin.port) == port
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame,
              trusted(message.frameInfo.securityOrigin),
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
            case "leaveLocal" where localScheme != nil:
                // the data stays on the phone; this only switches what the app opens
                NotificationCenter.default.post(name: .napletLeaveLocal, object: nil)
                replyHandler(true, nil)
            case "useLocal" where localScheme == nil:
                // the pairing is kept, so "Use my server" comes straight back
                NotificationCenter.default.post(name: .napletUseLocal, object: nil)
                replyHandler(true, nil)
            case "importServer" where localScheme != nil:
                replyHandler(await ServerImport.run(), nil)
            case "share" where localScheme != nil:
                replyHandler(await Sharing.shared.present(babyID: (body["baby"] as? NSNumber)?.int64Value ?? 0), nil)
            case "people" where localScheme != nil:
                replyHandler(Sharing.shared.presentPeople(babyID: (body["baby"] as? NSNumber)?.int64Value ?? 0), nil)
            case "setName" where localScheme != nil:
                AppMode.userName = body["name"] as? String ?? ""
                replyHandler(true, nil)
            case "setMirror" where localScheme != nil:
                ServerMirror.shared.setOn(body["on"] as? Bool ?? false)
                replyHandler(ServerMirror.state, nil)
            case "mirrorNow" where localScheme != nil:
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
