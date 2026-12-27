import SwiftUI
import UIKit
import WebKit
import WidgetKit

/// Naplet used on its own: the same screens as the add-on, bundled in the app
/// (the "static" folder) and served from naplet://app/, with their data
/// requests answered on the phone by LocalAPI.
struct LocalScreen: View {
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            Color(.systemBackground).ignoresSafeArea()
            AppWebView(link: nil).ignoresSafeArea()
        }
        .onAppear { CloudSync.shared.start() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                CloudSync.shared.start()
                ServerMirror.shared.kick()
                // shows anything sync has to say (see Coordinator.watchCloud)
                NotificationCenter.default.post(name: CloudSync.changed, object: nil)
            }
        }
    }
}

enum LocalWeb {
    static let scheme = "naplet"
    static let home = URL(string: "naplet://app/index.html")!
    /// Where the bundled screens are (a folder reference to baby_tracker/app/static).
    static var root: URL? { Bundle.main.url(forResource: "static", withExtension: nil) }
}

/// The app's screens. `link`: the server the log is on, or nil if it is on this phone.
/// That is all that differs: the page is the same.
struct AppWebView: UIViewRepresentable {
    let link: ServerLink?
    // Handed over as values: SwiftUI only calls updateUIView when one of these changes.
    /// Goes up when the page has to start again.
    var attempt = 0
    /// Something is shown over the page, so VoiceOver must not read it.
    var covered = false

    func makeCoordinator() -> Coordinator { Coordinator(link) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.setURLSchemeHandler(BundleSchemeHandler(), forURLScheme: LocalWeb.scheme)
        let content = configuration.userContentController
        content.addScriptMessageHandler(APIBridge(link), contentWorld: .page, name: "napletApi")
        content.addScriptMessageHandler(ScriptBridge(local: link == nil), contentWorld: .page, name: "bt")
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
        context.coordinator.watchCloud()
        web.load(URLRequest(url: LocalWeb.home))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        web.isHidden = covered
        guard attempt != context.coordinator.attempt else { return }
        context.coordinator.attempt = attempt
        web.load(URLRequest(url: LocalWeb.home))
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        weak var web: WKWebView?
        var attempt = 0
        private let link: ServerLink?
        init(_ link: ServerLink?) { self.link = link }
        private var cloudObservers: [NSObjectProtocol] = []

        /// Another phone's changes arrived: redraw, unless a form is open.
        func watchCloud() {
            // (also when sending to the person's own server has something new to say)
            for name in [CloudSync.changed, ServerMirror.changed] {
                cloudObservers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                    self?.web?.evaluateJavaScript("if (typeof refresh === 'function' && document.getElementById('sheetWrap').hidden && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName)) refresh();", completionHandler: nil)
                    self?.showNotice()
                })
            }
        }

        deinit {
            cloudObservers.forEach(NotificationCenter.default.removeObserver)
        }

        /// Something sync did that the person has to know about (changes of
        /// theirs that were undone), shown once, when the app is in front.
        private func showNotice() {
            let text = AppMode.notice
            guard !text.isEmpty, let web, web.window != nil, UIApplication.shared.applicationState == .active else { return }
            AppMode.notice = ""
            let alert = UIAlertController(title: nil, message: text, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            if !present(alert, from: web) { AppMode.notice = text }
        }

        @objc func pulledToRefresh(_ sender: UIRefreshControl) {
            web?.evaluateJavaScript("typeof refresh === 'function' ? (refresh(), true) : false") { _, _ in
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { sender.endRefreshing() }
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.allow) }
            if url.scheme == LocalWeb.scheme {
                // Export: build the CSV here and offer it in the share sheet
                if url.path.hasSuffix("/api/export.csv") {
                    decisionHandler(.cancel)
                    let id = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                        .queryItems?.first(where: { $0.name == "baby_id" })?.value.flatMap { Int64($0) }
                    guard let id else { return }
                    if let api = link?.api {
                        Task { @MainActor [weak self] in
                            do { self?.share(try await api.exportCSV(babyID: id)) } catch { self?.say("Couldn't export", error.localizedDescription) }
                        }
                        return
                    }
                    // a long log takes a moment to write out: not on the main thread
                    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                        let file = try? LocalAPI.exportCSV(babyID: id)
                        DispatchQueue.main.async {
                            if let file { self?.share(file) }
                        }
                    }
                    return
                }
                // The import template: offered as a file. Opened like a page it
                // would take the place of the app's screen, with no way back.
                if url.pathExtension.lowercased() == "csv" {
                    decisionHandler(.cancel)
                    if let file = LocalWeb.root?.appendingPathComponent(url.lastPathComponent),
                       FileManager.default.fileExists(atPath: file.path) { share(file) }
                    return
                }
                return decisionHandler(.allow)
            }
            if ["http", "https", "mailto", "tel", "maps"].contains(url.scheme ?? "") {
                UIApplication.shared.open(url) // e.g. a clinic's address
            }
            decisionHandler(.cancel)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            link?.restarted()
            webView.reload()
        }

        private func say(_ title: String, _ message: String) {
            guard let web else { return }
            let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            present(alert, from: web)
        }

        private func share(_ file: URL) {
            guard let web else { return }
            let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = web
            present(sheet, from: web)
        }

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

        @discardableResult
        private func present(_ controller: UIViewController, from view: UIView) -> Bool {
            guard var top = view.window?.rootViewController else { return false }
            while let next = top.presentedViewController { top = next }
            top.present(controller, animated: true)
            return true
        }
    }
}

/// Serves the bundled screens for naplet://app/<file>. Only files inside the
/// bundled folder, and only reading.
final class BundleSchemeHandler: NSObject, WKURLSchemeHandler {
    private static let types = ["html": "text/html", "js": "text/javascript", "css": "text/css",
                                "png": "image/png", "svg": "image/svg+xml", "json": "application/json",
                                "csv": "text/csv", "ico": "image/x-icon"]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, let root = LocalWeb.root?.standardizedFileURL else {
            return task.didFailWithError(URLError(.fileDoesNotExist))
        }
        let name = url.path.isEmpty || url.path == "/" ? "index.html" : String(url.path.dropFirst())
        let file = root.appendingPathComponent(name).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
            let r = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: [:])!
            task.didReceive(r); task.didReceive(Data("Not found".utf8)); task.didFinish()
            return
        }
        let type = Self.types[file.pathExtension.lowercased()] ?? "application/octet-stream"
        let headers = [
            "Content-Type": type.hasPrefix("text/") || type.hasSuffix("javascript") ? "\(type); charset=utf-8" : type,
            "Content-Length": String(data.count),
            "Cache-Control": "no-cache",
            // the same rule the add-on sends: no script written into the page runs
            "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'none'; form-action 'self'",
        ]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// window.webkit.messageHandlers.napletApi: the page's api() calls, answered by
/// LocalAPI off the main thread, or by the person's server. Only the bundled page may call it.
final class APIBridge: NSObject, WKScriptMessageHandlerWithReply {
    private let queue = DispatchQueue(label: "naplet.api")
    private let link: ServerLink?
    init(_ link: ServerLink?) { self.link = link }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.protocol == LocalWeb.scheme,
              let body = message.body as? [String: Any],
              let method = body["method"] as? String,
              let path = body["path"] as? String else {
            replyHandler(nil, "not allowed")
            return
        }
        let payload = body["body"].flatMap { $0 is NSNull ? nil : $0 }
        let changes = method.uppercased() != "GET"
        if let link {
            Task { @MainActor in
                let reply = await link.api.handle(method: method, path: path, body: payload)
                replyHandler(["status": reply.status, "data": reply.body], nil)
                link.answered(reply, path: path)
                if changes, (200..<300).contains(reply.status) { self.widgetsChanged() }
            }
            return
        }
        queue.async {
            let reply = LocalAPI.handle(method: method, path: path, body: payload)
            DispatchQueue.main.async {
                replyHandler(["status": reply.status, "data": reply.body], nil)
                if changes, reply.status < 300 {
                    self.widgetsChanged()
                    CloudSync.shared.push()
                    ServerMirror.shared.kick()
                }
            }
        }
    }

    /// Something was logged: refresh the widget, at most once every few seconds.
    private var widgetReload: DispatchWorkItem?
    private func widgetsChanged() {
        widgetReload?.cancel()
        let work = DispatchWorkItem { WidgetCenter.shared.reloadAllTimelines() }
        widgetReload = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: work)
    }
}
