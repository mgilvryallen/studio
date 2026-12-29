// Tune Studio for the Mac: the Studio page in a window, with its library in iCloud Drive › Tune Studio.
// The page is served at studio://app/. Each file comes from a local copy of the GitHub Pages site,
// refreshed in the background (so the app updates itself), or from the copy built into the app when offline.
// studio://app/lib/<name> reads a file in the iCloud folder; the page writes there through the
// "studioMac" message handler (list, write). Build with build.sh.
import Cocoa
import WebKit

let SITE = URL(string: "https://mgilvryallen.github.io/studio/")!
let LIB = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs/Tune Studio", isDirectory: true)
let CACHE = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("Tune Studio/web", isDirectory: true)
let BUNDLED = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true)

func mime(_ path: String) -> String {
    switch (path as NSString).pathExtension.lowercased() {
    case "html": return "text/html"
    case "js": return "text/javascript"
    case "css": return "text/css"
    case "json", "webmanifest": return "application/json"
    case "svg": return "image/svg+xml"
    case "png": return "image/png"
    case "jpg", "jpeg": return "image/jpeg"
    case "otf": return "font/otf"
    case "ttf": return "font/ttf"
    case "m4a", "mp4": return "audio/mp4"
    case "mp3": return "audio/mpeg"
    case "wav": return "audio/wav"
    case "aac": return "audio/aac"
    case "flac": return "audio/flac"
    case "ogg", "opus": return "audio/ogg"
    case "webm": return "audio/webm"
    case "caf": return "audio/x-caf"
    case "aif", "aiff": return "audio/aiff"
    case "mov": return "video/quicktime"
    default: return "application/octet-stream"
    }
}

final class Scheme: NSObject, WKURLSchemeHandler {
    var refreshed = Set<String>()
    var stopped = Set<ObjectIdentifier>()
    let lock = NSLock()

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        var path = url.path
        if path.hasPrefix("/") { path.removeFirst() }
        if path.isEmpty { path = "index.html" }
        DispatchQueue.global(qos: .userInitiated).async {
            if path.hasPrefix("lib/") {
                let name = String(path.dropFirst(4))
                let file = LIB.appendingPathComponent(name)
                // reading a file iCloud has offloaded downloads it first
                if !name.contains("/"), let data = try? Data(contentsOf: file) { self.reply(task, url, data, mime(name), 200) }
                else { self.reply(task, url, Data("not found".utf8), "text/plain", 404) }
                return
            }
            if path.contains("..") { self.reply(task, url, Data(), "text/plain", 404); return }
            let cached = CACHE.appendingPathComponent(path)
            if let data = try? Data(contentsOf: cached) {
                self.reply(task, url, data, mime(path), 200)
                self.refresh(path)
            } else if let data = self.fetch(path) {
                self.reply(task, url, data, mime(path), 200)
            } else if let data = try? Data(contentsOf: BUNDLED.appendingPathComponent(path)) {
                self.reply(task, url, data, mime(path), 200)
            } else {
                self.reply(task, url, Data("not found".utf8), "text/plain", 404)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        lock.lock(); stopped.insert(ObjectIdentifier(task)); lock.unlock()
    }

    func reply(_ task: WKURLSchemeTask, _ url: URL, _ data: Data, _ type: String, _ code: Int) {
        DispatchQueue.main.async {
            self.lock.lock(); let gone = self.stopped.contains(ObjectIdentifier(task)); self.lock.unlock()
            if gone { return }
            let headers = ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store"]
            let resp = HTTPURLResponse(url: url, statusCode: code, httpVersion: "HTTP/1.1", headerFields: headers)!
            task.didReceive(resp); task.didReceive(data); task.didFinish()
        }
    }

    // the site's copy, saved to the cache; nil if offline
    func fetch(_ path: String) -> Data? {
        var req = URLRequest(url: SITE.appendingPathComponent(path), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6)
        req.setValue("TuneStudioMac/1.0", forHTTPHeaderField: "User-Agent")
        let sem = DispatchSemaphore(value: 0)
        var out: Data?
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            if let d = data, (resp as? HTTPURLResponse)?.statusCode == 200 { out = d }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 8)
        if let d = out {
            let dest = CACHE.appendingPathComponent(path)
            try? FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? d.write(to: dest, options: .atomic)
        }
        return out
    }

    // once per launch, fetch a newer copy for next time
    func refresh(_ path: String) {
        lock.lock(); let first = refreshed.insert(path).inserted; lock.unlock()
        if first { DispatchQueue.global(qos: .utility).async { _ = self.fetch(path) } }
    }
}

final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let op = body["op"] as? String else { replyHandler(nil, "bad message"); return }
        DispatchQueue.global(qos: .userInitiated).async {
            let done: (Any?, String?) -> Void = { r, e in DispatchQueue.main.async { replyHandler(r, e) } }
            let fm = FileManager.default
            switch op {
            case "list":
                try? fm.createDirectory(at: LIB, withIntermediateDirectories: true)
                let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey]
                guard let items = try? fm.contentsOfDirectory(at: LIB, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles]) else {
                    done(nil, "Can't read iCloud Drive › Tune Studio. Is iCloud Drive on?"); return
                }
                var out: [[String: Any]] = []
                for u in items {
                    guard let v = try? u.resourceValues(forKeys: Set(keys)), v.isRegularFile == true else { continue }
                    out.append(["name": u.lastPathComponent, "size": v.fileSize ?? 0,
                                "mtime": Int((v.contentModificationDate ?? Date()).timeIntervalSince1970 * 1000)])
                }
                done(out, nil)
            case "write":
                guard let name = body["name"] as? String, !name.contains("/"), !name.hasPrefix(".") else { done(nil, "bad name"); return }
                var data: Data?
                if let t = body["text"] as? String { data = Data(t.utf8) }
                if let b = body["b64"] as? String { data = Data(base64Encoded: b) }
                guard let d = data else { done(nil, "nothing to write"); return }
                do {
                    try fm.createDirectory(at: LIB, withIntermediateDirectories: true)
                    try d.write(to: LIB.appendingPathComponent(name), options: .atomic)
                    done(true, nil)
                } catch { done(nil, error.localizedDescription) }
            case "open":
                if let s = body["url"] as? String, let u = URL(string: s) { DispatchQueue.main.async { NSWorkspace.shared.open(u) } }
                done(true, nil)
            case "reveal":
                DispatchQueue.main.async { NSWorkspace.shared.activateFileViewerSelecting([LIB]) }
                done(true, nil)
            default:
                done(nil, "unknown op " + op)
            }
        }
    }
}

final class App: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    var window: NSWindow!
    var web: WKWebView!
    let scheme = Scheme()

    func applicationDidFinishLaunching(_ n: Notification) {
        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(scheme, forURLScheme: "studio")
        cfg.userContentController.addScriptMessageHandler(Bridge(), contentWorld: .page, name: "studioMac")
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        cfg.mediaTypesRequiringUserActionForPlayback = []
        web = WKWebView(frame: .zero, configuration: cfg)
        web.uiDelegate = self
        web.navigationDelegate = self
        web.allowsMagnification = true
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 860),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Tune Studio"
        window.contentView = web
        window.setFrameAutosaveName("TuneStudioMain")
        if !window.setFrameUsingName("TuneStudioMain") { window.center() }
        window.makeKeyAndOrderFront(nil)
        buildMenu()
        web.load(URLRequest(url: URL(string: "studio://app/index.html")!))
        NSApp.activate(ignoringOtherApps: true)
        // TUNESTUDIO_TEST=seconds: print what the page shows after that long, then quit (for build checks)
        if let t = ProcessInfo.processInfo.environment["TUNESTUDIO_TEST"], let secs = Double(t) {
            DispatchQueue.main.asyncAfter(deadline: .now() + secs) {
                let js = "JSON.stringify({ver: document.querySelector('#ver').textContent, sync: document.querySelector('#syncPill').textContent, mac: !!(window.webkit && webkit.messageHandlers.studioMac), lib: document.querySelectorAll('#lib li').length, albums: document.querySelector('#albumList') ? document.querySelector('#albumList').innerText.slice(0, 300) : ''})"
                let body = ProcessInfo.processInfo.environment["TUNESTUDIO_JS"] ?? ("return " + js)
                self.web.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
                    switch r { case .success(let v): print(v); case .failure(let e): print("error:", e) }
                    exit(0)
                }
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

    func buildMenu() {
        let main = NSMenu()
        func add(_ title: String, _ items: [NSMenuItem]) {
            let it = NSMenuItem(); let m = NSMenu(title: title); items.forEach { m.addItem($0) }; it.submenu = m; main.addItem(it)
        }
        func item(_ t: String, _ a: Selector?, _ k: String, _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k); i.keyEquivalentModifierMask = mods; return i
        }
        add("Tune Studio", [item("About Tune Studio", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""), .separator(),
                            item("Hide Tune Studio", #selector(NSApplication.hide(_:)), "h"), .separator(),
                            item("Quit Tune Studio", #selector(NSApplication.terminate(_:)), "q")])
        let show = item("Show the iCloud Folder", #selector(revealLibrary), "")
        show.target = self
        add("File", [show, item("Close Window", #selector(NSWindow.performClose(_:)), "w")])
        add("Edit", [item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]), .separator(),
                     item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"),
                     item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a")])
        let reload = item("Reload", #selector(reloadPage), "r"); reload.target = self
        add("View", [reload, item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])])
        add("Window", [item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Zoom", #selector(NSWindow.performZoom(_:)), "")])
        NSApp.mainMenu = main
    }
    @objc func revealLibrary() { NSWorkspace.shared.activateFileViewerSelecting([LIB]) }
    @objc func reloadPage() { web.reload() }

    // links to the web open in the browser
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if a.shouldPerformDownload { decisionHandler(.download); return }
        if let u = a.request.url, u.scheme != "studio", u.scheme != "about", u.scheme != "blob", u.scheme != "data" {
            NSWorkspace.shared.open(u); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url { NSWorkspace.shared.open(u) }
        return nil
    }
    func webView(_ w: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ w: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func download(_ d: WKDownload, decideDestinationUsing r: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
        let dl = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        var dest = dl.appendingPathComponent(name); var n = 1
        while FileManager.default.fileExists(atPath: dest.path) { n += 1; dest = dl.appendingPathComponent("\((name as NSString).deletingPathExtension) \(n).\((name as NSString).pathExtension)") }
        completionHandler(dest)
    }
    // <input type=file>
    func webView(_ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = p.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { r in completionHandler(r == .OK ? panel.urls : nil) }
    }
    // microphone, for Record and Name that tune
    func webView(_ w: WKWebView, requestMediaCapturePermissionFor o: WKSecurityOrigin, initiatedByFrame f: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.grant)
    }
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = m; a.beginSheetModal(for: window) { _ in completionHandler() }
    }
    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = m; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn) }
    }
    func webView(_ w: WKWebView, runJavaScriptTextInputPanelWithPrompt p: String, defaultText d: String?, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = p; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        let t = NSTextField(frame: NSRect(x: 0, y: 0, width: 260, height: 24)); t.stringValue = d ?? ""; a.accessoryView = t
        a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn ? t.stringValue : nil) }
    }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
