// Full Circle for Mac: starts the local daemon (bundled node + server/) as a child process,
// shows the UI it serves in a native window, and keeps a menu bar item with sync status.
// Closing the window keeps Full Circle running so paired AIs can still reach it.
import AppKit
import WebKit
import Contacts
import EventKit
import Photos
import UserNotifications
import ServiceManagement
import CoreServices

let PORT = 47615
let BASE = URL(string: "http://127.0.0.1:\(PORT)/")!

/** The daemon's UI token (<data dir>/ui.token, 0600). The REST API refuses requests without it. */
func uiToken() -> String? {
    let env = ProcessInfo.processInfo.environment
    let dir = env["OC_DATA_DIR"].map { URL(fileURLWithPath: $0) }
        ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/One Context")
    let t = (try? String(contentsOf: dir.appendingPathComponent("ui.token"), encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
    return (t?.isEmpty == false) ? t : nil
}

/** A request to the daemon's REST API, carrying the UI token. */
func apiRequest(_ path: String, method: String = "GET") -> URLRequest {
    var r = URLRequest(url: BASE.appendingPathComponent(path))
    r.httpMethod = method
    if let t = uiToken() { r.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
    if method != "GET" { r.setValue("application/json", forHTTPHeaderField: "content-type"); r.httpBody = "{}".data(using: .utf8) }
    return r
}

/** Top strip you can drag the window by, since the web view eats mouse-downs. */
final class DragStrip: NSView {
    override var mouseDownCanMoveWindow: Bool { true }
    override func mouseDown(with e: NSEvent) { window?.performDrag(with: e) }
}

final class Daemon {
    var proc: Process?
    var ownsProcess = false
    var quitting = false
    let logURL: URL = {
        let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/One Context")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return dir.appendingPathComponent("daemon.log")
    }()

    func healthy() -> Bool {
        var ok = false
        let sem = DispatchSemaphore(value: 0)
        var req = URLRequest(url: BASE.appendingPathComponent("api/health"))
        req.timeoutInterval = 1
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            ok = (resp as? HTTPURLResponse)?.statusCode == 200 && data.map { String(decoding: $0, as: UTF8.self).contains("\"ok\":true") } == true
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 1.5)
        return ok
    }

    /** Start the bundled daemon unless one is already answering (dev server or a previous launch). */
    func start() {
        if healthy() { return }
        let b = Bundle.main
        guard let node = b.url(forAuxiliaryExecutable: "node"), let res = b.resourceURL else { return }
        let p = Process()
        p.executableURL = node
        p.arguments = ["--disable-warning=ExperimentalWarning", res.appendingPathComponent("server/src/main.mjs").path]
        var env = ProcessInfo.processInfo.environment
        env["OC_PORT"] = String(PORT)
        env["OC_WEB_DIR"] = res.appendingPathComponent("web").path
        if let tool = b.url(forAuxiliaryExecutable: "octool") { env["OC_TOOL"] = tool.path }
        env["PATH"] = (env["PATH"] ?? "/usr/bin:/bin") + ":/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"
        p.environment = env
        if !FileManager.default.fileExists(atPath: logURL.path) {
            FileManager.default.createFile(atPath: logURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        if let h = try? FileHandle(forWritingTo: logURL) { h.seekToEndOfFile(); p.standardOutput = h; p.standardError = h }
        p.terminationHandler = { [weak self] _ in
            guard let self = self, !self.quitting else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.start() }
        }
        do { try p.run(); proc = p; ownsProcess = true } catch { NSLog("Full Circle: daemon failed to start: \(error)") }
    }

    func waitUntilReady(_ done: @escaping (Bool) -> Void) {
        DispatchQueue.global().async {
            for _ in 0..<80 { if self.healthy() { DispatchQueue.main.async { done(true) }; return }; usleep(150_000) }
            DispatchQueue.main.async { done(false) }
        }
    }

    func stop() { quitting = true; if ownsProcess { proc?.terminate() } }
}

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var web: WKWebView!
    var status: NSStatusItem!
    let daemon = Daemon()
    let perms = Perms()
    let statusLine = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    let needsLine = NSMenuItem(title: "", action: #selector(openApp), keyEquivalent: "")

    func applicationDidFinishLaunching(_ n: Notification) {
        daemon.start()
        buildWindow()
        buildStatusItem()
        web.loadHTMLString(Self.splash, baseURL: nil)
        daemon.waitUntilReady { ok in
            if ok { self.loadUI(BASE) } else {
                self.web.loadHTMLString(Self.splash.replacingOccurrences(of: "Starting Full Circle", with: "Full Circle couldn't start. See ~/Library/Logs/One Context/daemon.log"), baseURL: nil)
            }
            self.refreshStatus()
        }
        Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { _ in self.refreshStatus() }
        perms.web = web
        perms.refreshLoginItem()
        perms.firstLaunch()
        perms.askAll()
        // Watch for grants made in System Settings: poll while our window is key, and on activation.
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in if self.window.isKeyWindow { self.perms.refresh() } }
        NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in self.perms.refresh() }
    }

    func buildWindow() {
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.addUserScript(WKUserScript(source: Perms.bridgeJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.userContentController.addScriptMessageHandler(perms, contentWorld: .page, name: "oc")
        web = WKWebView(frame: .zero, configuration: cfg)
        web.setValue(false, forKey: "drawsBackground")
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1180, height: 780),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.title = "Full Circle"
        window.minSize = NSSize(width: 980, height: 640)
        window.setFrameAutosaveName("OneContextMain")
        window.isReleasedWhenClosed = false
        window.contentView = web
        let strip = DragStrip()
        strip.translatesAutoresizingMaskIntoConstraints = false
        web.addSubview(strip)
        NSLayoutConstraint.activate([
            strip.topAnchor.constraint(equalTo: web.topAnchor),
            strip.leadingAnchor.constraint(equalTo: web.leadingAnchor),
            strip.trailingAnchor.constraint(equalTo: web.trailingAnchor),
            strip.heightAnchor.constraint(equalToConstant: 22),
        ])
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func buildStatusItem() {
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let url = Bundle.main.url(forResource: "StatusIcon", withExtension: "svg"), let img = NSImage(contentsOf: url) {
            img.isTemplate = true
            img.size = NSSize(width: 18, height: 18)
            status.button?.image = img
        } else {
            status.button?.title = "◐"
        }
        status.button?.toolTip = "Full Circle"
        let m = NSMenu()
        statusLine.isEnabled = false
        m.addItem(statusLine)
        needsLine.target = self
        needsLine.action = #selector(grantAccess)
        needsLine.isHidden = true
        m.addItem(needsLine)
        m.addItem(.separator())
        m.addItem(withTitle: "Open Full Circle", action: #selector(openApp), keyEquivalent: "o").target = self
        m.addItem(withTitle: "Sync Now", action: #selector(syncNow), keyEquivalent: "r").target = self
        m.addItem(withTitle: "Permissions…", action: #selector(grantAccess), keyEquivalent: "").target = self
        m.addItem(withTitle: "Help & Feedback…", action: #selector(openHelp), keyEquivalent: "").target = self
        m.addItem(.separator())
        m.addItem(withTitle: "Quit Full Circle", action: #selector(quit), keyEquivalent: "q").target = self
        status.menu = m
    }

    /** Pull a small status summary from the daemon for the menu bar. */
    func refreshStatus() {
        URLSession.shared.dataTask(with: apiRequest("api/state")) { data, _, _ in
            guard let data = data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                DispatchQueue.main.async { self.statusLine.title = "Not running" }
                return
            }
            let sources = j["sources"] as? [[String: Any]] ?? []
            let items = (j["totals"] as? [String: Any])?["items"] as? Int ?? 0
            let syncing = sources.first { ($0["syncing"] as? Bool) == true }?["name"] as? String
            let last = sources.compactMap { $0["lastSyncAt"] as? Double }.max() ?? 0
            let needs = sources.filter { ($0["enabled"] as? Bool) == true && ($0["state"] as? String) == "needs_permission" }.count
            let f = NumberFormatter(); f.numberStyle = .decimal
            let count = f.string(from: NSNumber(value: items)) ?? "\(items)"
            var line: String
            if let s = syncing { line = "Syncing \(s)…" } else if last > 0 {
                let mins = Int((Date().timeIntervalSince1970 * 1000 - last) / 60000)
                line = "Synced " + (mins < 1 ? "just now" : "\(mins) min ago")
            } else { line = "Starting…" }
            line += " · \(count) items"
            DispatchQueue.main.async {
                self.statusLine.title = line
                self.needsLine.isHidden = needs == 0
                self.needsLine.title = "\(needs) source\(needs == 1 ? " needs" : "s need") access…"
            }
        }.resume()
    }

    @objc func openApp() {
        if web.url == nil || web.url?.scheme == "about" { loadUI(BASE) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc func grantAccess() {
        loadUI(URL(string: "#settings", relativeTo: BASE)!)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc func syncNow() {
        URLSession.shared.dataTask(with: apiRequest("api/sync", method: "POST")) { _, _, _ in DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.refreshStatus() } }.resume()
    }
    /** Quitting cuts every connected AI off, so say so once before it happens. */
    @objc func quit() {
        let a = NSAlert()
        a.messageText = "Quit Full Circle?"
        a.informativeText = "Your connected AIs can't read your memory until you open it again. To keep it running, close the window instead. It stays in the menu bar."
        a.addButton(withTitle: "Quit")
        a.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        if a.runModal() == .alertFirstButtonReturn { NSApp.terminate(nil) }
    }

    @objc func openHelp() { NSWorkspace.shared.open(URL(string: "https://github.com/Full-Circle-Memory/full-circle/blob/main/SUPPORT.md")!) }
    @objc func reportProblem() { NSWorkspace.shared.open(URL(string: "https://github.com/Full-Circle-Memory/full-circle/issues/new/choose")!) }

    /** Hand the web view the UI token as an HttpOnly, SameSite=Strict cookie, then load. */
    func loadUI(_ url: URL) {
        guard let t = uiToken(), let c = HTTPCookie(properties: [
            .domain: "127.0.0.1", .path: "/", .name: "oc_ui", .value: t,
            HTTPCookiePropertyKey("HttpOnly"): "TRUE", .sameSitePolicy: HTTPCookieStringPolicy.sameSiteStrict,
        ]) else { web.load(URLRequest(url: url)); return }
        web.configuration.websiteDataStore.httpCookieStore.setCookie(c) { self.web.load(URLRequest(url: url)) }
    }

    // Links that leave the app (docs, System Settings) open in the default browser.
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, a.navigationType == .linkActivated, u.host != "127.0.0.1" {
            NSWorkspace.shared.open(u); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url { NSWorkspace.shared.open(u) }
        return nil
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ a: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ a: NSApplication, hasVisibleWindows: Bool) -> Bool { openApp(); return true }
    func applicationWillTerminate(_ n: Notification) { daemon.stop() }

    static let splash = """
    <html><body style="margin:0;height:100vh;display:grid;place-items:center;background:#fbfbfa;font:14px -apple-system,system-ui;color:#8a8a8a">
    <style>svg{display:block;height:44px;margin:0 auto 16px;color:#111}</style><div>\(mark)Starting Full Circle</div></body></html>
    """
    static let mark = Bundle.main.resourceURL.flatMap { try? String(contentsOf: $0.appendingPathComponent("server/icons/full-circle.svg"), encoding: .utf8) } ?? ""
}

/** macOS privacy state for the Grant Access screen, exposed to the web UI as window.ocNative. */
final class Perms: NSObject, WKScriptMessageHandlerWithReply {
    weak var web: WKWebView?
    var last = ""
    var busy = false

    /** Apps we may script. The daemon uses System Events for the folder picker. */
    static let automationTargets: [(key: String, bundle: String, path: String)] = [
        ("messages", "com.apple.MobileSMS", "/System/Applications/Messages.app"),
        ("notes", "com.apple.Notes", "/System/Applications/Notes.app"),
        ("reminders", "com.apple.reminders", "/System/Applications/Reminders.app"),
        ("calendar", "com.apple.iCal", "/System/Applications/Calendar.app"),
        ("systemEvents", "com.apple.systemevents", "/System/Library/CoreServices/System Events.app"),
    ]
    static let fdaProbes = ["Library/Messages/chat.db", "Library/Safari/History.db", "Library/Application Support/com.apple.TCC/TCC.db"]
    static let panes: [String: String] = [
        "fda": "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
        "contacts": "x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts",
        "calendar": "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars",
        "reminders": "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders",
        "photos": "x-apple.systempreferences:com.apple.preference.security?Privacy_Photos",
        "automation": "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
        "notifications": "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.onecontext.app",
        "loginItem": "x-apple.systempreferences:com.apple.LoginItems-Settings.extension",
    ]

    static let bridgeJS = """
    (() => {
      const call = (op, a) => window.webkit.messageHandlers.oc.postMessage(Object.assign({ op }, a || {}));
      window.__OC_NATIVE__ = true;
      window.ocNative = {
        perms: () => call("perms"),
        request: (key) => call("request", { key: String(key) }),
        openPane: (key) => { call("openPane", { key: String(key) }); },
        setLoginItem: (on) => call("setLoginItem", { on: !!on }),
        notify: (title, body) => { call("notify", { title: String(title), body: String(body) }); },
      };
    })();
    """

    // MARK: status

    static func fda() -> String {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        var sawDenied = false
        for rel in fdaProbes {
            let fd = open(home + "/" + rel, O_RDONLY)
            if fd >= 0 { close(fd); return "granted" }
            if errno == EPERM || errno == EACCES { sawDenied = true }
        }
        return sawDenied ? "denied" : "unknown"
    }

    static func contacts() -> String {
        switch CNContactStore.authorizationStatus(for: .contacts) {
        case .authorized: return "granted"
        case .denied: return "denied"
        case .restricted: return "restricted"
        case .notDetermined: return "notDetermined"
        default: return "granted" // limited
        }
    }

    static func eventKit(_ t: EKEntityType) -> String {
        let s = EKEventStore.authorizationStatus(for: t)
        switch s.rawValue {
        case 3: return "granted" // authorized / fullAccess
        case 4: return "denied" // writeOnly: we can't read
        case 2: return "denied"
        case 1: return "restricted"
        case 0: return "notDetermined"
        default: return "unknown"
        }
    }

    static func photos() -> String {
        switch PHPhotoLibrary.authorizationStatus(for: .readWrite) {
        case .authorized, .limited: return "granted"
        case .denied: return "denied"
        case .restricted: return "restricted"
        case .notDetermined: return "notDetermined"
        @unknown default: return "unknown"
        }
    }

    static func notifications(_ done: @escaping (String) -> Void) {
        UNUserNotificationCenter.current().getNotificationSettings { s in
            switch s.authorizationStatus {
            case .authorized, .provisional: done("granted")
            case .denied: done("denied")
            case .notDetermined: done("notDetermined")
            default: done("unknown")
            }
        }
    }

    /** AppleEvents consent for one app. Blocks while macOS shows the prompt when ask is true. */
    static func automation(_ bundle: String, ask: Bool) -> String {
        var addr = AEAddressDesc()
        let id = Array(bundle.utf8)
        guard AECreateDesc(typeApplicationBundleID, id, id.count, &addr) == noErr else { return "unknown" }
        defer { AEDisposeDesc(&addr) }
        let r = AEDeterminePermissionToAutomateTarget(&addr, typeWildCard, typeWildCard, ask)
        switch r {
        case noErr: return "granted"
        case OSStatus(errAEEventNotPermitted): return "denied"
        case OSStatus(errAEEventWouldRequireUserConsent): return "notDetermined"
        default: return "unknown" // app not running (procNotFound) or other
        }
    }

    static func loginItem() -> String {
        switch SMAppService.mainApp.status {
        case .enabled: return "granted"
        case .requiresApproval: return "denied"
        case .notRegistered: return "notDetermined"
        default: return "unknown"
        }
    }

    /** Full Perms object. Runs off the main thread; calls back on main. */
    static func snapshot(_ done: @escaping ([String: Any]) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            var auto: [String: String] = [:]
            for t in automationTargets { auto[t.key] = automation(t.bundle, ask: false) }
            var p: [String: Any] = [
                "fda": fda(), "contacts": contacts(), "calendar": eventKit(.event), "reminders": eventKit(.reminder),
                "photos": photos(), "automation": auto, "loginItem": loginItem(),
            ]
            notifications { n in
                p["notifications"] = n
                DispatchQueue.main.async { done(p) }
            }
        }
    }

    // MARK: live updates

    /** Recompute; if anything changed, tell the page and ask the daemon to resync unlocked sources. */
    func refresh() {
        if busy { return }
        busy = true
        Self.snapshot { p in
            self.busy = false
            self.publish(p)
        }
    }

    func publish(_ p: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: p, options: [.sortedKeys]) else { return }
        let json = String(decoding: data, as: UTF8.self)
        if json == last { return }
        let first = last.isEmpty
        last = json
        web?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('oc-perms', { detail: \(json) }))", completionHandler: nil)
        if !first { Self.recheck() }
    }

    static func recheck() {
        URLSession.shared.dataTask(with: apiRequest("api/permissions/recheck", method: "POST")).resume()
    }

    // MARK: requests

    func openPane(_ key: String) {
        let k = key.hasPrefix("automation") ? "automation" : key
        if let s = Self.panes[k], let u = URL(string: s) { NSWorkspace.shared.open(u) }
    }

    /** Ask macOS for one permission. Already-denied ones can only change in System Settings, so open that pane. */
    func request(_ key: String, _ done: @escaping () -> Void) {
        NSApp.activate(ignoringOtherApps: true)
        let main = { DispatchQueue.main.async(execute: done) }
        switch key {
        case "fda":
            _ = Self.fda() // touching a protected file makes Full Circle show up in the list
            if Self.fda() != "granted" { openPane("fda") }
            main()
        case "contacts":
            if Self.contacts() == "notDetermined" { CNContactStore().requestAccess(for: .contacts) { _, _ in main() } } else { openPane(key); main() }
        case "calendar", "reminders":
            let t: EKEntityType = key == "calendar" ? .event : .reminder
            guard Self.eventKit(t) == "notDetermined" else { openPane(key); return main() }
            let store = EKEventStore()
            if #available(macOS 14.0, *) {
                if t == .event { store.requestFullAccessToEvents { _, _ in _ = store; main() } } else { store.requestFullAccessToReminders { _, _ in _ = store; main() } }
            } else {
                store.requestAccess(to: t) { _, _ in _ = store; main() }
            }
        case "photos":
            if Self.photos() == "notDetermined" { PHPhotoLibrary.requestAuthorization(for: .readWrite) { _ in main() } } else { openPane(key); main() }
        case "notifications":
            Self.notifications { s in
                if s == "notDetermined" { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in main() } } else { DispatchQueue.main.async { self.openPane(key) }; main() }
            }
        case "loginItem":
            setLoginItem(true)
            if Self.loginItem() == "denied" { openPane(key) }
            main()
        default:
            guard key.hasPrefix("automation:"), let t = Self.automationTargets.first(where: { "automation:" + $0.key == key }) else { return main() }
            launchHidden(t.bundle, t.path) {
                DispatchQueue.global(qos: .userInitiated).async {
                    if Self.automation(t.bundle, ask: true) == "denied" { DispatchQueue.main.async { self.openPane("automation") } }
                    main()
                }
            }
        }
    }

    /** AppleEvents consent needs the target running. Start it in the background if it isn't. */
    func launchHidden(_ bundle: String, _ path: String, _ then: @escaping () -> Void) {
        if !NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty { return then() }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = false
        cfg.hides = true
        NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: path), configuration: cfg) { _, _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0, execute: then)
        }
    }

    func setLoginItem(_ on: Bool) {
        do {
            if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
        } catch { NSLog("Full Circle: login item \(on ? "register" : "unregister") failed: \(error)") }
    }

    /** The login item remembers the app's path, so it goes stale when the app moves or is renamed. */
    func refreshLoginItem() {
        let d = UserDefaults.standard
        let path = Bundle.main.bundlePath, was = Self.loginItem()
        guard d.bool(forKey: "didFirstLaunch"), d.string(forKey: "loginItemPath") != path else { return }
        d.set(path, forKey: "loginItemPath")
        if was == "granted" || was == "unknown" { setLoginItem(false); setLoginItem(true) }
        NSLog("Full Circle: login item was \(was), now \(Self.loginItem())")
    }

    /**
     * Once per installed version: ask for every permission still undecided, one prompt after
     * another, so the Allow dialogs are waiting on screen. Granted or denied ones are skipped
     * (no panes pop open). Full Disk Access can't be asked for: its pane opens last, once.
     */
    func askAll() {
        let d = UserDefaults.standard
        let path = Bundle.main.bundlePath
        let installed = path.hasPrefix("/Applications/") || path.hasPrefix(FileManager.default.homeDirectoryForCurrentUser.path + "/Applications/")
        guard installed, !d.bool(forKey: "askedAll.v3") else { return }
        d.set(true, forKey: "askedAll.v3")
        Self.notifications { note in
            var keys: [String] = []
            if Self.contacts() == "notDetermined" { keys.append("contacts") }
            if Self.eventKit(.event) == "notDetermined" { keys.append("calendar") }
            if Self.eventKit(.reminder) == "notDetermined" { keys.append("reminders") }
            if Self.photos() == "notDetermined" { keys.append("photos") }
            if note == "notDetermined" { keys.append("notifications") }
            for t in Self.automationTargets where Self.automation(t.bundle, ask: false) != "granted" && Self.automation(t.bundle, ask: false) != "denied" { keys.append("automation:" + t.key) }
            if Self.fda() != "granted" { keys.append("fda") }
            DispatchQueue.main.async { self.chain(keys) }
        }
    }
    private func chain(_ keys: [String]) {
        guard let k = keys.first else { return refresh() }
        request(k) { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.chain(Array(keys.dropFirst())) } }
    }

    /** First launch from an installed copy: start at login by default, and say hello if allowed. */
    func firstLaunch() {
        let d = UserDefaults.standard
        let path = Bundle.main.bundlePath
        let installed = path.hasPrefix("/Applications/") || path.hasPrefix(FileManager.default.homeDirectoryForCurrentUser.path + "/Applications/")
        guard installed, !d.bool(forKey: "didFirstLaunch") else { return }
        d.set(true, forKey: "didFirstLaunch")
        if Self.loginItem() != "granted" { setLoginItem(true) }
        Self.notify("Full Circle is running", "It starts when you log in and keeps your context fresh.")
    }

    static func notify(_ title: String, _ body: String) {
        notifications { s in
            guard s == "granted" else { return }
            let c = UNMutableNotificationContent()
            c.title = title
            c.body = body
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: c, trigger: nil))
        }
    }

    // MARK: bridge

    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard m.frameInfo.isMainFrame, m.frameInfo.request.url?.host == "127.0.0.1" || m.webView?.url?.host == "127.0.0.1" else {
            return replyHandler(nil, "not allowed")
        }
        let b = m.body as? [String: Any] ?? [:]
        let key = b["key"] as? String ?? ""
        let reply: () -> Void = {
            Self.snapshot { p in
                self.publish(p)
                replyHandler(p, nil)
            }
        }
        switch b["op"] as? String {
        case "perms": reply()
        case "request": request(key, reply)
        case "openPane": openPane(key); replyHandler(true, nil)
        case "setLoginItem": setLoginItem(b["on"] as? Bool ?? true); reply()
        case "notify":
            Self.notify(b["title"] as? String ?? "", b["body"] as? String ?? "")
            replyHandler(true, nil)
        default: replyHandler(nil, "unknown op")
        }
    }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
let menu = NSMenu(), item = NSMenuItem(); menu.addItem(item)
let sub = NSMenu()
sub.addItem(withTitle: "Hide Full Circle", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
sub.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
sub.addItem(withTitle: "Quit Full Circle", action: #selector(App.quit), keyEquivalent: "q").target = delegate
item.submenu = sub
// Edit menu so ⌘C / ⌘V / ⌘A work inside the web view.
let editItem = NSMenuItem(); menu.addItem(editItem)
let edit = NSMenu(title: "Edit")
edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
editItem.submenu = edit
let helpItem = NSMenuItem(); menu.addItem(helpItem)
let help = NSMenu(title: "Help")
help.addItem(withTitle: "Full Circle Help", action: #selector(App.openHelp), keyEquivalent: "?").target = delegate
help.addItem(withTitle: "Report a Problem…", action: #selector(App.reportProblem), keyEquivalent: "").target = delegate
helpItem.submenu = help
app.helpMenu = help
app.mainMenu = menu
app.run()
