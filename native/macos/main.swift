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
import Sparkle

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

/** The daemon and its tool as they look inside our bundle, under the current or the old app name. */
let OUR_CHILD = try! NSRegularExpression(pattern: "/(Full Circle|One Context)\\.app/Contents/MacOS/(node|octool)$")

/** Children of ours whose app is gone (force quit, crash), found by parent launchd and launch path. */
func orphans() -> [pid_t] {
    var pids = [pid_t](repeating: 0, count: 8192)
    let n = Int(proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size)))
    return pids.prefix(max(0, n)).filter { pid in
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard pid > 1, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size, info.pbi_ppid == 1, info.pbi_uid == getuid() else { return false }
        // The launch path, not proc_pidpath: an update may have deleted the file it runs from.
        var mib = [CTL_KERN, KERN_PROCARGS2, pid], len = 0
        guard sysctl(&mib, 3, nil, &len, nil, 0) == 0, len > 4 else { return false }
        var buf = [CChar](repeating: 0, count: len + 1)
        guard sysctl(&mib, 3, &buf, &len, nil, 0) == 0, len > 4 else { return false }
        let path = buf.withUnsafeBufferPointer { String(cString: $0.baseAddress! + 4) }
        return OUR_CHILD.firstMatch(in: path, range: NSRange(path.startIndex..., in: path)) != nil
    }
}

/**
 * End these processes and everything in their process groups: SIGTERM, up to `grace` seconds, then
 * SIGKILL. Plain system calls only, so it still works when the app itself is stuck.
 */
func endProcesses(_ pids: [pid_t], grace: Double) {
    func signal(_ sig: Int32) { for p in pids { if kill(-p, sig) != 0 { kill(p, sig) } } }
    // waitpid collects our own child; a process we didn't start answers ECHILD and kill() tells.
    func gone(_ p: pid_t) -> Bool { var st: Int32 = 0; return waitpid(p, &st, WNOHANG) == p || kill(p, 0) != 0 }
    var left = pids
    signal(SIGTERM)
    let until = Date().addingTimeInterval(grace)
    while true {
        left.removeAll(where: gone)
        if left.isEmpty || Date() > until { break }
        usleep(20_000)
    }
    signal(SIGKILL) // also ends helpers that outlived the daemon
    let hard = Date().addingTimeInterval(0.3)
    while !left.isEmpty && Date() < hard { left.removeAll(where: gone); usleep(10_000) }
}

/** Keeps the local daemon running, from its own thread so the window never waits on it. */
final class Daemon {
    private let lock = NSLock()
    private var pid: pid_t = 0
    private var quitting = false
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

    func start() { Thread.detachNewThread { self.supervise() } }

    /**
     * Clear what a force quit left behind, then run the bundled daemon and restart it if it dies.
     * One we don't own (a dev server) is used as it is, and replaced with ours once it stops.
     */
    private func supervise() {
        var pause = 1.0
        while !stopped() {
            let stale = orphans()
            if !stale.isEmpty {
                NSLog("Full Circle: ending \(stale.count) process(es) left by an earlier run")
                endProcesses(stale, grace: 1)
            }
            if healthy() { sleep(2); continue }
            let began = Date()
            if let ended = spawn() { ended.wait() }
            // A daemon that can't stay up (port taken) is retried less and less often.
            pause = Date().timeIntervalSince(began) > 30 ? 1 : min(pause * 2, 30)
            if !stopped() { Thread.sleep(forTimeInterval: pause) }
        }
    }

    private func stopped() -> Bool { lock.lock(); defer { lock.unlock() }; return quitting }

    /** Start the bundled daemon. The semaphore fires when it exits. */
    private func spawn() -> DispatchSemaphore? {
        let b = Bundle.main
        guard let node = b.url(forAuxiliaryExecutable: "node"), let res = b.resourceURL else { return nil }
        let p = Process()
        p.executableURL = node
        p.arguments = ["--disable-warning=ExperimentalWarning", res.appendingPathComponent("server/src/main.mjs").path]
        var env = ProcessInfo.processInfo.environment
        env["OC_PORT"] = String(PORT)
        env["OC_WEB_DIR"] = res.appendingPathComponent("web").path
        if let tool = b.url(forAuxiliaryExecutable: "octool") { env["OC_TOOL"] = tool.path }
        env["PATH"] = (env["PATH"] ?? "/usr/bin:/bin") + ":/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin"
        env["OC_PARENT_PIPE"] = "1"
        p.environment = env
        // We never write to this pipe. macOS closes it when the app goes, even on a force quit, and
        // the daemon exits when it sees that.
        let alive = Pipe()
        p.standardInput = alive
        if !FileManager.default.fileExists(atPath: logURL.path) {
            FileManager.default.createFile(atPath: logURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        if let h = try? FileHandle(forWritingTo: logURL) { h.seekToEndOfFile(); p.standardOutput = h; p.standardError = h }
        let ended = DispatchSemaphore(value: 0)
        p.terminationHandler = { [weak self] _ in
            _ = alive // held open for as long as the daemon runs
            if let self = self { self.lock.lock(); self.pid = 0; self.lock.unlock() }
            ended.signal()
        }
        lock.lock(); defer { lock.unlock() }
        if quitting { return nil }
        do { try p.run(); pid = p.processIdentifier; return ended } catch { NSLog("Full Circle: daemon failed to start: \(error)"); return nil }
    }

    func waitUntilReady(_ done: @escaping (Bool) -> Void) {
        Thread.detachNewThread {
            for _ in 0..<80 { if self.healthy() { DispatchQueue.main.async { done(true) }; return }; usleep(150_000) }
            DispatchQueue.main.async { done(false) }
        }
    }

    /** End our daemon and its children. Safe to call from any thread, more than once. */
    func stop() {
        lock.lock(); quitting = true; let p = pid; lock.unlock()
        if p > 0 { endProcesses([p], grace: 0.8) }
    }
}

/**
 * Quitting always ends the process. AppKit's own quit waits for work it queued on the shared thread
 * pool, so one stuck system call could hold it forever. This runs on a plain thread beside it.
 */
enum Quit {
    static let limit = 1.5
    private static let lock = NSLock()
    private static var begun = false

    static func begin(_ daemon: Daemon, wait: Double = limit) {
        lock.lock(); defer { lock.unlock() }
        if begun { return }
        begun = true
        Thread.detachNewThread {
            let until = Date().addingTimeInterval(wait)
            daemon.stop()
            Thread.sleep(until: until)
            _exit(0)
        }
    }

    /** `kill`, a shutdown script and Ctrl-C end the daemon too. The main thread isn't needed for it. */
    static func onSignals(_ daemon: Daemon) {
        guard pipe(&signalPipe) == 0 else { return }
        for sig in [SIGTERM, SIGINT, SIGHUP] { signal(sig) { _ in var b: UInt8 = 1; _ = write(signalPipe[1], &b, 1) } }
        Thread.detachNewThread {
            var b: UInt8 = 0
            while read(signalPipe[0], &b, 1) != 1 { if errno != EINTR { return } }
            begin(daemon, wait: 0)
        }
    }
}
var signalPipe: [Int32] = [-1, -1]

/** Every way to quit (menu, Dock, log out, AppleScript) lands in terminate. */
final class FullCircleApp: NSApplication {
    override func terminate(_ sender: Any?) {
        if let a = delegate as? App { Quit.begin(a.daemon) }
        super.terminate(sender)
    }
}

final class App: NSObject, NSApplicationDelegate, NSMenuItemValidation, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var web: WKWebView!
    let splash = Splash()
    var status: NSStatusItem!
    let daemon = Daemon()
    let perms = Perms()
    /**
     * Sparkle: checks the feed once a day, asks before it installs, and only takes a feed and a download
     * signed with our key. It quits us like the Dock does, so the daemon stops before the app is
     * replaced, and the new app starts its own. Settings are the SU keys in build.sh.
     */
    let updates = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: nil, userDriverDelegate: nil)
    let statusLine = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    let needsLine = NSMenuItem(title: "", action: #selector(openApp), keyEquivalent: "")

    /** AppKit refuses a Dock or log out quit while any dialog is open, so take that event ourselves. */
    func applicationWillFinishLaunching(_ n: Notification) {
        NSAppleEventManager.shared().setEventHandler(self, andSelector: #selector(quitEvent), forEventClass: AEEventClass(kCoreEventClass), andEventID: AEEventID(kAEQuitApplication))
    }
    @objc func quitEvent(_ e: NSAppleEventDescriptor, reply: NSAppleEventDescriptor) { NSApp.terminate(nil) }

    func applicationDidFinishLaunching(_ n: Notification) {
        daemon.start()
        buildWindow()
        buildStatusItem()
        web.loadHTMLString("", baseURL: nil) // wakes WebKit while the daemon starts
        daemon.waitUntilReady { ok in
            if ok { self.loadUI(BASE) } else {
                self.web.loadHTMLString(Self.failed, baseURL: nil)
                self.splash.finish()
            }
            self.refreshStatus()
        }
        Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { _ in self.refreshStatus() }
        perms.web = web
        perms.refreshLoginItem()
        perms.firstLaunch()
        perms.askAll()
        updates.startUpdater()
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
        window.backgroundColor = .white
        window.contentView = web
        splash.frame = web.bounds
        splash.autoresizingMask = [.width, .height]
        web.addSubview(splash)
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
        m.addItem(updateItem())
        m.addItem(.separator())
        m.addItem(withTitle: "Quit Full Circle", action: #selector(quit), keyEquivalent: "q").target = self
        status.menu = m
    }

    /** Sparkle greys this out while a check is running. */
    func updateItem() -> NSMenuItem {
        let i = NSMenuItem(title: "Check for Updates…", action: #selector(SPUStandardUpdaterController.checkForUpdates(_:)), keyEquivalent: "")
        i.target = updates
        return i
    }
    @objc func toggleDailyCheck() { updates.updater.automaticallyChecksForUpdates.toggle() }
    func validateMenuItem(_ i: NSMenuItem) -> Bool {
        if i.action == #selector(toggleDailyCheck) { i.state = updates.updater.automaticallyChecksForUpdates ? .on : .off }
        return true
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
    /** Quitting cuts every connected AI off, so say so the first time. After that, just quit. */
    @objc func quit() {
        let d = UserDefaults.standard
        if d.bool(forKey: "quitExplained") { return NSApp.terminate(nil) }
        let a = NSAlert()
        a.messageText = "Quit Full Circle?"
        a.informativeText = "Your connected AIs can't read your memory until you open it again. To keep it running, close the window instead. It stays in the menu bar."
        a.addButton(withTitle: "Quit")
        a.addButton(withTitle: "Cancel")
        NSApp.activate(ignoringOtherApps: true)
        if a.runModal() == .alertFirstButtonReturn { d.set(true, forKey: "quitExplained"); NSApp.terminate(nil) }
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

    // The page is up, and shows the same turning logo until it has something to show.
    // Loaded isn't painted yet, so wait two frames or the window blinks white.
    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        guard w.url?.host == BASE.host, splash.superview != nil else { return }
        w.callAsyncJavaScript("await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))", in: nil, in: .defaultClient) { _ in self.splash.finish() }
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

    static let failed = """
    <!doctype html><html><body style="position:fixed;inset:0;margin:0;display:grid;place-items:center;background:#fff;font:14px -apple-system,system-ui;color:#666">
    <style>svg{display:block;height:44px;margin:0 auto 16px;color:#111}</style><div>\(mark)Full Circle couldn't start. See ~/Library/Logs/One Context/daemon.log</div></body></html>
    """
    static let mark = Bundle.main.resourceURL.flatMap { try? String(contentsOf: $0.appendingPathComponent("server/icons/full-circle.svg"), encoding: .utf8) } ?? ""
}

/**
 * The loading screen: only the logo, turning. Drawn natively because WebKit takes a second or two to
 * wake. app/index.html carries on with the same logo, timed to the clock so there's no jump.
 */
final class Splash: NSView {
    private let logo = CALayer()

    init() {
        super.init(frame: .zero)
        wantsLayer = true
        layer?.backgroundColor = .white
        setAccessibilityElement(true)
        setAccessibilityRole(.progressIndicator)
        setAccessibilityLabel("Loading")
        logo.bounds = CGRect(x: 0, y: 0, width: 56, height: 56)
        if let img = NSImage(data: Data(App.mark.replacingOccurrences(of: "currentColor", with: "#0a0a0a").utf8)) {
            img.size = logo.bounds.size
            logo.contents = img.layerContents(forContentsScale: 2)
            logo.contentsScale = 2
            logo.contentsGravity = .resizeAspect
        }
        layer?.addSublayer(logo)
        let calm = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let a = CABasicAnimation(keyPath: calm ? "opacity" : "transform.rotation.z")
        a.fromValue = calm ? 1 : 0
        a.toValue = calm ? 0.45 : -2 * Double.pi
        a.duration = calm ? 1.2 : 1.8
        a.autoreverses = calm
        if calm { a.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut) }
        a.repeatCount = .infinity
        a.isRemovedOnCompletion = false
        a.timeOffset = Date().timeIntervalSince1970.truncatingRemainder(dividingBy: 7.2)
        logo.add(a, forKey: "turn")
    }
    required init?(coder: NSCoder) { nil }

    override func layout() {
        super.layout()
        CATransaction.begin(); CATransaction.setDisableActions(true)
        logo.position = CGPoint(x: bounds.midX, y: bounds.midY)
        CATransaction.commit()
    }

    func finish() { removeFromSuperview() }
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

    /**
     * AppleEvents consent for one app. Blocks while macOS shows the prompt when ask is true.
     * The reply arrives on the shared thread pool, so never call this from there: enough calls at
     * once fill the pool, none can finish, and the whole app (quitting too) hangs.
     */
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

    // One queue per app: a target that never answers (Messages does this) holds up only itself.
    private static let checkQueues = Dictionary(uniqueKeysWithValues: automationTargets.map { ($0.key, DispatchQueue(label: "oc.perms.check.\($0.key)")) })
    private static let askQueues = Dictionary(uniqueKeysWithValues: automationTargets.map { ($0.key, DispatchQueue(label: "oc.perms.ask.\($0.key)")) })
    private static let snapQueue = DispatchQueue(label: "oc.perms.snapshot")
    // On the main thread only.
    private static var waiting: [([String: Any]) -> Void] = []
    private static var reading = false
    // Under autoLock.
    private static let autoLock = NSLock()
    private static var autoKnown = Dictionary(uniqueKeysWithValues: automationTargets.map { ($0.key, "unknown") })
    private static var autoBusy: Set<String> = []

    /** Consent for every automation target. One that is slow or stuck keeps its last known answer. */
    private static func automations() -> [String: String] {
        let group = DispatchGroup()
        for t in automationTargets {
            autoLock.lock()
            let free = autoBusy.insert(t.key).inserted
            autoLock.unlock()
            guard free else { continue } // still waiting for macOS from an earlier read
            checkQueues[t.key]!.async(group: group) {
                let a = automation(t.bundle, ask: false)
                autoLock.lock(); autoKnown[t.key] = a; autoBusy.remove(t.key); autoLock.unlock()
            }
        }
        _ = group.wait(timeout: .now() + 2)
        autoLock.lock(); defer { autoLock.unlock() }
        return autoKnown
    }

    /**
     * Full Perms object. Call on main; it reads off the main thread and calls back on main. One read
     * runs at a time. Everyone who asks meanwhile shares the next one, so a burst costs two reads.
     */
    static func snapshot(_ done: @escaping ([String: Any]) -> Void) {
        waiting.append(done)
        if !reading { read() }
    }

    private static func read() {
        reading = true
        let callers = waiting
        waiting = []
        snapQueue.async {
            var p: [String: Any] = [
                "fda": fda(), "contacts": contacts(), "calendar": eventKit(.event), "reminders": eventKit(.reminder),
                "photos": photos(), "automation": automations(), "loginItem": loginItem(),
            ]
            notifications { n in
                p["notifications"] = n
                DispatchQueue.main.async {
                    reading = false
                    if !waiting.isEmpty { read() }
                    for c in callers { c(p) }
                }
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
                // Answer once: when the prompt is settled, or after a minute if macOS never comes back.
                var answered = false
                let answer = { if !answered { answered = true; done() } }
                Self.askQueues[t.key]!.async {
                    let denied = Self.automation(t.bundle, ask: true) == "denied"
                    DispatchQueue.main.async { if denied { self.openPane("automation") }; answer() }
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 60, execute: answer)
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
            let auto = Self.automations()
            for t in Self.automationTargets where auto[t.key] != "granted" && auto[t.key] != "denied" { keys.append("automation:" + t.key) }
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

let delegate = App()
let app = FullCircleApp.shared
app.delegate = delegate
Quit.onSignals(delegate.daemon)
app.setActivationPolicy(.regular)
let menu = NSMenu(), item = NSMenuItem(); menu.addItem(item)
let sub = NSMenu()
sub.addItem(withTitle: "About Full Circle", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
sub.addItem(delegate.updateItem())
sub.addItem(withTitle: "Check for Updates Daily", action: #selector(App.toggleDailyCheck), keyEquivalent: "").target = delegate
sub.addItem(.separator())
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
