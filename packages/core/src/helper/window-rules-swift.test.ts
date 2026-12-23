// The window copy's rules (apps/open/rules.swift, docs/dock-step3-plan.md "Steps"), built alone with
// a driver made from the tables below and run once: each case is one line the driver prints, ok or
// not. Every security rule of 3.2 and 3.4 has its rows here, so each fails without its rule. On a
// Mac with Apple's command-line tools only, as window-jobs-swift.test.ts.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const canBuild = process.platform === "darwin" && existsSync("/usr/bin/swiftc");
const OPEN = join(import.meta.dirname, "../../../../apps/open");
const RULES = join(OPEN, "rules.swift");

/** One case: its name, a Swift expression, and the value it must give, as Swift prints it. */
type Case = [name: string, expr: string, expected: string];

const OWN = `Origin(scheme: "https", host: "pompom.localhost", port: 4747)`;
const at = (scheme: string, host: string, port?: number) =>
  `Origin(scheme: "${scheme}", host: "${host}", port: ${port ?? "nil"})`;
/** A navigation verdict, with what the user's act and the frames were. */
const verdict = (
  asked: string,
  scheme: string,
  url: string,
  o: { main?: boolean; fromOwnMain?: boolean; link?: boolean; act?: boolean } = {},
) =>
  `navigationVerdict(asked: .${asked}, scheme: "${scheme}", url: ${url}, own: ${OWN}, mainFrame: ${o.main ?? true}, fromOwnMain: ${o.fromOwnMain ?? true}, linkActivated: ${o.link ?? false}, authorised: ${o.act ?? false}).rawValue`;
const own = at("https", "pompom.localhost", 4747);
const web = at("https", "example.com");

const NAVIGATION: Case[] = [
  // The main frame stays on Pompom's exact origin.
  ["own address, scripted, in the main frame", verdict("navigation", "https", own), "allow"],
  [
    "own address in another case",
    verdict("navigation", "HTTPS", at("https", "Pompom.Localhost", 4747)),
    "allow",
  ],
  [
    "another port",
    verdict("navigation", "https", at("https", "pompom.localhost", 4748), {
      link: true,
      act: true,
    }),
    "browser",
  ],
  [
    "another port, scripted",
    verdict("navigation", "https", at("https", "pompom.localhost", 4748)),
    "refuse",
  ],
  [
    "plain http to the same host and port",
    verdict("navigation", "http", at("http", "pompom.localhost", 4747)),
    "refuse",
  ],
  // An outside link the user clicked in the main frame opens in the browser.
  ["a web link clicked", verdict("navigation", "https", web, { link: true, act: true }), "browser"],
  [
    "a web link with no fresh act (stale, spent, or letters typed)",
    verdict("navigation", "https", web, { link: true }),
    "refuse",
  ],
  [
    "a redirect or a script's navigation outside",
    verdict("navigation", "https", web, { act: true }),
    "refuse",
  ],
  [
    "a link clicked inside a clip's frame",
    verdict("navigation", "https", web, { link: true, act: true, fromOwnMain: false }),
    "refuse",
  ],
  [
    "a mailto link clicked",
    verdict("navigation", "mailto", "nil", { link: true, act: true }),
    "browser",
  ],
  [
    "a clip's custom link clicked",
    verdict("navigation", "zotero", "nil", { link: true, act: true }),
    "refuse",
  ],
  [
    "javascript: in the main frame",
    verdict("navigation", "javascript", "nil", { link: true, act: true }),
    "refuse",
  ],
  ["data: in the main frame", verdict("navigation", "data", "nil", { act: true }), "refuse"],
  ["blob: in the main frame", verdict("navigation", "blob", "nil"), "refuse"],
  // file: never, anywhere.
  [
    "file: in the main frame, clicked",
    verdict("navigation", "file", "nil", { link: true, act: true }),
    "refuse",
  ],
  ["file: in a frame", verdict("navigation", "file", "nil", { main: false }), "refuse"],
  ["file: asked for a new window", verdict("newWindow", "file", "nil", { act: true }), "refuse"],
  ["file: from the menu", verdict("menuOpen", "file", "nil", { act: true }), "refuse"],
  // Frames inside the page.
  ["a frame of Pompom's own", verdict("navigation", "https", own, { main: false }), "allow"],
  ["a frame of about:", verdict("navigation", "about", "nil", { main: false }), "allow"],
  ["a frame of blob:", verdict("navigation", "blob", "nil", { main: false }), "allow"],
  ["a frame of data:", verdict("navigation", "data", "nil", { main: false }), "allow"],
  [
    "a frame of the web, even clicked",
    verdict("navigation", "https", web, { main: false, link: true, act: true }),
    "refuse",
  ],
  // Every window a page opens.
  [
    "window.open of Pompom's own, on the user's act",
    verdict("newWindow", "https", own, { act: true }),
    "new-window",
  ],
  ["window.open of Pompom's own with no act", verdict("newWindow", "https", own), "refuse"],
  [
    "window.open of Pompom's own from a frame inside",
    verdict("newWindow", "https", own, { act: true, fromOwnMain: false }),
    "refuse",
  ],
  [
    "window.open of the web, even on a click",
    verdict("newWindow", "https", web, { act: true, link: true }),
    "refuse",
  ],
  ["window.open of mailto", verdict("newWindow", "mailto", "nil", { act: true }), "refuse"],
  // The context menu's own items, chosen by the user.
  ["Open Link on a web link", verdict("menuOpen", "https", web, { act: true }), "browser"],
  ["Open Link on Pompom's own", verdict("menuOpen", "https", own, { act: true }), "allow"],
  ["Open Link on a custom link", verdict("menuOpen", "zotero", "nil", { act: true }), "refuse"],
  ["Open Link without the menu's act", verdict("menuOpen", "https", web), "refuse"],
  [
    "Open Link in New Window on Pompom's own",
    verdict("menuNewWindow", "https", own, { act: true }),
    "new-window",
  ],
  [
    "Open Link in New Window on a web link",
    verdict("menuNewWindow", "https", web, { act: true }),
    "refuse",
  ],
  // The menu's choice is for the main frame's own navigation, asked by Pompom's main frame: a
  // frame's script cannot take it (Fable, 1).
  [
    "Open Link's choice for a frame inside the page",
    verdict("menuOpen", "https", web, { act: true, main: false }),
    "refuse",
  ],
  [
    "Open Link's choice for a navigation a frame asked",
    verdict("menuOpen", "https", web, { act: true, fromOwnMain: false }),
    "refuse",
  ],
  [
    "Open Link in New Window's choice for a window a frame asked",
    verdict("menuNewWindow", "https", own, { act: true, fromOwnMain: false }),
    "refuse",
  ],
];

// The menu's choice is taken only for the link it was opened on, within a second (Fable, 1).
const menuAct = (o: { chosen?: string; link?: string | null; age?: number; url?: string }) =>
  `(menuActFor(chosen: ${o.chosen ?? ".menuOpen"}, link: ${o.link === null ? "nil" : `"${o.link ?? "https://example.com/a"}"`}, age: ${o.age ?? 0.2}, url: "${o.url ?? "https://example.com/a"}")?.rawValue ?? "none")`;
const MENU_ACT: Case[] = [
  ["the link the menu was opened on", menuAct({}), "menu-open"],
  ["Open Link in New Window on it", menuAct({ chosen: ".menuNewWindow" }), "menu-new-window"],
  ["another address in that second", menuAct({ url: "https://outside.example/?x" }), "none"],
  ["no link under the right-click", menuAct({ link: null }), "none"],
  ["an empty link", menuAct({ link: "" }), "none"],
  ["no item chosen", menuAct({ chosen: "nil" }), "none"],
  ["chosen more than a second ago", menuAct({ age: 1.5 }), "none"],
  ["an age from the future", menuAct({ age: -1 }), "none"],
];

const LINKS: Case[] = [
  [
    "open-link https on the act",
    `openLinkVerdict(scheme: "https", authorised: true).rawValue`,
    "browser",
  ],
  [
    "open-link http on the act",
    `openLinkVerdict(scheme: "HTTP", authorised: true).rawValue`,
    "browser",
  ],
  [
    "open-link mailto on the act",
    `openLinkVerdict(scheme: "mailto", authorised: true).rawValue`,
    "browser",
  ],
  [
    "open-link with no act",
    `openLinkVerdict(scheme: "https", authorised: false).rawValue`,
    "refuse",
  ],
  ["open-link of file:", `openLinkVerdict(scheme: "file", authorised: true).rawValue`, "refuse"],
  [
    "open-link of a custom scheme",
    `openLinkVerdict(scheme: "x-apple-reminder", authorised: true).rawValue`,
    "refuse",
  ],
  [
    "open-link of javascript:",
    `openLinkVerdict(scheme: "javascript", authorised: true).rawValue`,
    "refuse",
  ],
];

const fresh = (type: string, keyCode: string, age: number, spent = false, same = true) =>
  `freshEventOK(type: "${type}", keyCode: ${keyCode}, age: ${age}, spent: ${spent}, sameWindow: ${same})`;
const FRESH: Case[] = [
  ["a mouse-down just now", fresh("mouse-down", "nil", 0.1), "true"],
  ["a mouse-down a second old", fresh("mouse-down", "nil", 1), "true"],
  ["a stale mouse-down", fresh("mouse-down", "nil", 1.2), "false"],
  [
    "a mouse-down already spent (a second open on one event)",
    fresh("mouse-down", "nil", 0.1, true),
    "false",
  ],
  ["a mouse-down in another window", fresh("mouse-down", "nil", 0.1, false, false), "false"],
  ["Return", fresh("key-down", "36", 0.1), "true"],
  ["the keypad's Enter", fresh("key-down", "76", 0.1), "true"],
  ["Space", fresh("key-down", "49", 0.1), "true"],
  ["a letter typed", fresh("key-down", "0", 0.1), "false"],
  ["a key with no code", fresh("key-down", "nil", 0.1), "false"],
  ["a scroll", fresh("scroll", "nil", 0.1), "false"],
  ["a mouse move", fresh("mouse-moved", "nil", 0.1), "false"],
  ["an event from the future", fresh("mouse-down", "nil", -0.5), "false"],
];

const kept = (id: string, action = "nil") => `menuItemKept(identifier: ${id}, action: ${action})`;
/** Today's identifiers (macOS 26's WebKit), each with whether it stays. */
const IDENTIFIERS: [string, boolean][] = [
  ["Copy", true],
  ["Paste", true],
  ["OpenLink", true],
  ["OpenLinkInNewWindow", true],
  ["CopyLink", true],
  ["SpellingMenu", true],
  ["ShowSpellingPanel", true],
  ["CheckSpelling", true],
  ["CheckSpellingWhileTyping", true],
  ["CheckGrammarWithSpelling", true],
  ...[
    "AddHighlightToCurrentQuickNote",
    "AddHighlightToNewQuickNote",
    "CopyImage",
    "CopyLinkWithHighlight",
    "CopyMediaLink",
    "CopySubject",
    "DownloadImage",
    "DownloadLinkedFile",
    "DownloadMedia",
    "GoBack",
    "GoForward",
    "InspectElement",
    "LookUp",
    "OpenFrameInNewWindow",
    "OpenImageInNewWindow",
    "OpenMediaInNewWindow",
    "PauseAllAnimations",
    "PauseAnimation",
    "PlayAllAnimations",
    "PlayAnimation",
    "Proofread",
    "Reload",
    "RevealImage",
    "Rewrite",
    "SearchWeb",
    "ShareMenu",
    "ShowHideMediaControls",
    "ShowHideMediaStats",
    "SpeechMenu",
    "Summarize",
    "ToggleEnhancedFullScreen",
    "ToggleFullScreen",
    "ToggleVideoViewer",
    "Translate",
    "WritingTools",
  ].map((id): [string, boolean] => [id, false]),
];
const MENU: Case[] = [
  ...IDENTIFIERS.map(
    ([id, stays]): Case => [`the menu's ${id}`, kept(`"WKMenuItemIdentifier${id}"`), String(stays)],
  ),
  ["an identifier a new macOS adds", kept(`"WKMenuItemIdentifierAskSiri"`), "false"],
  ["Cut with no identifier", kept("nil", `"cut:"`), "true"],
  ["Copy with no identifier", kept("nil", `"copy:"`), "true"],
  ["Paste with no identifier", kept("nil", `"paste:"`), "true"],
  ["an unknown item with no identifier", kept("nil", `"_lookUpInDictionary:"`), "false"],
  ["an item with neither", kept("nil"), "false"],
  [
    "a listed action under an unlisted identifier",
    kept(`"WKMenuItemIdentifierSearchWeb"`, `"copy:"`),
    "false",
  ],
];

const message = (o: { main?: boolean; origin?: string; kind?: string; bytes?: number } = {}) =>
  `messageAllowed(mainFrame: ${o.main ?? true}, origin: ${o.origin ?? own}, own: ${OWN}, kind: ${o.kind ?? `"title"`}, bytes: ${o.bytes ?? 100})`;
const MESSAGES: Case[] = [
  ...["print", "title", "signed-out", "tab", "open-link"].map(
    (k): Case => [`a ${k} message from the main frame`, message({ kind: `"${k}"` }), "true"],
  ),
  ["from a frame inside the page (a clip)", message({ main: false }), "false"],
  ["from another origin", message({ origin: web }), "false"],
  ["from another port", message({ origin: at("https", "pompom.localhost", 4748) }), "false"],
  ["from no origin", message({ origin: "nil" }), "false"],
  ["over plain http", message({ origin: at("http", "pompom.localhost", 4747) }), "false"],
  ["an unknown kind", message({ kind: `"run"` }), "false"],
  ["no kind", message({ kind: "nil" }), "false"],
  ["at the size limit", message({ bytes: 8192 }), "true"],
  ["over the size limit", message({ bytes: 8193 }), "false"],
];

const LAUNCH: Case[] = [
  [
    "the copy's whole start",
    `windowLaunchOK(["--window"] + WRITING_AID_KEYS.flatMap { ["-" + $0, "NO"] })`,
    "true",
  ],
  ["--window alone", `windowLaunchOK(["--window"])`, "true"],
  [
    "an aid set to YES",
    `windowLaunchOK(["--window", "-NSAutomaticSpellingCorrectionEnabled", "YES"])`,
    "false",
  ],
  [
    "an aid twice",
    `windowLaunchOK(["--window", "-NSAutomaticSpellingCorrectionEnabled", "NO", "-NSAutomaticSpellingCorrectionEnabled", "NO"])`,
    "false",
  ],
  ["another default", `windowLaunchOK(["--window", "-WebKitDeveloperExtras", "NO"])`, "false"],
  [
    "a pair cut short",
    `windowLaunchOK(["--window", "-NSAutomaticSpellingCorrectionEnabled"])`,
    "false",
  ],
  ["another first argument", `windowLaunchOK(["--job"])`, "false"],
  ["the user agent's name", `windowAgentName("0.1.0-alpha.28")`, "PompomApp/0.1.0-alpha.28"],
  ["the user agent with no version", `windowAgentName(nil)`, "PompomApp/0"],
  ["the user agent with a space in the version", `windowAgentName("1 2")`, "PompomApp/0"],
  ["zoom in from 1", `nextZoom(1, up: true)`, "1.15"],
  ["zoom out from 1", `nextZoom(1, up: false)`, "0.85"],
  ["zoom in at the top", `nextZoom(3, up: true)`, "3.0"],
  ["zoom out at the bottom", `nextZoom(0.5, up: false)`, "0.5"],
  ["zoom in from between steps", `nextZoom(1.2, up: true)`, "1.25"],
];

// The window's kept place and size (3.8). Inputs travel as JSON, as they do over the channel: each
// `json(...)` is one entry of the driver's IN list, parsed there with Foundation.
const INPUTS: string[] = [];
const json = (v: unknown) => {
  INPUTS.push(JSON.stringify(v));
  return `IN[${INPUTS.length - 1}]`;
};
const PRELUDE = `
func j(_ s: String) -> Any { try! JSONSerialization.jsonObject(with: s.data(using: .utf8)!, options: [.fragmentsAllowed]) }
func rect(_ a: [Double]) -> WindowRect { WindowRect(x: a[0], y: a[1], width: a[2], height: a[3]) }
func fmt(_ r: WindowRect) -> String { "\\(Int(r.x)),\\(Int(r.y)),\\(Int(r.width)),\\(Int(r.height))" }
func placed(_ state: String, _ screens: String, main: Int) -> String {
  let s = keptWindowState(j(state))!
  let all = (j(screens) as! [[String: Any]]).map {
    WindowScreen(id: $0["id"] as! String, frame: rect($0["frame"] as! [Double]))
  }
  guard let kept = keptWindowPlacement(s, screens: all, main: main) else { return "none" }
  return "\\(fmt(kept.frame)) @\\(kept.screen)"
}
func titled(_ s: String) -> String {
  guard let t = titleAnswer(j(s) as! [String: Any]) else { return "nil" }
  return "\\(t.window) \\(t.revision) \\(t.title)"
}
func oked(_ s: String) -> String {
  guard let o = linkOKAnswer(j(s) as! [String: Any]) else { return "nil" }
  return "\\(o.window) \\(o.url) \\(o.ask)"
}
func total(_ s: String) -> String {
  let answers = (j(s) as! [[Any]]).map { (count: $0[0] as? Int, kept: $0[1] as! Bool) }
  let t = unsavedTotal(answers)
  return "\\(t.count.map(String.init) ?? "nil")/\\(t.kept)"
}
func reported(_ steps: String) -> String {
  var reports = WindowStateReports()
  var out: [String] = []
  for step in j(steps) as! [[String: Any]] {
    if let s = keptWindowState(step["state"]) { reports.changed(s) }
    let now = step["now"] as! Double
    let sent = reports.take(now, closing: step["final"] as? Bool ?? false)
    out.append("\\(sent.map { "\\(Int($0.frame.x))@\\($0.zoom)" } ?? "-")/\\(reports.delay(now))")
  }
  return out.joined(separator: " ")
}
`;
const SAMPLE = { x: 100, y: 150, width: 800, height: 600, zoom: 1.25 };
const SCREENS = json([
  { id: "main", frame: [0, 20, 1440, 880] },
  { id: "left", frame: [-1920, 0, 1920, 1080] },
]);
const place = (s: object, main = 0, screens = SCREENS) =>
  `placed(${json(s)}, ${screens}, main: ${main})`;
const valid = (s: unknown) => `keptWindowState(j(${json(s)})) != nil`;
const validAll = (s: unknown) => `keptWindowStates(j(${json(s)}) as! [String: Any]) != nil`;

const STATE: Case[] = [
  // Clamped to today's screens before the window shows.
  ["inside the main screen", place(SAMPLE), "100,150,800,600 @0"],
  [
    "off the top and right",
    place({ ...SAMPLE, x: 1300, y: 850, screen: "main" }),
    "640,300,800,600 @0",
  ],
  [
    "a screen with negative coordinates",
    place({ ...SAMPLE, x: -1800, y: 50, screen: "left" }),
    "-1800,50,800,600 @1",
  ],
  [
    "an unnamed frame on the left screen",
    place({ ...SAMPLE, x: -1800, y: 50 }),
    "-1800,50,800,600 @1",
  ],
  ["an unplugged screen", place({ ...SAMPLE, x: -1800, screen: "gone" }), "320,160,800,600 @0"],
  ["no overlap with today's screens", place({ ...SAMPLE, x: 9000 }), "320,160,800,600 @0"],
  [
    "a frame larger than its screen",
    place({ ...SAMPLE, width: 2000, height: 1200, screen: "main" }),
    "0,20,1440,880 @0",
  ],
  [
    "an unplugged screen and a larger frame",
    place({ ...SAMPLE, width: 2000, height: 1200, screen: "gone" }),
    "0,20,1440,880 @0",
  ],
  ["most of a spanning frame on the left", place({ ...SAMPLE, x: -600 }), "-800,150,800,600 @1"],
  [
    "the fallback is today's main screen",
    place({ ...SAMPLE, screen: "gone" }, 1),
    "-1360,240,800,600 @1",
  ],
  ["no screens at all", place(SAMPLE, 0, json([])), "none"],
  // The same strict shape as helper/window-state.ts.
  ["an ordinary state", valid(SAMPLE), "true"],
  ["the smallest zoom", valid({ ...SAMPLE, zoom: 0.5 }), "true"],
  ["the largest zoom, a screen named", valid({ ...SAMPLE, zoom: 3, screen: "opaque-id" }), "true"],
  ["a fractional frame", valid({ ...SAMPLE, x: 1.5 }), "false"],
  ["an unsafe integer", valid({ ...SAMPLE, x: Number.MAX_SAFE_INTEGER + 1 }), "false"],
  ["a boolean width", valid({ ...SAMPLE, width: true }), "false"],
  ["a zero height", valid({ ...SAMPLE, height: 0 }), "false"],
  ["a negative width", valid({ ...SAMPLE, width: -1 }), "false"],
  ["zoom below 0.5", valid({ ...SAMPLE, zoom: 0.49 }), "false"],
  ["zoom above 3", valid({ ...SAMPLE, zoom: 3.01 }), "false"],
  ["a boolean zoom", valid({ ...SAMPLE, zoom: true }), "false"],
  ["no frame", valid({ zoom: 1 }), "false"],
  ["an unknown field", valid({ ...SAMPLE, note: "no" }), "false"],
  ["a null screen", valid({ ...SAMPLE, screen: null }), "false"],
  ["an empty screen", valid({ ...SAMPLE, screen: "" }), "false"],
  ["a screen over 128 characters", valid({ ...SAMPLE, screen: "a".repeat(129) }), "false"],
  ["no slots kept", validAll({ version: 1, slots: {} }), "true"],
  [
    "three slots kept",
    validAll({ version: 1, slots: { 0: SAMPLE, 1: SAMPLE, 2: SAMPLE } }),
    "true",
  ],
  ["a fourth slot", validAll({ version: 1, slots: { 3: SAMPLE } }), "false"],
  ["a boolean version", validAll({ version: true, slots: {} }), "false"],
  ["version 2", validAll({ version: 2, slots: {} }), "false"],
  [
    "a field beside the slots",
    validAll({ version: 1, slots: { 0: SAMPLE }, extra: true }),
    "false",
  ],
  ["one bad slot of two", validAll({ version: 1, slots: { 0: SAMPLE, 1: {} } }), "false"],
  // Changes reported at most once a second on the copy's own clock; a close without waiting.
  [
    "a burst coalesced, the last change sent, the final one at once",
    `reported(${json([
      { now: 10, state: SAMPLE },
      { now: 10.25, state: { ...SAMPLE, x: 200, zoom: 2 } },
      { now: 10.5, state: { ...SAMPLE, x: 300, zoom: 3 } },
      { now: 11 },
      { now: 11.25, state: { ...SAMPLE, x: 200, zoom: 2 }, final: true },
      { now: 12.25 },
    ])})`,
    "100@1.25/1.0 -/0.75 -/0.5 300@3.0/1.0 200@2.0/1.0 -/0.0",
  ],
  // Full screen's frame never replaces the ordinary window's place.
  [
    "full screen keeps the ordinary frame",
    `fmt(windowFrameToKeep(rect([0, 0, 1440, 900]), previous: rect([100, 150, 800, 600]), fullScreen: true))`,
    "100,150,800,600",
  ],
  [
    "after full screen the frame is taken",
    `fmt(windowFrameToKeep(rect([0, 0, 1440, 900]), previous: rect([100, 150, 800, 600]), fullScreen: false))`,
    "0,0,1440,900",
  ],
];

// The server's open-link-ok (3.2, option b): a window and one address, nothing else.
const OK = { window: 3, url: "https://example.com/a", ask: 9 };
const LINK_OK: Case[] = [
  ["an open-link-ok as the server sends it", `oked(${json(OK)})`, "3 https://example.com/a 9"],
  [
    "an open-link-ok with no ask",
    `oked(${json({ window: 3, url: "https://example.com/a" })})`,
    "nil",
  ],
  ["an open-link-ok for ask 0", `oked(${json({ ...OK, ask: 0 })})`, "nil"],
  [
    "an open-link-ok address of 4096 units",
    `oked(${json({ ...OK, url: "字".repeat(4096) })})`,
    `3 ${"字".repeat(4096)} 9`,
  ],
  ["an open-link-ok for window 0", `oked(${json({ ...OK, window: 0 })})`, "nil"],
  ["an open-link-ok past the most windows", `oked(${json({ ...OK, window: 1_000_001 })})`, "nil"],
  ["an open-link-ok whose window is true", `oked(${json({ ...OK, window: true })})`, "nil"],
  ["an open-link-ok for window 1.5", `oked(${json({ ...OK, window: 1.5 })})`, "nil"],
  ["an open-link-ok with no address", `oked(${json({ ...OK, url: "" })})`, "nil"],
  ["an open-link-ok address of 4097", `oked(${json({ ...OK, url: "x".repeat(4097) })})`, "nil"],
  ["an open-link-ok with a field more", `oked(${json({ ...OK, path: "A.md" })})`, "nil"],
];

// More windows and their titles (3.3).
const TITLE = { window: 2, title: "Garden 中文", revision: 7 };
const WINDOWS: Case[] = [
  ["a title as the server sends it", `titled(${json(TITLE)})`, "2 7 Garden 中文"],
  ["a title for window 0", `titled(${json({ ...TITLE, window: 0 })})`, "nil"],
  ["a title past the most windows", `titled(${json({ ...TITLE, window: 1_000_001 })})`, "nil"],
  ["a title with a line break", `titled(${json({ ...TITLE, title: "A\nB" })})`, "nil"],
  ["a title with a line separator", `titled(${json({ ...TITLE, title: "A\u2028B" })})`, "nil"],
  ["an empty title", `titled(${json({ ...TITLE, title: "" })})`, "nil"],
  [
    "a title of 200 characters",
    `titled(${json({ ...TITLE, title: "字".repeat(200) })})`,
    `2 7 ${"字".repeat(200)}`,
  ],
  ["a title of 201 characters", `titled(${json({ ...TITLE, title: "x".repeat(201) })})`, "nil"],
  ["a title with a field more", `titled(${json({ ...TITLE, path: "Private/A.md" })})`, "nil"],
  ["a title with no revision", `titled(${json({ window: 2, title: "A" })})`, "nil"],
  ["a title with revision 0", `titled(${json({ ...TITLE, revision: 0 })})`, "nil"],
  ["a title with a decimal revision", `titled(${json({ ...TITLE, revision: 7.5 })})`, "nil"],
  ["a title whose window is true", `titled(${json({ ...TITLE, window: true })})`, "nil"],
  // A delayed older answer, arriving after a privacy change's "Pompom", is dropped.
  ["a newer revision is shown", "titleNewer(8, than: 7)", "true"],
  ["an older revision, delayed, is dropped", "titleNewer(6, than: 7)", "false"],
  ["the same revision again is dropped", "titleNewer(7, than: 7)", "false"],
  ["a first title is shown", "titleNewer(1, than: nil)", "true"],
  ["a page's note path", `titlePath("Plans/Garden.md") ?? "nil"`, "Plans/Garden.md"],
  ["a page's empty path, for no note", `titlePath("") ?? "nil"`, ""],
  ["a page's path past 1024", `titlePath(String(repeating: "a", count: 1025)) ?? "nil"`, "nil"],
  ["a page's path that is a number", `titlePath(7) ?? "nil"`, "nil"],
  // Slots for the kept place (3.8): three windows, the fourth placed by macOS.
  ["the first free slot", 'freeSlot(taken: [0, 2]).map(String.init) ?? "none"', "1"],
  ["no slot past three windows", 'freeSlot(taken: [0, 1, 2]).map(String.init) ?? "none"', "none"],
  // Quit asks every window, the counts added up.
  [
    "nothing unsaved anywhere",
    `total(${json([
      [0, true],
      [0, true],
    ])})`,
    "0/true",
  ],
  [
    "unsaved in the second window only",
    `total(${json([
      [0, true],
      [2, true],
    ])})`,
    "2/true",
  ],
  [
    "one kept, one not",
    `total(${json([
      [1, true],
      [1, false],
    ])})`,
    "2/false",
  ],
  [
    "a window that did not answer",
    `total(${json([
      [0, true],
      [null, false],
    ])})`,
    "nil/false",
  ],
  // Closing one window of several.
  [
    "the last window hides with its page",
    "closeVerdict(others: 0, approved: false, count: nil).rawValue",
    "keep",
  ],
  [
    "another window with nothing unsaved closes",
    "closeVerdict(others: 1, approved: false, count: 0).rawValue",
    "close",
  ],
  [
    "another window with unsaved words asks",
    "closeVerdict(others: 1, approved: false, count: 2).rawValue",
    "ask",
  ],
  [
    "another window whose page did not answer asks",
    "closeVerdict(others: 1, approved: false, count: nil).rawValue",
    "ask",
  ],
  [
    "a window kept to copy from closes",
    "closeVerdict(others: 0, approved: true, count: nil).rawValue",
    "close",
  ],
];

// Who may download (3.7): only Pompom's own, on the user's act, judged where it is asked.
const download = (
  asked: string,
  scheme: string,
  url: string,
  o: { main?: boolean; fromOwnMain?: boolean; act?: boolean } = {},
) =>
  `downloadVerdict(asked: .${asked}, scheme: "${scheme}", url: ${url}, own: ${OWN}, mainFrame: ${o.main ?? true}, fromOwnMain: ${o.fromOwnMain ?? true}, authorised: ${o.act ?? true})`;
const redirect = (scheme: string, url: string) =>
  `downloadRedirectOK(scheme: "${scheme}", url: ${url}, own: ${OWN})`;
const DOWNLOADS: Case[] = [
  // An answer the window cannot show.
  ["an own answer, on the user's act", download("response", "https", own), "true"],
  ["an own answer with no act", download("response", "https", own, { act: false }), "false"],
  ["an answer in a frame inside", download("response", "https", own, { main: false }), "false"],
  [
    "an answer to a navigation a frame inside asked (Codex xhigh, 4)",
    download("response", "https", own, { fromOwnMain: false }),
    "false",
  ],
  ["an answer from another origin", download("response", "https", web), "false"],
  [
    "an answer from another port",
    download("response", "https", at("https", "pompom.localhost", 4748)),
    "false",
  ],
  [
    "an answer over plain http",
    download("response", "http", at("http", "pompom.localhost", 4747)),
    "false",
  ],
  ["an answer that is a file on this Mac", download("response", "file", "nil"), "false"],
  ["an answer with a blob address", download("response", "blob", "nil"), "false"],
  // A page's download link.
  ["the handover sheet's blob, on the act", download("action", "blob", "nil"), "true"],
  ["a data address, on the act", download("action", "data", "nil"), "true"],
  ["an own address, on the act", download("action", "https", own), "true"],
  ["a blob with no act", download("action", "blob", "nil", { act: false }), "false"],
  [
    "a blob asked by a frame inside (a clip)",
    download("action", "blob", "nil", { fromOwnMain: false }),
    "false",
  ],
  ["another origin's address, on the act", download("action", "https", web), "false"],
  ["a file on this Mac, on the act", download("action", "file", "nil"), "false"],
  ["an about address, on the act", download("action", "about", "nil"), "false"],
  ["a blob in another case", download("action", "BLOB", "nil"), "true"],
  // Its redirects keep to the exact origin.
  ["a redirect to Pompom's own", redirect("https", own), "true"],
  ["a redirect to another origin", redirect("https", web), "false"],
  ["a redirect to another port", redirect("https", at("https", "pompom.localhost", 4748)), "false"],
  ["a redirect to plain http", redirect("http", at("http", "pompom.localhost", 4747)), "false"],
  ["a redirect with no origin", redirect("data", "nil"), "false"],
  // Which answers are downloads.
  ["an answer WebKit cannot show", "answerIsDownload(canShow: false, disposition: nil)", "true"],
  ["a page it can show", "answerIsDownload(canShow: true, disposition: nil)", "false"],
  [
    "an attachment it could show",
    `answerIsDownload(canShow: true, disposition: "Attachment; filename=a.md")`,
    "true",
  ],
  [
    "an inline answer",
    `answerIsDownload(canShow: true, disposition: "inline; filename=a.pdf")`,
    "false",
  ],
  [
    "a name that says attachment",
    `answerIsDownload(canShow: true, disposition: "inline; filename=attachment")`,
    "false",
  ],
  // A page's download may follow its act by five seconds, an answer by one.
  [
    "a click 3 s before the page's download",
    `freshEventOK(type: "mouse-down", keyCode: nil, age: 3, spent: false, sameWindow: true, within: DOWNLOAD_ACT_SECONDS)`,
    "true",
  ],
  [
    "a click 6 s before the page's download",
    `freshEventOK(type: "mouse-down", keyCode: nil, age: 6, spent: false, sameWindow: true, within: DOWNLOAD_ACT_SECONDS)`,
    "false",
  ],
];

// Print (3.6): what a page's print message asks for, and the Graph's printout marked for WebKit.
const marked = (html: string) => `markedForWebKitPrint(${JSON.stringify(html)}) ?? "nil"`;
const PRINT: Case[] = [
  ["a print message with no what: the page", `printWhat(nil)!.rawValue`, "page"],
  ["a print message for the Graph", `printWhat("graph")!.rawValue`, "graph"],
  ["a print message for anything else", `printWhat("note").map { $0.rawValue } ?? "nil"`, "nil"],
  ["a print message whose what is a number", `printWhat(7).map { $0.rawValue } ?? "nil"`, "nil"],
  ["the scale a page prints at its own size", "PRINT_SCALE", "0.9375"],
  [
    "the printout marked, its class first",
    marked('<!doctype html> <html lang="en"><head>'),
    '<!doctype html> <html class="pompom-webkit-print" lang="en"><head>',
  ],
  [
    "the printout's own class comes after the mark",
    marked('<!DOCTYPE html><HTML class="x">'),
    '<!DOCTYPE html><html class="pompom-webkit-print" class="x">',
  ],
  [
    "a bare html tag",
    marked("<!doctype html><html>"),
    '<!doctype html><html class="pompom-webkit-print">',
  ],
  ["no doctype", marked("<html><p>x"), "nil"],
  ["no html tag", marked("<!doctype html><p>x"), "nil"],
  ["an htmlx tag is not the page", marked("<!doctype html><htmlx>"), "nil"],
  [
    "a printout past the size limit",
    `markedForWebKitPrint("<!doctype html><html>" + String(repeating: "a", count: PRINTOUT_MOST_BYTES)) ?? "nil"`,
    "nil",
  ],
];

// Crashes (3.9): a page that ends is reloaded, unless it ended twice within a minute.
const ended = (ends: number[], now: number) =>
  `pageEndVerdict(ends: [${ends.join(", ")}], now: ${now}).rawValue`;
const CRASH: Case[] = [
  ["a page that ends once is reloaded", ended([100], 100), "reload"],
  ["twice within a minute shows the line", ended([50, 100], 100), "line"],
  ["twice a minute and more apart is reloaded", ended([39, 100], 100), "reload"],
  ["exactly a minute apart shows the line", ended([40, 100], 100), "line"],
  ["an end from the future is not counted", ended([150, 100], 100), "reload"],
];

const TABLES = {
  CRASH,
  NAVIGATION,
  MENU_ACT,
  LINKS,
  LINK_OK,
  FRESH,
  MENU,
  MESSAGES,
  LAUNCH,
  STATE,
  WINDOWS,
  DOWNLOADS,
  PRINT,
};
const ALL = Object.values(TABLES).flat();

let dir = "";
const results = new Map<string, string>();
beforeAll(() => {
  if (!canBuild) return;
  dir = mkdtempSync(join(tmpdir(), "pompom-window-rules-"));
  const lines = ALL.map(([, expr], i) => `print("${i}\\t\\(${expr})")`);
  const inputs = `let IN: [String] = [${INPUTS.map((s) => `#"${s}"#`).join(", ")}]`;
  writeFileSync(
    join(dir, "main.swift"),
    `import Foundation\n${PRELUDE}\n${inputs}\n${lines.join("\n")}\n`,
  );
  const program = join(dir, "rules");
  execFileSync(
    "/usr/bin/swiftc",
    ["-module-cache-path", join(dir, "modules"), "-o", program, RULES, join(dir, "main.swift")],
    {
      stdio: "pipe",
    },
  );
  for (const line of execFileSync(program).toString().trim().split("\n")) {
    const [i, value] = line.split("\t");
    results.set(ALL[Number(i)]?.[0] ?? "", value ?? "");
  }
}, 300_000);
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

for (const [table, cases] of Object.entries(TABLES))
  describe.skipIf(!canBuild)(`rules.swift: ${table.toLowerCase()}`, () => {
    test.each(cases)("%s", (name, _expr, expected) => {
      expect(results.get(name)).toBe(expected);
    });
  });

test("every case has a name of its own", () => {
  expect(new Set(ALL.map(([n]) => n)).size).toBe(ALL.length);
});

// Wiring invariants beside the maths: the actual on-screen behaviour still needs the test-account round.
test("restores the outer frame and zoom while the window is hidden, then watches native changes", () => {
  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const start = source.indexOf(
    "  init(owner: PompomWindows, id: Int, slot: Int?, configuration given: WKWebViewConfiguration?) {",
  );
  const end = source.indexOf("  /** Let go: its monitor removed", start);
  expect(start).toBeGreaterThan(0);
  const make = source.slice(start, end);
  expect(make).toContain("keptWindowPlacement(state, screens: plain, main: main)");
  expect(make).toContain(
    "window.setFrame(window.constrainFrameRect(frame, to: screens[kept.screen]), display: false)",
  );
  expect(make).toContain("web.pageZoom = state.zoom");
  expect(make).not.toContain("makeKeyAndOrderFront");
  expect(make).toContain("window.delegate = self");
  expect(make).toContain("web.observe(\\.pageZoom");
  for (const event of ["windowDidMove", "windowDidResize", "windowDidEndLiveResize"])
    expect(source).toContain(`func ${event}(_ notification: Notification) { stateChanged() }`);
  expect(source).toContain(
    "func windowWillClose(_ notification: Notification) {\n    flushState()",
  );
  expect(source).toContain("if yes {\n        windows.flushState()");
  for (const event of ["windowDidFailToEnterFullScreen", "windowDidFailToExitFullScreen"])
    expect(source).toContain(`func ${event}(_ window: NSWindow) {\n    changingFullScreen = false`);
  expect(source).toContain(
    "func prepare(slot: Int, state: KeptWindowState?) {\n    guard pages.isEmpty else { return }",
  );
});

// More windows (3.3): wiring invariants beside the rules above; a second window on screen is the
// test account's round.
test("every window gets the copy's delegates before it loads, and a page's new window is made with WebKit's configuration", () => {
  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const start = source.indexOf("  init(owner: PompomWindows, id: Int, slot: Int?");
  const make = source.slice(start, source.indexOf("  /** Let go: its monitor removed", start));
  for (const line of [
    "web.owner = self",
    "web.navigationDelegate = self",
    "web.uiDelegate = self",
    "let cfg = given ?? WKWebViewConfiguration()",
    'cfg.userContentController.add(owner.relay, contentWorld: .page, name: "pompom")',
  ])
    expect(make).toContain(line);
  expect(make).not.toContain(".load(");
  const create = source.slice(source.indexOf("createWebViewWith cfg: WKWebViewConfiguration"));
  const body = create.slice(0, create.indexOf("\n  }\n"));
  expect(body).toContain("guard verdict == .newWindow else {");
  expect(body).toContain("guard let page = owner?.openWindow(cfg) else { return nil }");
  expect(body).toContain("return page.web");
  expect(body.indexOf("guard verdict == .newWindow")).toBeLessThan(body.indexOf("openWindow(cfg)"));
});

// Claude review of 3.3: a server that attaches counts its revisions afresh, so each window forgets
// the revision it shows before naming its note again (finding 1); the last window, only hidden, is
// told to the server as hidden so its title is still judged (finding 2). Wiring invariants: the
// server's side of both has its own tests in window-titles.test.ts.
test("a window forgets its title's revision when a server attaches, and a hidden window is told as hidden", () => {
  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const again = source.slice(source.indexOf("  func nameNoteAgain() {"));
  const body = again.slice(0, again.indexOf("\n  }\n"));
  expect(body).toContain("forgetTitle()");
  expect(body.indexOf("forgetTitle()")).toBeLessThan(body.indexOf("guard let namedPath"));
  // Codex xhigh, finding 2: forgetting shows "Pompom", and a closed channel forgets every window's.
  const forget = source.slice(source.indexOf("  func forgetTitle() {"));
  const forgetBody = forget.slice(0, forget.indexOf("\n  }\n"));
  expect(forgetBody).toContain("titleRevision = nil");
  expect(forgetBody).toContain("window.title = WINDOW_TITLE");
  const onClose = source.slice(source.indexOf("channel.onClose = { reason in"));
  const onCloseBody = onClose.slice(0, onClose.indexOf("serverGone(reason)"));
  expect(onCloseBody).toContain("windows.forgetTitles()");
  expect(source).toContain("owner?.onWindowClosed?(slot, id, !letGoOnClose)");
  expect(source).toContain('if hidden { fields["hidden"] = true }');
});

// Codex xhigh, finding 3: an outside address opens only when the user's act was on it. The body
// the copy runs in its own content world, run here against a stand-in document, and its wiring.
test("an outside address opens only when the act was on a link to exactly it, or on the note's text", () => {
  const rules = readFileSync(RULES, "utf8");
  const m = /let LINK_HIT_JS = """\n([\s\S]*?)\n\s*"""/.exec(rules);
  expect(m).not.toBeNull();
  const hit = new Function("document", "url", "editor", "key", "x", "y", m?.[1] ?? "") as (
    d: unknown,
    url: string,
    editor: boolean,
    key: boolean,
    x: number,
    y: number,
  ) => string;
  /** An element: inside a link to `href`, or inside the note's text, or neither. */
  const el = (o: { href?: string; editor?: boolean }) => ({
    closest: (sel: string) =>
      sel === "a[href]"
        ? o.href === undefined
          ? null
          : { href: o.href }
        : sel === ".cm-content, .cm-tooltip" && o.editor
          ? {}
          : null,
  });
  const doc = (under: unknown, focused: unknown = null) => ({
    elementFromPoint: (x: number, y: number) => (x === 10 && y === 20 ? under : null),
    activeElement: focused,
  });
  const URL_ = "https://example.com/a";
  expect(hit(doc(el({ href: URL_ })), URL_, true, false, 10, 20)).toBe("link");
  // A link to another address under the click: refused, editor or not.
  expect(hit(doc(el({ href: "https://example.com/b" })), URL_, true, false, 10, 20)).toBe("");
  // Ordinary text, or nothing, under the click: refused.
  expect(hit(doc(el({})), URL_, true, false, 10, 20)).toBe("");
  expect(hit(doc(el({ href: URL_ })), URL_, true, false, 11, 20)).toBe("");
  // The note's text or its link card (a tooltip, outside the editor): only for open-link
  // (editor), never for the navigation fallback.
  expect(hit(doc(el({ editor: true })), URL_, true, false, 10, 20)).toBe("note");
  expect(hit(doc(el({ editor: true })), URL_, false, false, 10, 20)).toBe("");
  // A key: the focused element, not what is under the last click.
  expect(hit(doc(null, el({ href: URL_ })), URL_, false, true, 0, 0)).toBe("link");
  expect(hit(doc(el({ href: URL_ }), el({})), URL_, true, true, 10, 20)).toBe("");

  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const ask = source.slice(source.indexOf("  private func actOnLink("));
  const askBody = ask.slice(0, ask.indexOf("\n  }\n"));
  expect(askBody).toContain("in: .defaultClient");
  expect(askBody).toContain("callAsyncJavaScript(LINK_HIT_JS");
  // Spent only on a hit, and "note" only where the note's text counts (open-link).
  expect(askBody.indexOf("LinkHit(rawValue: s), editor || hit == .link")).toBeGreaterThan(-1);
  expect(askBody.indexOf("LinkHit(rawValue: s)")).toBeLessThan(
    askBody.indexOf("takeAct(spend: true)"),
  );
  const openLink = source.slice(source.indexOf('case "open-link":'));
  const openLinkBody = openLink.slice(0, openLink.indexOf('case "title":'));
  expect(openLinkBody).toContain("actOnLink(s, editor: true)");
  expect(openLinkBody).not.toContain("takeAct(spend: true)");
  // A click on the note's text opens nothing by itself: the server is asked (3.2, option b).
  const noteCase = openLinkBody.slice(openLinkBody.indexOf("case .note:"));
  expect(noteCase).toContain("self.pendingLink = (url: s, at:");
  expect(noteCase).toContain("guard s.utf16.count <= LINK_MOST_UTF16");
  expect(noteCase).toContain("owner.onLinkAsked?(self.id, s, ask)");
  expect(noteCase.slice(0, noteCase.indexOf("}"))).not.toContain("openInBrowser");
  const ok = source.slice(source.indexOf("  func linkOK(_ url: String, ask: Int) {"));
  const okBody = ok.slice(0, ok.indexOf("\n  }\n"));
  expect(okBody).toContain("p.url == url, p.ask == ask");
  expect(okBody).toContain("pendingLink = nil");
  expect(okBody).toContain("<= LINK_ASK_SECONDS");
  expect(okBody.indexOf("pendingLink = nil")).toBeLessThan(okBody.indexOf("openInBrowser(u)"));
  expect(source).toContain('channel.event("link-asked", ["window": id, "url": url, "ask": ask])');
  expect(source).toContain(
    "windowJobs.onLinkOK = { windows.linkOK(window: $0, url: $1, ask: $2) }",
  );
  // One loss, one report to the server; the others reloaded where they stood (Claude review 1, 5).
  const lost = source.slice(source.indexOf("  func signedOut(_ page: PageWindow) {"));
  const lostBody = lost.slice(0, lost.indexOf("\n  }\n"));
  expect(lostBody.indexOf("guard first else {")).toBeGreaterThan(-1);
  expect(lostBody.indexOf("guard first else {")).toBeLessThan(
    lostBody.indexOf("onSignedOut?(page.id)"),
  );
  expect(lostBody).toContain("page.forgetPendingLink()");
  // A window that reports once the line with Sign in is up shows it too, never "Signing in again"
  // with nothing to end it (Codex recheck).
  expect(lostBody).toContain("if signInAgainWait == nil { showSignedOutLine() }");
  const commit = source.slice(source.indexOf("  func webView(_ w: WKWebView, didCommit nav:"));
  expect(commit.slice(0, commit.indexOf("\n  }\n"))).toContain("pendingLink = nil");
  const forget = source.slice(source.indexOf("  func forgetTitle() {"));
  expect(forget.slice(0, forget.indexOf("\n  }\n"))).toContain("pendingLink = nil");
  const back = source.slice(source.indexOf("  private func backFromSignedOut("));
  const backBody = back.slice(0, back.indexOf("\n  }\n"));
  expect(backBody).toContain("page.reloadPage()");
  expect(backBody).not.toContain("URLRequest(url: origin)");
  // The act checked is the act spent (Codex xhigh 10).
  expect(askBody).toContain("self.act?.at == actAt, self.takeAct(spend: true)");
  // A new note, or a sign-out, lets the address asked about go.
  const title = source.slice(
    source.indexOf('    case "title":\n      // The note this window shows'),
  );
  expect(title.slice(0, title.indexOf('case "print":'))).toContain("pendingLink = nil");
  const action = source.slice(source.indexOf("decidePolicyFor a: WKNavigationAction"));
  const browser = action.slice(
    action.indexOf("case .browser:"),
    action.indexOf("case .newWindow, .refuse:"),
  );
  expect(browser).toContain("actOnLink(url.absoluteString, editor: false)");
  expect(browser).toContain("if hit == .link { self?.openInBrowser(url) }");
  expect(browser).not.toContain("takeAct(spend: true)");
});

// Fable, 1-3: the menu's Open Link is bound to the link it was opened on, found in the copy's own
// world; the menu takes no Services; Look Up's key does nothing; a window let go answers no
// challenge. The body run against a stand-in document, and its wiring.
test("the menu's Open Link takes only the link under the right-click, and nothing takes words out of the menu", () => {
  const rules = readFileSync(RULES, "utf8");
  const m = /let MENU_LINK_JS = """\n([\s\S]*?)\n\s*"""/.exec(rules);
  expect(m).not.toBeNull();
  const find = new Function("document", "x", "y", m?.[1] ?? "") as (
    d: unknown,
    x: number,
    y: number,
  ) => string;
  const el = (href?: unknown) => ({
    closest: (sel: string) => (sel === "a[href]" && href !== undefined ? { href } : null),
  });
  const doc = (under: unknown) => ({
    elementFromPoint: (x: number, y: number) => (x === 10 && y === 20 ? under : null),
  });
  expect(find(doc(el("https://example.com/a")), 10, 20)).toBe("https://example.com/a");
  expect(find(doc(el()), 10, 20)).toBe("");
  expect(find(doc(el("https://example.com/a")), 11, 20)).toBe("");
  // An SVG link's href is an object, never taken for an address.
  expect(find(doc(el({ baseVal: "https://example.com/a" })), 10, 20)).toBe("");

  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const willOpen = source.slice(source.indexOf("  override func willOpenMenu("));
  const willOpenBody = willOpen.slice(0, willOpen.indexOf("\n  }\n"));
  expect(willOpenBody).toContain("menu.allowsContextMenuPlugIns = false");
  expect(willOpenBody).toContain("owner?.menuOpened(at: event.locationInWindow)");
  const opened = source.slice(source.indexOf("  func menuOpened(at inWindow: NSPoint) {"));
  const openedBody = opened.slice(0, opened.indexOf("\n  }\n"));
  expect(openedBody).toContain("MENU_LINK_JS");
  expect(openedBody).toContain("in: .defaultClient");
  expect(openedBody).toContain("menuLink = nil");
  expect(openedBody).toContain("self.menuOpenings == opening");
  const chose = source.slice(source.indexOf("  func menuChose(_ asked: Asked) {"));
  expect(chose.slice(0, chose.indexOf("\n  }\n"))).toContain("opening: menuOpenings");
  const take = source.slice(source.indexOf("  private func takeMenuAct("));
  const takeBody = take.slice(0, take.indexOf("\n  }\n"));
  expect(takeBody).toContain("guard mainFrame, fromOwnMain, let m = menuAct,");
  expect(takeBody).toContain("menuActFor(");
  // The link read when the choice is taken, for the menu it was made in (Fable recheck, 1).
  expect(takeBody).toContain("link: m.opening == menuOpenings ? menuLink : nil");
  // Open Link on a target=_blank link: outside to the browser (Fable recheck, 2).
  const create = source.slice(source.indexOf("createWebViewWith cfg: WKWebViewConfiguration"));
  const createBody = create.slice(0, create.indexOf("\n  }\n"));
  expect(createBody).toContain("if menu == .menuOpen,");
  expect(createBody.indexOf("openInBrowser(url)")).toBeLessThan(
    createBody.indexOf("asked: menu != nil ? .menuNewWindow : .newWindow"),
  );
  expect(takeBody.indexOf("menuActFor(")).toBeLessThan(takeBody.indexOf("menuAct = nil"));
  expect(source).toContain("takeMenuAct(\n        url, mainFrame: frame.isMainFrame,");
  expect(source).not.toContain("takeMenuAct()");
  const web = source.slice(source.indexOf("final class PompomWebView: WKWebView {"));
  const webBody = web.slice(0, web.indexOf("\n}\n"));
  expect(webBody).toContain("override func performKeyEquivalent(with event: NSEvent) -> Bool {");
  expect(webBody).toContain("if mods == [.control, .command], event.keyCode == 2 { return true }");
  const refuse = source.slice(source.indexOf("final class RefuseAll:"));
  const refuseBody = refuse.slice(0, refuse.indexOf("\n}\n"));
  expect(refuseBody).toContain("completionHandler(.cancelAuthenticationChallenge, nil)");
});

// Who may download (3.7): the rules have their rows above (DOWNLOADS); these are the wiring
// invariants beside them. A download landing in ~/Downloads is the test account's round.
test("downloads are judged where they are asked, attached only after, with their redirects and challenges judged too", () => {
  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const action = source.slice(source.indexOf("decidePolicyFor a: WKNavigationAction"));
  const actionBody = action.slice(0, action.indexOf("\n  }\n"));
  // A page's download link is decided before, and apart from, the navigation verdict.
  expect(actionBody.indexOf("if a.shouldPerformDownload {")).toBeGreaterThan(0);
  expect(actionBody.indexOf("if a.shouldPerformDownload {")).toBeLessThan(
    actionBody.indexOf("navigationVerdict("),
  );
  expect(actionBody).toContain("asked: .action");
  expect(actionBody).toContain("authorised: takeAct(spend: false, within: DOWNLOAD_ACT_SECONDS)");
  const response = source.slice(source.indexOf("decidePolicyFor r: WKNavigationResponse"));
  const responseBody = response.slice(0, response.indexOf("\n  }\n"));
  expect(responseBody).toContain("asked: .response");
  // Bound to the navigation it answers (Codex xhigh, finding 4): who asked it, and the act before it.
  expect(responseBody).toContain("fromOwnMain: asked?.fromOwnMain == true");
  expect(responseBody).toContain(
    "asked?.acted == true && takeAct(spend: true, within: DOWNLOAD_ACT_SECONDS)",
  );
  expect(responseBody).not.toContain("granted || takeAct(");
  // A redirect, or a navigation replacing one, only narrows what its start was given (Codex
  // recheck, 4), and the act must come within a second of the start.
  expect(actionBody).toContain("acted: takeAct(spend: false)");
  expect(actionBody).toContain(
    "(fromOwnMain: $0.fromOwnMain && now.fromOwnMain, acted: $0.acted && now.acted)",
  );
  // A navigation that fails before its answer leaves nothing for a later one.
  for (const failed of ["didFail nav: WKNavigation!", "didFailProvisionalNavigation nav"]) {
    const f = source.slice(source.indexOf(failed));
    expect(f.slice(0, f.indexOf("\n  }\n"))).toContain("forgetAsked()");
  }
  const forgetAsked = source.slice(source.indexOf("  private func forgetAsked() {"));
  const forgetAskedBody = forgetAsked.slice(0, forgetAsked.indexOf("\n  }\n"));
  expect(forgetAskedBody).toContain("firstAnswerGranted = false");
  expect(forgetAskedBody).toContain("mainAsked = nil");
  // Only a window the user's act opened carries that act to its first answer.
  const create = source.slice(source.indexOf("createWebViewWith cfg: WKWebViewConfiguration"));
  const createBody = create.slice(0, create.indexOf("\n  }\n"));
  expect(createBody.indexOf("guard verdict == .newWindow")).toBeLessThan(
    createBody.indexOf("page.grantFirstAnswer()"),
  );
  expect(source.match(/grantFirstAnswer\(\)/g)).toHaveLength(2);
  // Attached only in didBecome, both kinds, through one place.
  expect(source).toContain(
    "navigationAction a: WKNavigationAction, didBecome download: WKDownload",
  );
  expect(source).toContain(
    "navigationResponse r: WKNavigationResponse, didBecome download: WKDownload",
  );
  expect(source.match(/download\.delegate = /g)).toHaveLength(1);
  // The delegate's redirect and challenge: the rule and the pin, never the system's trust.
  const delegate = source.slice(source.indexOf("final class WindowDownload"));
  expect(delegate).toContain("guard let url = request.url, redirectOK(url) else {");
  expect(delegate).toContain("let trust = space.serverTrust, trusted(challenge)");
  expect(delegate).not.toContain(".performDefaultHandling");
  expect(source).toContain("downloadRedirectOK(");
  expect(source).toContain("trusted: { c in trustedByPin(c, pin) }");
});

// Codex xhigh, finding 5: a download outlives the window that asked it, with its rules and its
// marking; a window let go stops loading before its delegates go; a page's answer lets its timer go.
test("downloads are kept by the copy, a window let go stops first, and the unsaved question's timer goes with its answer", () => {
  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const attach = source.slice(source.indexOf("  private func attach(_ download: WKDownload"));
  const attachBody = attach.slice(0, attach.indexOf("\n  }\n"));
  expect(attachBody).toContain("WindowDownload.live[key] = d");
  expect(attachBody).not.toMatch(/self\??\./);
  expect(attachBody).not.toContain("[weak self]");
  expect(source).not.toContain("private var downloads:");
  const end = source.slice(source.indexOf("  func end() {"));
  const endBody = end.slice(0, end.indexOf("\n  }\n"));
  expect(endBody.indexOf("web.stopLoading()")).toBeGreaterThan(0);
  // Its delegates replaced by ones refusing everything, never left without any (Codex recheck, 5).
  expect(endBody).not.toMatch(/Delegate = nil/);
  expect(endBody.indexOf("web.stopLoading()")).toBeLessThan(
    endBody.indexOf("web.navigationDelegate = RefuseAll.shared"),
  );
  expect(endBody).toContain("web.uiDelegate = RefuseAll.shared");
  const refuse = source.slice(source.indexOf("final class RefuseAll"));
  const refuseBody = refuse.slice(0, refuse.indexOf("\n}\n"));
  expect(refuseBody.match(/decisionHandler\(\.cancel\)/g)).toHaveLength(2);
  expect(refuseBody).toContain("-> WKWebView? { nil }");
  expect(refuseBody).not.toContain(".allow");
  const asked = source.slice(
    source.indexOf("  func askUnsaved(_ done: @escaping (Int?, Bool) -> Void) {\n    // Told once"),
  );
  const askedBody = asked.slice(0, asked.indexOf("\n  }\n"));
  expect(askedBody).toContain("let once = TellOnce(done)");
  expect(askedBody).not.toMatch(/\bdone\(/);
  const once = source.slice(source.indexOf("final class TellOnce"));
  const onceBody = once.slice(0, once.indexOf("\n}\n"));
  expect(onceBody.indexOf("done = nil")).toBeLessThan(onceBody.indexOf("d?(n, kept)"));
});

// Codex xhigh, finding 7: WebKit's Open Link reads its own represented object, so the relay is
// held by the web view and the item's represented object is left as WebKit made it.
test("the menu's Open Link keeps WebKit's own represented object", () => {
  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const view = source.slice(source.indexOf("final class PompomWebView: WKWebView {"));
  const body = view.slice(0, view.indexOf("\n}\n"));
  expect(body).not.toContain("representedObject =");
  expect(body).toContain("relays.append(relay)");
  expect(body.indexOf("relays = []")).toBeLessThan(body.indexOf("keep(menu)"));
});

// Baseline (passes today, not proof of the wiring): every way the web app and the server make a
// download, so a new one is seen and judged against 3.7's rules before it ships.
test("baseline: the only download the web app asks for is the handover sheet's, and no route sends an attachment", () => {
  const root = join(OPEN, "../..");
  // Read from the disk, not from git: the export check runs these tests in a plain folder.
  const files = ["apps/web/src", "packages/server/src", "packages/core/src"]
    .flatMap((tree) =>
      readdirSync(join(root, tree), { recursive: true, encoding: "utf8" }).map(
        (f) => `${tree}/${f.replaceAll("\\", "/")}`,
      ),
    )
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .sort();
  const downloads: string[] = [];
  const attachments: string[] = [];
  for (const f of files) {
    const text = readFileSync(join(root, f), "utf8");
    if (/\.download\s*=|\bdownload=/.test(text)) downloads.push(f);
    if (/content-disposition/i.test(text)) attachments.push(f);
  }
  // The second is the plain-HTTP side's page for unsaved words, which the window never loads
  // (it refuses plain http, navigationVerdict); a browser saves it.
  expect(downloads).toEqual([
    "apps/web/src/HandoverSheet.tsx",
    "packages/server/src/https-front.ts",
  ]);
  expect(attachments).toEqual([]);
  // Reads every source in three trees, so allow headroom on a busy machine.
}, 60_000);

// Print (3.6): wiring invariants beside the PRINT table. What prints on paper is the test
// account's round (the spike measured the scale and the pages).
test("a page's Print prints that page at its own size; the Graph's printout prints in a page of its own, scripts off", () => {
  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const received = source.slice(source.indexOf('    case "print":'));
  expect(received.slice(0, received.indexOf("    default:"))).toContain('printWhat(body["what"])');
  const page = source.slice(source.indexOf("  func printPage() {"));
  expect(page.slice(0, page.indexOf("\n  }\n"))).toContain("info.scalingFactor = PRINT_SCALE");
  // File, Print runs the page's own Print, never a raw print of the page.
  expect(source).toContain("@objc func printPage(_ sender: Any?) { current?.printCommand() }");
  expect(source).toContain(
    "web.evaluateJavaScript(\"typeof window.pompomPrint === 'function' && window.pompomPrint()\")",
  );
  const graph = source.slice(source.indexOf("  func printGraph() {"));
  const graphBody = graph.slice(0, graph.indexOf("\n  }\n"));
  expect(graphBody).toContain("window.pompomPrintout()");
  expect(graphBody).toContain("let marked = markedForWebKitPrint(html)");
  expect(graphBody).not.toContain("printOperation");
  const sheet = source.slice(
    source.indexOf("final class PrintSheet"),
    source.indexOf("// MARK: - End the Graph's printout"),
  );
  for (const line of [
    "cfg.websiteDataStore = .nonPersistent()",
    "cfg.defaultWebpagePreferences.allowsContentJavaScript = false",
    "web.loadHTMLString(html, baseURL: nil)",
    "guard !started, blank, a.targetFrame?.isMainFrame == true else {",
    "done(.cancelAuthenticationChallenge, nil)",
    "info.orientation = .landscape",
  ])
    expect(sheet).toContain(line);
  // Never shown: no makeKeyAndOrderFront, no orderFront.
  expect(sheet).not.toMatch(/orderFront|makeKey/);
  expect(sheet).not.toContain("userContentController");
});

// Crashes and signing in again (3.9), the copy's side: wiring invariants beside the CRASH table.
// The server's side (ending the session, signing in again, the cap) is still to come.
test("a page that ends reloads its own address or shows its line; a page signed out is signed in again where it stands", () => {
  const source = readFileSync(join(OPEN, "main.swift"), "utf8");
  const ends = source.slice(
    source.indexOf(
      "  func webViewWebContentProcessDidTerminate(_ w: WKWebView) {\n    owner?.pageEnded(self)",
    ),
  );
  const endsBody = ends.slice(0, ends.indexOf("\n  }\n"));
  expect(endsBody).toContain("pageEndVerdict(ends: pageEnds, now: now)");
  expect(endsBody).toContain('showLine(PAGE_STOPPED_LINE, button: "Reload")');
  const reload = source.slice(source.indexOf("  func reloadPage() {"));
  expect(reload.slice(0, reload.indexOf("\n  }\n"))).toContain("isOwn(originOf(url), own)");
  expect(source).toContain(
    '    case "signed-out":\n      // The page found itself signed out (3.9): the window signs it in again, never the page.\n      owner?.signedOut(self)',
  );
  const signIn = source.slice(
    source.indexOf("  func signIn(\n    _ code: String, _ address: URL, again: Bool = false"),
  );
  const signInBody = signIn.slice(0, signIn.indexOf("\n  }\n"));
  expect(signInBody.indexOf("if again { return }")).toBeGreaterThan(0);
  expect(signInBody.indexOf("if again { return }")).toBeLessThan(
    signInBody.indexOf("NSApp.activate"),
  );
  expect(source).toContain(
    'windows.onSignedOut = { id in channel.event("signed-out", ["window": id]) }',
  );
  expect(source).toContain("if why == nil, !signedOutPages.isEmpty { backFromSignedOut(p.page) }");
});
