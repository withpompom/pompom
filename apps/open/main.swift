// Pompom's Open (docs/markdown-reader-step3-plan.md, "Open: a file from Finder"): the main program
// of Pompom.app. Started by macOS for an open-document event, it checks who sent the event, hands
// the paths to the vault's server on its control socket, waits for the answer and exits. Started by
// the server (or the CLI) for one job, it speaks section 8's frames on its input and output: the
// open panel (--choose) and the default app (--default-status, --set-default, --restore-default).
// It reads no file and keeps nothing. Built on this Mac by Pompom (packages/core/src/macapp/app.ts).
import AppKit
import CoreServices
import CryptoKit
import Darwin
import Foundation
import Security
import UniformTypeIdentifiers
import WebKit
import os

let FRAME_VERSION = 1
/**
 * The window channel's version, said in its hello alone (docs/dock-steps4-6-plan.md, 4.6): the same
 * as WINDOW_VERSION in packages/core/src/helper/frames.ts. A server of any other version is left.
 */
let WINDOW_VERSION = 2
let MAX_FRAME = 64 * 1024
/** Paths sent in one request, at most; the rest are counted. */
let MOST_PATHS = 50
let OWN_BUNDLE = "local.pompom.app"
let openLog = Logger(subsystem: OWN_BUNDLE, category: "open")

// MARK: - Where Pompom is

/** The machine folder: the app lives in it, so it is found from the app, never from settings. */
let machineDir = Bundle.main.bundleURL.deletingLastPathComponent().path

/** The vault this Mac opens by default, from the machine's own settings. */
func defaultVault() -> String? {
  guard let data = FileManager.default.contents(atPath: machineDir + "/config.json"),
    let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let v = o["defaultVault"] as? String, v.hasPrefix("/")
  else { return nil }
  return v
}

func realPath(_ p: String) -> String? {
  guard let r = realpath(p, nil) else { return nil }
  defer { free(r) }
  return String(cString: r)
}

func hex(_ d: some Sequence<UInt8>) -> String { d.map { String(format: "%02x", $0) }.joined() }

/** The vault's control socket, named as the server names it (server-file.ts, socketPathFor). */
func socketPath(vault: String) -> String? {
  var st = stat()
  guard let real = realPath(vault), stat(real, &st) == 0 else { return nil }
  let dev = UInt64(bitPattern: Int64(st.st_dev))
  let key = hex(SHA256.hash(data: Data("\(dev):\(st.st_ino)".utf8))).prefix(16)
  return machineDir + "/run/\(key).sock"
}

/** The vault's login service, named as launchd.ts names it. */
func serviceTarget(vault: String) -> String? {
  guard let real = realPath(vault) else { return nil }
  let id = hex(SHA256.hash(data: Data(real.utf8))).prefix(12)
  return "gui/\(getuid())/local.pompom.\(id)"
}

// MARK: - Talking to the server

/** One HTTP request on a Unix socket; the status and the body, or nil when nothing answered. */
func post(socket path: String, route: String, body: Data, timeout: Int = 120) -> (Int, Data)? {
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  if fd < 0 { return nil }
  defer { close(fd) }
  var tv = timeval(tv_sec: timeout, tv_usec: 0)
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let bytes = Array(path.utf8)
  if bytes.count >= MemoryLayout.size(ofValue: addr.sun_path) { return nil }
  withUnsafeMutableBytes(of: &addr.sun_path) { raw in
    for (i, b) in bytes.enumerated() { raw[i] = b }
    raw[bytes.count] = 0
  }
  let connected = withUnsafePointer(to: &addr) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  }
  if connected != 0 { return nil }
  var request = Data(
    ("POST \(route) HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n"
      + "Content-Length: \(body.count)\r\nConnection: close\r\n\r\n").utf8)
  request.append(body)
  var sent = 0
  while sent < request.count {
    let n = request.withUnsafeBytes { write(fd, $0.baseAddress! + sent, request.count - sent) }
    if n <= 0 { return nil }
    sent += n
  }
  var answer = Data()
  var buf = [UInt8](repeating: 0, count: 8192)
  while answer.count < 1_000_000 {
    let n = read(fd, &buf, buf.count)
    if n <= 0 { break }
    answer.append(contentsOf: buf[0..<n])
  }
  guard let end = answer.range(of: Data("\r\n\r\n".utf8)),
    let head = String(data: answer[..<end.lowerBound], encoding: .utf8),
    let statusText = head.split(separator: " ").dropFirst().first, let status = Int(statusText)
  else { return nil }
  var rest = answer[end.upperBound...]
  // A chunked answer is put back together.
  if head.lowercased().contains("transfer-encoding: chunked") {
    var whole = Data()
    while let line = rest.range(of: Data("\r\n".utf8)),
      let size = Int(String(data: rest[..<line.lowerBound], encoding: .utf8) ?? "", radix: 16),
      size > 0, rest.count >= line.upperBound - rest.startIndex + size
    {
      whole.append(rest[line.upperBound..<line.upperBound + size])
      rest = rest[(line.upperBound + size)...].dropFirst(2)
    }
    return (status, whole)
  }
  return (status, Data(rest))
}

func launchctl(_ args: [String]) -> Int32 {
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/bin/launchctl")
  p.arguments = args
  // Never the window copy's channel, which is this process's input.
  p.standardInput = FileHandle.nullDevice
  p.standardOutput = FileHandle.nullDevice
  p.standardError = FileHandle.nullDevice
  do { try p.run() } catch { return -1 }
  p.waitUntilExit()
  return p.terminationStatus
}

/**
 * Show one plain alert, in front, and wait for OK. Open gives up its Dock tile for it; the window
 * copy keeps its own (`keepTile`).
 */
func alert(_ text: String, keepTile: Bool = false) {
  if !keepTile { NSApp.setActivationPolicy(.accessory) }
  NSApp.activate(ignoringOtherApps: true)
  let a = NSAlert()
  a.messageText = text
  a.addButton(withTitle: "OK")
  a.runModal()
}

/**
 * The window copy's question when words are unsaved at Quit (docs/dock-step2-plan.md, 2.7): true
 * to quit. The copy keeps its Dock tile while it asks.
 */
func confirmQuit(_ count: Int?, kept: Bool) -> Bool {
  NSApp.activate(ignoringOtherApps: true)
  let a = NSAlert()
  // Unknown (the page did not answer) is asked as unsaved, never taken for none (Codex).
  a.messageText =
    count == nil
    ? "Pompom could not check whether any words are not saved yet."
    : count == 1 ? "A note has words not saved yet." : "\(count ?? 0) notes have words not saved yet."
  // Said to be offered again only when the page says every such word is kept (Codex, 2.8).
  a.informativeText =
    count != nil && kept
    ? "If you quit now, Pompom offers them again when you open it."
    : "Some may not be offered again: copy them somewhere safe before you quit."
  a.addButton(withTitle: "Cancel")
  a.addButton(withTitle: "Quit")
  return a.runModal() == .alertSecondButtonReturn
}

/**
 * Send the paths (or none, to show Pompom) to the server as the command `open`, starting the login
 * service first if it is loaded but not running. Problems are said in one alert.
 */
func sendToServer(paths: [String], more: Int, from: String) {
  if let problem = openOnServer(paths: paths, more: more, from: from) {
    alert(problem)
  }
}

/**
 * The window copy's open with no live channel (Fable, 2.8: the server stopped while the copy stays,
 * or a restart's gap): sent as Open sends it, off the main thread, which never waits, and a problem
 * said with the copy's Dock tile kept.
 */
func sendToServerLater(paths: [String], more: Int, from: String, extra: [String: Any] = [:]) {
  DispatchQueue.global().async {
    guard let problem = openOnServer(paths: paths, more: more, from: from, extra: extra) else {
      return
    }
    DispatchQueue.main.async { alert(problem, keepTile: true) }
  }
}

/**
 * `sendToServer`'s work, waiting as long as it takes: nil when sent, else the problem in words.
 * `extra` adds `new` or `today` for the Dock menu's choice with no channel (5.3).
 */
func openOnServer(paths: [String], more: Int, from: String, extra: [String: Any] = [:]) -> String? {
  guard let vault = defaultVault(), let sock = socketPath(vault: vault),
    let target = serviceTarget(vault: vault)
  else {
    return "Pompom is not set up on this Mac yet. In Terminal, run: pompom init"
  }
  var body: [String: Any] = extra
  if !paths.isEmpty {
    body["paths"] = paths
    body["from"] = from
    if more > 0 { body["more"] = more }
  } else if from == "finder" {
    // A launch or a tile's click by the user's own act, with no document: it ends a Quit they
    // kept (6.1). The server believes it only from the genuine Open (`fromOpen`).
    body["from"] = from
  }
  let data = try! JSONSerialization.data(withJSONObject: body)
  var answer = post(socket: sock, route: "/control/run/open", body: data)
  if answer == nil {
    // Not answering: started if launchd has it, and waited for.
    if launchctl(["print", target]) != 0 {
      return "Pompom is stopped. In Terminal, run: pompom start"
    }
    _ = launchctl(["kickstart", target])
    let until = Date().addingTimeInterval(15)
    while answer == nil && Date() < until {
      Thread.sleep(forTimeInterval: 0.25)
      if FileManager.default.fileExists(atPath: sock) {
        answer = post(socket: sock, route: "/control/run/open", body: data)
      }
    }
  }
  guard let (status, reply) = answer else {
    return "Pompom did not start in time. In Terminal, run: pompom doctor"
  }
  if status >= 400,
    let o = try? JSONSerialization.jsonObject(with: reply) as? [String: Any],
    let e = o["error"] as? [String: Any], let message = e["message"] as? String
  {
    return String(message.prefix(300))
  }
  return nil
}

// MARK: - Who sent an open-document event

/** The senders whose open-document event counts as the user's own act: Finder, Spotlight and
 * the Dock, each Apple's own. Scripting Finder needs macOS's Automation consent. Spotlight and the
 * Dock have no scripting dictionary; Spotlight's URL handler takes only spotlight://apps (looked at
 * on macOS 26.5), and a file a program plants in the Dock's preferences still opens only on the
 * user's click, as a file planted in a Finder window does. A program the user allowed
 * Accessibility could click for them, through Finder as well. The Dock's identifier is lower-case
 * and Spotlight's capitalised, as codesign reports them on macOS 26. Read by a test
 * (packages/core/src/macapp/app.test.ts), which checks it against the real apps with codesign. */
let OWN_ACT_SENDERS =
  "anchor apple and (identifier \"com.apple.finder\" or identifier \"com.apple.Spotlight\" or identifier \"com.apple.dock\")"

/**
 * This program's own code directory hash (kSecCodeInfoUnique, 20 bytes) in lower-case hex, said in
 * `ready` so the server can tell a copy from before an update (docs/dock-steps4-6-plan.md, 6.2). Read
 * once, as the copy starts, from its own code (SecCodeCopySelf), so an update that swaps the app in
 * place later never changes what a running copy says; nil when it cannot be read.
 */
let OWN_CODE: String? = {
  var me: SecCode?
  var staticCode: SecStaticCode?
  var info: CFDictionary?
  guard SecCodeCopySelf([], &me) == errSecSuccess, let me,
    SecCodeCopyStaticCode(me, [], &staticCode) == errSecSuccess, let staticCode,
    SecCodeCopySigningInformation(staticCode, [], &info) == errSecSuccess,
    let unique = (info as? [String: Any])?[kSecCodeInfoUnique as String] as? Data, unique.count == 20
  else { return nil }
  return unique.map { String(format: "%02x", $0) }.joined()
}()

/** The sender's signing identifier, for the system log, so a by-hand check can see who sent an
 * event that went through the panel: only an identifier of letters, digits, dots and hyphens (a
 * program may sign itself with any text, a path included), otherwise "other". */
func senderIdentifier(_ code: SecCode) -> String {
  var staticCode: SecStaticCode?
  var info: CFDictionary?
  guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
    SecCodeCopySigningInformation(staticCode, [], &info) == errSecSuccess,
    let id = (info as? [String: Any])?[kSecCodeInfoIdentifier as String] as? String
  else { return "unsigned" }
  let plain = id.count <= 100 && !id.isEmpty
    && id.unicodeScalars.allSatisfy { CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-").contains($0) }
  return plain ? id : "other"
}

/** Whether the event came from Finder, Spotlight or the Dock (OWN_ACT_SENDERS), by its audit token,
 * which a reused process id cannot fake. */
func sentByOwnAct(_ event: NSAppleEventDescriptor?) -> Bool {
  guard let token = event?.attributeDescriptor(forKeyword: AEKeyword(0x746f_6b6e))?.data  // 'tokn'
  else { return false }
  var code: SecCode?
  guard
    SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit: token] as CFDictionary, [], &code)
      == errSecSuccess, let code
  else { return false }
  var req: SecRequirement?
  guard
    SecRequirementCreateWithString(
      OWN_ACT_SENDERS as CFString, [], &req) == errSecSuccess,
    let req
  else { return false }
  let own = SecCodeCheckValidity(code, [], req) == errSecSuccess
  if !own { openLog.notice("open-document event from \(senderIdentifier(code), privacy: .public)") }
  return own
}

/** macOS's recent documents for this app emptied now and on the next turn of the main loop (4.7). */
func keepRecentsClear() {
  NSDocumentController.shared.clearRecentDocuments(nil)
  DispatchQueue.main.async { NSDocumentController.shared.clearRecentDocuments(nil) }
}

final class Delegate: NSObject, NSApplicationDelegate {
  var handled = false
  /** Running a job (the panel): files macOS gives this copy are sent on, and the job goes on. */
  var inJob = false
  /** The window copy's channel to its server (`--window`, docs/dock-step2-plan.md 2.2). */
  var window: FrameChannel?
  /** The window copy's hand-over of PDFs, pictures and text dropped on its tile (4.2). */
  var stager: Stager?
  /** Whether this is the window copy, whose opens never end it, with a live channel or not. */
  var isWindowCopy = false
  /** The window copy's Dock menu (docs/dock-steps4-6-plan.md, 5.2). */
  var dockMenu: DockMenuList?
  /**
   * Whether the channel's server still takes this copy's opens: not once the copy stays or leaves,
   * when the server may keep the channel open but drops what comes on it (Codex recheck, 2.8).
   */
  var channelTakesOpens: () -> Bool = { true }
  /** Whether one of the copy's Pompom windows is open, minimised included (4.4). */
  var pageOpen: () -> Bool = { false }
  /** The last drop's number: each drop's opens and its `dropped` carry it (4.4, Codex). */
  var lastDrop = 0
  /** Says the copy's own line that Pompom is not running, after a drop no server took (4.5). */
  var notRunning: () -> Void = {}
  /**
   * Hands the user's dropped PDFs, pictures and text to the stager as one drop (4.4, 4.5): its
   * number, and its tally told on the channel when it is live then, or, when no server took them,
   * the copy's own line instead. With a live channel at most MOST_PATHS; with none, MOST_HELD_DROPS,
   * each waiting for a channel for STAGE_ANSWER_SECONDS, never sent to Open's control socket.
   */
  func stageDrop(_ stager: Stager, _ captures: [String], opened: Bool, most: Int) -> Int {
    lastDrop += 1
    let n = lastDrop
    let taken = Array(captures.prefix(most))
    let tally = DropTally(
      drop: n, count: taken.count, opened: opened, windowOpen: pageOpen(),
      tell: { [weak self] fields in
        guard let self else { return }
        let w = self.window
        switch dropSay(fields, live: w?.isOpen == true && self.channelTakesOpens()) {
        case .event: w?.event("dropped", fields)
        case .ownLine: self.notRunning()
        case .nothing: break
        }
      })
    stager.stageAll(taken, drop: n, done: tally.answered)
    if captures.count > most {
      openLog.notice("Files dropped on the Dock past \(most, privacy: .public) were not taken.")
    }
    return n
  }
  /**
   * The window copy's Quit (2.7): told the reply, true to quit. Set by the window copy only, so
   * Open's jobs and the panel quit as before.
   */
  var shouldQuit: ((@escaping (Bool) -> Void) -> Void)?
  /** Whether the window copy is going already, so a terminate needs no question (Opus, 2.7). */
  var quitDecided: (() -> Bool)?
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let shouldQuit, quitDecided?() != true else { return .terminateNow }
    shouldQuit { sender.reply(toApplicationShouldTerminate: $0) }
    return .terminateLater
  }
  func application(_ app: NSApplication, open urls: [URL]) {
    handled = true
    // macOS's own Recent Items never lists what was opened here, a Private note from Finder
    // included (docs/dock-steps4-6-plan.md, 4.7): cleared after every open, and again once AppKit
    // has finished with the event. Files Finder itself records are outside Pompom's reach.
    defer { keepRecentsClear() }
    let own = sentByOwnAct(NSAppleEventManager.shared().currentAppleEvent)
    let paths = urls.filter { $0.isFileURL }.map { $0.path }
    if let window, window.isOpen, channelTakesOpens() {
      // The window copy: every open goes to the server on the channel, never by the control
      // socket, which would hold the main thread and could raise an alert that takes the Dock tile
      // away. Marked as the user's own act only when it was; the server judges the rest as any
      // other program's open is judged today.
      // A PDF, picture or text file is handed over as a capture (4.2), only when the user
      // dropped it (card 5); from another program it is refused, its sender already logged.
      // Sorted by extension only: the main thread reads no file.
      // From another program every path goes to the server as before, which refuses all but
      // Markdown and folders from it (a folder named like a picture included, Codex recheck).
      var opens = paths
      var drop: Int?
      if let stager, own {
        let captures = paths.filter(stagedKind)
        opens = paths.filter { !stagedKind($0) }
        // Told once every capture is answered, so the window shows and says it (4.4).
        if !captures.isEmpty {
          drop = stageDrop(stager, captures, opened: !opens.isEmpty, most: MOST_PATHS)
        }
        if opens.isEmpty && !captures.isEmpty { return }
      }
      var fields: [String: Any] = ["ownAct": own, "paths": Array(opens.prefix(MOST_PATHS))]
      if let drop { fields["drop"] = drop }
      if opens.count > MOST_PATHS { fields["more"] = opens.count - MOST_PATHS }
      window.event("received", fields)
      return
    }
    let from = own ? "finder" : "other"
    if isWindowCopy {
      // No live channel (the server stopped while the copy stays, or between a restart and its
      // coming back): sent as Open sends it, never dropped (Fable, 2.8). The user's PDFs,
      // pictures and text never go that way, where they would be refused as not Markdown: kept
      // for the channel coming back, or the copy's own line says Pompom is not running (4.5).
      var rest = paths
      if let stager, own {
        let captures = paths.filter(stagedKind)
        rest = paths.filter { !stagedKind($0) }
        if !captures.isEmpty {
          _ = stageDrop(stager, captures, opened: !rest.isEmpty, most: MOST_HELD_DROPS)
        }
        if rest.isEmpty { return }
      }
      return sendToServerLater(
        paths: Array(rest.prefix(MOST_PATHS)), more: max(0, rest.count - MOST_PATHS), from: from)
    }
    // Open itself. Its PDFs, pictures and text are judged by the server as before: handing them to
    // the Dock app's copy waits for a hand-over the copy can verify came from Open, never one any
    // program on the channel could ask for (4.5, Codex: part two, with 6.1).
    sendToServer(
      paths: Array(paths.prefix(MOST_PATHS)), more: max(0, paths.count - MOST_PATHS), from: from)
    if !inJob { NSApp.terminate(nil) }
  }
  /**
   * A click on the window copy's Dock tile, with no window open: a minimised window is brought back
   * (Fable, 2.8), else Pompom is shown, as Open shows it, on the channel or, with none live, as
   * Open sends it.
   */
  /** The Dock menu, built from the list as it stands when the Dock asks (5.2). */
  func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
    isWindowCopy ? dockMenu?.menu() : nil
  }
  func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
    guard isWindowCopy else { return true }
    if !hasVisibleWindows, let w = NSApp.windows.first(where: { $0.isMiniaturized }) {
      w.deminiaturize(nil)
      return false
    }
    let own = sentByOwnAct(NSAppleEventManager.shared().currentAppleEvent)
    if let window, window.isOpen, channelTakesOpens() {
      window.event("received", ["ownAct": own])
    } else if !hasVisibleWindows {
      sendToServerLater(paths: [], more: 0, from: own ? "finder" : "other")
    }
    // A window showing with no server to ask is simply brought forward, never told again that
    // Pompom is stopped (Fable recheck, 2.8).
    return false
  }
  func applicationDidFinishLaunching(_ note: Notification) {
    if inJob || isWindowCopy { return }
    // Opened with no document (the app itself double-clicked): show Pompom. An open-document
    // event comes before this when there is one, so a short wait settles which.
    // The launch's own open-application event, read now while it is the current one: sent by the
    // Dock (a kept tile), Spotlight or Finder, it is the user opening Pompom, which ends a Quit
    // they kept (dock-steps4-6-plan 6.1); a launch by `open -a` or another program is not.
    let launch = NSAppleEventManager.shared().currentAppleEvent
    let ownLaunch =
      launch?.eventClass == AEEventClass(kCoreEventClass)
      && launch?.eventID == AEEventID(kAEOpenApplication) && sentByOwnAct(launch)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
      if !self.handled {
        self.handled = true
        sendToServer(paths: [], more: 0, from: ownLaunch ? "finder" : "other")
        NSApp.terminate(nil)
      }
    }
  }
}

// MARK: - Jobs on frames

func readExactly(_ n: Int) -> Data? {
  var out = Data()
  while out.count < n {
    let chunk = FileHandle.standardInput.readData(ofLength: n - out.count)
    if chunk.isEmpty { return nil }
    out.append(chunk)
  }
  return out
}

/** The one request frame on standard input, checked. */
func readRequest(op: String) -> (Int, [String: Any])? {
  guard let head = readExactly(4) else { return nil }
  let size = head.reduce(0) { ($0 << 8) | Int($1) }
  guard size <= MAX_FRAME, let body = readExactly(size),
    let o = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
    o["v"] as? Int == FRAME_VERSION, let id = o["id"] as? Int, o["op"] as? String == op,
    let fields = o["fields"] as? [String: Any]
  else { return nil }
  return (id, fields)
}

func answer(_ id: Int, ok: Bool, _ fields: [String: Any]) -> Never {
  let body = try! JSONSerialization.data(withJSONObject: [
    "v": FRAME_VERSION, "id": id, "ok": ok, "fields": fields,
  ])
  var size = UInt32(body.count).bigEndian
  FileHandle.standardOutput.write(Data(bytes: &size, count: 4) + body)
  // An open-documents event that came as the job ended is handled before this copy goes. The
  // server ends a job's copy once it has the answer, so that is ignored for these 0.3 s.
  signal(SIGTERM, SIG_IGN)
  let end = Date().addingTimeInterval(0.3)
  while Date() < end { pump(until: end) }
  exit(0)
}

/** The type macOS gives a file with this extension, now. */
func typeOf(ext: String) -> UTType? { UTType(filenameExtension: ext, conformingTo: .data) }

func appInfo(_ url: URL) -> [String: Any]? {
  guard let bundle = Bundle(url: url)?.bundleIdentifier else { return nil }
  return ["bundle": bundle, "path": url.path, "name": FileManager.default.displayName(atPath: url.path)]
}

/**
 * Run an asynchronous call to completion, handling the app's events meanwhile. While a job copy
 * waits (macOS asking the user to confirm Use Pompom), it is the running copy of the default app, so a
 * double-click's open-documents event comes to it: handled here, it is sent on like any other
 * (finding 10 of part 4's session: one double-click right after Use Pompom gave nothing).
 */
func pump(until: Date) {
  if let e = NSApp.nextEvent(matching: .any, until: until, inMode: .default, dequeue: true) {
    NSApp.sendEvent(e)
  }
}

func wait(_ start: (@escaping () -> Void) -> Void) {
  var done = false
  start { done = true }
  while !done { pump(until: Date().addingTimeInterval(0.05)) }
}

/**
 * The one file of exactly this name in the user's home, as Spotlight knows it, or nil when there
 * is none, more than one, or Spotlight takes over a second and a half. Only where the panel starts:
 * nothing found is told to anyone.
 */
func findOne(named name: String) -> URL? {
  guard !name.isEmpty, !name.contains("/"), name.utf8.count <= 255 else { return nil }
  let query = NSMetadataQuery()
  query.predicate = NSPredicate(format: "%K == %@", NSMetadataItemFSNameKey, name)
  query.searchScopes = [NSMetadataQueryUserHomeScope]
  var done = false
  let token = NotificationCenter.default.addObserver(
    forName: .NSMetadataQueryDidFinishGathering, object: query, queue: nil
  ) { _ in done = true }
  defer { NotificationCenter.default.removeObserver(token) }
  guard query.start() else { return nil }
  let end = Date().addingTimeInterval(1.5)
  while !done && Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
  query.stop()
  guard done, query.resultCount == 1,
    let item = query.result(at: 0) as? NSMetadataItem,
    let path = item.value(forAttribute: NSMetadataItemPathKey) as? String, path.hasPrefix("/"),
    // Exactly that name: Spotlight may read * and ? in it as wildcards.
    (path as NSString).lastPathComponent == name
  else { return nil }
  return URL(fileURLWithPath: path)
}

/**
 * `findOne` without waiting: `done` told on the main thread once Spotlight has gathered, or after a
 * second and a half, for the window copy, whose main thread must never wait (2.3).
 */
func findOneLater(named name: String, done: @escaping (URL?) -> Void) {
  guard !name.isEmpty, !name.contains("/"), name.utf8.count <= 255 else { return done(nil) }
  let query = NSMetadataQuery()
  query.predicate = NSPredicate(format: "%K == %@", NSMetadataItemFSNameKey, name)
  query.searchScopes = [NSMetadataQueryUserHomeScope]
  var told = false
  var token: NSObjectProtocol?
  let finish = { (gathered: Bool) in
    if told { return }
    told = true
    if let token { NotificationCenter.default.removeObserver(token) }
    query.stop()
    guard gathered, query.resultCount == 1,
      let item = query.result(at: 0) as? NSMetadataItem,
      let path = item.value(forAttribute: NSMetadataItemPathKey) as? String, path.hasPrefix("/"),
      (path as NSString).lastPathComponent == name
    else { return done(nil) }
    done(URL(fileURLWithPath: path))
  }
  token = NotificationCenter.default.addObserver(
    forName: .NSMetadataQueryDidFinishGathering, object: query, queue: .main
  ) { _ in finish(true) }
  guard query.start() else { return finish(false) }
  DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { finish(false) }
}

/** Whether a panel job names a real path to start at; when not, a dropped name may be looked for. */
func startsAt(_ fields: [String: Any]) -> Bool { (fields["at"] as? String)?.hasPrefix("/") == true }

/**
 * The open panel as a job asks for it: Markdown files and folders, its message, where it starts
 * (`found`: the one file of a dropped name, looked for by the caller).
 */
func choosePanel(_ fields: [String: Any], found: URL?) -> NSOpenPanel {
  let panel = NSOpenPanel()
  panel.canChooseFiles = true
  panel.canChooseDirectories = true
  panel.allowsMultipleSelection = false
  // A folder too: with only Markdown's types allowed, the panel treats a folder as somewhere to go
  // into, never as a choice, so Open could not choose one (found 7 November). `.folder`, not
  // `.directory`, so an app or another package is still not offered.
  panel.allowedContentTypes =
    ["md", "markdown", "mdown", "mkd"].compactMap { typeOf(ext: $0) } + [.folder]
  panel.message = String((fields["message"] as? String ?? "Open in Pompom").prefix(200))
  panel.prompt = "Open"
  if let at = fields["at"] as? String, at.hasPrefix("/") {
    var isDir: ObjCBool = false
    if FileManager.default.fileExists(atPath: at, isDirectory: &isDir) {
      panel.directoryURL = isDir.boolValue
        ? URL(fileURLWithPath: at) : URL(fileURLWithPath: at).deletingLastPathComponent()
      // A file found On this Mac in a guarded place: the panel starts with it picked (a file URL as
      // the panel's directory selects that file). Its name only, never a path; Open does not look.
      if isDir.boolValue, let pick = fields["pick"] as? String, !pick.isEmpty, !pick.contains("/"),
        pick != ".", pick != ".."
      {
        panel.directoryURL = URL(fileURLWithPath: at).appendingPathComponent(pick)
      }
    }
  } else if let found {
    // A dropped file: started in the folder of the one file of that name (finding 4).
    panel.directoryURL = found.deletingLastPathComponent()
  }
  return panel
}

func choose(_ id: Int, _ fields: [String: Any]) -> Never {
  let name = startsAt(fields) ? nil : fields["find"] as? String
  let panel = choosePanel(fields, found: name.flatMap { findOne(named: $0) })
  NSApp.activate(ignoringOtherApps: true)
  panel.level = .floating
  panel.orderFrontRegardless()
  if panel.runModal() == .OK, let url = panel.url { answer(id, ok: true, ["path": url.path]) }
  answer(id, ok: true, [:])
}

/** Which app opens each extension asked about, now. */
func defaultStatusFields(_ fields: [String: Any]) -> [String: Any] {
  let exts = (fields["extensions"] as? [String] ?? []).prefix(20)
  var types: [[String: Any]] = []
  for ext in exts {
    guard let t = typeOf(ext: ext) else { continue }
    var row: [String: Any] = ["ext": ext, "type": t.identifier]
    if let url = NSWorkspace.shared.urlForApplication(toOpen: t), let a = appInfo(url) {
      row["app"] = a
    }
    types.append(row)
  }
  return ["types": types]
}

func defaultStatus(_ id: Int, _ fields: [String: Any]) -> Never {
  answer(id, ok: true, defaultStatusFields(fields))
}

/**
 * Pompom made the default for each type asked, one after another, then `done` told the results on
 * the main thread. Never waits: the window copy's main thread goes on meanwhile.
 */
func setDefaults(_ fields: [String: Any], done: @escaping ([String: Any]) -> Void) {
  let names = Array((fields["types"] as? [String] ?? []).prefix(20))
  var results: [[String: Any]] = []
  func next(_ i: Int) {
    guard i < names.count else { return done(["results": results]) }
    guard let t = UTType(names[i]) else {
      results.append(["type": names[i], "ok": false])
      return next(i + 1)
    }
    NSWorkspace.shared.setDefaultApplication(at: Bundle.main.bundleURL, toOpen: t) { error in
      DispatchQueue.main.async {
        results.append(["type": names[i], "ok": error == nil])
        next(i + 1)
      }
    }
  }
  next(0)
}

/** A job copy's, from top-level code only: inside a main-queue block `wait` would never end. */
func setDefault(_ id: Int, _ fields: [String: Any]) -> Never {
  var out: [String: Any] = [:]
  wait { finished in
    setDefaults(fields) {
      out = $0
      finished()
    }
  }
  answer(id, ok: true, out)
}

/**
 * Give `type` back to an app found by its path (if it is still that app) or its bundle id; `done`
 * told whether macOS took it, on the main thread.
 */
func restoreAsync(
  type name: String, bundle: String, path: String?, done: @escaping (Bool) -> Void
) {
  guard let t = UTType(name) else { return done(false) }
  var url: URL?
  if let path, Bundle(url: URL(fileURLWithPath: path))?.bundleIdentifier == bundle {
    url = URL(fileURLWithPath: path)
  } else {
    url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle)
  }
  guard let url else { return done(false) }
  NSWorkspace.shared.setDefaultApplication(at: url, toOpen: t) { error in
    DispatchQueue.main.async { done(error == nil) }
  }
}

/** From top-level code only (a job copy, restoreFromRecord): inside a main-queue block `wait` would never end. */
func restore(type name: String, bundle: String, path: String?) -> Bool {
  var ok = false
  wait { finished in
    restoreAsync(type: name, bundle: bundle, path: path) {
      ok = $0
      finished()
    }
  }
  return ok
}

func restoreDefault(_ id: Int, _ fields: [String: Any]) -> Never {
  guard let type = fields["type"] as? String, let bundle = fields["bundle"] as? String else {
    answer(id, ok: false, [:])
  }
  answer(id, ok: true, ["ok": restore(type: type, bundle: bundle, path: fields["path"] as? String)])
}

/**
 * At uninstall, with Node or the CLI already gone: put back every type recorded in
 * default-app.json while Pompom is still its default, and say how many, never which.
 */
func restoreFromRecord() -> Never {
  var back = 0
  var left = 0
  if let data = FileManager.default.contents(atPath: machineDir + "/default-app.json"),
    let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
    let types = o["types"] as? [String: Any]
  {
    for (name, value) in types {
      guard let t = UTType(name), let rec = value as? [String: Any] else { continue }
      guard let now = NSWorkspace.shared.urlForApplication(toOpen: t),
        Bundle(url: now)?.bundleIdentifier == OWN_BUNDLE
      else { continue }
      if let before = rec["before"] as? [String: Any], let bundle = before["bundle"] as? String,
        restore(type: name, bundle: bundle, path: before["path"] as? String)
      {
        back += 1
      } else {
        left += 1
      }
    }
  }
  print("Markdown types given back: \(back); left to Finder's Get Info: \(left)")
  exit(0)
}

// MARK: - The window copy's channel (docs/dock-step2-plan.md, 2.1)

/** The hello's limit and fields, as frames.ts freezes them for good. */
let HELLO_MAX = 256
let HELLO_KEYS: Set<String> = ["pompom", "v", "side", "retire"]
/** The operations the server may ask of the window copy, and the events the copy may tell. */
let WINDOW_OPERATIONS: Set<String> = [
  "show", "menu-list", "window-state", "sign-in", "quit", "retire", "attach-token", "cancel", "browser-only",
  "title", "signed-out-line", "open-link-ok", "stage-id", "stage-done",
  "choose-path", "set-default-app", "restore-default-app", "default-app-status",
]
let WINDOW_EVENTS: Set<String> = [
  "ready", "window-closed", "window-state", "received", "quit-asked", "unsaved-answer", "title-for",
  "signed-out", "sign-in-asked", "link-asked", "stage-ask", "staged", "stage-dropped", "dropped",
  "menu-chosen",
]

/** A JSON number that is a whole number, never true or false (which Foundation also reads as 1, 0). */
func strictInt(_ x: Any?) -> Int? {
  guard let n = x as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
  let d = n.doubleValue
  guard d == d.rounded(), abs(d) <= 9_007_199_254_740_991 else { return nil }
  // The value checked, not Foundation's own integer reading of it, which may differ for a decimal.
  return Int(d)
}

/** A JSON true or false, never a number. */
func strictBool(_ x: Any?) -> Bool? {
  guard let n = x as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
  return n.boolValue
}

/**
 * A frame's body as a JSON object, read as the server reads it: UTF-8 only (Foundation would also
 * take UTF-16 and UTF-32), no NUL byte, an object.
 */
func frameObject(_ body: Data) -> [String: Any]? {
  guard !body.contains(0), let first = body.first(where: { ![0x20, 0x09, 0x0a, 0x0d].contains($0) }),
    first == UInt8(ascii: "{"), String(data: body, encoding: .utf8) != nil
  else { return nil }
  return try? JSONSerialization.jsonObject(with: body) as? [String: Any]
}

/**
 * The copy's end of the channel to its server, over any pair of file descriptors (the pipe it was
 * started with, the control socket when it re-attaches). It says hello first, reads the server's
 * hello under any version within HELLO_WAIT seconds (told `retire`, or of another version, it
 * retires), then reads requests on a thread of its own and hands each to `onRequest` on the main
 * thread, at most MOST_WAITING at once (the reader waits for the main thread past that). Answers and
 * events are queued for a writer of their own, so a server that stops reading never holds the main
 * thread, where the window runs; past MOST_QUEUED bytes unwritten, or a write stuck STALL seconds,
 * the channel closes. Reads and writes never block: each waits in `poll` a moment at a time and
 * looks whether the channel closed, so closing always frees both threads, on a pipe as on a socket.
 * A frame out of protocol, a second hello or a failed read or write closes it, once; `onClose` is
 * told why on the main thread. The descriptors are closed by whichever thread finishes last.
 */
final class FrameChannel {
  static let HELLO_WAIT: Double = 10
  static let STALL: Double = 10
  static let MOST_QUEUED = 4 * 1024 * 1024
  static let MOST_WAITING = 32
  let input: Int32
  let output: Int32
  /** Held only to read or change the flags below and to queue work, never across a read or write. */
  private let state = NSLock()
  private var closed = false
  /** When this side closed it: what is still queued is written within STALL seconds of it, or dropped. */
  private var closedAt: Date?
  /** Set when the channel failed: frames still queued are dropped, not written. */
  private var failed = false
  private var queued = 0
  /** The reader and the writer each hold the descriptors; the last to finish closes them. */
  private var holders = 2
  private let writer = DispatchQueue(label: "local.pompom.app.frames.writer")
  private let waiting = DispatchSemaphore(value: FrameChannel.MOST_WAITING)
  private var greeted = false
  var onRequest: (Int, String, [String: Any]) -> Void = { _, _, _ in }
  /**
   * Offered each request first, on the reader thread, before it is queued for the main thread: true
   * when it took it there (the Dock menu's list, 5.2). Set before `start`.
   */
  var onReaderThread: (Int, String, [String: Any]) -> Bool = { _, _, _ in false }
  var onRetire: () -> Void = {}
  var onClose: (String) -> Void = { _ in }

  init(input: Int32, output: Int32) {
    self.input = input
    self.output = output
    for fd in Set([input, output]) {
      // On a socket a write to a closed peer fails with EPIPE rather than raising SIGPIPE.
      var one: Int32 = 1
      setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
      _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
    }
  }

  func start() {
    let hello = try! JSONSerialization.data(withJSONObject: [
      "pompom": "hello", "v": WINDOW_VERSION, "side": "window", "retire": false,
    ])
    send(hello)
    Thread.detachNewThread { self.readLoop() }
  }

  /** Answers request `id`; fields that are not JSON, or too large, become a refusal saying so. */
  func answer(_ id: Int, ok: Bool, _ fields: [String: Any]) {
    let message: [String: Any] = ["v": FRAME_VERSION, "id": id, "ok": ok, "fields": fields]
    if JSONSerialization.isValidJSONObject(message),
      let body = try? JSONSerialization.data(withJSONObject: message), body.count <= MAX_FRAME
    {
      send(body)
      return
    }
    let reason = JSONSerialization.isValidJSONObject(message) ? "too-large" : "bad-answer"
    send(try! JSONSerialization.data(withJSONObject: [
      "v": FRAME_VERSION, "id": id, "ok": false, "fields": ["reason": reason],
    ]))
  }

  /** Tells the server `name`; an event whose fields are not JSON, or too large, is not sent. */
  func event(_ name: String, _ fields: [String: Any] = [:]) {
    precondition(WINDOW_EVENTS.contains(name))
    let message: [String: Any] = ["v": FRAME_VERSION, "ev": name, "fields": fields]
    guard JSONSerialization.isValidJSONObject(message),
      let body = try? JSONSerialization.data(withJSONObject: message), body.count <= MAX_FRAME
    else {
      openLog.error("An event was not sent: \(name, privacy: .public) did not fit a frame.")
      return
    }
    send(body)
  }

  /**
   * Closes the channel once, from any thread, without waiting. Closed by this side ("closed"),
   * frames already queued (a last answer) are still written, for at most STALL seconds; closed by
   * a failure, they are dropped.
   */
  func close(_ reason: String) {
    state.lock()
    if closed {
      state.unlock()
      return
    }
    closed = true
    closedAt = Date()
    failed = reason != "closed"
    // Queued under the lock, so no frame can be queued after it. The close is told only once what
    // was queued before it is written or dropped, so a copy that quits on it sends its last answer.
    writer.async {
      self.letGo()
      DispatchQueue.main.async { self.onClose(reason) }
    }
    state.unlock()
  }

  private var isClosed: Bool {
    state.lock()
    defer { state.unlock() }
    return closed
  }

  /** Whether frames sent now can still reach the server. */
  var isOpen: Bool { !isClosed }

  /** Failed, or closed more than STALL seconds ago: a peer taking a little at a time is given up. */
  private var writesDead: Bool {
    state.lock()
    defer { state.unlock() }
    if !failed, let closedAt, -closedAt.timeIntervalSinceNow > FrameChannel.STALL { failed = true }
    return failed
  }

  /** The reader or the writer is done: the descriptors go once both are. */
  private func letGo() {
    state.lock()
    holders -= 1
    let last = holders == 0
    state.unlock()
    if !last { return }
    Darwin.close(input)
    if output != input { Darwin.close(output) }
  }

  /**
   * Runs `then` on the main thread once every frame queued before it is written (or dropped): a
   * copy that quits after its last frame goes only once that frame has left (2.7).
   */
  func afterWrites(_ then: @escaping () -> Void) {
    writer.async { DispatchQueue.main.async(execute: then) }
  }

  /** Queues one frame for the writer: admitted and queued under one lock, never after the close. */
  private func send(_ body: Data) {
    var size = UInt32(body.count).bigEndian
    let bytes = Data(bytes: &size, count: 4) + body
    state.lock()
    if closed {
      state.unlock()
      return
    }
    if queued + bytes.count > FrameChannel.MOST_QUEUED {
      state.unlock()
      return close("broken")
    }
    queued += bytes.count
    writer.async { self.write(bytes) }
    state.unlock()
  }

  private func write(_ bytes: Data) {
    defer {
      state.lock()
      queued -= bytes.count
      state.unlock()
    }
    var sent = 0
    var stuckSince: Date?
    while sent < bytes.count {
      if writesDead { return }
      let n = bytes.withUnsafeBytes {
        Darwin.write(output, $0.baseAddress! + sent, bytes.count - sent)
      }
      if n > 0 {
        sent += n
        stuckSince = nil
        continue
      }
      if n < 0 && errno == EINTR { continue }
      if n < 0 && errno == EAGAIN {
        let since = stuckSince ?? Date()
        stuckSince = since
        if -since.timeIntervalSinceNow > FrameChannel.STALL { return failWrites() }
        var p = pollfd(fd: output, events: Int16(POLLOUT), revents: 0)
        _ = poll(&p, 1, 100)
        continue
      }
      return failWrites()
    }
  }

  private func failWrites() {
    state.lock()
    failed = true
    state.unlock()
    close("broken")
  }

  /**
   * Waits for bytes, a moment at a time, until the channel closes or `deadline` passes: true when
   * there is something to read (or the end).
   */
  private func readable(by deadline: Date?) -> Bool {
    while !isClosed {
      if let deadline, deadline.timeIntervalSinceNow <= 0 { return false }
      var p = pollfd(fd: input, events: Int16(POLLIN), revents: 0)
      let n = poll(&p, 1, 100)
      if n > 0 { return true }
      if n < 0 && errno != EINTR { return true }
    }
    return false
  }

  private func readExactly(_ n: Int, by deadline: Date?) -> Data? {
    var out = Data()
    var buf = [UInt8](repeating: 0, count: min(max(n, 1), 65536))
    while out.count < n {
      if !readable(by: deadline) { return nil }
      let got = Darwin.read(input, &buf, min(buf.count, n - out.count))
      if got < 0 && (errno == EINTR || errno == EAGAIN) { continue }
      if got <= 0 { return nil }
      out.append(contentsOf: buf[0..<got])
    }
    return out
  }

  private func readLoop() {
    close(readFrames())
    letGo()
  }

  /** Reads until something ends the channel, and says what. */
  private func readFrames() -> String {
    // The server's hello, within its time, so a socket that accepts and says nothing is given up.
    let helloBy = Date().addingTimeInterval(FrameChannel.HELLO_WAIT)
    while !isClosed {
      let deadline = greeted ? nil : helloBy
      let gone = isClosed ? "closed" : greeted ? "ended" : "no-hello"
      guard let head = readExactly(4, by: deadline) else { return isClosed ? "closed" : gone }
      let size = head.reduce(0) { ($0 << 8) | Int($1) }
      if size > MAX_FRAME { return "out-of-protocol" }
      guard let body = readExactly(size, by: deadline) else { return isClosed ? "closed" : gone }
      guard let o = frameObject(body) else { return "out-of-protocol" }
      if !greeted {
        // The server's hello, read under any version: frozen fields, frozen limit.
        guard size <= HELLO_MAX, Set(o.keys) == HELLO_KEYS, o["pompom"] as? String == "hello",
          let v = strictInt(o["v"]), v >= 1, o["side"] as? String == "server",
          let retire = strictBool(o["retire"])
        else { return "bad-hello" }
        greeted = true
        if retire || v != WINDOW_VERSION {
          DispatchQueue.main.async { self.onRetire() }
          return "retired"
        }
        continue
      }
      if o["pompom"] != nil { return "second-hello" }
      guard strictInt(o["v"]) == FRAME_VERSION, let id = strictInt(o["id"]),
        let op = o["op"] as? String, WINDOW_OPERATIONS.contains(op),
        let fields = o["fields"] as? [String: Any], o["ok"] == nil, o["ev"] == nil
      else { return "out-of-protocol" }
      // Taken on this thread, never queued behind a busy main thread (the Dock menu, 5.2).
      if onReaderThread(id, op, fields) { continue }
      // At most MOST_WAITING requests wait for the main thread; the reader waits past that.
      while waiting.wait(timeout: .now() + 0.1) == .timedOut {
        if isClosed { return "closed" }
      }
      DispatchQueue.main.async {
        defer { self.waiting.signal() }
        if !self.isClosed { self.onRequest(id, op, fields) }
      }
    }
    return "closed"
  }
}

// MARK: - The window copy's jobs (docs/dock-step2-plan.md, 2.3)

/**
 * Open's jobs answered by the window copy on its main thread, so no job copy starts while it runs:
 * the open panel, as a sheet on the front Pompom window or a panel of its own when none is open,
 * and the default app's. Each job is answered once, on the channel it came on. A job the server
 * cancelled (its time past, its asker gone) is closed and never answered, and so is every job still
 * open when the channel closes, so an old panel's answer never reaches a later channel.
 */
final class WindowJobs {
  private let channel: FrameChannel
  /** The jobs not yet answered, by id. */
  private var waiting = Set<Int>()
  /** The panel showing for a job, by its id. */
  private var panels: [Int: NSOpenPanel] = [:]
  /**
   * Signs the window in (2.5): the code and the address, checked, and told whether it worked. Set
   * by the window copy; unset, a sign-in is refused.
   */
  var signIn: ((String, URL, Bool, @escaping (String?) -> Void) -> Void)?
  /** Told the server's automatic sign-ins are used up: signed-out pages show their line (3.9). */
  var onSignedOutLine: (() -> Void)?
  /** Told the note a window shows links to the address its page asked to open (3.2, option b). */
  var onLinkOK: ((Int, String, Int) -> Void)?
  /** Told the server's `stage-id` (4.2); false when it answers nothing waiting. */
  var onStageId: (([String: Any]) -> Bool)?
  /** Told the server's `stage-done` (4.2); false when it answers nothing waiting. */
  var onStageDone: (([String: Any]) -> Bool)?
  /** Told the re-attach token the server gives this copy (2.6), kept in memory only. */
  var onToken: ((String) -> Void)?
  /** Told the server asked this copy to retire (2.6), once its answer is queued. */
  var onRetire: (() -> Void)?
  /** Told the server asked this copy to retire keeping its windows (6.2), once its answer is queued. */
  var onRetireKeeping: (() -> Void)?
  /**
   * Told the server asked this copy to quit (2.7: `pompom stop`, the uninstall), with a way to say
   * whether it quits (false: the user kept words unsaved). Answers are queued before it goes.
   */
  var onQuit: ((@escaping (Bool) -> Void) -> Void)?
  /**
   * Brings the window forward (docs/dock-step3-plan.md, 3.1), told the answer's fields (the page's
   * tab), or nil when no window is signed in. Unset, a show says there is no window.
   */
  var show: ((@escaping ([String: Any]?) -> Void) -> Void)?
  /** Told this copy's server runs without HTTPS: Pompom shows in the browser only (3.1). */
  var onBrowserOnly: (() -> Void)?
  /** Told a window's title from the server, checked (3.3). */
  var onTitle: ((TitleAnswer) -> Void)?
  /** State is prepared before a request can make a window (3.8). */
  var onStates: (([Int: KeptWindowState]) -> Void)?
  var onWindow: ((Int, KeptWindowState?) -> Void)?
  init(channel: FrameChannel) { self.channel = channel }

  func take(_ id: Int, _ op: String, _ fields: [String: Any]) {
    if op == "sign-in" || op == "show" {
      guard let slot = strictInt(fields["slot"] ?? 0), (0...2).contains(slot) else {
        return channel.answer(id, ok: false, ["reason": "bad-window-state"])
      }
      let state = keptWindowState(fields["state"])
      if fields["state"] != nil && state == nil {
        return channel.answer(id, ok: false, ["reason": "bad-window-state"])
      }
      onWindow?(slot, state)
    }
    switch op {
    case "window-state":
      guard let states = keptWindowStates(fields) else {
        return channel.answer(id, ok: false, ["reason": "bad-window-state"])
      }
      onStates?(states)
      channel.answer(id, ok: true, [:])
    case "cancel":
      // The server's own cancel is never answered: it waits on nothing.
      if let target = strictInt(fields["id"]) { drop(target) }
    case "choose-path":
      choose(id, fields)
    case "sign-in":
      // Only from the server at the other end of the pipe this copy was started with (an adopted
      // channel never carries one, 2.6). Answered once the window has posted the code: no reason
      // when it signed in, else why not.
      guard let code = fields["code"] as? String, signInCodeOK(code),
        let address = (fields["address"] as? String).flatMap(signInAddress), let signIn
      else { return channel.answer(id, ok: false, ["reason": "bad-sign-in"]) }
      // Again (3.9): a window signed out under it, signed in where it stands, never brought forward.
      let again = (fields["again"] as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false
      waiting.insert(id)
      signIn(code, address, again) { why in
        self.finish(id, ok: why == nil, why.map { ["reason": $0] } ?? [:])
      }
    case "attach-token":
      // Answered once kept: the answer is the acknowledgement, after which the server drops the
      // token it replaces (2.6).
      guard let token = fields["token"] as? String, attachTokenOK(token), let onToken else {
        return channel.answer(id, ok: false, ["reason": "bad-token"])
      }
      onToken(token)
      channel.answer(id, ok: true, [:])
    case "retire":
      channel.answer(id, ok: true, [:])
      // From before an update (docs/dock-steps4-6-plan.md, 6.2): it keeps its windows until the
      // user closes them, as at a hello of another version (4.6).
      if strictBool(fields["keep"]) == true { onRetireKeeping?() } else { onRetire?() }
    case "quit":
      // Answered once decided: ok when it quits, else kept. A cancel from a server that stopped
      // waiting drops the answer, never the user's choice.
      guard let onQuit else { return channel.answer(id, ok: false, ["reason": "not-yet", "op": op]) }
      waiting.insert(id)
      onQuit { yes in self.finish(id, ok: yes, yes ? [:] : ["reason": "kept"]) }
    case "show":
      // Answered once a window is on screen and key, naming its page's tab; with none signed in,
      // the server signs one in first (3.1).
      guard let show else { return channel.answer(id, ok: false, ["reason": "no-window"]) }
      waiting.insert(id)
      show { fields in
        if let fields { self.finish(id, ok: true, fields) }
        else { self.finish(id, ok: false, ["reason": "not-signed-in"]) }
      }
    case "browser-only":
      channel.answer(id, ok: true, [:])
      onBrowserOnly?()
    case "title":
      // A window's title (3.3): acknowledged once shown, or dropped as older than the one shown.
      guard let t = titleAnswer(fields) else {
        return channel.answer(id, ok: false, ["reason": "bad-title"])
      }
      onTitle?(t)
      channel.answer(id, ok: true, [:])
    case "signed-out-line":
      onSignedOutLine?()
      channel.answer(id, ok: true, [:])
    case "open-link-ok":
      // The server found the link in the window's note (3.2, option b): the window opens it only
      // if it is the address it asked about, within LINK_ASK_SECONDS.
      guard let ok = linkOKAnswer(fields) else { return channel.answer(id, ok: false, [:]) }
      onLinkOK?(ok.window, ok.url, ok.ask)
      channel.answer(id, ok: true, [:])
    case "stage-id":
      // Room for a file dropped on the tile, or its refusal (4.2): told to the stager, which waits
      // for it off the main thread.
      channel.answer(id, ok: onStageId?(fields) ?? false, [:])
    case "stage-done":
      // The server took a staged file, or refused it (4.2): told to the stager, as above.
      channel.answer(id, ok: onStageDone?(fields) ?? false, [:])
    case "default-app-status":
      channel.answer(id, ok: true, defaultStatusFields(fields))
    case "set-default-app":
      waiting.insert(id)
      setDefaults(fields) { self.finish(id, $0) }
    case "restore-default-app":
      guard let type = fields["type"] as? String, let bundle = fields["bundle"] as? String else {
        return channel.answer(id, ok: false, [:])
      }
      waiting.insert(id)
      restoreAsync(type: type, bundle: bundle, path: fields["path"] as? String) {
        self.finish(id, ["ok": $0])
      }
    default:
      // The operations come with the steps that build them (2.4 to 2.7).
      channel.answer(id, ok: false, ["reason": "not-yet", "op": op])
    }
  }

  /** The channel is gone: every job still open is closed, unanswered. */
  func dropAll() {
    for id in Array(waiting) { drop(id) }
  }

  private func choose(_ id: Int, _ fields: [String: Any]) {
    waiting.insert(id)
    // A dropped file's name is looked for first, without waiting; a job cancelled meanwhile shows
    // no panel.
    if !startsAt(fields), let name = fields["find"] as? String {
      return findOneLater(named: name) { found in
        if self.waiting.contains(id) { self.show(id, choosePanel(fields, found: found)) }
      }
    }
    show(id, choosePanel(fields, found: nil))
  }

  private func show(_ id: Int, _ panel: NSOpenPanel) {
    panels[id] = panel
    let done: (NSApplication.ModalResponse) -> Void = { response in
      if response == .OK, let url = panel.url { return self.finish(id, ["path": url.path]) }
      self.finish(id, [:])
    }
    NSApp.activate(ignoringOtherApps: true)
    if let front = NSApp.orderedWindows.first(where: {
      $0.isVisible && !($0 is NSPanel) && $0.attachedSheet == nil
    }) {
      front.makeKeyAndOrderFront(nil)
      panel.beginSheetModal(for: front, completionHandler: done)
    } else {
      panel.level = .floating
      panel.begin(completionHandler: done)
      panel.orderFrontRegardless()
    }
  }

  /** Answers job `id` once, if it is still waiting; a job dropped meanwhile stays unanswered. */
  private func finish(_ id: Int, ok: Bool = true, _ fields: [String: Any]) {
    panels[id] = nil
    guard waiting.remove(id) != nil else { return }
    channel.answer(id, ok: ok, fields)
  }

  /** Job `id` given up: its panel closed, its answer never sent. */
  private func drop(_ id: Int) {
    guard waiting.remove(id) != nil else { return }
    panels.removeValue(forKey: id)?.cancel(nil)
  }
}

// MARK: - The Dock menu (docs/dock-steps4-6-plan.md, 5.2)

/** One entry of the Dock menu: the server's id for it in its list, its kind and its title. */
struct DockMenuEntry: Equatable {
  let id: String
  let kind: String
  let title: String
}

/**
 * The Dock menu's list, kept under a lock: replaced by the channel's reader thread as soon as a
 * `menu-list` is read (the main thread may be busy), and read by `applicationDockMenu` when the
 * Dock asks. A list is acknowledged only once it has replaced the old one and any Dock menu open on
 * screen has been closed, so an old title cannot show after the answer (5.4). With no channel, and
 * the moment its channel closes, the menu is New note and Today alone, whose choice goes through
 * Open's control socket (5.3). A choice from the server's list is told as `menu-chosen` with the
 * list's number and the entry's id, never anything else: the server resolves it against its list.
 */
final class DockMenuList: NSObject, NSMenuDelegate {
  static let MOST = 10
  static let TITLE_MOST = 120
  static let KINDS: Set<String> = ["new-note", "today", "capture-screen", "note", "outside"]
  /** The menu with no channel: no ids, chosen offline. */
  static let OFFLINE = [
    DockMenuEntry(id: "", kind: "new-note", title: "New note"),
    DockMenuEntry(id: "", kind: "today", title: "Today"),
  ]
  private let lock = NSLock()
  private var list = 0
  private var entries = DockMenuList.OFFLINE
  private var channel: FrameChannel?
  /** The Dock menu on screen now, if any: closed when a new list comes. */
  private var shown: NSMenu?
  /**
   * The menu built last and the list it was built from: a list taken between the build and the
   * menu's opening is acknowledged at once (nothing is on screen), so the menu, opening from the
   * older list, is closed as it opens (Claude's review of step 5).
   */
  private var built: NSMenu?
  /**
   * The copy's own count of lists held, raised by every list taken and every channel closed: a
   * server started again numbers its lists from 1, so the server's number alone cannot tell an old
   * menu from a new one (Codex's review of step 5).
   */
  private var revision = 0
  private var builtRevision = 0
  /** Whether the menu built last came from a live channel's list (it may hold places). */
  private var builtLive = false
  /** Told New note or Today chosen with no channel to tell (5.3). */
  var onOffline: (String) -> Void = { _ in }

  /** A `menu-list`'s list, checked; nil refuses the whole list, whatever entry is out of order. */
  static func parse(_ fields: [String: Any]) -> (Int, [DockMenuEntry])? {
    guard Set(fields.keys) == ["list", "items"], let list = strictInt(fields["list"]), list >= 1,
      let items = fields["items"] as? [Any], items.count <= MOST
    else { return nil }
    var out: [DockMenuEntry] = []
    for item in items {
      guard let o = item as? [String: Any], Set(o.keys) == ["id", "kind", "title"],
        let id = o["id"] as? String, id.utf8.count == 10,
        id.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) }),
        let kind = o["kind"] as? String, KINDS.contains(kind),
        let title = o["title"] as? String, !title.isEmpty, title.unicodeScalars.count <= TITLE_MOST,
        !title.unicodeScalars.contains(where: {
          $0.properties.generalCategory == .control || $0 == "\u{2028}" || $0 == "\u{2029}"
        })
      else { return nil }
      out.append(DockMenuEntry(id: id, kind: kind, title: title))
    }
    return (list, out)
  }

  /** The list as it stands: its number (0 with no channel) and its entries. */
  var current: (Int, [DockMenuEntry]) {
    lock.lock()
    defer { lock.unlock() }
    return (list, entries)
  }

  /**
   * A `menu-list` on the reader thread: refused whole if anything in it is out of order; else it
   * replaces the list at once and is acknowledged, after a menu open on screen is closed.
   */
  func take(_ id: Int, _ fields: [String: Any], from channel: FrameChannel) {
    guard let (list, entries) = DockMenuList.parse(fields) else {
      return channel.answer(id, ok: false, ["reason": "bad-list"])
    }
    lock.lock()
    self.list = list
    self.entries = entries
    self.channel = channel
    revision += 1
    let open = shown
    lock.unlock()
    guard let open else { return channel.answer(id, ok: true, [:]) }
    // A menu on screen is tracked on the main thread, whose queue runs while it is open.
    DispatchQueue.main.async {
      open.cancelTracking()
      channel.answer(id, ok: true, [:])
    }
  }

  /** The channel closed: New note and Today alone, and a menu on screen closed. */
  func closed(_ channel: FrameChannel) {
    lock.lock()
    guard self.channel === channel else { return lock.unlock() }
    self.channel = nil
    list = 0
    entries = DockMenuList.OFFLINE
    revision += 1
    let open = shown
    lock.unlock()
    if let open { DispatchQueue.main.async { open.cancelTracking() } }
  }

  /** The Dock menu from the list now: New note and Today, a separator, then the places. */
  func menu() -> NSMenu {
    let m = NSMenu()
    lock.lock()
    // A channel closed and not yet told on the main thread: New note and Today alone, at once.
    let live = channel?.isOpen ?? false
    let list = live ? self.list : 0
    let entries = live ? self.entries : DockMenuList.OFFLINE
    built = m
    builtRevision = revision
    builtLive = live
    lock.unlock()
    m.autoenablesItems = false
    m.delegate = self
    var parted = false
    for e in entries {
      if !parted && (e.kind == "note" || e.kind == "outside") {
        m.addItem(.separator())
        parted = true
      }
      let item = NSMenuItem(title: e.title, action: #selector(chosen(_:)), keyEquivalent: "")
      item.target = self
      item.representedObject = ["list": list, "id": e.id, "kind": e.kind] as [String: Any]
      m.addItem(item)
    }
    return m
  }

  @objc func chosen(_ item: NSMenuItem) {
    guard let o = item.representedObject as? [String: Any], let list = o["list"] as? Int,
      let id = o["id"] as? String, let kind = o["kind"] as? String
    else { return }
    lock.lock()
    let channel = self.channel
    lock.unlock()
    if list > 0, let channel, channel.isOpen {
      channel.event("menu-chosen", ["list": list, "id": id])
    } else if kind == "new-note" || kind == "today" {
      onOffline(kind)
    }
  }

  func menuWillOpen(_ menu: NSMenu) {
    lock.lock()
    shown = menu
    let stale = staleLocked(menu)
    lock.unlock()
    if stale { menu.cancelTracking() }
  }

  func menuDidClose(_ menu: NSMenu) {
    lock.lock()
    if shown === menu { shown = nil }
    if built === menu { built = nil }
    lock.unlock()
  }

  /** Whether `menu`, about to open, was built from an older list than the one held now (tests). */
  func isStale(_ menu: NSMenu) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return staleLocked(menu)
  }

  /**
   * Built from an older list, or from a channel that has closed since (before the main thread is
   * told of the close: Codex's recheck), so its places may be ones the server has taken away.
   */
  private func staleLocked(_ menu: NSMenu) -> Bool {
    menu === built && (builtRevision != revision || (builtLive && !(channel?.isOpen ?? false)))
  }
}

// MARK: - The window's sign-in checks (docs/dock-step2-plan.md, 2.5)

/** A one-time code as the server makes them (base64url), and nothing else. */
func signInCodeOK(_ code: String) -> Bool {
  (16...128).contains(code.utf8.count)
    && code.utf8.allSatisfy { c in
      (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c == 0x2d
        || c == 0x5f
    }
}

/**
 * The address a sign-in is posted to: the server's own HTTPS origin, `https://host:port` and no
 * more (no user, path beyond `/`, query or fragment). Plain HTTP is never signed in: only HTTPS has
 * the pin.
 */
func signInAddress(_ s: String) -> URL? {
  guard s.utf8.count <= 256, let c = URLComponents(string: s), c.scheme == "https",
    let host = c.host, !host.isEmpty, let port = c.port, (1...65535).contains(port),
    c.user == nil, c.password == nil, c.path.isEmpty || c.path == "/", c.query == nil,
    c.fragment == nil
  else { return nil }
  return URL(string: "https://\(host):\(port)")
}

/** The origin a page at `address` has, as the server checks it: `https://host:port`. */
func originOf(_ address: URL) -> String { "https://\(address.host ?? ""):\(address.port ?? 443)" }

/** A server-trust challenge answered by the pin alone, never the system's trust (3.2, 3.7). */
func trustedByPin(_ c: URLAuthenticationChallenge, _ pin: PinCache) -> Bool {
  let space = c.protectionSpace
  guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
    let trust = space.serverTrust,
    let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first
  else { return false }
  return pin.pinned(leaf: SecCertificateCopyData(leaf) as Data)
}

/**
 * The sign-in's request: a POST to `/signin` with the code in a form body, never in the address,
 * and the server's own origin as `Origin`.
 */
func signInRequest(_ address: URL, code: String) -> URLRequest {
  var r = URLRequest(url: address.appendingPathComponent("signin"))
  r.httpMethod = "POST"
  r.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
  r.setValue(originOf(address), forHTTPHeaderField: "Origin")
  r.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
  // The code is base64url (signInCodeOK), so it needs no escaping in a form.
  r.httpBody = "code=\(code)".data(using: .utf8)
  return r
}

/**
 * The certificate in a PEM file, as DER: the first certificate in it, the server's own (the
 * machine folder's `https/server.pem` holds that one alone).
 */
func certificateDER(pem: String) -> Data? {
  let begin = "-----BEGIN CERTIFICATE-----", end = "-----END CERTIFICATE-----"
  guard let a = pem.range(of: begin), let b = pem.range(of: end, range: a.upperBound..<pem.endIndex)
  else { return nil }
  let body = pem[a.upperBound..<b.lowerBound].filter { !$0.isWhitespace }
  guard !body.isEmpty, let der = Data(base64Encoded: String(body)), !der.isEmpty else { return nil }
  return der
}

/**
 * Whether a connection's certificate is this person's own: byte for byte the certificate in their
 * machine folder, read again at each check (a renewal is used from the next start of the server,
 * which renews only at its start). Anything else, including no file, is refused.
 */
func pinned(leaf: Data, pemPath: String) -> Bool {
  guard let data = FileManager.default.contents(atPath: pemPath), data.count <= 64 * 1024,
    let pem = String(data: data, encoding: .utf8), let own = certificateDER(pem: pem)
  else { return false }
  return own == leaf
}

/**
 * The pin with its certificate kept in memory, read again only when the file's change time, size
 * or inode moves (3.2): a renewed certificate is taken at the next connection, and a window full of
 * connections does not read the file for each.
 */
final class PinCache {
  private let path: String
  private var key: [Int]?
  private var der: Data?
  init(path: String) { self.path = path }

  func pinned(leaf: Data) -> Bool {
    var st = stat()
    guard lstat(path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG else {
      key = nil
      der = nil
      return false
    }
    let now = [
      Int(st.st_mtimespec.tv_sec), Int(st.st_mtimespec.tv_nsec), Int(st.st_size), Int(st.st_ino),
    ]
    if now != key {
      key = now
      der = FileManager.default.contents(atPath: path).flatMap { data -> Data? in
        guard data.count <= 64 * 1024, let pem = String(data: data, encoding: .utf8) else {
          return nil
        }
        return certificateDER(pem: pem)
      }
    }
    guard let der else { return false }
    return der == leaf
  }
}

// MARK: - Coming back after a restart (docs/dock-step2-plan.md, 2.6)

/** A re-attach token as the server makes them (32 bytes, base64url), and nothing else. */
func attachTokenOK(_ token: String) -> Bool {
  token.utf8.count == 43
    && token.utf8.allSatisfy {
      (0x30...0x39).contains($0) || (0x41...0x5a).contains($0) || (0x61...0x7a).contains($0)
        || $0 == 0x2d || $0 == 0x5f
    }
}

/**
 * Whether the control socket at `path` may be given the token, before anything is said to it: its
 * folder is this person's own and theirs alone (0700), and the socket is theirs. Nil when it may;
 * else why not, in fixed words.
 */
func socketCheck(_ path: String) -> String? {
  var folder = stat()
  var sock = stat()
  let dir = (path as NSString).deletingLastPathComponent
  guard lstat(dir, &folder) == 0, lstat(path, &sock) == 0 else { return "missing" }
  guard (folder.st_mode & S_IFMT) == S_IFDIR, folder.st_uid == getuid(),
    (folder.st_mode & 0o777) == 0o700
  else { return "folder-not-own" }
  guard (sock.st_mode & S_IFMT) == S_IFSOCK, sock.st_uid == getuid() else {
    return "socket-not-own"
  }
  return nil
}

/** How one try at coming back went: attached on the descriptor, not now, or refused for good. */
enum AttachTry {
  case attached(Int32)
  case notNow(String)
  case refused(Int)
}

/**
 * One try at coming back to the server on the control socket at `path` (blocking: never on the main
 * thread). The socket is checked first, and so is the uid of the program at the other end
 * (getpeereid), before the token is sent. `POST /control/window/attach` asks for the connection to
 * be upgraded to the channel's frames, with the token and this process's id in its headers; the
 * answer's head is read a byte at a time, so no frame after it is taken. A 101 gives the
 * connection, a 503 or no answer is "not now", any other answer is a refusal.
 */
func attachOnce(socket path: String, token: String, waitSeconds: Int = 5) -> AttachTry {
  if let why = socketCheck(path) { return .notNow(why) }
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  if fd < 0 { return .notNow("socket") }
  var keep = false
  defer { if !keep { close(fd) } }
  var one: Int32 = 1
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
  var tv = timeval(tv_sec: waitSeconds, tv_usec: 0)
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let bytes = Array(path.utf8)
  if bytes.count >= MemoryLayout.size(ofValue: addr.sun_path) { return .notNow("long-path") }
  withUnsafeMutableBytes(of: &addr.sun_path) { raw in
    for (i, b) in bytes.enumerated() { raw[i] = b }
    raw[bytes.count] = 0
  }
  let connected = withUnsafePointer(to: &addr) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  }
  if connected != 0 { return .notNow("connect") }
  // The program at the other end runs as this person, or it is told nothing.
  var uid: uid_t = 0
  var gid: gid_t = 0
  guard getpeereid(fd, &uid, &gid) == 0, uid == getuid() else { return .notNow("peer-not-own") }
  let request = Data(
    ("POST /control/window/attach HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\n"
      + "Upgrade: pompom-window\r\nX-Pompom-Token: \(token)\r\nX-Pompom-Pid: \(getpid())\r\n"
      + "Content-Length: 0\r\n\r\n").utf8)
  var sent = 0
  while sent < request.count {
    let n = request.withUnsafeBytes { write(fd, $0.baseAddress! + sent, request.count - sent) }
    if n < 0 && errno == EINTR { continue }
    if n <= 0 { return .notNow("write") }
    sent += n
  }
  var head = [UInt8]()
  var byte: UInt8 = 0
  while !(head.count >= 4 && head.suffix(4) == [13, 10, 13, 10]) {
    if head.count > 1024 { return .refused(0) }
    let n = read(fd, &byte, 1)
    if n < 0 && errno == EINTR { continue }
    if n <= 0 { return .notNow("no-answer") }
    head.append(byte)
  }
  // "HTTP/1.1 101 ..."
  let line = String(decoding: head.prefix(while: { $0 != 13 }), as: UTF8.self)
  let parts = line.split(separator: " ")
  guard parts.count >= 2, parts[0] == "HTTP/1.1", let status = Int(parts[1]) else {
    return .refused(0)
  }
  if status == 503 { return .notNow("busy") }
  guard status == 101 else { return .refused(status) }
  // From here the channel's own reads and writes wait on their own terms.
  var none = timeval(tv_sec: 0, tv_usec: 0)
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &none, socklen_t(MemoryLayout<timeval>.size))
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &none, socklen_t(MemoryLayout<timeval>.size))
  keep = true
  return .attached(fd)
}

/**
 * Comes back to the server at `path`, trying again while it is not there (launchd may take 30
 * seconds to start it again), 100 ms at first and doubling to a second, until attached or refused,
 * or until `stillWanted` says no. Told on the main thread: the connection, or nil when refused.
 */
func comeBack(
  socket path: String, token: String, stillWanted: @escaping () -> Bool = { true },
  done: @escaping (Int32?) -> Void
) {
  DispatchQueue.global().async {
    var wait = 0.1
    while stillWanted() {
      switch attachOnce(socket: path, token: token) {
      case .attached(let fd):
        return DispatchQueue.main.async { done(fd) }
      case .refused(let status):
        openLog.error("Coming back to Pompom was refused (\(status, privacy: .public)).")
        return DispatchQueue.main.async { done(nil) }
      case .notNow:
        Thread.sleep(forTimeInterval: wait)
        wait = min(wait * 2, 1)
      }
    }
  }
}

/** The inode of the file at `path`, or nil when there is none. */
func socketInode(_ path: String) -> UInt64? {
  var st = stat()
  return lstat(path, &st) == 0 ? UInt64(st.st_ino) : nil
}

/**
 * Whether a server answers on the control socket at `path` that is not the one there before (its
 * file has another inode, or there was none): the socket checked as for coming back, and the
 * program at the other end this person's. Nothing is sent to it. Blocking: never on the main thread.
 */
func nextServerAnswers(socket path: String, notInode before: UInt64?) -> Bool {
  guard socketCheck(path) == nil, let now = socketInode(path), now != before else { return false }
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  if fd < 0 { return false }
  defer { close(fd) }
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let bytes = Array(path.utf8)
  if bytes.count >= MemoryLayout.size(ofValue: addr.sun_path) { return false }
  withUnsafeMutableBytes(of: &addr.sun_path) { raw in
    for (i, b) in bytes.enumerated() { raw[i] = b }
    raw[bytes.count] = 0
  }
  let connected = withUnsafePointer(to: &addr) {
    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
      connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
    }
  }
  var uid: uid_t = 0
  var gid: gid_t = 0
  return connected == 0 && getpeereid(fd, &uid, &gid) == 0 && uid == getuid()
}

// MARK: - A file handed over from the Dock (docs/dock-steps4-6-plan.md, 4.2)

/** The largest file the Dock hands over, as a capture takes (CONTENT_LIMIT, capture/queue.ts). */
let STAGE_LIMIT = 25 * 1024 * 1024
/** How long the copy waits for each answer of the server's, and for a channel to ask on. */
let STAGE_ANSWER_SECONDS: Double = 30
/** How many times a file is asked for again after its channel went (2.6: a new server). */
let MOST_STAGE_TRIES = 3
/** Files waiting their turn at most; past it a drop is refused as busy, never queued for ever. */
let MOST_STAGE_WAITING = 16
/** The bytes of a name sent with a `stage-ask`, at most (the card shows it). */
let STAGE_NAME_BYTES = 255
/** The bytes of the dropped path sent with a `stage-ask`, at most (STAGE_PATH_BYTES, frames.ts). */
let STAGE_PATH_BYTES = 4096
/** The kinds the tile takes for a capture (CAPTURE_KINDS, packages/core/src/macapp/app.ts). */
let STAGE_KINDS = [
  "com.adobe.pdf", "public.png", "public.jpeg", "com.compuserve.gif", "org.webmproject.webp",
  "public.heic", "public.tiff", "com.microsoft.bmp", "public.plain-text",
]
/** Markdown's extensions (EXTENSIONS, app.ts): opened in the window, never captured. */
let MARKDOWN_EXTENSIONS: Set<String> = ["md", "markdown", "mdown", "mkd"]

/**
 * Whether a path the tile was given may be handed over as a capture, by its extension's type only
 * (the main thread reads no file): a PDF, one of the picture kinds or text, never Markdown. Text
 * covers every kind that is plain text, source code included, as a drop on the page does (20
 * November 2026, decision 11); the server's admission check (4.3) decides by the bytes. A folder
 * with such a name is found off the main thread and opened as before.
 */
func stagedKind(_ path: String) -> Bool {
  let ext = (path as NSString).pathExtension.lowercased()
  if ext.isEmpty || MARKDOWN_EXTENSIONS.contains(ext) { return false }
  guard let type = UTType(filenameExtension: ext) else { return false }
  if let md = UTType("net.daringfireball.markdown"), type.conforms(to: md) { return false }
  return STAGE_KINDS.contains { k in UTType(k).map { type.conforms(to: $0) } ?? false }
}

/** A name for the card: the file's own, cut to STAGE_NAME_BYTES of UTF-8 on a character's edge. */
func stageName(_ path: String) -> String {
  var name = (path as NSString).lastPathComponent
  while name.utf8.count > STAGE_NAME_BYTES { name.removeLast() }
  return name.isEmpty ? "file" : name
}

/**
 * Where the dropped file lies, sent with its `stage-ask` for core alone to judge (the Private rule,
 * rule 8): a file from a private place in the vault is captured as private, whatever its bytes say
 * (`privateSource`, packages/core/src/capture/source.ts). Two paths, both read at the open: the path
 * as dropped (`path`: a private folder passed through on the way, a link in it included, counts) and
 * the descriptor's own as the system gave it (`held`, `descriptorPath`: links and firmlinks resolved,
 * so a folder link changed after the open cannot move it); core counts the capture private if
 * either is (Codex, 4.3). With them the device and inode of the descriptor opened, so core judges a
 * path only while it still leads to the very file read. Either path too long, not absolute or with a
 * NUL, and nothing is sent: core then counts the capture private, fail closed.
 */
/** The path the system holds for an open descriptor (`F_GETPATH`), or nil. */
func descriptorPath(_ fd: Int32) -> String? {
  var buf = [CChar](repeating: 0, count: Int(MAXPATHLEN))
  guard fcntl(fd, F_GETPATH, &buf) == 0 else { return nil }
  return String(validatingUTF8: buf)
}

func stageSource(_ path: String, _ held: String?, _ st: stat) -> [String: Any] {
  let ino = UInt64(st.st_ino)
  let fits = { (p: String) in
    p.hasPrefix("/") && !p.utf8.contains(0) && p.utf8.count <= STAGE_PATH_BYTES
  }
  guard fits(path), let held, fits(held), ino < UInt64(1 << 53) else { return [:] }
  // A negative st_dev (none seen on macOS) is sent as it is; Node reads it otherwise, so core finds
  // no match and counts the capture private: never clear by mistake.
  return ["path": path, "held": held, "dev": Int(st.st_dev), "ino": Int(ino)]
}

/**
 * Why a file opened for handing over is refused, by its descriptor's `fstat`: not a regular file, a
 * placeholder iCloud has not downloaded (a read would wait on the network), or over STAGE_LIMIT.
 */
func stageCheck(mode: mode_t, flags: UInt32, size: Int) -> String? {
  if (mode & S_IFMT) != S_IFREG { return "not-a-file" }
  if flags & UInt32(SF_DATALESS) != 0 { return "in-icloud" }
  if size > STAGE_LIMIT { return "too-large" }
  return nil
}

/** Whether a reason or id is plain: lower-case letters, digits and hyphens, at most `most` bytes. */
private func plainWord(_ s: String, most: Int) -> Bool {
  !s.isEmpty && s.utf8.count <= most
    && s.utf8.allSatisfy { (0x61...0x7a).contains($0) || (0x30...0x39).contains($0) || $0 == 0x2d }
}

private func stageId(_ x: Any?) -> String? {
  guard let id = x as? String, id.utf8.count == 32,
    id.utf8.allSatisfy({ (0x30...0x39).contains($0) || (0x61...0x66).contains($0) })
  else { return nil }
  return id
}

/** The server's `stage-id`, checked: the ask it answers, and either an id or a refusal's reason. */
func stageIdAnswer(_ fields: [String: Any]) -> (ask: Int, id: String?, refused: String?)? {
  guard let n = fields["ask"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
  let d = n.doubleValue
  guard d.isFinite, d == d.rounded(), d >= 1, d <= 9_007_199_254_740_991 else { return nil }
  let ask = Int(d)
  if Set(fields.keys) == ["ask", "id"], let id = stageId(fields["id"]) { return (ask, id, nil) }
  if Set(fields.keys) == ["ask", "refused"], let r = fields["refused"] as? String,
    plainWord(r, most: 64)
  {
    return (ask, nil, r)
  }
  return nil
}

/** The server's `stage-done`, checked: the id it took, or its refusal's reason. */
func stageDoneAnswer(_ fields: [String: Any]) -> (id: String, refused: String?)? {
  guard let id = stageId(fields["id"]) else { return nil }
  if Set(fields.keys) == ["id"] { return (id, nil) }
  if Set(fields.keys) == ["id", "refused"], let r = fields["refused"] as? String,
    plainWord(r, most: 64)
  {
    return (id, r)
  }
  return nil
}

/**
 * Hands the files dropped on the tile to the server (4.2), never on the main thread. Each file is
 * opened at once, on a queue of its own, without following a link or blocking, and with iCloud
 * never asked to download it; it is checked by its descriptor (a regular file, downloaded, at most
 * STAGE_LIMIT; a folder goes back to be opened as before), and that descriptor is all that is kept.
 * Then, one file at a time: room asked for (`stage-ask`), the bytes copied from the descriptor into
 * the staging folder, pinned by its own descriptor, under the id the server gave, the SHA-256
 * computed on the way, the file checked unchanged since it was first looked at, and told
 * (`staged`); the file counts as handed over only when the server says it took it (`stage-done`).
 * A channel that goes before then (a restart) is waited for, and the file asked for again under a
 * new reservation from the same descriptor. One answer that never comes is the user's answer
 * ("no-answer"), never a retry, so a file is never sent twice to a server that is still there.
 * Every wait is on one condition with one deadline, woken by each change of channel. The server
 * proves the bytes by the digest; the folder's checks here keep honest mistakes out.
 */
/** What became of one file handed to the Stager, told on the main thread. */
enum StageOutcome { case taken, refused(String), folder }

/**
 * One drop's wait for a channel (4.5): its deadline, STAGE_ANSWER_SECONDS from the drop, and whether
 * a channel has taken one of its files. Read and set on the stager's queue only.
 */
final class DropWait {
  let deadline: Date
  var accepted = false
  init(_ deadline: Date) { self.deadline = deadline }
}

/**
 * One drop on the tile (docs/dock-steps4-6-plan.md, 4.4): its captures counted as each is answered,
 * on the main thread, and told to the server once, as `dropped`, when the last one is: how many
 * were taken, the first refusal's word, whether the drop opened Markdown files or folders too, and
 * whether a window was open when it came. Nothing to say (only folders), nothing told.
 */
final class DropTally {
  private let drop: Int
  private var left: Int
  private var captured = 0
  private var refused: String?
  private var opened: Bool
  private let windowOpen: Bool
  private let tell: ([String: Any]) -> Void
  init(drop: Int, count: Int, opened: Bool, windowOpen: Bool, tell: @escaping ([String: Any]) -> Void) {
    self.drop = drop
    left = count
    self.opened = opened
    self.windowOpen = windowOpen
    self.tell = tell
  }
  func answered(_ outcome: StageOutcome) {
    guard left > 0 else { return }
    switch outcome {
    case .taken: captured += 1
    case .refused(let why): if refused == nil { refused = why }
    case .folder: opened = true
    }
    left -= 1
    guard left == 0, captured > 0 || refused != nil else { return }
    var fields: [String: Any] = [
      "drop": drop, "captured": captured, "opened": opened, "windowOpen": windowOpen,
    ]
    // Only a plain word crosses: the server's frame check takes nothing else.
    if let refused { fields["refused"] = plainWord(refused, most: 32) ? refused : "failed" }
    tell(fields)
  }
}

final class Stager {
  /** The folder the server made, owned by this user, mode 0700. */
  let folder: String
  /** Told a file was refused (its name and the reason), on the main thread; the window says so in 4.4. */
  var onRefused: (String, String) -> Void = { _, _ in }
  /** Told the server took a file (its id), on the main thread. */
  var onStaged: (String) -> Void = { _ in }
  /**
   * Told a path given for a capture is a folder, on the main thread, with its drop's number: it is
   * opened as before.
   */
  var onFolder: (String, Int?) -> Void = { _, _ in }
  private let opener = DispatchQueue(label: "local.pompom.app.staging.open", attributes: .concurrent)
  private let queue = DispatchQueue(label: "local.pompom.app.staging")
  /** Guards every field below; waits are on it, each with its deadline, re-checking after a wake. */
  private let cond = NSCondition()
  private var channel: FrameChannel?
  /** Counts each change of channel, so a wait knows its channel went even if another came. */
  private var epoch = 0
  private var nextAsk = 0
  private var waiting = 0
  /** The asks and ids an answer is waited for, and the answers come; only these are taken. */
  private var asks = Set<Int>()
  private var answers: [Int: (id: String?, refused: String?)] = [:]
  private var takes = Set<String>()
  private var taken: [String: String?] = [:]

  init(folder: String) { self.folder = folder }

  /** The channel to ask on now (after its hello), or nil; every wait is woken to look again. */
  func attach(_ c: FrameChannel?) {
    cond.lock()
    channel = c
    epoch += 1
    asks.removeAll()
    answers.removeAll()
    takes.removeAll()
    taken.removeAll()
    cond.broadcast()
    cond.unlock()
  }

  /** The channel closed: let go only if it is still the one asked on (a new one may have come). */
  func detach(_ c: FrameChannel) {
    cond.lock()
    let same = channel === c
    cond.unlock()
    if same { attach(nil) }
  }

  /**
   * One drop's files, from the main thread: each waits for a channel until one deadline for the
   * whole drop, STAGE_ANSWER_SECONDS from now, so with no server the drop is answered in that time
   * and never file after file (4.5, Claude's review).
   */
  func stageAll(
    _ paths: [String], drop: Int, done: @escaping (StageOutcome) -> Void = { _ in }
  ) {
    let wait = DropWait(Date().addingTimeInterval(STAGE_ANSWER_SECONDS))
    for p in paths { stage(p, drop: drop, wait: wait, done: done) }
  }

  /** A file the tile was given, from the main thread: opened at once off it, or refused as busy. */
  /** `done` is told what became of it, on the main thread, once. `wait`: its drop's deadline. */
  func stage(
    _ path: String, drop: Int? = nil, wait: DropWait? = nil,
    done: @escaping (StageOutcome) -> Void = { _ in }
  ) {
    cond.lock()
    let room = waiting < MOST_STAGE_WAITING
    if room { waiting += 1 }
    cond.unlock()
    let name = stageName(path)
    guard room else { return refused(name, "busy", done) }
    let finish = {
      self.cond.lock()
      self.waiting -= 1
      self.cond.unlock()
    }
    opener.async {
      switch self.openSource(path) {
      case .folder:
        DispatchQueue.main.async {
          self.onFolder(path, drop)
          done(.folder)
        }
        finish()
      case .refused(let reason):
        self.refused(name, reason, done)
        finish()
      case .open(let fd, let st):
        // Where it lies, read at the open's own moment, before it waits its turn (Codex, 4.3).
        let source = stageSource(path, descriptorPath(fd), st)
        self.queue.async {
          self.run(fd, st, name, source, wait, done)
          close(fd)
          finish()
        }
      }
    }
  }

  /** The server's `stage-id`; false when it is not one or answers no ask waiting. */
  func answer(_ fields: [String: Any]) -> Bool {
    guard let a = stageIdAnswer(fields) else { return false }
    cond.lock()
    defer { cond.unlock() }
    guard asks.remove(a.ask) != nil else { return false }
    answers[a.ask] = (a.id, a.refused)
    cond.broadcast()
    return true
  }

  /** The server's `stage-done`; false when it is not one or answers no file waiting. */
  func done(_ fields: [String: Any]) -> Bool {
    guard let a = stageDoneAnswer(fields) else { return false }
    cond.lock()
    defer { cond.unlock() }
    guard takes.remove(a.id) != nil else { return false }
    taken[a.id] = a.refused
    cond.broadcast()
    return true
  }

  private func refused(_ name: String, _ reason: String, _ done: @escaping (StageOutcome) -> Void) {
    openLog.notice("A file dropped on the Dock was refused: \(reason, privacy: .public)")
    DispatchQueue.main.async {
      self.onRefused(name, reason)
      done(.refused(reason))
    }
  }

  enum Source { case open(Int32, stat), folder, refused(String) }

  /** Opens the path once, on the opener queue, with iCloud never asked to download it. */
  private func openSource(_ path: String) -> Source {
    // This thread never materialises a dataless file: an open or read of one fails instead of
    // waiting on the network (setiopolicy_np, IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES).
    _ = setiopolicy_np(
      IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD,
      IOPOL_MATERIALIZE_DATALESS_FILES_OFF)
    let fd = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else {
      switch errno {
      case ELOOP: return .refused("not-a-file")
      case EDEADLK: return .refused("in-icloud")
      default: return .refused("unreadable")
      }
    }
    var st = stat()
    guard fstat(fd, &st) == 0 else {
      close(fd)
      return .refused("unreadable")
    }
    if (st.st_mode & S_IFMT) == S_IFDIR {
      close(fd)
      return .folder
    }
    if let why = stageCheck(mode: st.st_mode, flags: st.st_flags, size: Int(st.st_size)) {
      close(fd)
      return .refused(why)
    }
    return .open(fd, st)
  }

  /** The channel now, waiting until `deadline` for one: with the epoch it belongs to. */
  private func liveChannel(until deadline: Date) -> (FrameChannel, Int)? {
    cond.lock()
    defer { cond.unlock() }
    while true {
      if let c = channel, c.isOpen { return (c, epoch) }
      if Date() >= deadline { return nil }
      // Woken by a change of channel, or a moment later: a channel that closed is told on the main
      // thread only after its writes, so its state is looked at again here.
      _ = cond.wait(until: min(deadline, Date().addingTimeInterval(0.25)))
    }
  }

  enum Answer<T> { case got(T), gone, none }

  /** Waits under the lock for `take()` to give an answer, the channel to change, or the deadline. */
  private func waitFor<T>(_ c: FrameChannel, _ e: Int, _ take: () -> T?, forget: () -> Void) -> Answer<T> {
    let deadline = Date().addingTimeInterval(STAGE_ANSWER_SECONDS)
    while true {
      if let got = take() { return .got(got) }
      if epoch != e || !c.isOpen {
        forget()
        return .gone
      }
      if Date() >= deadline {
        forget()
        return .none
      }
      _ = cond.wait(until: min(deadline, Date().addingTimeInterval(0.25)))
    }
  }

  private func run(
    _ src: Int32, _ first: stat, _ name: String, _ source: [String: Any], _ wait: DropWait?,
    _ done: @escaping (StageOutcome) -> Void
  ) {
    // The copy's reads, on this queue's thread, never materialise a dataless file either.
    _ = setiopolicy_np(
      IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD,
      IOPOL_MATERIALIZE_DATALESS_FILES_OFF)
    let size = Int(first.st_size)
    for tryNumber in 0..<MOST_STAGE_TRIES {
      // Until a channel takes the drop, its files wait to the drop's one deadline; once one has,
      // and after a channel lost mid-file, each wait is a fresh one (Codex).
      let fresh = Date().addingTimeInterval(STAGE_ANSWER_SECONDS)
      let until = tryNumber == 0 && wait?.accepted == false ? (wait?.deadline ?? fresh) : fresh
      guard let (c, e) = liveChannel(until: until) else {
        return refused(name, "no-server", done)
      }
      wait?.accepted = true
      cond.lock()
      nextAsk += 1
      let n = nextAsk
      asks.insert(n)
      cond.unlock()
      c.event(
        "stage-ask",
        (["ask": n, "size": size, "name": name] as [String: Any]).merging(source) { a, _ in a })
      cond.lock()
      let room = waitFor(c, e, { answers.removeValue(forKey: n) }, forget: { asks.remove(n) })
      cond.unlock()
      let id: String
      switch room {
      case .gone: continue
      case .none: return refused(name, "no-answer", done)
      case .got(let a):
        guard let given = a.id else { return refused(name, a.refused ?? "refused", done) }
        id = given
      }
      let outcome = copy(src, id: id, size: size, first: first)
      guard case .success(let (length, digest)) = outcome else {
        if case .failure(let reason) = outcome {
          c.event("stage-dropped", ["id": id, "reason": reason])
          return refused(name, reason, done)
        }
        return refused(name, "failed", done)
      }
      cond.lock()
      takes.insert(id)
      cond.unlock()
      c.event("staged", ["id": id, "length": length, "sha256": digest])
      cond.lock()
      let result = waitFor(c, e, { taken.removeValue(forKey: id) }, forget: { takes.remove(id) })
      cond.unlock()
      switch result {
      // The channel went before the server said: asked again under a new reservation; the file
      // left behind has none at the new server, which removes it.
      case .gone: continue
      case .none: return refused(name, "no-answer", done)
      case .got(let why):
        if let why { return refused(name, why, done) }
        DispatchQueue.main.async {
          self.onStaged(id)
          done(.taken)
        }
        return
      }
    }
    refused(name, "no-server", done)
  }

  enum Outcome { case success((Int, String)), failure(String) }

  /**
   * Copies the open file into the folder under `id`, through the folder's own descriptor (opened
   * without following a link, checked this user's only), reading at most `size` + 1 bytes from the
   * start; refused if the file grew, or changed since it was first looked at.
   */
  private func copy(_ src: Int32, id: String, size: Int, first: stat) -> Outcome {
    let dir = open(folder, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
    guard dir >= 0 else { return .failure("staging-folder") }
    defer { close(dir) }
    var fst = stat()
    guard fstat(dir, &fst) == 0, fst.st_uid == getuid(), fst.st_mode & 0o077 == 0 else {
      return .failure("staging-folder")
    }
    let dst = openat(dir, id, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard dst >= 0 else { return .failure("staging-folder") }
    var hasher = SHA256()
    var total = 0
    var buffer = [UInt8](repeating: 0, count: 1 << 20)
    var failed: String?
    while failed == nil {
      let want = min(buffer.count, size + 1 - total)
      if want <= 0 { break }
      let n = buffer.withUnsafeMutableBytes { pread(src, $0.baseAddress, want, off_t(total)) }
      if n < 0 {
        if errno == EINTR { continue }
        failed = errno == EDEADLK ? "in-icloud" : "unreadable"
        break
      }
      if n == 0 { break }
      total += n
      if total > size {
        failed = "grew"
        break
      }
      hasher.update(data: buffer[0..<n])
      var off = 0
      while off < n {
        let w = buffer.withUnsafeBytes { write(dst, $0.baseAddress! + off, n - off) }
        if w < 0 && errno == EINTR { continue }
        if w <= 0 {
          failed = "write-failed"
          break
        }
        off += w
      }
    }
    close(dst)
    // Changed since it was first looked at (written over in place, its size the same): refused,
    // so the bytes are the file as it was dropped.
    var now = stat()
    if failed == nil
      && (fstat(src, &now) != 0 || now.st_size != first.st_size
        || now.st_mtimespec.tv_sec != first.st_mtimespec.tv_sec
        || now.st_mtimespec.tv_nsec != first.st_mtimespec.tv_nsec || total != size)
    {
      failed = "changed"
    }
    if let failed {
      unlinkat(dir, id, 0)
      return .failure(failed)
    }
    return .success((total, hasher.finalize().map { String(format: "%02x", $0) }.joined()))
  }
}

// MARK: - Start

let args = CommandLine.arguments
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let jobs: [String: (String, (Int, [String: Any]) -> Never)] = [
  "--choose": ("choose-path", choose),
  "--default-status": ("default-app-status", defaultStatus),
  "--set-default": ("set-default-app", setDefault),
  "--restore-default": ("restore-default-app", restoreDefault),
]

if args.count == 3 && args[1] == "--restore-default" && args[2] == "--from-record" {
  restoreFromRecord()
}
if args.count == 2 && args[1] == "--where" {
  // For Pompom's tests: the socket Open would send to.
  print(defaultVault().flatMap { socketPath(vault: $0) } ?? "")
  exit(0)
}
// The delegate before any job: macOS may give the copy showing the panel an open-document event
// (Open running twice), and every copy handles it the same way (the plan, "Open: a file from
// Finder"; Codex).
let delegate = Delegate()
app.delegate = delegate
// The window copy's start takes `--window`, then only the writing aids' `-Key NO` pairs
// (rules.swift, 3.5): anything else is not the copy.
if args.count >= 2 && args[1] == "--window" && !windowLaunchOK(Array(args.dropFirst())) {
  openLog.error("The window copy was started with arguments it does not take.")
  exit(64)
}
if args.count >= 2 && args[1] == "--window" {
  // The window copy (docs/dock-step2-plan.md, 2.2): started by the default vault's server, holding a
  // channel on its input and output. A regular app, so the tile shows in the Dock and Cmd-Tab, that
  // never takes the focus at its start. A write to a server gone closes the channel rather than
  // killing the copy.
  signal(SIGPIPE, SIG_IGN)
  app.setActivationPolicy(.regular)
  delegate.isWindowCopy = true
  // Files dropped on the tile are handed over through the server's staging folder (4.2).
  let stager = Stager(folder: machineDir + "/window-staging")
  delegate.stager = stager
  // A folder named like a capture (Pictures.jpg) is opened as before, as the user's own act.
  stager.onFolder = { path, drop in
    if let window = delegate.window, window.isOpen, delegate.channelTakesOpens() {
      var fields: [String: Any] = ["ownAct": true, "paths": [path]]
      if let drop { fields["drop"] = drop }
      window.event("received", fields)
    } else {
      // No live channel (a restart): sent as Open sends it, never lost (Codex recheck).
      sendToServerLater(paths: [path], more: 0, from: "finder")
    }
  }
  let windows = PompomWindows()
  app.mainMenu = mainMenu(target: windows)
  // The Dock menu (5.2): New note and Today until a server sends its list; with no live channel,
  // either goes through Open's control socket as an `open` (5.3).
  let dockMenu = DockMenuList()
  delegate.dockMenu = dockMenu
  dockMenu.onOffline = { kind in
    sendToServerLater(paths: [], more: 0, from: "finder", extra: [kind == "today" ? "today" : "new": true])
  }
  /** The token to come back with after a restart (2.6): in memory only, never written down. */
  var token: String?
  /** Set once the copy is going: it never comes back or asks the user a second time. */
  var leaving = false
  /**
   * Set when the user kept unsaved words as the server was stopped (2.7): the copy keeps its
   * window once the server has gone, as a tab does, and never comes back. Quit asks again.
   */
  var staying = false
  /**
   * Set while the user keeps the window open, after leaving, to copy words that were not kept:
   * a Quit asks again (Codex recheck, 2.8); closing the window ends the copy.
   */
  var keptToCopy = false
  /** The control socket's inode when the channel last closed: the server that went (2.8). */
  var inodeAtClose: UInt64?
  delegate.channelTakesOpens = { !staying && !leaving }
  delegate.pageOpen = { windows.anyOpen }
  delegate.notRunning = { windows.showOwnLine(NOT_RUNNING_LINE) }
  /**
   * Retired or refused, or a new server up while the copy stayed (Fable, 2.8): the copy gives up its
   * Dock tile at once, so a fresh copy's tile is the only one (Opus, 2.6). The page is asked whether
   * words are unsaved. When it says they are all kept in its own recovery, which the next window
   * offers back, the user is told so, since saves fail now; then the copy goes. When some are not
   * (storage full) or the page did not answer, they are never said to be kept: the user may keep
   * this window open to copy them, and it goes when they close it (Codex, 2.8). Once only, and with
   * its token dropped.
   */
  func leave() {
    if leaving { return }
    leaving = true
    staying = false
    token = nil
    NSApp.setActivationPolicy(.accessory)
    windows.askUnsaved { count, kept in
      if count == 0 { return NSApp.terminate(nil) }
      if count != nil && kept {
        alert(
          "Pompom restarted. Your unsaved words are kept, and Pompom offers them again when you open it.")
        return NSApp.terminate(nil)
      }
      guard keepToCopy(count) else { return NSApp.terminate(nil) }
      // Kept open, every window, without a Dock tile of its own (a closed window is shown again): a
      // Quit asks again, and closing the last, the user's own act after copying, ends the copy.
      keptToCopy = true
      let shown = windows.keepOpenToCopy {
        keptToCopy = false
        NSApp.terminate(nil)
      }
      if !shown { NSApp.terminate(nil) }
    }
  }
  /**
   * Retired at its hello by a server of another window version (docs/dock-steps4-6-plan.md, 4.6:
   * an update). With no window open it goes at once, as a retired copy always did. Otherwise it keeps
   * its windows and its Dock tile until the user closes the last of them, and the server starts no
   * copy beside it meanwhile. Each window says it can no longer save (its session ended with the
   * copy's generation); their pages keep unsaved words as a browser's do (3.9), a Quit asks
   * about them as before (2.7), and with no channel a file dropped on the tile gets 4.5's line. Then
   * it leaves as a retired copy does, saying whether words are kept. A retire the server asks for
   * over the channel (2.6) still goes at once.
   */
  func retireKeepingWindows() {
    if leaving { return }
    guard windows.anyOpen else { return leave() }
    leaving = true
    keptToCopy = true
    staying = false
    token = nil
    windows.showRetiredLine()
    windows.onNoneOpen = {
      // Already going (a Quit decided): nothing more is asked.
      guard keptToCopy else { return }
      keptToCopy = false
      leaving = false
      leave()
    }
  }
  /**
   * Leaving with words that may not be offered again: true to keep the window open so the user
   * can copy them.
   */
  func keepToCopy(_ count: Int?) -> Bool {
    NSApp.activate(ignoringOtherApps: true)
    let a = NSAlert()
    a.messageText =
      count == nil
      ? "Pompom restarted, and could not check whether words not saved yet are kept."
      : count == 1
        ? "Pompom restarted, and a note has words that could not be kept."
        : "Pompom restarted, and \(count ?? 0) notes have words that could not be kept."
    a.informativeText =
      "Keep this window open to copy them somewhere safe, then close it."
    a.addButton(withTitle: "Keep Window Open")
    a.addButton(withTitle: "Close")
    return a.runModal() == .alertFirstButtonReturn
  }
  /**
   * Quit, from the user (Cmd-Q, the Dock's Quit, macOS's own Quit from the uninstall) or from the
   * server (2.7): the page is asked whether words are unsaved, and the user only if so. Told
   * whether the copy goes; when it does, its token is dropped and nothing more is asked.
   */
  /** Told the one answer while a question is open: a second Quit never stacks a second alert. */
  var deciding: [(Bool) -> Void]?
  func decideQuit(_ done: @escaping (Bool) -> Void) {
    if leaving && !keptToCopy { return done(true) }
    if deciding != nil {
      deciding?.append(done)
      return
    }
    deciding = [done]
    windows.askUnsaved { count, kept in
      let yes = (leaving && !keptToCopy) || count == 0 || confirmQuit(count, kept: kept)
      if yes {
        windows.flushState()
        leaving = true
        keptToCopy = false
        token = nil
      }
      let told = deciding ?? []
      deciding = nil
      for d in told { d(yes) }
    }
  }
  /**
   * A copy that stays once its server has gone (the user kept their words at a stop, or no token
   * to come back with) looks each second for the next server, by a control socket that is not the
   * one there when it began to wait and that answers; then it leaves as a retired copy does, so the
   * next server's fresh copy holds the only Dock tile, and the words kept in the page's recovery are
   * offered there (Fable, 2.8: the kept copy could never save again and was a second tile).
   */
  func watchForNextServer() {
    guard let vault = defaultVault(), let path = socketPath(vault: vault) else { return }
    // The server that went is the one whose channel closed, never one started while the user was
    // asked (Codex recheck, 2.8).
    let before = inodeAtClose
    func look() {
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
        guard staying && !leaving else { return }
        DispatchQueue.global().async {
          let up = nextServerAnswers(socket: path, notInode: before)
          DispatchQueue.main.async {
            guard staying && !leaving else { return }
            // Never under an open Quit question: looked at again once it is answered (Fable
            // recheck, 2.8).
            if up && deciding == nil { leave() } else { look() }
          }
        }
      }
    }
    look()
  }
  delegate.quitDecided = { leaving && !keptToCopy }
  // The user's Quit: once decided, the copy says quit-asked, so its server ends its generation and
  // starts no other copy, and goes once that frame has left.
  delegate.shouldQuit = { reply in
    if leaving && !keptToCopy { return reply(true) }
    decideQuit { yes in
      guard yes else { return reply(false) }
      guard let channel = delegate.window else { return reply(true) }
      channel.event("quit-asked")
      channel.afterWrites { reply(true) }
    }
  }
  /** The channel to this copy's server: the pipe it was started with, then the socket it came back on. */
  func attach(_ channel: FrameChannel, adopted: Bool) {
    delegate.window = channel
    let windowJobs = WindowJobs(channel: channel)
    // The server's answers about files dropped on the tile go to the stager, which is given this
    // channel only once its hello is queued (below).
    windowJobs.onStageId = { stager.answer($0) }
    windowJobs.onStageDone = { stager.done($0) }
    // Signing in comes only over the pipe from the server that started this copy: an adopted
    // channel never carries one, and one sent there is refused (2.6).
    if !adopted {
      windowJobs.signIn = { code, address, again, done in
        windows.signIn(code, address, again: again, done)
      }
    }
    windowJobs.onSignedOutLine = { windows.showSignedOutLine() }
    windowJobs.onStates = { windows.keepStates($0) }
    windowJobs.onWindow = { slot, state in windows.prepare(slot: slot, state: state) }
    windows.onState = { slot, state in
      var fields = state.fields
      fields["slot"] = slot
      channel.event("window-state", fields)
    }
    windows.onWindowClosed = { slot, id, hidden in
      var fields: [String: Any] = ["window": id]
      if let slot { fields["slot"] = slot }
      // The last window only hides with its page: the server goes on judging its title (3.3).
      if hidden { fields["hidden"] = true }
      channel.event("window-closed", fields)
    }
    // Titles (3.3): each window's note asked of this server, its answers shown by revision.
    windows.onTitleFor = { id, path in channel.event("title-for", ["window": id, "path": path]) }
    // Signed out under it (3.9): told once per page; the server signs the window in again.
    windows.onSignedOut = { id in channel.event("signed-out", ["window": id]) }
    windows.onSignInAsked = { channel.event("sign-in-asked", [:]) }
    // A click in a note's text (3.2, option b): the server checks the note links to the address.
    windows.onLinkAsked = { id, url, ask in
      channel.event("link-asked", ["window": id, "url": url, "ask": ask])
    }
    windowJobs.onLinkOK = { windows.linkOK(window: $0, url: $1, ask: $2) }
    windowJobs.onTitle = { windows.retitle($0) }
    windowJobs.onToken = { token = $0 }
    windowJobs.show = { done in windows.show(done) }
    windowJobs.onBrowserOnly = { windows.moveToBrowser() }
    // Told to retire: it goes, saying first that unsaved words are kept (none yet, step 3).
    windowJobs.onRetire = { leave() }
    // From before an update (6.2): it keeps its windows until the user closes them.
    windowJobs.onRetireKeeping = { retireKeepingWindows() }
    // Told to quit by its server (a stop, the uninstall): asked as the user's Quit is. Kept, the
    // copy drops its token and stays once the server has gone; quitting, it goes once its answer
    // has left.
    windowJobs.onQuit = { answer in
      // The server clears the hashes whatever the answer, so the token is dead from here: a
      // channel closing while the user is asked never comes back with it (Opus).
      token = nil
      decideQuit { yes in
        answer(yes)
        if !yes {
          staying = true
          token = nil
          return
        }
        channel.afterWrites { NSApp.terminate(nil) }
      }
    }
    channel.onRequest = { id, op, fields in windowJobs.take(id, op, fields) }
    // The Dock menu's list is taken on the reader thread, never behind a busy main thread (5.2).
    channel.onReaderThread = { id, op, fields in
      guard op == "menu-list" else { return false }
      dockMenu.take(id, fields, from: channel)
      return true
    }
    // Of another version (an update, 4.6): it keeps its windows until the user closes them.
    channel.onRetire = { retireKeepingWindows() }
    channel.onClose = { reason in
      inodeAtClose = defaultVault().flatMap { socketPath(vault: $0) }.flatMap { socketInode($0) }
      windowJobs.dropAll()
      dockMenu.closed(channel)
      stager.detach(channel)
      windows.forgetTitles()
      serverGone(reason)
    }
    /**
     * The channel has closed. While a Quit is being decided, nothing is done until it is: a copy
     * that quits goes, one kept by the user carries on from here, so the question is never
     * skipped by a server that went meanwhile (Codex, 2.7).
     */
    func serverGone(_ reason: String) {
      if deciding != nil {
        deciding?.append { yes in if !yes { serverGone(reason) } }
        return
      }
      if reason == "retired" || leaving { return }
      // Kept by the user at a stop: it waits for the next server, then gives way to its copy.
      if staying { return watchForNextServer() }
      // The server gone (a restart, an update, a crash): back to the next one with the token, if
      // the copy has one. With none (never given one, or its write failed and the window signed in
      // all the same, Codex 2.8) it goes as a Quit does: unsaved words asked about first, and kept
      // by the user, it stays.
      guard let held = token, let vault = defaultVault(), let path = socketPath(vault: vault) else {
        return decideQuit { yes in
          if yes { return NSApp.terminate(nil) }
          staying = true
          watchForNextServer()
        }
      }
      // Kept until the next server gives a new one: should it crash first, the cache still holds
      // this one's hash beside the new (2.6).
      // Given up once the user keeps their words or the copy goes (Opus, 2.7).
      comeBack(socket: path, token: held, stillWanted: { !staying && !leaving }) { fd in
        // Refused (no copy is waited for, or another came back): it goes, as a retired copy does.
        guard let fd else { return leave() }
        attach(FrameChannel(input: fd, output: fd), adopted: true)
      }
    }
    // `ready` says its own code's hash, so the server can tell a copy from before an update (6.2).
    channel.start()
    channel.event("ready", OWN_CODE.map { ["code": $0] } ?? [:])
    // Files waiting to be handed over are asked for on this channel, again if they were on one
    // gone: only now, so no `stage-ask` can go before the hello (Codex, 4.2).
    stager.attach(channel)
    // A server judges only the titles it was asked for: every window names its note again (3.3).
    windows.nameNotesAgain()
  }
  attach(FrameChannel(input: STDIN_FILENO, output: STDOUT_FILENO), adopted: false)
  app.run()
  exit(0)
}
if args.count == 2, let (op, run) = jobs[args[1]] {
  delegate.inJob = true
  // Finished launching, so open-documents events reach the delegate while the job runs.
  app.finishLaunching()
  guard let (id, fields) = readRequest(op: op) else { exit(65) }
  run(id, fields)
}

app.run()

// MARK: - The minimal window (docs/dock-step2-plan.md, 2.5)

/**
 * The window copy's one window, as far as step 2 needs it: it signs in and shows Pompom, over
 * HTTPS only, every connection checked against this person's own certificate (the spike's check 4:
 * WebKit asks for each new connection, sub-resources, WebSockets and workers included, and a
 * certificate swapped under an open window is refused). The code goes in a POST's body, never in an
 * address. Web Inspector is off. Navigating, new windows and the rest come with step 3; until then
 * the window stays on the server's own origin.
 */
/** Hands the page's messages to the window without the content controller keeping it alive. */
final class MessageRelay: NSObject, WKScriptMessageHandler {
  private weak var to: PompomWindows?
  init(_ to: PompomWindows) { self.to = to }
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    to?.received(m)
  }
}

/** A callback told at most once, and let go once told (Codex xhigh, 5). */
final class TellOnce {
  private var done: ((Int?, Bool) -> Void)?
  init(_ done: @escaping (Int?, Bool) -> Void) { self.done = done }
  func tell(_ n: Int?, _ kept: Bool) {
    let d = done
    done = nil
    d?(n, kept)
  }
}

/**
 * The delegates of a window let go (Codex xhigh, 5): every navigation, answer and new window is
 * refused, so a page still running in it never goes on without the copy's rules.
 */
final class RefuseAll: NSObject, WKNavigationDelegate, WKUIDelegate {
  static let shared = RefuseAll()
  // Named apart from PageWindow's own (`action`, `response`, `configuration`), which the tests
  // find by name.
  func webView(
    _ w: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) { decisionHandler(.cancel) }
  func webView(
    _ w: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) { decisionHandler(.cancel) }
  func webView(
    _ w: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? { nil }
  // No challenge is answered either, so a page still running is never trusted by the system's
  // own judgement in place of the pin (Fable, 3).
  func webView(
    _ w: WKWebView, didReceive refused: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) { completionHandler(.cancelAuthenticationChallenge, nil) }
}

/**
 * The window's web view: its context menu keeps only what stays on this Mac or is the user's own
 * act on Pompom (3.2, menuItemKept), and force-click Look Up does nothing.
 */
final class PompomWebView: WKWebView {
  weak var owner: PageWindow?
  /**
   * The menu's Open Link relays, held here for the menu shown: an item's target is weak, and its
   * represented object is WebKit's own, which its action reads (Codex xhigh, finding 7).
   */
  private var relays: [MenuChoice] = []

  override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
    relays = []
    // No Services or other plug-ins added after this: Search With Google, New Email With
    // Selection and the user's own services would take selected words out (Fable, 2; rule 8).
    menu.allowsContextMenuPlugIns = false
    keep(menu)
    // The link the menu is opened on, found in the copy's own world: only it can take the
    // menu's Open Link (Fable, 1).
    owner?.menuOpened(at: event.locationInWindow)
    super.willOpenMenu(menu, with: event)
  }

  /** Takes out every item not kept, the separators tidied, and marks Open Link as the user's act. */
  private func keep(_ menu: NSMenu) {
    for item in menu.items.reversed() {
      if item.isSeparatorItem { continue }
      let id = item.identifier?.rawValue
      if !menuItemKept(identifier: id, action: item.action.map { NSStringFromSelector($0) }) {
        menu.removeItem(item)
        continue
      }
      if let sub = item.submenu { keep(sub) }
      if id == "WKMenuItemIdentifierOpenLink" || id == "WKMenuItemIdentifierOpenLinkInNewWindow" {
        let relay = MenuChoice(
          item: item, asked: id == "WKMenuItemIdentifierOpenLink" ? .menuOpen : .menuNewWindow,
          owner: owner)
        relays.append(relay)
        item.target = relay
        item.action = #selector(MenuChoice.chosen(_:))
      }
    }
    // No separator first, last or twice.
    var last: NSMenuItem?
    for item in menu.items {
      if item.isSeparatorItem, last == nil || last?.isSeparatorItem == true { menu.removeItem(item) }
      else { last = item }
    }
    while let end = menu.items.last, end.isSeparatorItem { menu.removeItem(end) }
  }

  override func quickLook(with event: NSEvent) {}

  /** Ctrl-Cmd-D, Look Up, does nothing either: it would send the words under it to Look Up (Fable, 2). */
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    // Exactly Ctrl-Cmd and the D key by its key code, so every layout is covered and nothing else
    // is taken (Fable recheck, 3).
    let mods = event.modifierFlags.intersection([.control, .command, .option, .shift])
    if mods == [.control, .command], event.keyCode == 2 { return true }
    return super.performKeyEquivalent(with: event)
  }
}

/** Open Link chosen from the menu: the user's own act, told first, then WebKit's own action. */
final class MenuChoice: NSObject {
  private let target: AnyObject?
  private let action: Selector?
  private let asked: Asked
  private weak var owner: PageWindow?
  init(item: NSMenuItem, asked: Asked, owner: PageWindow?) {
    (target, action, self.asked, self.owner) = (item.target, item.action, asked, owner)
  }
  @objc func chosen(_ sender: NSMenuItem) {
    owner?.menuChose(asked)
    guard let action else { return }
    NSApp.sendAction(action, to: target, from: sender)
  }
}

/**
 * One item of the window copy's main menu: the menu, its title, its key and modifiers (macOS's
 * standard ones), and the action. "-" is a separator.
 */
struct MenuRow {
  let menu: String
  let title: String
  let key: String
  let mods: String
  let action: String
  init(_ menu: String, _ title: String, _ key: String, _ mods: String, _ action: String) {
    (self.menu, self.title, self.key, self.mods, self.action) = (menu, title, key, mods, action)
  }
}

// The window's main menu (docs/dock-step3-plan.md, 3.5), written once here so a test reads it
// against the page's own keys (apps/web/src/windowMenu.test.ts reads between these
// marked lines). No Help menu (decision 9: there is no user guide, rule 12). macOS adds Emoji and
// Symbols and Dictation to the Edit menu itself.
// MAIN MENU BEGIN
// Computed, not stored: a stored global in main.swift is set only when the top-level code reaches
// its line, and the window copy builds its menu (line ~1499) long before this one, then runs the
// app and never comes here, so a stored list was read unset and every copy crashed at its start
// (found on the test account, 3.12, 20 November 2026).
var MAIN_MENU: [MenuRow] {
  [
  MenuRow("Pompom", "About Pompom", "", "", "about"),
  MenuRow("Pompom", "-", "", "", ""),
  MenuRow("Pompom", "Hide Pompom", "h", "cmd", "hide"),
  MenuRow("Pompom", "Hide Others", "h", "cmd-alt", "hideOthers"),
  MenuRow("Pompom", "-", "", "", ""),
  MenuRow("Pompom", "Quit Pompom", "q", "cmd", "quit"),
  MenuRow("File", "New Window", "n", "cmd", "newWindow"),
  MenuRow("File", "Close Window", "w", "cmd", "closeWindow"),
  MenuRow("File", "-", "", "", ""),
  MenuRow("File", "Print…", "p", "cmd", "print"),
  MenuRow("Edit", "Undo", "z", "cmd", "undo"),
  MenuRow("Edit", "Redo", "z", "cmd-shift", "redo"),
  MenuRow("Edit", "-", "", "", ""),
  MenuRow("Edit", "Cut", "x", "cmd", "cut"),
  MenuRow("Edit", "Copy", "c", "cmd", "copy"),
  MenuRow("Edit", "Paste", "v", "cmd", "paste"),
  MenuRow("Edit", "Paste and Match Style", "v", "cmd-alt-shift", "pasteAsPlainText"),
  MenuRow("Edit", "Select All", "a", "cmd", "selectAll"),
  MenuRow("View", "Back", "[", "cmd", "back"),
  MenuRow("View", "Forward", "]", "cmd", "forward"),
  MenuRow("View", "-", "", "", ""),
  MenuRow("View", "Actual Size", "0", "cmd", "actualSize"),
  MenuRow("View", "Zoom In", "+", "cmd", "zoomIn"),
  MenuRow("View", "Zoom Out", "-", "cmd", "zoomOut"),
  MenuRow("View", "-", "", "", ""),
  MenuRow("View", "Enter Full Screen", "f", "cmd-ctrl", "fullScreen"),
  MenuRow("Window", "Minimise", "m", "cmd", "minimise"),
  MenuRow("Window", "Zoom", "", "", "zoom"),
  MenuRow("Window", "-", "", "", ""),
  MenuRow("Window", "Bring All to Front", "", "", "front"),
  ]
}
// MAIN MENU END

/** The selector and target for a row's action: the page's own where there is one, else AppKit's. */
func menuAction(_ action: String, _ target: PompomWindows) -> (Selector, AnyObject?)? {
  switch action {
  case "about": return (#selector(NSApplication.orderFrontStandardAboutPanel(_:)), NSApp)
  case "hide": return (#selector(NSApplication.hide(_:)), NSApp)
  case "hideOthers": return (#selector(NSApplication.hideOtherApplications(_:)), NSApp)
  case "quit": return (#selector(NSApplication.terminate(_:)), NSApp)
  case "newWindow": return (#selector(PompomWindows.newWindow(_:)), target)
  case "closeWindow": return (#selector(NSWindow.performClose(_:)), nil)
  case "print": return (#selector(PompomWindows.printPage(_:)), target)
  case "undo": return (#selector(PompomWindows.pageUndo(_:)), target)
  case "redo": return (#selector(PompomWindows.pageRedo(_:)), target)
  case "cut": return (#selector(NSText.cut(_:)), nil)
  case "copy": return (#selector(NSText.copy(_:)), nil)
  case "paste": return (#selector(NSText.paste(_:)), nil)
  case "pasteAsPlainText": return (#selector(NSTextView.pasteAsPlainText(_:)), nil)
  case "selectAll": return (#selector(NSText.selectAll(_:)), nil)
  case "back": return (#selector(PompomWindows.pageBack(_:)), target)
  case "forward": return (#selector(PompomWindows.pageForward(_:)), target)
  case "actualSize": return (#selector(PompomWindows.actualSize(_:)), target)
  case "zoomIn": return (#selector(PompomWindows.zoomIn(_:)), target)
  case "zoomOut": return (#selector(PompomWindows.zoomOut(_:)), target)
  case "fullScreen": return (#selector(NSWindow.toggleFullScreen(_:)), nil)
  case "minimise": return (#selector(NSWindow.performMiniaturize(_:)), nil)
  case "zoom": return (#selector(NSWindow.performZoom(_:)), nil)
  case "front": return (#selector(NSApplication.arrangeInFront(_:)), NSApp)
  default: return nil
  }
}

/** The main menu, from MAIN_MENU, its Window menu holding the windows. */
func mainMenu(target: PompomWindows) -> NSMenu {
  let bar = NSMenu()
  var menus: [String: NSMenu] = [:]
  for row in MAIN_MENU {
    let menu: NSMenu
    if let m = menus[row.menu] {
      menu = m
    } else {
      menu = NSMenu(title: row.menu)
      menus[row.menu] = menu
      let top = NSMenuItem(title: row.menu, action: nil, keyEquivalent: "")
      top.submenu = menu
      bar.addItem(top)
    }
    if row.title == "-" {
      menu.addItem(.separator())
      continue
    }
    guard let (sel, to) = menuAction(row.action, target) else { continue }
    let item = NSMenuItem(title: row.title, action: sel, keyEquivalent: row.key)
    item.target = to
    var mods: NSEvent.ModifierFlags = []
    for m in row.mods.split(separator: "-") {
      switch m {
      case "cmd": mods.insert(.command)
      case "shift": mods.insert(.shift)
      case "alt": mods.insert(.option)
      case "ctrl": mods.insert(.control)
      default: break
      }
    }
    item.keyEquivalentModifierMask = mods
    menu.addItem(item)
  }
  NSApp.windowsMenu = menus["Window"]
  return bar
}

/**
 * Asks before one window of several closes with words that may not be kept (3.3): true to close.
 * Shown as a sheet on that window, so the user sees which one it is.
 */
func confirmClose(_ window: NSWindow, _ count: Int?, kept: Bool, _ done: @escaping (Bool) -> Void) {
  let a = NSAlert()
  a.messageText =
    count == nil
    ? "Pompom could not check whether this window has words not saved yet."
    : count == 1
      ? "A note in this window has words not saved yet."
      : "\(count ?? 0) notes in this window have words not saved yet."
  a.informativeText =
    count != nil && kept
    ? "If you close it now, Pompom offers them again when you open it."
    : "Some may not be offered again: copy them somewhere safe before you close it."
  a.addButton(withTitle: "Cancel")
  a.addButton(withTitle: "Close")
  a.beginSheetModal(for: window) { done($0 == .alertSecondButtonReturn) }
}

/**
 * The window copy's windows (docs/dock-step3-plan.md, 3.3): signed in once, over HTTPS only, every
 * connection of every window checked against this person's own certificate (the spike's check 4).
 * The first window signs in; the others are opened by a page (`createWebViewWith`, with the
 * configuration WebKit passes, so they share its process pool and data store and with them the
 * session cookie) or by File, New Window. Each is a tab to the server, with a feed of its own. The
 * last window closed keeps its page, so a Dock click brings it back; the others are let go once
 * their page says nothing would be lost, or the user says so. The code goes in a POST's body,
 * never in an address. Web Inspector is off.
 */
final class PompomWindows: NSObject {
  /** How long a sign-in may take: the code's own life. */
  static let WAIT: TimeInterval = 10
  /** Every window, in the order made; the last one closed stays here, hidden, with its page. */
  private(set) var pages: [PageWindow] = []
  /** The origin signed in to, the only one any window shows. */
  private(set) var origin: URL?
  /** The sign-in under way: its window, navigation, the status its answer had, and who is told. */
  private var pending: (page: PageWindow, nav: WKNavigation?, status: Int?, done: (String?) -> Void)?
  private var timer: DispatchWorkItem?
  /** The last sign-in ended in the server's yes, and a window still holds its page (3.1). */
  private(set) var signedIn = false
  private var states: [Int: KeptWindowState] = [:]
  /** The slot the server names for the first window: sign-in and show carry it (3.8). */
  private var firstSlot = 0
  private var nextId = 1
  /** The window last key: a show brings it forward, and the main menu's actions go to it. */
  private weak var lastKey: PageWindow?
  /** Told once every window has closed, while they are kept open to copy words from (2.8, 3.1). */
  private var allClosed: (() -> Void)?
  /** The certificate a connection must present: this person's own, from the machine folder. */
  let pin = PinCache(path: machineDir + "/https/server.pem")
  /** The page's messages, from any window: each is handed to the window whose web view sent it. */
  private(set) lazy var relay = MessageRelay(self)
  var onState: ((Int, KeptWindowState) -> Void)?
  /** A window closed or let go: its slot, if it has one, and its number. */
  var onWindowClosed: ((Int?, Int, Bool) -> Void)?
  /** A window's page named the note it shows: its number and the path, for the server (3.3). */
  var onTitleFor: ((Int, String) -> Void)?
  /** A window's page said it was signed out (3.9), and the user pressed Sign in on its line. */
  var onSignedOut: ((Int) -> Void)?
  var onSignInAsked: (() -> Void)?
  /** A window's page asked to open an address clicked in its note's text (3.2, option b). */
  var onLinkAsked: ((Int, String, Int) -> Void)?
  /** The number of the last address asked about, counted by the copy across its windows. */
  var lastLinkAsk = 0
  /** The windows whose pages were signed out under them, until a sign-in brings them back (3.9). */
  private var signedOutPages: [PageWindow] = []
  private var signInAgainWait: DispatchWorkItem?

  var ownOrigin: Origin? {
    origin.map { Origin(scheme: $0.scheme ?? "", host: $0.host ?? "", port: $0.port) }
  }

  func keepStates(_ states: [Int: KeptWindowState]) {
    // A re-attach never moves a window which is already on screen.
    if pages.isEmpty { self.states = states }
    else { for page in pages { page.stateChanged() } }
  }

  func prepare(slot: Int, state: KeptWindowState?) {
    guard pages.isEmpty else { return }
    firstSlot = slot
    if let state { states[slot] = state }
  }

  func keptState(_ slot: Int?) -> KeptWindowState? { slot.flatMap { states[$0] } }

  func reported(slot: Int, _ state: KeptWindowState) {
    states[slot] = state
    onState?(slot, state)
  }

  /** A new window, its delegates set before it loads anything (point 13). */
  private func newPage(_ cfg: WKWebViewConfiguration?) -> PageWindow {
    let slot = pages.isEmpty ? firstSlot : freeSlot(taken: Set(pages.compactMap { $0.slot }))
    let page = PageWindow(owner: self, id: nextId, slot: slot, configuration: cfg)
    nextId = min(nextId + 1, MOST_WINDOW_ID)
    pages.append(page)
    return page
  }

  /** The window the main menu's actions go to: the key one, else the one last key. */
  var current: PageWindow? {
    pages.first { $0.window.isKeyWindow } ?? lastKey.flatMap { k in pages.first { $0 === k } }
      ?? pages.last
  }

  func becameKey(_ page: PageWindow) { lastKey = page }

  /** The copy's own small window, for a line with no page to sit on (4.5). */
  private var lineWindow: NSWindow?

  /**
   * A line from the copy itself, never an alert, which would take the Dock tile away (4.5): over
   * the window used last, or in a small window of its own when none is open, gone after
   * OWN_LINE_SECONDS.
   */
  func showOwnLine(_ words: String) {
    if let page = current, page.window.isVisible {
      page.showLine(words, button: nil)
      DispatchQueue.main.asyncAfter(deadline: .now() + OWN_LINE_SECONDS) { [weak page] in
        page?.hideLine()
      }
      return
    }
    lineWindow?.close()
    let w = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 420, height: 64), styleMask: [.titled, .closable],
      backing: .buffered, defer: false)
    w.isReleasedWhenClosed = false
    w.title = "Pompom"
    let line = PageLine(words: words, button: nil, action: nil)
    line.translatesAutoresizingMaskIntoConstraints = false
    let content = NSView()
    content.addSubview(line)
    NSLayoutConstraint.activate([
      line.centerXAnchor.constraint(equalTo: content.centerXAnchor),
      line.centerYAnchor.constraint(equalTo: content.centerYAnchor),
      line.widthAnchor.constraint(lessThanOrEqualTo: content.widthAnchor, constant: -24),
    ])
    w.contentView = content
    w.center()
    w.makeKeyAndOrderFront(nil)
    lineWindow = w
    DispatchQueue.main.asyncAfter(deadline: .now() + OWN_LINE_SECONDS) { [weak self, weak w] in
      w?.close()
      if self?.lineWindow === w { self?.lineWindow = nil }
    }
  }

  func signIn(
    _ code: String, _ address: URL, again: Bool = false, _ done: @escaping (String?) -> Void
  ) {
    // A sign-in still under way is given up for the new one; its code is cancelled by the server.
    finish("replaced")
    // Again (3.9): in a window whose page was signed out, where it stands, never brought forward
    // and never taking the user's focus from another app.
    let page = (again ? signedOutPages.first : nil) ?? pages.first ?? newPage(nil)
    origin = address
    pending = (page: page, nav: nil, status: nil, done: done)
    let t = DispatchWorkItem { [weak self] in self?.finish("timed-out") }
    timer = t
    DispatchQueue.main.asyncAfter(deadline: .now() + PompomWindows.WAIT, execute: t)
    pending?.nav = page.web.load(signInRequest(address, code: code))
    if again { return }
    page.window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
  }

  /**
   * A window's page found itself signed out (3.9): its cookie went with WebKit's network process.
   * Told to the server once per page, which signs the window in again over its pipe; the window
   * says "Signing in again…" meanwhile, and its line with Sign in if nothing came in 15 seconds.
   */
  func signedOut(_ page: PageWindow) {
    // Kept by a retired copy (4.6): no sign-in can come; the window keeps its line.
    if retired { return page.showLine(RETIRED_LINE, button: nil) }
    guard pages.contains(where: { $0 === page }),
      !signedOutPages.contains(where: { $0 === page })
    else { return }
    let first = signedOutPages.isEmpty
    signedOutPages.append(page)
    page.forgetPendingLink()
    // One loss, one report (Claude review 1): every window loses its cookie at once when WebKit's
    // network process ends; the others are reloaded once the first is signed in again. One that
    // reports after the others' line with Sign in is up shows that line too (Codex recheck).
    guard first else {
      if signInAgainWait == nil { showSignedOutLine() }
      else { page.showLine(SIGNING_IN_AGAIN, button: nil) }
      return
    }
    page.showLine(SIGNING_IN_AGAIN, button: nil)
    onSignedOut?(page.id)
    signInAgainWait?.cancel()
    let w = DispatchWorkItem { [weak self] in self?.showSignedOutLine() }
    signInAgainWait = w
    DispatchQueue.main.asyncAfter(deadline: .now() + SIGN_IN_AGAIN_SECONDS, execute: w)
  }

  /** No automatic sign-in now (3.9): each signed-out window shows its line with Sign in. */
  func showSignedOutLine() {
    signInAgainWait?.cancel()
    signInAgainWait = nil
    for page in signedOutPages {
      page.showLine(SIGNED_OUT_LINE, button: "Sign in") { [weak self] in
        guard let self else { return }
        for p in self.signedOutPages { p.showLine(SIGNING_IN_AGAIN, button: nil) }
        self.onSignInAsked?()
        let w = DispatchWorkItem { [weak self] in self?.showSignedOutLine() }
        self.signInAgainWait = w
        DispatchQueue.main.asyncAfter(deadline: .now() + SIGN_IN_AGAIN_SECONDS, execute: w)
      }
    }
  }

  /** Signed in again: the window that signed in shows Pompom; every other signed-out one reloads. */
  private func backFromSignedOut(_ signing: PageWindow) {
    signInAgainWait?.cancel()
    signInAgainWait = nil
    let others = signedOutPages.filter { $0 !== signing }
    signedOutPages = []
    signing.hideLine()
    guard origin != nil else { return }
    for page in others {
      page.hideLine()
      // Reloaded where it stood, its own page, so the place survives (Claude review, nit 5).
      page.reloadPage()
    }
  }

  /**
   * How many notes hold unsaved words, as every window's page says, added up (`unsavedTotal`): 0
   * with no window; nil, unknown, when any page did not answer within two seconds. With it,
   * whether every such word is kept to be offered again. Told on the main thread, once.
   */
  func askUnsaved(_ done: @escaping (Int?, Bool) -> Void) {
    let asked = pages
    if asked.isEmpty { return done(0, true) }
    var answers: [(count: Int?, kept: Bool)?] = Array(repeating: nil, count: asked.count)
    var left = asked.count
    for (i, page) in asked.enumerated() {
      page.askUnsaved { count, kept in
        answers[i] = (count: count, kept: kept)
        left -= 1
        if left == 0 {
          let total = unsavedTotal(answers.map { $0 ?? (count: nil, kept: false) })
          done(total.count, total.kept)
        }
      }
    }
  }

  /**
   * Brings the signed-in window last used forward, key, with typing going to its page (3.1): told
   * the page's tab, or nil when no window is signed in, so the server signs one in first.
   */
  func show(_ done: @escaping ([String: Any]?) -> Void) {
    guard signedIn, let page = lastKey.flatMap({ k in pages.first { $0 === k } }) ?? pages.first
    else { return done(nil) }
    page.show(done)
  }

  /**
   * The server runs without HTTPS, so Pompom shows in the browser and no window can save (3.1).
   * Each window's page is asked about unsaved words: with none, it closes and is let go; with some,
   * or no answer, it stays open with a line saying so, until the user closes it.
   */
  func moveToBrowser() {
    guard !pages.isEmpty else { return }
    signedIn = false
    for page in pages {
      page.askUnsaved { count, _ in
        guard count != 0 else { return self.letGo(page) }
        page.approved = true
        let a = NSAlert()
        a.messageText = "Pompom now opens in your browser."
        a.informativeText =
          "HTTPS was turned off, so this window can no longer save. Copy any words not saved yet from it, then close it: the browser cannot offer them back."
        a.addButton(withTitle: "OK")
        page.window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        a.beginSheetModal(for: page.window)
      }
    }
  }

  /**
   * Leaving with words that may not be offered again (2.8): every window shown, each closing at
   * once when the user closes it, and `then` told once the last has closed. False with none.
   */
  func keepOpenToCopy(then: @escaping () -> Void) -> Bool {
    guard !pages.isEmpty else { return false }
    allClosed = then
    for page in pages {
      page.approved = true
      page.window.makeKeyAndOrderFront(nil)
    }
    NSApp.activate(ignoringOtherApps: true)
    return true
  }

  /** Set once the copy is retired at its hello and keeps its windows (4.6). */
  private(set) var retired = false

  /**
   * Retired at its hello, keeping its windows (4.6): each says it can no longer save, and stays
   * saying so, whatever its page reports after.
   */
  func showRetiredLine() {
    retired = true
    signInAgainWait?.cancel()
    signInAgainWait = nil
    for page in pages { page.showLine(RETIRED_LINE, button: nil) }
  }

  /** Told once, after a close, when no window is open, shown or in the Dock (4.6). */
  var onNoneOpen: (() -> Void)?

  /** Whether a window is open, shown or in the Dock; a last window hidden with its page is not. */
  var anyOpen: Bool { pages.contains { $0.window.isVisible || $0.window.isMiniaturized } }

  /** After a window closes: `onNoneOpen` told if none is open now. */
  func lookNoneOpen() {
    DispatchQueue.main.async {
      guard let then = self.onNoneOpen, !self.anyOpen else { return }
      self.onNoneOpen = nil
      then()
    }
  }

  /** A window let go with its page (closed by the user, or no longer needed). */
  func letGo(_ page: PageWindow) {
    guard let i = pages.firstIndex(where: { $0 === page }) else { return }
    pages.remove(at: i)
    signedOutPages.removeAll { $0 === page }
    if pending?.page === page { finish("page-ended") }
    page.end()
    if pages.isEmpty {
      signedIn = false
      origin = nil
      if let then = allClosed {
        allClosed = nil
        then()
      }
    }
  }

  /** How many windows there are besides `page`. */
  func others(_ page: PageWindow) -> Int { pages.filter { $0 !== page }.count }

  /** Every window's place, size and zoom told now: the copy is going. */
  func flushState() { for page in pages { page.flushState() } }

  /**
   * A new window on Pompom's own address (3.3): from a page (`createWebViewWith`, the verdict
   * already given, with WebKit's configuration, which WebKit then loads) or from File, New Window
   * (Pompom's own address loaded here). Only while signed in.
   */
  func openWindow(_ cfg: WKWebViewConfiguration?) -> PageWindow? {
    guard signedIn, origin != nil else { return nil }
    let page = newPage(cfg)
    page.window.makeKeyAndOrderFront(nil)
    page.window.makeFirstResponder(page.web)
    return page
  }

  /** The main menu's New Window: a window kept hidden comes back first, else a new one opens. */
  @objc func newWindow(_ sender: Any?) {
    if let hidden = pages.first(where: { !$0.window.isVisible }) {
      hidden.window.makeKeyAndOrderFront(nil)
      return
    }
    guard let origin, let page = openWindow(nil) else { return }
    page.web.load(URLRequest(url: origin))
  }

  // The main menu's own actions (3.5), for the window last key. Undo and Redo run the page's own
  // undo, never WebKit's `undo:`, which would change the editor's text behind its back (rule 15).
  @objc func pageUndo(_ sender: Any?) { current?.pageUndo() }
  @objc func pageRedo(_ sender: Any?) { current?.pageRedo() }
  @objc func pageBack(_ sender: Any?) { current?.web.goBack() }
  @objc func pageForward(_ sender: Any?) { current?.web.goForward() }
  @objc func actualSize(_ sender: Any?) { current?.web.pageZoom = 1 }
  @objc func zoomIn(_ sender: Any?) {
    if let web = current?.web { web.pageZoom = nextZoom(web.pageZoom, up: true) }
  }
  @objc func zoomOut(_ sender: Any?) {
    if let web = current?.web { web.pageZoom = nextZoom(web.pageZoom, up: false) }
  }
  /** The page's main frame printed; 3.6 keeps Pompom's own print rules. */
  @objc func printPage(_ sender: Any?) { current?.printCommand() }

  /** A message from a page (3.4), handed to the window whose web view sent it. */
  func received(_ m: WKScriptMessage) {
    guard let web = m.webView, let page = pages.first(where: { $0.web === web }) else { return }
    page.received(m)
  }

  /**
   * The server's title for a window (3.3), shown unless the window shows a newer one already. A
   * window let go meanwhile is skipped; the server is answered either way.
   */
  func retitle(_ t: TitleAnswer) {
    pages.first { $0.id == t.window }?.retitle(t)
  }

  /** The server says the window's note links to `url` (3.2, option b): that window may open it. */
  func linkOK(window: Int, url: String, ask: Int) {
    pages.first { $0.id == window }?.linkOK(url, ask: ask)
  }

  /** At each attach the windows name their notes again, so the new server judges them afresh. */
  func nameNotesAgain() {
    for page in pages { page.nameNoteAgain() }
  }

  /** The channel closed: every window, hidden ones included, shows "Pompom" (Codex xhigh, 2). */
  func forgetTitles() {
    for page in pages { page.forgetTitle() }
  }

  /** Tells the sign-in under way how it went (nil: signed in), once. */
  func finish(_ why: String?) {
    guard let p = pending else { return }
    pending = nil
    timer?.cancel()
    timer = nil
    signedIn = why == nil
    if let why { openLog.error("The window did not sign in: \(why, privacy: .public).") }
    if why == nil, !signedOutPages.isEmpty { backFromSignedOut(p.page) }
    p.done(why)
  }

  func isPending(_ page: PageWindow, _ nav: WKNavigation?) -> Bool {
    guard let p = pending, p.page === page, let nav else { return false }
    return p.nav === nav
  }

  /** The sign-in's answer, as it comes to the main frame of the window signing in. */
  func signInResponse(_ page: PageWindow, _ r: WKNavigationResponse) {
    if r.isForMainFrame, let p = pending, p.page === page, p.status == nil,
      let http = r.response as? HTTPURLResponse, r.response.url?.path == "/signin"
    {
      pending?.status = http.statusCode
    }
  }

  /** The sign-in's commit: the answer (and its cookie) has come. */
  func signInCommitted(_ page: PageWindow, _ nav: WKNavigation?) {
    guard isPending(page, nav) else { return }
    finish(pending?.status == 200 ? nil : "refused-\(pending?.status ?? 0)")
  }

  /** A window's page ended (its web content process): a sign-in under way in it fails. */
  func pageEnded(_ page: PageWindow) {
    if pending?.page === page { finish("page-ended") }
  }
}

/**
 * One window of the copy (3.3): its web view, with the copy's navigation delegate (the pin, the
 * verdict), its UI delegate and the context menu's subclass, all set before it loads anything
 * (point 13); its slot for the kept place, size and zoom (3.8, none past three windows); the
 * user's last act in it (3.2); and its title (3.3).
 */
final class PageWindow: NSObject, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
  private weak var owner: PompomWindows?
  /** The copy's number for this window: titles and closes name it to the server. */
  let id: Int
  let slot: Int?
  let window: NSWindow
  let web: PompomWebView
  /** The user said it may close, or it is kept only to copy words from: it closes at once. */
  var approved = false
  /** Closing lets it go, rather than hiding it with its page. */
  private var letGoOnClose = false
  /** A close being asked about: a second Cmd-W waits for the first answer. */
  private var askingClose = false

  private var reports = WindowStateReports()
  private var stateTimer: DispatchWorkItem?
  private var normalFrame: WindowRect?
  private var changingFullScreen = false
  private var zoomObservation: NSKeyValueObservation?
  /** The note path this window's page last named, and the revision of the title it shows. */
  private var namedPath: String?
  private var titleRevision: Int?

  /**
   * The user's last act in this window, from the copy's own event monitor (3.2, "fresh event"):
   * never `NSApp.currentEvent`, which inside a WebKit callback is whatever came last.
   */
  private var act: (type: String, keyCode: Int?, at: TimeInterval, spent: Bool, point: CGPoint?)?
  /** The context menu's Open Link or Open Link in New Window, just chosen (3.2). */
  private var menuAct: (asked: Asked, at: TimeInterval, opening: Int)?
  /** The link the context menu was last opened on (MENU_LINK_JS), and which opening found it. */
  private var menuLink: String?
  private var menuOpenings = 0
  /**
   * The address a click in the note's text asked to open, waiting for the server to say the note
   * links to it (3.2, option b): one at a time, the act already spent on it.
   */
  private var pendingLink: (url: String, at: TimeInterval, ask: Int)?
  private var monitor: Any?
  private var droppedOnce = false
  /**
   * Set when the user's act opened this window (createWebViewWith): its first answer in the main
   * frame may become a download on that act, so a file opened from a note is not asked twice (3.7).
   */
  private var firstAnswerGranted = false
  /**
   * The main frame's navigation under way, as judged when it was asked (Codex xhigh, finding 4):
   * whether Pompom's own main frame asked it, and whether the user's act came before it. An
   * answer becomes a download only on these, never on input that came after the page asked.
   */
  private var mainAsked: (fromOwnMain: Bool, acted: Bool)?
  /** When this page's process ended lately, and the window's line over it (3.9). */
  private var pageEnds: [Double] = []
  private var line: PageLine?
  /** The Graph's printout being printed, kept until macOS's Print panel is done (3.6). */
  private var printing: PrintSheet?

  init(owner: PompomWindows, id: Int, slot: Int?, configuration given: WKWebViewConfiguration?) {
    self.owner = owner
    self.id = id
    self.slot = slot
    // A window a page opens gets the configuration WebKit passes in, so it shares the process pool
    // and the one data store, and with them the session cookie (3.3).
    let cfg = given ?? WKWebViewConfiguration()
    if given == nil { cfg.websiteDataStore = .default() }
    // Writing aids off (3.5, card 3): no inline predictions, and no Writing Tools where macOS has
    // them; the rest are turned off by the copy's launch arguments (rules.swift).
    cfg.allowsInlinePredictions = false
    if #available(macOS 15.0, *) { cfg.writingToolsBehavior = .none }
    // The page knows its own window by this name (apps/web/src/ownWindow.ts); the server never
    // trusts it (3.1).
    cfg.applicationNameForUserAgent = windowAgentName(
      Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
    // Nothing asks Apple whether a site is fraudulent: only Pompom's own address loads here (3.2).
    cfg.preferences.isFraudulentWebsiteWarningEnabled = false
    // The page's messages, the main frame only on Pompom's own origin (3.4, messageAllowed). A
    // passed configuration may share its content controller with the window that opened it: the
    // handler is put there once more, for every window alike, and finds the sender by its view.
    cfg.userContentController.removeScriptMessageHandler(forName: "pompom", contentWorld: .page)
    cfg.userContentController.add(owner.relay, contentWorld: .page, name: "pompom")
    web = PompomWebView(frame: NSRect(x: 0, y: 0, width: 1100, height: 760), configuration: cfg)
    if #available(macOS 13.3, *) { web.isInspectable = false }
    web.allowsLinkPreview = false
    window = NSWindow(
      contentRect: web.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    super.init()
    web.owner = self
    web.navigationDelegate = self
    web.uiDelegate = self
    window.title = WINDOW_TITLE
    window.contentView = web
    window.isRestorable = false
    window.isReleasedWhenClosed = false
    if let state = owner.keptState(slot) {
      let screens = NSScreen.screens
      let plain = screens.map { WindowScreen(id: screenId($0), frame: rect($0.visibleFrame)) }
      let main = screens.firstIndex { $0 == NSScreen.main } ?? 0
      if let kept = keptWindowPlacement(state, screens: plain, main: main) {
        let frame = NSRect(x: kept.frame.x, y: kept.frame.y,
          width: kept.frame.width, height: kept.frame.height)
        window.setFrame(window.constrainFrameRect(frame, to: screens[kept.screen]), display: false)
      } else { window.center() }
      web.pageZoom = state.zoom
    } else if owner.pages.isEmpty {
      window.center()
    } else {
      // A second window steps down from the one it opened from, as macOS's own do.
      window.center()
      if let from = owner.current?.window, let screen = from.screen {
        window.setFrameTopLeftPoint(NSPoint(x: from.frame.minX + 22, y: from.frame.maxY - 22))
        window.setFrame(window.constrainFrameRect(window.frame, to: screen), display: false)
      }
    }
    normalFrame = rect(window.frame)
    window.delegate = self
    zoomObservation = web.observe(\.pageZoom, options: [.new]) { [weak self] _, _ in
      self?.stateChanged()
    }
    monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .keyDown]) {
      [weak self] e in
      if let self, e.window === self.window {
        self.act = (
          type: e.type == .keyDown ? "key-down" : "mouse-down",
          keyCode: e.type == .keyDown ? Int(e.keyCode) : nil,
          at: ProcessInfo.processInfo.systemUptime, spent: false,
          point: e.type == .keyDown ? nil : self.pagePoint(e.locationInWindow)
        )
      }
      return e
    }
  }

  /** Let go: its monitor removed, its window closed, nothing more reported. */
  func end() {
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
    zoomObservation = nil
    stateTimer?.cancel()
    stateTimer = nil
    letGoOnClose = true
    if window.isVisible { window.close() }
    window.delegate = nil
    // Stopped, and its delegates replaced by ones that refuse everything, never left without
    // any: a script still running in it can neither navigate nor open a window (Codex xhigh, 5).
    web.stopLoading()
    web.navigationDelegate = RefuseAll.shared
    web.uiDelegate = RefuseAll.shared
  }

  private func rect(_ frame: NSRect) -> WindowRect {
    WindowRect(x: frame.minX.rounded(), y: frame.minY.rounded(),
      width: frame.width.rounded(), height: frame.height.rounded())
  }

  private func screenId(_ screen: NSScreen) -> String {
    (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.stringValue ?? ""
  }

  func stateChanged(closing: Bool = false) {
    guard slot != nil else { return }
    normalFrame = windowFrameToKeep(rect(window.frame), previous: normalFrame,
      fullScreen: changingFullScreen || window.styleMask.contains(.fullScreen))
    guard let frame = normalFrame else { return }
    let screen = window.screen.map(screenId).flatMap { $0.isEmpty ? nil : $0 }
    let state = KeptWindowState(frame: frame, zoom: web.pageZoom, screen: screen)
    guard keptWindowState(state.fields) != nil else { return }
    reports.changed(state)
    sendState(closing: closing)
  }

  private func sendState(closing: Bool = false) {
    stateTimer?.cancel()
    stateTimer = nil
    guard let slot else { return }
    let now = ProcessInfo.processInfo.systemUptime
    if let state = reports.take(now, closing: closing) { owner?.reported(slot: slot, state) }
    if reports.pending != nil {
      let t = DispatchWorkItem { [weak self] in self?.sendState() }
      stateTimer = t
      DispatchQueue.main.asyncAfter(deadline: .now() + reports.delay(now), execute: t)
    }
  }

  func flushState() { stateChanged(closing: true) }
  func windowDidMove(_ notification: Notification) { stateChanged() }
  func windowDidResize(_ notification: Notification) { stateChanged() }
  func windowDidEndLiveResize(_ notification: Notification) { stateChanged() }
  func windowDidBecomeKey(_ notification: Notification) { owner?.becameKey(self) }

  /**
   * Closing (3.3): the last window hides with its page, as built; any other is let go, but only
   * after its page is asked about unsaved words, and the user too when some may not be kept or
   * the page does not answer, so they may keep it open to copy them (`closeVerdict`).
   */
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    guard let owner else { return true }
    switch closeVerdict(others: owner.others(self), approved: approved, count: nil) {
    case .close:
      letGoOnClose = true
      return true
    case .keep:
      return true
    case .ask:
      break
    }
    if askingClose { return false }
    askingClose = true
    askUnsaved { [weak self] count, kept in
      guard let self, let owner = self.owner else { return }
      let verdict = closeVerdict(others: owner.others(self), approved: self.approved, count: count)
      let close = {
        self.askingClose = false
        if verdict != .keep { self.letGoOnClose = true }
        self.window.close()
      }
      if verdict != .ask { return close() }
      confirmClose(self.window, count, kept: kept) { yes in
        if yes { close() } else { self.askingClose = false }
      }
    }
    return false
  }

  func windowWillClose(_ notification: Notification) {
    flushState()
    owner?.onWindowClosed?(slot, id, !letGoOnClose)
    if letGoOnClose { DispatchQueue.main.async { self.owner?.letGo(self) } }
    owner?.lookNoneOpen()
  }
  func windowWillEnterFullScreen(_ notification: Notification) {
    stateChanged()
    changingFullScreen = true
  }
  func windowDidEnterFullScreen(_ notification: Notification) { changingFullScreen = false }
  func windowWillExitFullScreen(_ notification: Notification) { changingFullScreen = true }
  func windowDidExitFullScreen(_ notification: Notification) {
    changingFullScreen = false
    stateChanged()
  }
  func windowDidFailToEnterFullScreen(_ window: NSWindow) {
    changingFullScreen = false
    stateChanged()
  }
  func windowDidFailToExitFullScreen(_ window: NSWindow) {
    changingFullScreen = false
    stateChanged()
  }

  /** Whether the user's act is at hand, spending it when `spend` (one act opens one thing). */
  private func takeAct(spend: Bool, within: Double = FRESH_SECONDS) -> Bool {
    guard let a = act,
      freshEventOK(
        type: a.type, keyCode: a.keyCode, age: ProcessInfo.processInfo.systemUptime - a.at,
        spent: a.spent, sameWindow: true, within: within)
    else { return false }
    if spend { act?.spent = true }
    return true
  }

  /** Where in the page (its CSS pixels, from the top left) a point of the window is. */
  private func pagePoint(_ inWindow: NSPoint) -> CGPoint {
    var p = web.convert(inWindow, from: nil)
    if !web.isFlipped { p.y = web.bounds.height - p.y }
    let scale = max(web.pageZoom * web.magnification, 0.01)
    return CGPoint(x: p.x / scale, y: p.y / scale)
  }

  /**
   * Whether the user's act was on this very address (Codex xhigh, finding 3): recent input alone
   * is not their choice of it. Asked in the copy's own content world, where the page's scripts
   * cannot reach: the element under the click (or focused, for a key) is a link to exactly `url`,
   * or, with `editor`, the note's text, whose links core resolves in the page (LINK_HIT_JS). The
   * act is spent only when it was.
   */
  private func actOnLink(_ url: String, editor: Bool, _ done: @escaping (LinkHit?) -> Void) {
    guard takeAct(spend: false), let a = act else { return done(nil) }
    // The very act checked is the one spent (Codex xhigh 10): a later click never stands in for it.
    let actAt = a.at
    let args: [String: Any] = [
      "url": url, "editor": editor, "key": a.point == nil,
      "x": a.point?.x ?? 0, "y": a.point?.y ?? 0,
    ]
    web.callAsyncJavaScript(LINK_HIT_JS, arguments: args, in: nil, in: .defaultClient) {
      [weak self] result in
      guard let self, case .success(let v) = result, let s = v as? String,
        let hit = LinkHit(rawValue: s), editor || hit == .link,
        self.act?.at == actAt, self.takeAct(spend: true)
      else {
        openLog.error("The window refused an address its person did not act on.")
        return done(nil)
      }
      done(hit)
    }
  }

  /**
   * The server says this window's note links to `url` (3.2, option b): opened only if it is the
   * address this window asked about, within LINK_ASK_SECONDS, and only once.
   */
  func linkOK(_ url: String, ask: Int) {
    guard let p = pendingLink, p.url == url, p.ask == ask else { return }
    pendingLink = nil
    guard ProcessInfo.processInfo.systemUptime - p.at <= LINK_ASK_SECONDS,
      let u = URL(string: url),
      openLinkVerdict(scheme: u.scheme ?? "", authorised: true) == .browser
    else { return }
    openInBrowser(u)
  }

  /** The address asked about is let go: the page moved to another note, or was signed out. */
  func forgetPendingLink() {
    pendingLink = nil
  }

  /**
   * The menu's own item, chosen within the last second, taken once: only for the main frame's own
   * navigation (or new window) asked by Pompom's main frame, to exactly the link the menu was
   * opened on (Fable, 1). Anything else leaves it untaken.
   */
  private func takeMenuAct(_ url: URL, mainFrame: Bool, fromOwnMain: Bool) -> Asked? {
    // The link as found for the menu the choice was made in, read now: its answer may land after
    // the choice, but before the navigation the choice starts (Fable recheck, 1).
    guard mainFrame, fromOwnMain, let m = menuAct,
      let asked = menuActFor(
        chosen: m.asked, link: m.opening == menuOpenings ? menuLink : nil,
        age: ProcessInfo.processInfo.systemUptime - m.at, url: url.absoluteString)
    else { return nil }
    menuAct = nil
    return asked
  }

  /** Told by the context menu (PompomWebView) as it opens: the link under the right-click. */
  func menuOpened(at inWindow: NSPoint) {
    menuOpenings += 1
    menuLink = nil
    let opening = menuOpenings
    let p = pagePoint(inWindow)
    web.callAsyncJavaScript(
      MENU_LINK_JS, arguments: ["x": p.x, "y": p.y], in: nil, in: .defaultClient
    ) { [weak self] result in
      guard let self, self.menuOpenings == opening, case .success(let v) = result,
        let s = v as? String, !s.isEmpty
      else { return }
      self.menuLink = s
    }
  }

  /** Told by the context menu (PompomWebView) as its Open Link item is chosen. */
  func menuChose(_ asked: Asked) {
    menuAct = (asked: asked, at: ProcessInfo.processInfo.systemUptime, opening: menuOpenings)
  }

  /**
   * How many notes hold unsaved words, as this window's page in its main frame says
   * (windowHook.ts): 0 when the page says none; nil, unknown, with no answer within two seconds
   * or one not in order, which a caller treats as words that may be unsaved (Codex, 2.7). With it,
   * whether the page says every such word is kept in its recovery, to be offered again: never
   * taken for yes when it does not say so (Codex, 2.8). Told on the main thread, once.
   */
  func askUnsaved(_ done: @escaping (Int?, Bool) -> Void) {
    // Told once: the answer, or nothing in two seconds. Once told, `done` (and the window its
    // caller holds) is let go at once, though the timer's block lives on (Codex xhigh, 5 and its
    // recheck: a cancelled work item keeps what it captured).
    let once = TellOnce(done)
    let tell = { (n: Int?, kept: Bool) in once.tell(n, kept) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { once.tell(nil, false) }
    web.evaluateJavaScript(
      "typeof window.pompomUnsaved === 'function' ? window.pompomUnsaved() : null"
    ) { result, _ in
      guard let o = result as? [String: Any], let unsaved = strictBool(o["unsaved"]) else {
        return tell(nil, false)
      }
      if !unsaved { return tell(0, true) }
      tell(max(1, min(strictInt(o["count"]) ?? 1, 1000)), strictBool(o["kept"]) == true)
    }
  }

  /** Forward and key, with typing going to its page, told the page's tab within a second (3.1). */
  func show(_ done: @escaping ([String: Any]?) -> Void) {
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(web)
    NSApp.activate(ignoringOtherApps: true)
    var told = false
    let tell = { (tab: String?) in
      if told { return }
      told = true
      done(tab.map { ["shown": true, "tab": $0] } ?? ["shown": true])
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { tell(nil) }
    web.evaluateJavaScript("typeof window.pompomTab === 'function' ? window.pompomTab() : null") {
      result, _ in
      tell((result as? String).flatMap { tabIdOK($0) ? $0 : nil })
    }
  }

  func pageUndo() {
    web.evaluateJavaScript("typeof window.pompomUndo === 'function' && window.pompomUndo()")
  }
  func pageRedo() {
    web.evaluateJavaScript("typeof window.pompomRedo === 'function' && window.pompomRedo()")
  }
  /** File, Print (3.6): the page's own Print for what it shows, never a raw print of the page. */
  func printCommand() {
    web.evaluateJavaScript("typeof window.pompomPrint === 'function' && window.pompomPrint()")
  }

  /** The page asked (3.6): this page with its print rules, at its own size, in macOS's Print panel. */
  func printPage() {
    guard printing == nil, window.attachedSheet == nil else { return }
    let info = NSPrintInfo.shared.copy() as! NSPrintInfo
    info.scalingFactor = PRINT_SCALE
    let op = web.printOperation(with: info)
    op.view?.frame = web.bounds
    op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
  }

  /**
   * The Graph's Print (3.6): its printout, taken once from the page (bound to its view and the
   * vault's state by the page's card), printed in a page of its own with scripts off and no
   * network, never the app's page.
   */
  func printGraph() {
    guard printing == nil, window.attachedSheet == nil else { return }
    web.evaluateJavaScript(
      "typeof window.pompomPrintout === 'function' ? window.pompomPrintout() : null"
    ) { [weak self] value, _ in
      guard let self, self.printing == nil, let html = value as? String,
        let marked = markedForWebKitPrint(html)
      else { return }
      let sheet = PrintSheet(over: self.window) { [weak self] in self?.printing = nil }
      self.printing = sheet
      sheet.start(marked)
    }
  }

  /** The server's title (3.3), unless this window already shows one made under a later revision. */
  func retitle(_ t: TitleAnswer) {
    guard titleNewer(t.revision, than: titleRevision) else { return }
    titleRevision = t.revision
    window.title = t.title
  }

  /**
   * A server attached: its note named again. That server counts its revisions from its own start,
   * so the revision shown is forgotten first, or every answer from it would be dropped as older
   * (Claude review of 3.3, finding 1).
   */
  func nameNoteAgain() {
    forgetTitle()
    guard let namedPath else { return }
    owner?.onTitleFor?(id, namedPath)
  }

  /**
   * The server gone, or a new one attached: the title it judged is no longer kept up to date, so the
   * window (and the Window menu, which lists its title) shows "Pompom" until a server answers again
   * (Codex xhigh, finding 2: a note made Private while no server watched stayed named).
   */
  func forgetTitle() {
    titleRevision = nil
    // The channel closed: no answer to an ask made over it is taken (Codex recheck).
    pendingLink = nil
    window.title = WINDOW_TITLE
  }

  private var ownOrigin: Origin? { owner?.ownOrigin }

  // Every connection's certificate, checked against the pin. Nothing else is answered: no password
  // or client certificate is ever offered.
  func webView(
    _ w: WKWebView, didReceive c: URLAuthenticationChallenge,
    completionHandler done: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    let space = c.protectionSpace
    guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = space.serverTrust, pinnedTrust(c)
    else {
      openLog.error(
        "A connection was refused: not Pompom's own certificate (\(space.host, privacy: .public)).")
      return done(.cancelAuthenticationChallenge, nil)
    }
    done(.useCredential, URLCredential(trust: trust))
  }

  /** Whether a server-trust challenge shows Pompom's own pinned certificate (pages and downloads). */
  private func pinnedTrust(_ c: URLAuthenticationChallenge) -> Bool {
    guard let pin = owner?.pin else { return false }
    return trustedByPin(c, pin)
  }

  // Only Pompom inside (3.2, navigationVerdict): the main frame stays on the exact origin signed in
  // to; a link the user clicked opens in the browser; a frame may show only Pompom's own or what
  // has no address of its own; file: never.
  func webView(
    _ w: WKWebView, decidePolicyFor a: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = a.request.url, let own = ownOrigin, let frame = a.targetFrame else {
      return decisionHandler(.cancel)
    }
    // A page's `download` link (3.7): judged by the frame that asked, on the user's act, which
    // it spends. Never a navigation, whatever the verdict.
    if a.shouldPerformDownload {
      let ok = downloadVerdict(
        asked: .action, scheme: url.scheme ?? "", url: originOf(url), own: own,
        mainFrame: frame.isMainFrame,
        fromOwnMain: fromOwnMain(a.sourceFrame as WKFrameInfo?, own),
        authorised: takeAct(spend: false, within: DOWNLOAD_ACT_SECONDS))
      if ok, takeAct(spend: true, within: DOWNLOAD_ACT_SECONDS) { return decisionHandler(.download) }
      openLog.error("The window refused a download (\(url.scheme ?? "", privacy: .public)).")
      return decisionHandler(.cancel)
    }
    let menu =
      a.navigationType == .linkActivated || a.navigationType == .other
      ? takeMenuAct(
        url, mainFrame: frame.isMainFrame,
        fromOwnMain: fromOwnMain(a.sourceFrame as WKFrameInfo?, own)) : nil
    let verdict = navigationVerdict(
      asked: menu == .menuOpen ? .menuOpen : .navigation, scheme: url.scheme ?? "",
      url: originOf(url), own: own, mainFrame: frame.isMainFrame,
      fromOwnMain: fromOwnMain(a.sourceFrame as WKFrameInfo?, own),
      linkActivated: a.navigationType == .linkActivated,
      authorised: menu == .menuOpen || takeAct(spend: false))
    switch verdict {
    case .allow:
      // Each main-frame navigation (a redirect is asked again, with its act still at hand) is
      // judged afresh; one it replaces fails first, which forgets what that one was given.
      // A navigation's start must have the user's act within a second (3.2), and a redirect or
      // a navigation replacing it before its answer can only narrow what it was given, never add
      // to it (Codex recheck, 4: input that came after a script's navigation is not its act).
      if frame.isMainFrame {
        let now = (
          fromOwnMain: fromOwnMain(a.sourceFrame as WKFrameInfo?, own),
          acted: takeAct(spend: false)
        )
        mainAsked = mainAsked.map {
          (fromOwnMain: $0.fromOwnMain && now.fromOwnMain, acted: $0.acted && now.acted)
        } ?? now
      }
      decisionHandler(.allow)
    case .browser:
      decisionHandler(.cancel)
      // The menu's Open Link is its own act; a clicked link must be the one the act was on.
      if menu == .menuOpen { return openInBrowser(url) }
      actOnLink(url.absoluteString, editor: false) { [weak self] hit in
        if hit == .link { self?.openInBrowser(url) }
      }
    case .newWindow, .refuse:
      openLog.error("The window refused an address (\(url.scheme ?? "", privacy: .public)).")
      decisionHandler(.cancel)
    }
  }

  /**
   * Every window a page opens (3.2, 3.3): Pompom's own address, on the user's act, from this
   * window's main frame, in a new window made with WebKit's configuration, which WebKit loads.
   */
  func webView(
    _ w: WKWebView, createWebViewWith cfg: WKWebViewConfiguration, for a: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    guard let url = a.request.url, let own = ownOrigin else { return nil }
    let menu = takeMenuAct(
      url, mainFrame: true, fromOwnMain: fromOwnMain(a.sourceFrame as WKFrameInfo?, own))
    // Open Link on a link that opens a window of its own (`target=_blank`) arrives here too: an
    // outside address goes to the browser, Pompom's own to a new window (Fable recheck, 2).
    if menu == .menuOpen,
      navigationVerdict(
        asked: .menuOpen, scheme: url.scheme ?? "", url: originOf(url), own: own, mainFrame: true,
        fromOwnMain: true, linkActivated: false, authorised: true) == .browser
    {
      openInBrowser(url)
      return nil
    }
    let verdict = navigationVerdict(
      asked: menu != nil ? .menuNewWindow : .newWindow, scheme: url.scheme ?? "",
      url: originOf(url), own: own, mainFrame: true,
      fromOwnMain: fromOwnMain(a.sourceFrame as WKFrameInfo?, own),
      linkActivated: a.navigationType == .linkActivated,
      authorised: menu != nil || takeAct(spend: true))
    guard verdict == .newWindow else {
      openLog.error("The window refused a new window (\(url.scheme ?? "", privacy: .public)).")
      return nil
    }
    guard let page = owner?.openWindow(cfg) else { return nil }
    page.grantFirstAnswer()
    return page.web
  }

  /** The act that opened this window covers its first answer becoming a download (3.7). */
  func grantFirstAnswer() { firstAnswerGranted = true }

  /** The camera, microphone and screen are never given (3.2). */
  func webView(
    _ w: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    decisionHandler(.deny)
  }

  /** A message from the page (3.4): only from the main frame on Pompom's own origin. */
  func received(_ m: WKScriptMessage) {
    guard let own = ownOrigin else { return }
    let body = m.body as? [String: Any]
    let bytes =
      body.flatMap { JSONSerialization.isValidJSONObject($0) ? $0 : nil }
      .flatMap { try? JSONSerialization.data(withJSONObject: $0).count } ?? Int.max
    let so = m.frameInfo.securityOrigin
    let from = Origin(scheme: so.protocol, host: so.host, port: so.port == 0 ? nil : so.port)
    guard
      messageAllowed(
        mainFrame: m.frameInfo.isMainFrame, origin: from, own: own,
        kind: body?["kind"] as? String, bytes: bytes),
      let body, let kind = body["kind"] as? String
    else {
      if !droppedOnce {
        droppedOnce = true
        openLog.error("The window dropped a message from its page.")
      }
      return
    }
    switch kind {
    case "open-link":
      guard let s = body["url"] as? String, let url = URL(string: s) else { return }
      guard openLinkVerdict(scheme: url.scheme ?? "", authorised: takeAct(spend: false)) == .browser
      else { return }
      actOnLink(s, editor: true) { [weak self] hit in
        guard let self, let hit else { return }
        switch hit {
        case .link: self.openInBrowser(url)
        case .note:
          // Only once the server says this window's note links to it (3.2, option b), and never
          // an address the server could not take (Claude review 2, Codex xhigh 4): the channel
          // would close.
          guard s.utf16.count <= LINK_MOST_UTF16, let owner = self.owner else { return }
          owner.lastLinkAsk += 1
          let ask = owner.lastLinkAsk
          self.pendingLink = (url: s, at: ProcessInfo.processInfo.systemUptime, ask: ask)
          owner.onLinkAsked?(self.id, s, ask)
        }
      }
    case "signed-out":
      // The page found itself signed out (3.9): the window signs it in again, never the page.
      owner?.signedOut(self)
    case "title":
      // The note this window shows, asked of the server once per change of note (3.3).
      guard let path = titlePath(body["path"]), path != namedPath else { return }
      namedPath = path
      pendingLink = nil
      owner?.onTitleFor?(id, path)
    case "print":
      switch printWhat(body["what"]) {
      case .page: printPage()
      case .graph: printGraph()
      case nil: break
      }
    default:
      // tab is taken by its own step.
      break
    }
  }

  /** The user's default browser, for http, https and mailto only. */
  private func openInBrowser(_ url: URL) {
    guard BROWSER_SCHEMES.contains((url.scheme ?? "").lowercased()) else { return }
    NSWorkspace.shared.open(url)
  }

  private func originOf(_ url: URL) -> Origin? {
    guard let host = url.host, !host.isEmpty else { return nil }
    return Origin(scheme: url.scheme ?? "", host: host, port: url.port)
  }

  private func fromOwnMain(_ f: WKFrameInfo?, _ own: Origin) -> Bool {
    guard let f, f.isMainFrame else { return false }
    let so = f.securityOrigin
    return isOwn(Origin(scheme: so.protocol, host: so.host, port: so.port == 0 ? nil : so.port), own)
  }

  func webView(
    _ w: WKWebView, decidePolicyFor r: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    owner?.signInResponse(self, r)
    // A new window's grant is for its first answer in the main frame only, used or not.
    let granted = r.isForMainFrame && firstAnswerGranted
    let asked = r.isForMainFrame ? mainAsked : nil
    if r.isForMainFrame {
      firstAnswerGranted = false
      mainAsked = nil
    }
    let disposition = (r.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")
    guard answerIsDownload(canShow: r.canShowMIMEType, disposition: disposition) else {
      return decisionHandler(.allow)
    }
    // An answer to download (3.7): the main frame's, from Pompom's exact origin, on the act that
    // opened this window or a fresh one here, which it spends. Anything else is not shown either.
    guard let url = r.response.url, let own = ownOrigin,
      downloadVerdict(
        asked: .response, scheme: url.scheme ?? "", url: originOf(url), own: own,
        mainFrame: r.isForMainFrame, fromOwnMain: asked?.fromOwnMain == true,
        authorised: granted
          || (asked?.acted == true && takeAct(spend: true, within: DOWNLOAD_ACT_SECONDS)))
    else {
      openLog.error("The window refused a download it was sent.")
      return decisionHandler(.cancel)
    }
    decisionHandler(.download)
  }

  // A download the rules allowed becomes this window's to keep until it ends (3.7). The address
  // marked on the file is the answer's own, or for a page's blob or data link, the page's.
  func webView(
    _ w: WKWebView, navigationAction a: WKNavigationAction, didBecome download: WKDownload
  ) {
    let asked = a.request.url
    let scheme = asked?.scheme?.lowercased()
    let source = scheme == "blob" || scheme == "data" ? w.url : asked
    attach(download, source: source)
  }

  func webView(
    _ w: WKWebView, navigationResponse r: WKNavigationResponse, didBecome download: WKDownload
  ) {
    attach(download, source: r.response.url)
  }

  private func attach(_ download: WKDownload, source: URL?) {
    let key = ObjectIdentifier(download)
    guard let source, let own = ownOrigin else {
      openLog.error("A download had no address to mark it with: cancelled.")
      return download.cancel { _ in }
    }
    guard let pin = owner?.pin else {
      openLog.error("A download came with no window to judge it: cancelled.")
      return download.cancel { _ in }
    }
    do {
      // Kept by the copy, not this window (Codex xhigh, finding 5): WebKit holds its delegate
      // weakly, so a download outlives a window closed meanwhile with its rules and its marking.
      // Nothing here refers to the window.
      let d = try WindowDownload(
        source: source,
        redirectOK: { url in
          let origin = url.host.flatMap { h in
            h.isEmpty ? nil : Origin(scheme: url.scheme ?? "", host: h, port: url.port)
          }
          return downloadRedirectOK(scheme: url.scheme ?? "", url: origin, own: own)
        },
        trusted: { c in trustedByPin(c, pin) },
        done: { result in
          if case .failure = result { openLog.error("A download did not finish.") }
          DispatchQueue.main.async { WindowDownload.live[key] = nil }
        })
      WindowDownload.live[key] = d
      download.delegate = d
    } catch {
      openLog.error("The Downloads folder was not found: the download was cancelled.")
      download.cancel { _ in }
    }
  }

  // Told at the commit, when the answer (and its cookie) has come: the signed-in page goes on at
  // once to Pompom itself, which may end this navigation before it would finish. A new page in
  // the main frame shows "Pompom" until it names its note.
  func webView(_ w: WKWebView, didCommit nav: WKNavigation!) {
    namedPath = nil
    // A new page: an address the old one asked about is let go (Codex recheck).
    pendingLink = nil
    window.title = WINDOW_TITLE
    owner?.signInCommitted(self, nav)
  }

  func webView(_ w: WKWebView, didFail nav: WKNavigation!, withError e: Error) {
    forgetAsked()
    if owner?.isPending(self, nav) == true { owner?.finish("failed") }
  }

  func webView(
    _ w: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError e: Error
  ) {
    forgetAsked()
    if owner?.isPending(self, nav) == true { owner?.finish("failed") }
  }

  /**
   * A navigation that failed before its answer spends what it was given: a new window's grant
   * and the act its start was asked on are never carried to a later navigation (Codex xhigh, 4).
   */
  private func forgetAsked() {
    firstAnswerGranted = false
    mainAsked = nil
  }

  /**
   * The page's process ended (3.9): the window reloads at the same address, and the page's own
   * recovery offers unsaved words; twice within a minute it shows its line with Reload instead,
   * so a page that keeps failing is never reloaded without end.
   */
  func webViewWebContentProcessDidTerminate(_ w: WKWebView) {
    owner?.pageEnded(self)
    let now = ProcessInfo.processInfo.systemUptime
    pageEnds = pageEnds.filter { now - $0 <= PAGE_ENDS_SECONDS } + [now]
    switch pageEndVerdict(ends: pageEnds, now: now) {
    case .reload: reloadPage()
    case .line:
      showLine(PAGE_STOPPED_LINE, button: "Reload") { [weak self] in
        self?.pageEnds = []
        self?.hideLine()
        self?.reloadPage()
      }
    }
  }

  /** The page's own address again, or Pompom's when it had none; only ever Pompom's own. */
  func reloadPage() {
    if let url = web.url, let own = ownOrigin, isOwn(originOf(url), own),
      (url.scheme ?? "").lowercased() == "https"
    {
      web.load(URLRequest(url: url))
    } else if let origin = owner?.origin {
      web.load(URLRequest(url: origin))
    }
  }

  /** A line over the page (3.9), with a button when there is something to do. */
  func showLine(_ words: String, button: String?, action: (() -> Void)? = nil) {
    hideLine()
    let line = PageLine(words: words, button: button, action: action)
    line.translatesAutoresizingMaskIntoConstraints = false
    web.addSubview(line)
    NSLayoutConstraint.activate([
      line.centerXAnchor.constraint(equalTo: web.centerXAnchor),
      line.topAnchor.constraint(equalTo: web.topAnchor, constant: 48),
      line.widthAnchor.constraint(lessThanOrEqualTo: web.widthAnchor, constant: -32),
    ])
    self.line = line
  }

  func hideLine() {
    line?.removeFromSuperview()
    line = nil
  }
}

/**
 * The window's own line over its page (3.9): a few calm words, and a button when there is
 * something to do. The window's, never the page's: shown while the page cannot speak for itself.
 */
final class PageLine: NSVisualEffectView {
  private var action: (() -> Void)?

  init(words: String, button: String?, action: (() -> Void)?) {
    self.action = action
    super.init(frame: .zero)
    material = .popover
    blendingMode = .withinWindow
    state = .active
    wantsLayer = true
    layer?.cornerRadius = 10
    let label = NSTextField(labelWithString: words)
    label.font = .systemFont(ofSize: 13)
    label.textColor = .labelColor
    label.lineBreakMode = .byWordWrapping
    label.setAccessibilityRole(.staticText)
    let stack = NSStackView(views: [label])
    stack.orientation = .horizontal
    stack.spacing = 12
    stack.edgeInsets = NSEdgeInsets(top: 10, left: 16, bottom: 10, right: 16)
    if let button {
      let b = NSButton(title: button, target: self, action: #selector(pressed))
      b.bezelStyle = .rounded
      b.keyEquivalent = "\r"
      stack.addArrangedSubview(b)
    }
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor),
      stack.topAnchor.constraint(equalTo: topAnchor),
      stack.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
  }

  required init?(coder: NSCoder) { nil }

  @objc private func pressed() { action?() }
}

// MARK: - The Graph's printout (docs/dock-step3-plan.md, 3.6)

/**
 * The Graph's printout printed in a page of its own: a web view in a window never shown (a web
 * view in no window never finishes printing, step 3's spike), its own data kept in memory only,
 * scripts off, loading nothing but the printout (its fonts are inside it, its policy refuses the
 * rest), printed landscape with 10 mm margins over the window that asked, then let go.
 */
final class PrintSheet: NSObject, WKNavigationDelegate {
  private let holder: NSWindow
  private let web: WKWebView
  private weak var over: NSWindow?
  private var done: (() -> Void)?
  private var started = false

  init(over: NSWindow, done: @escaping () -> Void) {
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = .nonPersistent()
    cfg.defaultWebpagePreferences.allowsContentJavaScript = false
    cfg.preferences.isFraudulentWebsiteWarningEnabled = false
    web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1100, height: 760), configuration: cfg)
    if #available(macOS 13.3, *) { web.isInspectable = false }
    holder = NSWindow(
      contentRect: web.frame, styleMask: [.borderless], backing: .buffered, defer: false)
    holder.isReleasedWhenClosed = false
    holder.isRestorable = false
    holder.contentView = web
    self.over = over
    self.done = done
    super.init()
    web.navigationDelegate = self
  }

  func start(_ html: String) {
    web.loadHTMLString(html, baseURL: nil)
  }

  // Only the printout itself loads: its own first load, in the main frame, and nothing after.
  func webView(
    _ w: WKWebView, decidePolicyFor a: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let blank = a.request.url?.absoluteString == "about:blank"
    guard !started, blank, a.targetFrame?.isMainFrame == true else {
      return decisionHandler(.cancel)
    }
    started = true
    decisionHandler(.allow)
  }

  func webView(
    _ w: WKWebView, didReceive c: URLAuthenticationChallenge,
    completionHandler done: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    done(.cancelAuthenticationChallenge, nil)
  }

  func webView(_ w: WKWebView, didFinish nav: WKNavigation!) {
    guard let over, over.attachedSheet == nil else { return finish() }
    let info = NSPrintInfo.shared.copy() as! NSPrintInfo
    // WebKit ignores the printout's `@page { size: landscape }` (the spike): set here.
    info.orientation = .landscape
    let margin = 10 * 72 / 25.4
    info.topMargin = margin
    info.bottomMargin = margin
    info.leftMargin = margin
    info.rightMargin = margin
    let op = web.printOperation(with: info)
    op.view?.frame = web.bounds
    op.runModal(
      for: over, delegate: self, didRun: #selector(printed(_:success:contextInfo:)),
      contextInfo: nil)
  }

  @objc private func printed(
    _ op: NSPrintOperation, success: Bool, contextInfo: UnsafeMutableRawPointer?
  ) { finish() }

  func webView(_ w: WKWebView, didFail nav: WKNavigation!, withError e: Error) { finish() }
  func webView(
    _ w: WKWebView, didFailProvisionalNavigation nav: WKNavigation!, withError e: Error
  ) { finish() }
  func webViewWebContentProcessDidTerminate(_ w: WKWebView) { finish() }

  private func finish() {
    holder.close()
    let tell = done
    done = nil
    tell?()
  }
}

// MARK: - End the Graph's printout

// MARK: - Download files (docs/dock-step3-plan.md, 3.7)

/** Choose a name only inside the supplied folder. WebKit creates the file, never this function. */
func downloadDestination(suggested: String, directory: URL) throws -> URL {
  let values = try directory.resourceValues(forKeys: [.isDirectoryKey])
  guard directory.isFileURL, values.isDirectory == true else {
    throw CocoaError(.fileWriteInvalidFileName)
  }
  let name = uniqueName(downloadName(suggested: suggested)) { candidate in
    let path = directory.appendingPathComponent(candidate).path
    // A broken symbolic link still occupies its name.
    return (try? FileManager.default.attributesOfItem(atPath: path)) != nil
  }
  return directory.appendingPathComponent(name, isDirectory: false)
}

/** Mark only the completed file, with the same stripped address in both kinds of provenance. */
func markDownload(_ file: URL, source: URL) throws {
  let address = provenanceAddress(source)
  guard file.isFileURL, !address.isEmpty, let url = URL(string: address) else {
    throw CocoaError(.fileWriteInvalidFileName)
  }
  var values = URLResourceValues()
  values.quarantineProperties = [
    kLSQuarantineAgentNameKey as String: "Pompom",
    kLSQuarantineTypeKey as String: kLSQuarantineTypeWebDownload as String,
    kLSQuarantineDataURLKey as String: url,
    kLSQuarantineOriginURLKey as String: url,
  ]
  var marked = file
  try marked.setResourceValues(values)
  let data = try PropertyListSerialization.data(
    fromPropertyList: [address], format: .binary, options: 0)
  let result = data.withUnsafeBytes { bytes in
    file.withUnsafeFileSystemRepresentation { path in
      guard let path else { return Int32(-1) }
      return setxattr(path, "com.apple.metadata:kMDItemWhereFroms", bytes.baseAddress, data.count, 0, 0)
    }
  }
  if result != 0 { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
}

/**
 * One download's file and progress. The owner keeps this delegate until its completion is told.
 * It supplies the approved source address (the page's for a blob or data download), and passes a
 * temporary directory in tests. Nothing here opens the saved file.
 */
final class WindowDownload: NSObject, WKDownloadDelegate {
  /** Every download under way, kept until each is told how it ended, whichever window asked. */
  static var live: [ObjectIdentifier: WindowDownload] = [:]
  private let directory: URL
  private let source: URL
  private let redirectOK: (URL) -> Bool
  private let trusted: (URLAuthenticationChallenge) -> Bool
  private var destination: URL?
  private var progress: Progress?
  private var done: ((Result<URL, Error>) -> Void)?

  init(
    directory: URL? = nil, source: URL, redirectOK: @escaping (URL) -> Bool,
    trusted: @escaping (URLAuthenticationChallenge) -> Bool,
    done: @escaping (Result<URL, Error>) -> Void
  ) throws {
    self.directory = try directory ?? FileManager.default.url(
      for: .downloadsDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
    self.source = source
    self.redirectOK = redirectOK
    self.trusted = trusted
    self.done = done
    super.init()
  }

  // Attached by the window (PageWindow, `didBecome`) only after downloadVerdict said yes where it
  // was asked (3.7 policy). A redirect keeps to Pompom's exact origin; a challenge is answered with
  // the pin and nothing else, with no fallback to the system's trust.
  func download(
    _ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void
  ) {
    guard let url = request.url, redirectOK(url) else {
      decisionHandler(.cancel)
      return finish(.failure(URLError(.cancelled)))
    }
    decisionHandler(.allow)
  }

  func download(
    _ download: WKDownload, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    let space = challenge.protectionSpace
    guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = space.serverTrust, trusted(challenge)
    else { return completionHandler(.cancelAuthenticationChallenge, nil) }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }
  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse,
    suggestedFilename: String, completionHandler: @escaping (URL?) -> Void
  ) {
    guard destination == nil, done != nil else { return completionHandler(nil) }
    do {
      let file = try downloadDestination(suggested: suggestedFilename, directory: directory)
      destination = file
      let p = Progress(totalUnitCount: 1)
      p.kind = .file
      p.fileURL = file
      p.fileOperationKind = .downloading
      p.addChild(download.progress, withPendingUnitCount: 1)
      p.publish()
      progress = p
      completionHandler(file)
    } catch {
      completionHandler(nil)
      finish(.failure(error))
    }
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let destination else { return finish(.failure(CocoaError(.fileNoSuchFile))) }
    do {
      try markDownload(destination, source: source)
      finish(.success(destination))
    } catch {
      // A file that could not be marked as downloaded is not left to be opened unmarked (Codex
      // xhigh, finding 6): it is removed, and the window says the download did not finish.
      unmarkedDownloadRemoved(destination)
      finish(.failure(error))
    }
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    finish(.failure(error))
  }

  private func finish(_ result: Result<URL, Error>) {
    progress?.unpublish()
    progress = nil
    let tell = done
    done = nil
    tell?(result)
  }

  deinit { progress?.unpublish() }
}

/** Removes a downloaded file that could not be marked (Codex xhigh, 6): whether it is gone. */
@discardableResult
func unmarkedDownloadRemoved(_ file: URL) -> Bool {
  do {
    try FileManager.default.removeItem(at: file)
    return true
  } catch {
    if !FileManager.default.fileExists(atPath: file.path) { return true }
    // Not removable: at least no one may open it (Codex recheck, 6). Said as not gone.
    try? FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: file.path)
    return false
  }
}

// MARK: - End download files
