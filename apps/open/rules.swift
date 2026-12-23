// The window copy's rules as pure functions (docs/dock-step3-plan.md, "Steps"): plain inputs in, a
// verdict out, nothing else touched, so window-rules-swift.test.ts builds this file with a table
// of cases and runs every one. Compiled with main.swift into Open (packages/core/src/macapp/app.ts).
import Foundation
import CoreFoundation

/**
 * The writing aids macOS would otherwise turn on in the window, each turned off by a launch
 * argument (3.5, card 3): the argument domain wins over the user's own System Settings choice in
 * this program alone, and writes no file. Spelling correction, smart quotes and dashes, and text
 * replacement, with WebKit's own twins of each.
 */
let WRITING_AID_KEYS = [
  "NSAutomaticSpellingCorrectionEnabled",
  "NSAutomaticQuoteSubstitutionEnabled",
  "NSAutomaticDashSubstitutionEnabled",
  "NSAutomaticTextReplacementEnabled",
  "WebAutomaticSpellingCorrectionEnabled",
  "WebAutomaticQuoteSubstitutionEnabled",
  "WebAutomaticDashSubstitutionEnabled",
  "WebAutomaticTextReplacementEnabled",
]

/**
 * Whether `args` (without the program's own path) start the window copy: `--window` first, then
 * only the writing aids' `-Key NO` pairs, each at most once. Anything else is refused, so nothing a
 * caller adds reaches the copy's defaults (3.5).
 */
func windowLaunchOK(_ args: [String]) -> Bool {
  guard args.first == "--window", args.count % 2 == 1 else { return false }
  var seen = Set<String>()
  var i = 1
  while i < args.count {
    let key = args[i]
    guard key.hasPrefix("-"), WRITING_AID_KEYS.contains(String(key.dropFirst())),
      args[i + 1] == "NO", seen.insert(key).inserted
    else { return false }
    i += 2
  }
  return true
}

/** A tab's own id as a page gives it on its feed (server.ts TAB_ID): letters, digits, - and _. */
func tabIdOK(_ tab: String) -> Bool {
  let ok = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_".utf8)
  return (1...64).contains(tab.utf8.count) && tab.utf8.allSatisfy { ok.contains($0) }
}

/**
 * The name the window adds to WebKit's user agent, `PompomApp/<version>` (3.5), by which the page
 * knows its own window (apps/web/src/ownWindow.ts). A version with anything but letters, digits and
 * `.+-` in it, or none, is given as 0.
 */
func windowAgentName(_ version: String?) -> String {
  let ok = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.+-".utf8)
  guard let v = version, (1...64).contains(v.utf8.count), v.utf8.allSatisfy({ ok.contains($0) })
  else { return "PompomApp/0" }
  return "PompomApp/\(v)"
}

/** The zoom steps of View, Zoom In and Zoom Out (3.5), as Safari's, from half to three times. */
let ZOOM_STEPS: [Double] = [0.5, 0.75, 0.85, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3]

/** The next zoom step up or down from `now`, staying at the ends. */
func nextZoom(_ now: Double, up: Bool) -> Double {
  if up { return ZOOM_STEPS.first { $0 > now + 0.001 } ?? ZOOM_STEPS[ZOOM_STEPS.count - 1] }
  return ZOOM_STEPS.last { $0 < now - 0.001 } ?? ZOOM_STEPS[0]
}

// Only Pompom inside (docs/dock-step3-plan.md, 3.2, card 1): the verdicts for every navigation, new
// window, link and context menu item, and (3.4) every message from the page.

/** An address's origin as plain parts: the scheme and host in lower case, the port filled in. */
struct Origin: Equatable {
  let scheme: String
  let host: String
  let port: Int
  init(scheme: String, host: String, port: Int?) {
    self.scheme = scheme.lowercased()
    self.host = host.lowercased()
    self.port = port ?? (self.scheme == "https" ? 443 : self.scheme == "http" ? 80 : -1)
  }
}

/** Pompom's own: exactly the origin signed in to, over HTTPS (where the pin holds). */
func isOwn(_ o: Origin?, _ own: Origin) -> Bool {
  guard let o else { return false }
  return own.scheme == "https" && o == own
}

/** The schemes an outside link may open in the user's browser with; any other is refused. */
let BROWSER_SCHEMES: Set<String> = ["http", "https", "mailto"]

/** The schemes a frame inside the page may show besides Pompom's own (as step 2 built). */
let FRAME_LOCAL_SCHEMES: Set<String> = ["about", "blob", "data"]

/** What a window does with an address. */
enum Verdict: String {
  /** Load it here. */
  case allow
  /** Open it in the user's default browser, never in the window. */
  case browser
  /** Open it in a new Pompom window (3.3). */
  case newWindow = "new-window"
  /** Nothing. */
  case refuse
}

/** Where a request to show an address came from. */
enum Asked: String {
  /** WebKit's navigation decision for a frame of this window. */
  case navigation
  /** A page asked for a window of its own (`window.open`, `target=_blank`): `createWebViewWith`. */
  case newWindow = "new-window"
  /** The context menu's Open Link, chosen by the user. */
  case menuOpen = "menu-open"
  /** The context menu's Open Link in New Window, chosen by the user. */
  case menuNewWindow = "menu-new-window"
}

/**
 * The verdict for an address (3.2). `url` is nil when it has no origin of its own (about:, blob:,
 * data:); `scheme` is the address's scheme either way. `mainFrame` is whether the target is the
 * main frame; `fromOwnMain`, whether the asking frame is the main frame on Pompom's own origin;
 * `linkActivated`, WebKit's link activation; `authorised`, whether the user's act is at hand: a
 * fresh event not yet spent, or the context menu's own item. A verdict of browser or new window
 * spends the act (the caller does), so one act opens one thing.
 */
func navigationVerdict(
  asked: Asked, scheme rawScheme: String, url: Origin?, own: Origin, mainFrame: Bool,
  fromOwnMain: Bool, linkActivated: Bool, authorised: Bool
) -> Verdict {
  let scheme = rawScheme.lowercased()
  // A file on this Mac never loads, wherever it is asked (a file dropped on the page).
  if scheme == "file" { return .refuse }
  let ownAddress = isOwn(url, own) && scheme == "https"
  switch asked {
  case .navigation:
    if !mainFrame {
      // A frame inside the page: Pompom's own, or what has no address of its own; nothing else,
      // and never anything opened from there.
      return ownAddress || FRAME_LOCAL_SCHEMES.contains(scheme) ? .allow : .refuse
    }
    if ownAddress { return .allow }
    // The main frame never leaves Pompom. A link the user clicked in it opens in the browser;
    // a redirect, a script's navigation or anything asked from a frame inside is refused.
    if linkActivated, fromOwnMain, authorised, BROWSER_SCHEMES.contains(scheme) { return .browser }
    return .refuse
  case .newWindow:
    // Every window a page opens: Pompom's own address only, from the main frame, by the user's
    // act. An outside address is never opened from here, whatever input came before (Codex): the
    // page's link handlers send `open-link` instead.
    return ownAddress && fromOwnMain && authorised ? .newWindow : .refuse
  case .menuOpen:
    // Only the main frame's own navigation, asked by Pompom's main frame: a frame's script cannot
    // take the user's menu choice for an address of its own (Fable, 1).
    guard authorised, mainFrame, fromOwnMain else { return .refuse }
    if ownAddress { return .allow }
    return BROWSER_SCHEMES.contains(scheme) ? .browser : .refuse
  case .menuNewWindow:
    return authorised && mainFrame && fromOwnMain && ownAddress ? .newWindow : .refuse
  }
}

/**
 * The context menu's choice, taken for a navigation or a new window (Fable, 1): only the item
 * chosen at most FRESH_SECONDS ago, and only for exactly the link the menu was opened on, as the
 * copy's own content world found it under the right-click (MENU_LINK_JS). Anything else leaves the
 * choice untaken, so another frame's navigation in that second neither gets it nor uses it up.
 */
func menuActFor(chosen: Asked?, link: String?, age: TimeInterval, url: String) -> Asked? {
  guard let chosen, let link, !link.isEmpty, link == url, age >= 0, age <= FRESH_SECONDS else {
    return nil
  }
  return chosen
}

/**
 * The body run in the copy's own content world as the context menu opens, with `x` and `y` (the
 * right-click, in the page's CSS pixels): the address of the link under it, or "". A point over a
 * frame inside the page finds the frame's element, not a link in it, so the menu's Open Link works
 * only on the main frame's own links.
 */
let MENU_LINK_JS = """
  const at = document.elementFromPoint(x, y);
  if (!at || typeof at.closest !== "function") return "";
  const a = at.closest("a[href]");
  return a && typeof a.href === "string" ? a.href : "";
  """

/**
 * An outside link's address from the page's own click handler (`open-link`, 3.2 and 3.4): opened in
 * the browser only for http, https and mailto, and only on the user's act, once.
 */
func openLinkVerdict(scheme: String, authorised: Bool) -> Verdict {
  authorised && BROWSER_SCHEMES.contains(scheme.lowercased()) ? .browser : .refuse
}

/** How long the user's act counts for: a second. */
let FRESH_SECONDS = 1.0

/**
 * The body run in the copy's own content world when a page asks to open an outside address
 * (Codex xhigh, finding 3), with `url`, `editor`, `key`, `x` and `y` as its arguments: what the
 * user's act was on. "link": the element under the click (or focused, for a key) is a link whose
 * address is exactly `url`. "note", only with `editor`: the note's text or its link cards, whose
 * links core resolves in the page and whose addresses are not on screen, so the server is asked
 * whether that note links to `url` (3.2, option b). "": neither. Nothing of the page's own scripts
 * runs here: they cannot change what this world's DOM calls answer.
 */
let LINK_HIT_JS = """
  const at = key ? document.activeElement : document.elementFromPoint(x, y);
  if (!at || typeof at.closest !== "function") return "";
  const a = at.closest("a[href]");
  if (a) return a.href === url ? "link" : "";
  return editor === true && at.closest(".cm-content, .cm-tooltip") !== null ? "note" : "";
  """

/** What the user's act was on, as LINK_HIT_JS says. */
enum LinkHit: String {
  /** A link to exactly the address: it opens. */
  case link
  /** The note's text: it opens only once the server says that note links to it. */
  case note
}

/** How long a window waits for the server's `open-link-ok` after a click in its note's text. */
let LINK_ASK_SECONDS = 5.0

/** The longest address a window asks the server about, in UTF-16 units as frames.ts counts. */
let LINK_MOST_UTF16 = 4096

/**
 * The server's `open-link-ok`, checked: exactly a window this copy could have numbered, an address
 * of at most LINK_MOST_UTF16, and the number of the ask it answers.
 */
func linkOKAnswer(_ fields: [String: Any]) -> (window: Int, url: String, ask: Int)? {
  func whole(_ key: String) -> Int? {
    guard let n = fields[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    guard d.isFinite, d == d.rounded(), d >= 1, d <= 9_007_199_254_740_991 else { return nil }
    return Int(d)
  }
  guard Set(fields.keys) == ["window", "url", "ask"],
    let window = whole("window"), window <= MOST_WINDOW_ID, let ask = whole("ask"),
    let url = fields["url"] as? String, !url.isEmpty, url.utf16.count <= LINK_MOST_UTF16
  else { return nil }
  return (window, url, ask)
}

/** macOS's key codes for Return, Enter (the keypad's) and Space: the keys that follow a link. */
let LINK_KEYS: Set<Int> = [36, 76, 49]

/**
 * Whether an event the copy's own monitor recorded is the user's act (3.2, "fresh event"): a
 * mouse-down, or a key-down of Return, Enter or Space, at most a second old, not yet spent, in the
 * window asking. A scroll, a mouse move, a letter typed or an old click says nothing.
 */
func freshEventOK(
  type: String, keyCode: Int?, age: Double, spent: Bool, sameWindow: Bool,
  within: Double = FRESH_SECONDS
) -> Bool {
  guard !spent, sameWindow, age >= 0, age <= within else { return false }
  switch type {
  case "mouse-down": return true
  case "key-down": return keyCode.map { LINK_KEYS.contains($0) } ?? false
  default: return false
  }
}

/**
 * The context menu's items kept (3.2): what stays on this Mac or is the user's own act on
 * Pompom, by WebKit's item identifiers. Anything else is taken out, so an item a new macOS adds
 * stays out until it is listed here: Search with Google, Translate, Look Up, Share, Download Linked
 * File, Writing Tools, Speech and the rest.
 */
let MENU_KEPT: Set<String> = [
  "WKMenuItemIdentifierCopy",
  "WKMenuItemIdentifierPaste",
  "WKMenuItemIdentifierOpenLink",
  "WKMenuItemIdentifierOpenLinkInNewWindow",
  "WKMenuItemIdentifierCopyLink",
  "WKMenuItemIdentifierSpellingMenu",
  // Inside the Spelling menu.
  "WKMenuItemIdentifierShowSpellingPanel",
  "WKMenuItemIdentifierCheckSpelling",
  "WKMenuItemIdentifierCheckSpellingWhileTyping",
  "WKMenuItemIdentifierCheckGrammarWithSpelling",
]

/** The standard actions an item WebKit gives no identifier may keep: Cut, Copy and Paste. */
let MENU_KEPT_ACTIONS: Set<String> = ["cut:", "copy:", "paste:"]

/** Whether a context menu item stays: by its identifier, or with none, by its standard action. */
func menuItemKept(identifier: String?, action: String?) -> Bool {
  if let identifier, !identifier.isEmpty { return MENU_KEPT.contains(identifier) }
  return action.map { MENU_KEPT_ACTIONS.contains($0) } ?? false
}

/** The kinds of message the page may send the window (3.4). */
let MESSAGE_KINDS: Set<String> = ["print", "title", "signed-out", "tab", "open-link"]

/** The largest message, in bytes of its JSON: a path or an address with room to spare. */
let MESSAGE_MOST_BYTES = 8192

/**
 * Whether a message from the page is taken (3.4): from the main frame only, on Pompom's own origin,
 * of a kind named, within the size limit. A clipped page's frame, another origin, an unknown kind
 * or an oversized body is dropped.
 */
func messageAllowed(mainFrame: Bool, origin: Origin?, own: Origin, kind: String?, bytes: Int)
  -> Bool
{
  guard mainFrame, isOwn(origin, own), let kind, MESSAGE_KINDS.contains(kind) else { return false }
  return bytes >= 0 && bytes <= MESSAGE_MOST_BYTES
}

struct WindowRect: Equatable {
  var x: Double
  var y: Double
  var width: Double
  var height: Double
}

struct WindowScreen {
  let id: String
  let frame: WindowRect
}

struct KeptWindowState: Equatable {
  let frame: WindowRect
  let zoom: Double
  let screen: String?

  var fields: [String: Any] {
    var out: [String: Any] = [
      "x": frame.x, "y": frame.y, "width": frame.width, "height": frame.height, "zoom": zoom,
    ]
    if let screen { out["screen"] = screen }
    return out
  }
}

/** The same strict shape as helper/window-state.ts, including JSON booleans never being numbers. */
func keptWindowState(_ value: Any?) -> KeptWindowState? {
  guard let fields = value as? [String: Any],
    Set(fields.keys).isSubset(of: ["x", "y", "width", "height", "zoom", "screen"])
  else { return nil }
  func number(_ key: String, whole: Bool = false) -> Double? {
    guard let n = fields[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    guard d.isFinite, !whole || (d == d.rounded() && abs(d) <= 9_007_199_254_740_991)
    else { return nil }
    return d
  }
  guard let x = number("x", whole: true), let y = number("y", whole: true),
    let width = number("width", whole: true), width > 0,
    let height = number("height", whole: true), height > 0,
    let zoom = number("zoom"), (0.5...3).contains(zoom)
  else { return nil }
  var screen: String?
  if let value = fields["screen"] {
    guard let s = value as? String, (1...128).contains(s.utf16.count) else { return nil }
    screen = s
  }
  return KeptWindowState(
    frame: WindowRect(x: x, y: y, width: width, height: height), zoom: zoom, screen: screen)
}

func keptWindowStates(_ fields: [String: Any]) -> [Int: KeptWindowState]? {
  guard Set(fields.keys) == ["version", "slots"],
    let version = fields["version"] as? NSNumber,
    CFGetTypeID(version) != CFBooleanGetTypeID(), version.doubleValue == 1,
    let slots = fields["slots"] as? [String: Any],
    Set(slots.keys).isSubset(of: ["0", "1", "2"])
  else { return nil }
  var out: [Int: KeptWindowState] = [:]
  for (key, value) in slots {
    guard let state = keptWindowState(value), let slot = Int(key) else { return nil }
    out[slot] = state
  }
  return out
}

/** A missing display centres on the main one; an unnamed frame uses the screen it overlaps most. */
func keptWindowPlacement(_ state: KeptWindowState, screens: [WindowScreen], main: Int) ->
  (frame: WindowRect, screen: Int)?
{
  guard !screens.isEmpty else { return nil }
  let fallback = screens.indices.contains(main) ? main : 0
  var chosen = state.screen.flatMap { id in screens.firstIndex { $0.id == id } }
  if state.screen == nil {
    var area = 0.0
    for (i, s) in screens.enumerated() {
      let overlap = max(0, min(state.frame.x + state.frame.width, s.frame.x + s.frame.width)
        - max(state.frame.x, s.frame.x))
        * max(0, min(state.frame.y + state.frame.height, s.frame.y + s.frame.height)
          - max(state.frame.y, s.frame.y))
      if overlap > area { chosen = i; area = overlap }
    }
  }
  let screen = chosen ?? fallback
  let bounds = screens[screen].frame
  let width = min(state.frame.width, bounds.width)
  let height = min(state.frame.height, bounds.height)
  let x = chosen == nil ? bounds.x + (bounds.width - width) / 2 : state.frame.x
  let y = chosen == nil ? bounds.y + (bounds.height - height) / 2 : state.frame.y
  return (WindowRect(
    x: min(max(x, bounds.x), bounds.x + bounds.width - width),
    y: min(max(y, bounds.y), bounds.y + bounds.height - height), width: width, height: height), screen)
}

/** Full screen's temporary frame must never replace the ordinary window's place. */
func windowFrameToKeep(_ current: WindowRect, previous: WindowRect?, fullScreen: Bool) -> WindowRect {
  return fullScreen ? previous ?? current : current
}

/** Coalesces changes on the copy's monotonic clock; a close keeps the last value without waiting. */
struct WindowStateReports {
  private var last: Double?
  private(set) var pending: KeptWindowState?

  init() {}

  mutating func changed(_ state: KeptWindowState) { pending = state }

  func delay(_ now: Double) -> Double { max(0, (last ?? -Double.infinity) + 1 - now) }

  mutating func take(_ now: Double, closing: Bool = false) -> KeptWindowState? {
    guard let state = pending, closing || delay(now) == 0 else { return nil }
    pending = nil
    last = now
    return state
  }
}

/** Keep a UTF-8 limit without cutting a character's bytes. */
private func downloadPrefix(_ text: String, bytes: Int) -> String {
  var result = ""
  var remaining = bytes
  for scalar in text.unicodeScalars {
    let part = String(scalar)
    if part.utf8.count > remaining { break }
    result += part
    remaining -= part.utf8.count
  }
  return result
}

/** Compressed tar files keep both suffixes; other names keep their final extension. */
private func downloadParts(_ name: String) -> (stem: String, ext: String) {
  for ext in [".tar.gz", ".tar.bz2", ".tar.xz", ".tar.zst"] {
    if name.lowercased().hasSuffix(ext), name.count > ext.count {
      return (String(name.dropLast(ext.count)), String(name.suffix(ext.count)))
    }
  }
  guard let dot = name.lastIndex(of: "."), dot != name.startIndex,
    name.index(after: dot) != name.endIndex
  else { return (name, "") }
  return (String(name[..<dot]), String(name[dot...]))
}

/** Leave space for the extension and collision number within the filesystem's byte limit. */
private func fittedDownloadName(_ name: String, suffix: String = "") -> String {
  let parts = downloadParts(name)
  // An extension alone can exceed the limit: shorten it only then, leaving a byte for the stem.
  let ext = downloadPrefix(parts.ext, bytes: 254 - suffix.utf8.count)
  let room = 255 - ext.utf8.count - suffix.utf8.count
  let stem = downloadPrefix(parts.stem, bytes: room)
  return (stem.isEmpty ? downloadPrefix("Download", bytes: room) : stem) + suffix + ext
}

/** A suggested name is untrusted text, never a path or a hidden file (3.7). */
func downloadName(suggested: String) -> String {
  let last = suggested.replacingOccurrences(of: "\\", with: "/")
    .components(separatedBy: "/").last ?? ""
  let clean = String(String.UnicodeScalarView(last.unicodeScalars.filter {
    !CharacterSet.controlCharacters.contains($0)
  })).replacingOccurrences(of: "..", with: "")
  let visible = String(clean.drop(while: { $0 == "." }))
  return fittedDownloadName(visible.isEmpty ? "Download" : visible)
}

/** Safari's numbering, starting at 2, with the number before the extension (3.7). */
func uniqueName(_ name: String, taken: (String) -> Bool) -> String {
  let clean = downloadName(suggested: name)
  var candidate = clean
  var number = 2
  while taken(candidate) {
    candidate = fittedDownloadName(clean, suffix: " \(number)")
    number += 1
  }
  return candidate
}

// Who may download (3.7, with 3.2's rules): only Pompom's own, on the user's act, judged where it
// is asked, never by the download's own frame (macOS 14 has no originatingFrame).

/** What asked for a download. */
enum DownloadAsked: String {
  /** An answer the window cannot show, or one sent as an attachment (`navigationResponse`). */
  case response
  /** A link with `download` asked by the page (`navigationAction.shouldPerformDownload`). */
  case action
}

/**
 * How long a download the page asks for (`a.download`) may follow the user's act: the
 * handover sheet checks its file with the server before it saves (HandoverSheet.tsx), so a second
 * is too short on a busy Mac. An answer turned into a download keeps 3.2's second.
 */
let DOWNLOAD_ACT_SECONDS = 5.0

/**
 * Whether a download goes ahead (3.7). An answer: the main frame's, from Pompom's exact origin over
 * HTTPS, on the user's act (a new window's first answer carries the act that opened it). A page's
 * `download` link: asked by the main frame on Pompom's own origin, on the user's act, for
 * Pompom's own address or a `blob:` or `data:` one the page made (no origin of its own: the asking
 * frame is what is judged). A file on this Mac, another origin or a frame inside never downloads.
 */
func downloadVerdict(
  asked: DownloadAsked, scheme rawScheme: String, url: Origin?, own: Origin, mainFrame: Bool,
  fromOwnMain: Bool, authorised: Bool
) -> Bool {
  let scheme = rawScheme.lowercased()
  guard authorised, scheme != "file" else { return false }
  let ownAddress = isOwn(url, own) && scheme == "https"
  switch asked {
  case .response:
    // `fromOwnMain`: the navigation it answers was asked by Pompom's own main frame (Codex xhigh,
    // finding 4: a frame inside may navigate the main frame, never download through it).
    return mainFrame && fromOwnMain && ownAddress
  case .action:
    return fromOwnMain && (ownAddress || scheme == "blob" || scheme == "data")
  }
}

/** A download's redirect keeps to Pompom's exact origin over HTTPS (3.7). */
func downloadRedirectOK(scheme: String, url: Origin?, own: Origin) -> Bool {
  scheme.lowercased() == "https" && isOwn(url, own)
}

/** Whether an answer is a download: one WebKit cannot show, or one the server sent as an attachment. */
func answerIsDownload(canShow: Bool, disposition: String?) -> Bool {
  if !canShow { return true }
  guard let d = disposition else { return false }
  let kind = d.split(separator: ";", maxSplits: 1).first.map {
    $0.trimmingCharacters(in: .whitespaces).lowercased()
  }
  return kind == "attachment"
}

/** The /file/ key and any credentials belong to the request, never to a saved file (3.7). */
func provenanceAddress(_ url: URL) -> String {
  guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return "" }
  parts.user = nil
  parts.password = nil
  parts.query = nil
  parts.fragment = nil
  return parts.string ?? ""
}

// MARK: - More windows and their titles (docs/dock-step3-plan.md, 3.3)

/** The title of every window unless the server answers a note's own. */
let WINDOW_TITLE = "Pompom"
let TITLE_MOST_CHARS = 200
/** The most windows a copy numbers in its life, and the longest note path a page may name. */
let MOST_WINDOW_ID = 1_000_000
let TITLE_PATH_MOST = 1024

/** A window's title as its server sent it: the window, the words, and the revision it was made under. */
struct TitleAnswer: Equatable {
  let window: Int
  let title: String
  let revision: Int
}

/**
 * The server's `title` request, checked: exactly these fields, a window this copy could have
 * numbered, a revision, and a title of at most TITLE_MOST_CHARS with no control characters (macOS
 * shows it in the Dock and Window menus as is).
 */
func titleAnswer(_ fields: [String: Any]) -> TitleAnswer? {
  guard Set(fields.keys) == ["window", "title", "revision"] else { return nil }
  func whole(_ key: String) -> Int? {
    guard let n = fields[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    let d = n.doubleValue
    guard d.isFinite, d == d.rounded(), abs(d) <= 9_007_199_254_740_991 else { return nil }
    return Int(d)
  }
  guard let window = whole("window"), (1...MOST_WINDOW_ID).contains(window),
    let revision = whole("revision"), revision >= 1,
    let title = fields["title"] as? String, !title.isEmpty, title.count <= TITLE_MOST_CHARS,
    !title.unicodeScalars.contains(where: {
      CharacterSet.controlCharacters.contains($0) || $0 == "\u{2028}" || $0 == "\u{2029}"
    })
  else { return nil }
  return TitleAnswer(window: window, title: title, revision: revision)
}

/** Whether an answer is newer than the one a window shows: an older one, delayed, is dropped. */
func titleNewer(_ revision: Int, than shown: Int?) -> Bool {
  guard let shown else { return true }
  return revision > shown
}

/** The note path a page names for its window's title: a string within the limit, else none. */
func titlePath(_ value: Any?) -> String? {
  guard let s = value as? String, s.utf16.count <= TITLE_PATH_MOST, !s.contains("\u{0}") else {
    return nil
  }
  return s
}

/** The window-state slot a new window takes: the lowest of 0, 1 and 2 not in use, else none (3.8). */
func freeSlot(taken: Set<Int>) -> Int? {
  (0...2).first { !taken.contains($0) }
}

/**
 * What every window's page says about unsaved words, added up (3.3): unknown when any page did not
 * answer; otherwise the notes holding them, and whether all of them are kept to be offered again.
 */
func unsavedTotal(_ answers: [(count: Int?, kept: Bool)]) -> (count: Int?, kept: Bool) {
  var total = 0
  var kept = true
  for a in answers {
    guard let n = a.count else { return (nil, false) }
    if n > 0 {
      total += n
      kept = kept && a.kept
    }
  }
  return (min(total, 1000), total == 0 ? true : kept)
}

/** What closing one window does (3.3): kept with its page when it is the last, else let go. */
enum CloseVerdict: String {
  /** The last window: hidden, its page kept, so a Dock click brings it back (as built in 2.5). */
  case keep
  /** Let go at once: its page says nothing is unsaved, or the user already said so. */
  case close
  /** Its page has words that may not be kept, or did not answer: the user is asked first. */
  case ask
}

func closeVerdict(others: Int, approved: Bool, count: Int?) -> CloseVerdict {
  if approved { return .close }
  if others == 0 { return .keep }
  return count == 0 ? .close : .ask
}

// MARK: - Print (docs/dock-step3-plan.md, 3.6)

/** What a page's `print` message asks for. */
enum PrintWhat: String {
  /** The page as it is, with its print rules (a note's print copy). */
  case page
  /** The Graph's printout, taken once from the page and printed in a page of its own. */
  case graph
}

/** A `print` message's `what`: none for the page, "graph" for the Graph; anything else is dropped. */
func printWhat(_ value: Any?) -> PrintWhat? {
  guard let value else { return .page }
  return (value as? String) == "graph" ? .graph : nil
}

/**
 * WebKit's printOperation prints everything about 6.6% larger than its size (measured 18 November
 * 2026, step 3's print spike: a 100 mm box printed 106.6 mm); at this scale a page prints at its
 * own size, as a browser prints it.
 */
let PRINT_SCALE = 0.9375

/** The class the Graph's printout draws its sheets smaller under (core's WEBKIT_PRINT_CLASS). */
let WEBKIT_PRINT_CLASS = "pompom-webkit-print"

/** The largest printout taken from a page: a big vault's Graph with its list, with room to spare. */
let PRINTOUT_MOST_BYTES = 64 * 1024 * 1024

/**
 * The Graph's printout marked for WebKit's print (3.6): the class put first on its `<html>` tag,
 * so it wins over any later class. Nil for anything that is not a whole page (no doctype, no
 * `<html>` tag) or is past the size limit: nothing is printed then.
 */
func markedForWebKitPrint(_ html: String) -> String? {
  guard html.utf8.count <= PRINTOUT_MOST_BYTES,
    html.prefix(15).lowercased() == "<!doctype html>",
    let tag = html.range(of: "<html", options: [.caseInsensitive])
  else { return nil }
  let after = html[tag.upperBound...].first
  guard after == " " || after == ">" || after == "\n" else { return nil }
  return html.replacingCharacters(in: tag, with: "<html class=\"\(WEBKIT_PRINT_CLASS)\"")
}

// MARK: - Crashes (docs/dock-step3-plan.md, 3.9)

/** A page that ends twice within this many seconds is not reloaded again by itself. */
let PAGE_ENDS_SECONDS = 60.0

/** What a window does when its page's process ends. */
enum PageEndVerdict: String {
  /** Reload at the same address: the page's own recovery offers unsaved words. */
  case reload
  /** Show "Pompom's page stopped. Reload to try again." with a Reload button. */
  case line
}

/** `ends`: the uptimes this page ended at, this one last. Twice in 60 seconds shows the line. */
func pageEndVerdict(ends: [Double], now: Double) -> PageEndVerdict {
  let recent = ends.filter { now - $0 >= 0 && now - $0 <= PAGE_ENDS_SECONDS }
  return recent.count >= 2 ? .line : .reload
}

/** How long the window waits, after telling its server its page was signed out, for a sign-in. */
let SIGN_IN_AGAIN_SECONDS = 15.0

/** The window's words while its page is signed out (3.9). */
let SIGNING_IN_AGAIN = "Signing in again…"
let SIGNED_OUT_LINE = "This window was signed out."
let PAGE_STOPPED_LINE = "Pompom's page stopped. Reload to try again."
/**
 * A window kept by a copy retired at its hello (docs/dock-steps4-6-plan.md, 4.6): it can no longer
 * save, and the next window offers back what was not saved.
 */
let RETIRED_LINE = "Pompom was updated. Close this window to carry on: words not saved are offered again."

/** A drop on the tile with no server to take it within its wait (docs/dock-steps4-6-plan.md, 4.5). */
let NOT_RUNNING_LINE = "Pompom is not running. Start it, then drop the file again."
/**
 * Files dropped with no live channel kept for it, at most, the whole drop for STAGE_ANSWER_SECONDS
 * from when it came, never each file in turn (4.5, Claude's review).
 */
let MOST_HELD_DROPS = 8
/** How long the copy's own line stays when it has no page to sit on (4.5). */
let OWN_LINE_SECONDS = 10.0

/** What the copy does with a drop's tally (4.4, 4.5). */
enum DropSay: String { case event, ownLine = "own-line", nothing }

/**
 * A drop's tally told on the channel when a page of Pompom's is open on a live one; with none, the
 * copy's own line when no server took a file, else nothing (the server never saw the drop).
 */
func dropSay(_ fields: [String: Any], live: Bool) -> DropSay {
  if live { return .event }
  return fields["refused"] as? String == "no-server" ? .ownLine : .nothing
}
