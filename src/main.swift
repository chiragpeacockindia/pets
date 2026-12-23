// Codex Pets — standalone macOS overlay that reacts to Codex hook events.
//
// The app owns a transparent, click-through, always-on-top window that covers
// the primary display. A WKWebView inside it renders the shared vector art
// (web/overlay.ts + web/art.ts), and a tiny loopback HTTP server receives
// events from hooks/codex-pets-hook.sh:
//
//     Codex hook -> curl POST 127.0.0.1:47831/hook -> WKWebView PetsBridge
//
// A menu-bar item controls pause/resume, pet selection, test moods, hiding,
// and "start at login".

import Cocoa
import WebKit
import Darwin

let kBundleID = "com.chirag.codex-pets"
let kHTTPPort: UInt16 = 47831
let kLogPath = "Library/Logs/CodexPets.log"

// MARK: - Logging

enum Log {
    static let fileURL: URL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(kLogPath)
    private static let queue = DispatchQueue(label: "codex-pets.log")
    private static let formatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    static func startFresh() {
        let fm = FileManager.default
        try? fm.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let attrs = try? fm.attributesOfItem(atPath: fileURL.path),
           let size = attrs[.size] as? NSNumber,
           size.intValue > 2 * 1024 * 1024 {
            try? fm.removeItem(at: fileURL)
        }
    }

    static func write(_ message: String) {
        let line = "[\(formatter.string(from: Date()))] \(message)\n"
        guard let data = line.data(using: .utf8) else { return }
        queue.async {
            let fm = FileManager.default
            if !fm.fileExists(atPath: fileURL.path) {
                try? data.write(to: fileURL)
                return
            }
            if let handle = try? FileHandle(forWritingTo: fileURL) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: data)
            }
        }
    }
}

// MARK: - Loopback HTTP server (POSIX sockets)

struct ServerError: Error, CustomStringConvertible {
    let message: String
    init(_ message: String) { self.message = message }
    var description: String { message }
}

final class LocalHTTPServer {
    /// (method, target including query, body) -> (status, contentType, payload)
    typealias Handler = (_ method: String, _ target: String, _ body: Data) -> (Int, String, Data)

    private let acceptQueue = DispatchQueue(label: "codex-pets.http.accept")
    private var listenFD: Int32 = -1
    private var source: DispatchSourceRead?
    var handler: Handler?

    func start(port: UInt16) throws {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw ServerError("socket() failed: errno \(errno)") }

        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

        let bindResult = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindResult == 0 else {
            let e = errno
            close(fd)
            throw ServerError("bind(127.0.0.1:\(port)) failed: \(String(cString: strerror(e)))")
        }
        guard listen(fd, 32) == 0 else {
            let e = errno
            close(fd)
            throw ServerError("listen() failed: \(String(cString: strerror(e)))")
        }
        let flags = fcntl(fd, F_GETFL, 0)
        _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)

        listenFD = fd
        let src = DispatchSource.makeReadSource(fileDescriptor: fd, queue: acceptQueue)
        src.setEventHandler { [weak self] in self?.acceptLoop() }
        src.setCancelHandler { close(fd) }
        src.resume()
        source = src
    }

    func stop() {
        source?.cancel()
        source = nil
        listenFD = -1
    }

    private func acceptLoop() {
        while true {
            var caddr = sockaddr()
            var clen = socklen_t(MemoryLayout<sockaddr>.size)
            let cfd = accept(listenFD, &caddr, &clen)
            if cfd < 0 { break }
            var yes: Int32 = 1
            setsockopt(cfd, SOL_SOCKET, SO_NOSIGPIPE, &yes, socklen_t(MemoryLayout<Int32>.size))
            DispatchQueue.global(qos: .utility).async { [weak self] in self?.serve(cfd) }
        }
    }

    private func serve(_ fd: Int32) {
        defer { close(fd) }

        var tv = timeval(tv_sec: 1, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        let headerEnd = Data("\r\n\r\n".utf8)
        let maxBody = 2 * 1024 * 1024
        var data = Data()
        var headerRange: Range<Data.Index>?
        var contentLength = 0
        var buf = [UInt8](repeating: 0, count: 16 * 1024)

        while true {
            let n = buf.withUnsafeMutableBytes { recv(fd, $0.baseAddress, $0.count, 0) }
            if n <= 0 { break }
            data.append(buf, count: n)

            if headerRange == nil, let r = data.range(of: headerEnd) {
                headerRange = r
                let head = String(decoding: data.subdata(in: data.startIndex..<r.lowerBound), as: UTF8.self)
                for line in head.components(separatedBy: "\r\n") {
                    let parts = line.split(separator: ":", maxSplits: 1)
                    if parts.count == 2, parts[0].lowercased() == "content-length" {
                        contentLength = Int(parts[1].trimmingCharacters(in: .whitespaces)) ?? 0
                    }
                }
                if contentLength > maxBody {
                    writeResponse(fd, status: 413, contentType: "application/json", payload: Data("{\"error\":\"too large\"}".utf8))
                    return
                }
            }

            if let r = headerRange {
                let bodyLen = data.count - (r.upperBound - data.startIndex)
                if bodyLen >= contentLength { break }
            }
            if data.count > maxBody + 64 * 1024 { break }
        }

        guard let r = headerRange else { return }
        let head = String(decoding: data.subdata(in: data.startIndex..<r.lowerBound), as: UTF8.self)
        let requestLine = head.components(separatedBy: "\r\n").first ?? ""
        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2 else { return }

        let method = String(parts[0])
        let target = String(parts[1])
        let bodyStart = r.upperBound
        var body = Data()
        if bodyStart < data.endIndex, contentLength > 0 {
            let end = min(data.endIndex, bodyStart + contentLength)
            body = data.subdata(in: bodyStart..<end)
        }

        let result = handler?(method, target, body) ?? (404, "application/json", Data("{\"error\":\"not found\"}".utf8))
        writeResponse(fd, status: result.0, contentType: result.1, payload: result.2)
    }

    private func writeResponse(_ fd: Int32, status: Int, contentType: String, payload: Data) {
        let reason: String
        switch status {
        case 200: reason = "OK"
        case 404: reason = "Not Found"
        case 413: reason = "Payload Too Large"
        default: reason = "Error"
        }
        var out = Data("HTTP/1.1 \(status) \(reason)\r\nContent-Type: \(contentType)\r\nContent-Length: \(payload.count)\r\nConnection: close\r\n\r\n".utf8)
        out.append(payload)
        out.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            var sent = 0
            while sent < raw.count {
                let n = send(fd, base.advanced(by: sent), raw.count - sent, 0)
                if n <= 0 { break }
                sent += n
            }
        }
    }
}

// MARK: - Login item

enum LoginItem {
    static let label = kBundleID
    static var plistURL: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/\(label).plist")
    }
    static var isEnabled: Bool {
        FileManager.default.fileExists(atPath: plistURL.path)
    }

    static func setEnabled(_ enabled: Bool) {
        let fm = FileManager.default
        if enabled {
            try? fm.createDirectory(at: plistURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let exec = Bundle.main.executableURL?.path ?? "/Applications/CodexPets.app/Contents/MacOS/CodexPets"
            let plist: [String: Any] = [
                "Label": label,
                "ProgramArguments": [exec],
                "RunAtLoad": true,
                "LimitLoadToSessionType": "Aqua",
                "ProcessType": "Interactive",
                "StandardOutPath": "/dev/null",
                "StandardErrorPath": "/dev/null",
            ]
            if let data = try? PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0) {
                try? data.write(to: plistURL, options: .atomic)
                Log.write("login item enabled -> \(exec)")
            }
        } else {
            try? fm.removeItem(at: plistURL)
            Log.write("login item disabled")
        }
    }
}

// MARK: - Window

final class OverlayWindow: NSWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    // Let the transparent stage cover the whole display, including the menu bar area.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

// MARK: - App delegate

struct PetState {
    var active: Int = 0
    var mode: String = "idle"
    var paused: Bool = false
    var hidden: Bool = false

    static let names = ["Pikachu", "Charizard", "Greninja", "Lucario", "Mewtwo"]
    var petName: String { Self.names[min(max(active, 0), Self.names.count - 1)] }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private var window: OverlayWindow!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem!
    private var server: LocalHTTPServer?

    private var statusLine: NSMenuItem!
    private var pauseItem: NSMenuItem!
    private var nextItem: NSMenuItem!
    private var hideItem: NSMenuItem!
    private var loginItem: NSMenuItem!
    private var petItems: [NSMenuItem] = []

    private var webReady = false
    private var pendingJS: [String] = []
    private let stateLock = NSLock()
    private var lastStateJSON = "{}"
    private var state = PetState()

    // MARK: Lifecycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        Log.startFresh()
        Log.write("launched pid=\(getpid()) bundle=\(Bundle.main.bundlePath)")
        setupStatusItem()
        setupWindow()
        startServer()
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(screensChanged),
            name: NSApplication.didChangeScreenParametersNotification,
            object: nil
        )
    }

    func applicationWillTerminate(_ notification: Notification) {
        server?.stop()
        Log.write("terminating")
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        // Clicking the app icon again should not steal focus; just keep the overlay around.
        if state.hidden {
            runOnMain { self.toggleHidden() }
        }
        return false
    }

    private func runOnMain(_ block: @escaping () -> Void) {
        if Thread.isMainThread { block() } else { DispatchQueue.main.async(execute: block) }
    }

    // MARK: Window + web view

    private func setupWindow() {
        let screen = NSScreen.screens.first ?? NSScreen.main!
        let frame = screen.frame

        let w = OverlayWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        w.setFrame(frame, display: false)
        w.isOpaque = false
        w.backgroundColor = .clear
        w.hasShadow = false
        w.ignoresMouseEvents = true
        w.level = .statusBar
        w.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        w.hidesOnDeactivate = false
        w.isMovable = false
        w.isReleasedWhenClosed = false
        w.animationBehavior = .none
        window = w

        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(self, name: "pets")
        let wv = WKWebView(frame: CGRect(origin: .zero, size: frame.size), configuration: cfg)
        wv.autoresizingMask = [.width, .height]
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.setValue(false, forKey: "drawsBackground")
        if #available(macOS 12.0, *) {
            wv.underPageBackgroundColor = .clear
        }
        webView = wv
        w.contentView?.addSubview(wv)
        w.orderFrontRegardless()

        let res = Bundle.main.resourceURL!
        let html = res.appendingPathComponent("web/overlay.html")
        wv.loadFileURL(html, allowingReadAccessTo: res)
    }

    @objc private func screensChanged() {
        guard let window = window, let screen = NSScreen.screens.first ?? NSScreen.main else { return }
        let frame = screen.frame
        window.setFrame(frame, display: true)
        Log.write("screens changed -> \(Int(frame.width))x\(Int(frame.height)) at (\(Int(frame.minX)),\(Int(frame.height - frame.maxY)))")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.syncArea() }
    }

    private func syncArea() {
        guard webReady, let window = window, let screen = window.screen ?? NSScreen.screens.first ?? NSScreen.main else { return }
        let f = window.frame
        let v = screen.visibleFrame
        // Convert the visible frame (Cocoa, bottom-left origin) into top-left
        // coordinates relative to the full-display overlay window.
        let left = v.minX - f.minX
        let top = f.maxY - v.maxY
        let right = left + v.width
        let bottom = f.maxY - v.minY
        let js = String(
            format: "window.PetsBridge && PetsBridge.setArea({left:%.2f,top:%.2f,right:%.2f,bottom:%.2f,w:%.2f,h:%.2f})",
            left, top, right, bottom, f.width, f.height
        )
        sendJS(js)
    }

    // MARK: JS bridge

    private func sendJS(_ js: String) {
        DispatchQueue.main.async {
            guard self.webReady, let wv = self.webView else {
                self.pendingJS.append(js)
                if self.pendingJS.count > 40 { self.pendingJS.removeFirst() }
                return
            }
            wv.evaluateJavaScript(js) { _, error in
                if let error = error {
                    Log.write("JS eval error: \(error.localizedDescription) [\(js.prefix(80))]")
                }
            }
        }
    }

    private func flushPendingJS() {
        let queued = pendingJS
        pendingJS.removeAll()
        for js in queued {
            webView.evaluateJavaScript(js) { _, error in
                if let error = error { Log.write("JS eval error: \(error.localizedDescription)") }
            }
        }
    }

    private func jsLiteral(_ s: String) -> String {
        if let data = try? JSONSerialization.data(withJSONObject: [s]), var str = String(data: data, encoding: .utf8), str.count >= 2 {
            str.removeFirst()
            str.removeLast()
            return str
        }
        return "\"\""
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "pets", let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "ready":
            webReady = true
            Log.write("web ready")
            syncArea()
            flushPendingJS()
        case "state":
            let st = PetState(
                active: body["active"] as? Int ?? 0,
                mode: body["mode"] as? String ?? "idle",
                paused: body["paused"] as? Bool ?? false,
                hidden: body["hidden"] as? Bool ?? false
            )
            state = st
            if let data = try? JSONSerialization.data(withJSONObject: body) {
                stateLock.lock()
                lastStateJSON = String(decoding: data, as: UTF8.self)
                stateLock.unlock()
            }
            Log.write("STATE mode=\(st.mode) active=\(st.active) paused=\(st.paused) hidden=\(st.hidden)")
            updateMenu()
        case "log":
            Log.write("JS \(body["msg"] ?? "")")
        default:
            break
        }
    }

    private func snapshot() -> String {
        stateLock.lock()
        defer { stateLock.unlock() }
        return lastStateJSON
    }

    // MARK: HTTP server

    private func startServer() {
        let srv = LocalHTTPServer()
        srv.handler = { [weak self] method, target, body in
            guard let self = self else { return (500, "application/json", Data("{}".utf8)) }
            let comps = URLComponents(string: "http://127.0.0.1\(target)")
            let path = comps?.path ?? target

            if path == "/hook", method == "POST" {
                self.handleHookBody(body)
                return (200, "application/json", Data("{\"ok\":true}".utf8))
            }
            if path == "/state", method == "GET" {
                return (200, "application/json", Data(self.snapshot().utf8))
            }
            if path == "/health", method == "GET" {
                return (200, "application/json", Data("{\"ok\":true,\"app\":\"CodexPets\"}".utf8))
            }
            if path == "/cmd" {
                let name = comps?.queryItems?.first(where: { $0.name == "name" })?.value ?? ""
                let arg = comps?.queryItems?.first(where: { $0.name == "arg" })?.value ?? ""
                if !name.isEmpty {
                    self.runOnMain { self.runHTTPCommand(name, arg) }
                }
                return (200, "application/json", Data("{\"ok\":true}".utf8))
            }
            return (404, "application/json", Data("{\"error\":\"not found\"}".utf8))
        }
        server = srv
        do {
            try srv.start(port: kHTTPPort)
            Log.write("http listening on 127.0.0.1:\(kHTTPPort)")
        } catch {
            Log.write("HTTP server failed: \(error)")
        }
    }

    private func handleHookBody(_ body: Data) {
        guard let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else {
            Log.write("HOOK unparseable bytes=\(body.count) prefix=\(String(decoding: body.prefix(160), as: UTF8.self))")
            return
        }
        let ev = obj["hook_event_name"] ?? obj["hookEventName"] ?? obj["event"] ?? obj["type"] ?? ""
        let sid = obj["session_id"] ?? obj["sessionId"] ?? obj["thread_id"] ?? "default"
        let tool = obj["tool_name"] ?? "-"

        var compact: [String: Any] = ["hook_event_name": ev, "session_id": sid]
        if let t = obj["tool_name"] { compact["tool_name"] = t }
        if let m = obj["mood"] { compact["mood"] = m }

        Log.write("HOOK event=\(ev) session=\(sid) tool=\(tool) bytes=\(body.count)")

        guard let data = try? JSONSerialization.data(withJSONObject: compact),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "window.PetsBridge && PetsBridge.eventJson(\(jsLiteral(json)))"
        DispatchQueue.main.async { [weak self] in self?.sendJS(js) }
    }

    private func runHTTPCommand(_ name: String, _ arg: String) {
        switch name {
        case "pause": sendJS("window.PetsBridge && PetsBridge.cmd('pause')")
        case "resume": sendJS("window.PetsBridge && PetsBridge.cmd('resume')")
        case "togglePause": togglePause()
        case "next": nextPet()
        case "pet": sendJS("window.PetsBridge && PetsBridge.cmd('pickByName', \(jsLiteral(arg)))")
        case "mood": sendJS("window.PetsBridge && PetsBridge.cmd('testMood', \(jsLiteral(arg)))")
        case "hide": if !state.hidden { toggleHidden() }
        case "show": if state.hidden { toggleHidden() }
        case "debug": sendJS("window.PetsBridge && PetsBridge.debug()")
        default: Log.write("unknown /cmd name=\(name)")
        }
    }

    // MARK: Menu bar

    private func setupStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            if let img = NSImage(systemSymbolName: "pawprint.fill", accessibilityDescription: "Codex Pets") {
                img.isTemplate = true
                button.image = img
            } else {
                button.title = "Pets"
            }
        }

        let menu = NSMenu()
        menu.autoenablesItems = false

        statusLine = NSMenuItem(title: "Codex Pets", action: nil, keyEquivalent: "")
        statusLine.isEnabled = false
        menu.addItem(statusLine)
        menu.addItem(.separator())

        pauseItem = NSMenuItem(title: "Pause Pets", action: #selector(togglePause), keyEquivalent: "p")
        pauseItem.target = self
        menu.addItem(pauseItem)

        nextItem = NSMenuItem(title: "Next Pet", action: #selector(nextPet), keyEquivalent: "n")
        nextItem.keyEquivalentModifierMask = [.command, .shift]
        nextItem.target = self
        menu.addItem(nextItem)

        let petMenu = NSMenu(title: "Choose Pet")
        petMenu.autoenablesItems = false
        for (i, name) in PetState.names.enumerated() {
            let item = NSMenuItem(title: name, action: #selector(pickPet(_:)), keyEquivalent: "")
            item.target = self
            item.tag = i
            petMenu.addItem(item)
            petItems.append(item)
        }
        let petRoot = NSMenuItem(title: "Choose Pet", action: nil, keyEquivalent: "")
        petRoot.submenu = petMenu
        menu.addItem(petRoot)

        menu.addItem(.separator())

        let moodMenu = NSMenu(title: "Test Mood")
        moodMenu.autoenablesItems = false
        for (label, key) in [("Working", "working"), ("Waiting", "waiting"), ("Happy", "happy"), ("Sad", "sad"), ("Idle", "idle")] {
            let item = NSMenuItem(title: label, action: #selector(testMood(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = key
            moodMenu.addItem(item)
        }
        let moodRoot = NSMenuItem(title: "Test Mood", action: nil, keyEquivalent: "")
        moodRoot.submenu = moodMenu
        menu.addItem(moodRoot)

        menu.addItem(.separator())

        hideItem = NSMenuItem(title: "Hide Pets", action: #selector(toggleHidden), keyEquivalent: "h")
        hideItem.keyEquivalentModifierMask = [.command, .shift]
        hideItem.target = self
        menu.addItem(hideItem)

        loginItem = NSMenuItem(title: "Start at Login", action: #selector(toggleLogin), keyEquivalent: "")
        loginItem.target = self
        loginItem.state = LoginItem.isEnabled ? .on : .off
        menu.addItem(loginItem)

        menu.addItem(.separator())

        let quit = NSMenuItem(title: "Quit Codex Pets", action: #selector(quitApp), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)

        statusItem.menu = menu
        updateMenu()
    }

    private func updateMenu() {
        guard statusItem != nil else { return }
        let name = state.petName
        let modeText = state.paused ? "paused" : state.mode
        statusLine.title = "\(name) · \(modeText)\(state.hidden ? " · hidden" : "")"
        pauseItem.title = state.paused ? "Resume Pets" : "Pause Pets"
        hideItem.title = state.hidden ? "Show Pets" : "Hide Pets"
        for (i, item) in petItems.enumerated() {
            item.state = i == state.active ? .on : .off
        }
        loginItem.state = LoginItem.isEnabled ? .on : .off
        statusItem.button?.toolTip = "Codex Pets — \(name) (\(modeText))"
    }

    @objc private func togglePause() {
        sendJS("window.PetsBridge && PetsBridge.cmd('togglePause')")
    }

    @objc private func nextPet() {
        sendJS("window.PetsBridge && PetsBridge.cmd('next')")
    }

    @objc private func pickPet(_ sender: NSMenuItem) {
        sendJS("window.PetsBridge && PetsBridge.cmd('setActive', \(sender.tag))")
    }

    @objc private func testMood(_ sender: NSMenuItem) {
        let mood = sender.representedObject as? String ?? "idle"
        sendJS("window.PetsBridge && PetsBridge.cmd('testMood', \(jsLiteral(mood)))")
    }

    @objc private func toggleHidden() {
        if state.hidden {
            state.hidden = false
            updateMenu()
            window.orderFrontRegardless()
            sendJS("window.PetsBridge && PetsBridge.cmd('show')")
        } else {
            state.hidden = true
            updateMenu()
            sendJS("window.PetsBridge && PetsBridge.cmd('hide')")
            window.orderOut(nil)
        }
    }

    @objc private func toggleLogin() {
        LoginItem.setEnabled(!LoginItem.isEnabled)
        updateMenu()
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}

// MARK: - Entry point

signal(SIGPIPE, SIG_IGN)

let thisPID = ProcessInfo.processInfo.processIdentifier
let alreadyRunning = NSRunningApplication.runningApplications(withBundleIdentifier: kBundleID)
    .contains(where: { $0.processIdentifier != thisPID })
if alreadyRunning {
    // Launched again (e.g. from Spotlight or `open`): the existing instance keeps the overlay.
    exit(0)
}

let app = NSApplication.shared
let appDelegate = AppDelegate()
app.delegate = appDelegate
app.setActivationPolicy(.accessory)
app.run()
