// A build check for the strong boundary: no code may reach the network, or start another program
// that could carry text away, except the few files listed here. A new way out fails this test until
// it is added on purpose, and anything it sends goes through boundary.ts.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "../../../..");
const SCANNED = ["packages", "apps/cli/src"];

/** Each allowed file, and why. */
const ALLOWED: Record<string, string> = {
  "packages/emoji/src/table.ts":
    "data only: 'fetch' is one of Unicode's English search words for 💁 (person tipping hand); no code",
  "packages/emoji/scripts/emoji-data.ts":
    "a development script that writes the bundled table (pnpm emoji-data), never shipped; runs Biome on what it wrote",
  "packages/inject-bench/src/mcp.ts":
    "the security review's bench (docs/security-review-plan.md, 2a): starts the MCP server named on its own command line, never shipped",
  "packages/inject-bench/src/model.ts":
    "the security review's bench: asks Anthropic's Messages API with the development key, behind the review's allow-list proxy; never shipped",
  "packages/core/src/secrets/keychain.ts": "runs /usr/bin/security for the Keychain",
  "packages/core/src/capture/address.ts":
    "reads addresses with node:net's parser (BlockList, isIP) to refuse local ones; opens no connection",
  "packages/core/src/capture/extract-worker.ts":
    "the clipper's reading worker: names fetch, XMLHttpRequest, WebSocket and EventSource only to replace them with ones that refuse, so the page library can reach nothing",
  "packages/core/src/capture/pdf/guard.ts":
    "names child_process, net and the other ways out only to refuse them in each PDF process, before pdf.js loads; starts nothing and reaches nothing",
  "packages/core/src/capture/pdf/pdf-reader.ts":
    "starts Node itself on Pompom's own pdf-text and pdf-picture scripts (under sandbox-exec and ulimit on a Mac, ulimit on Linux), with an empty environment, Node's permissions and the guard; and /bin/ps for the process's memory (macOS); nothing sent anywhere",
  "packages/core/src/capture/read/picture-reader.ts":
    "runs /bin/ps once a second for the Mac picture reader's own processor time (its pid only), so a starved picture is not taken as a hard one; starts nothing else and sends nothing anywhere",
  "packages/core/src/capture/read/reader.ts":
    "starts Pompom Read, the app's own picture reader (Vision, inside the App Sandbox with no network and one read-only folder, the queue's captures), and reads its memory with /bin/ps; nothing sent anywhere",
  "packages/core/src/capture/screen/helper.ts":
    "starts Pompom Capture, the app's own screen capture helper, through pompom-disclaim by a fixed path; it holds the key and runs macOS's crosshair; nothing sent anywhere",
  "packages/core/src/commands/screen-commands.ts":
    "runs macOS's own /usr/sbin/screencapture in the terminal's process for `pompom capture screen`; the picture goes through capture submit",
  "packages/core/src/capture/read/paddle/launch.ts":
    "starts only Pompom's own walled picture reader on Linux and Windows (pompom-wall, no network, the system's libraries and the reader's own files, each picture over its input), under systemd-run for a memory cap, and asks systemd-run once whether such a scope can be made around `true`; nothing sent anywhere",
  "packages/core/src/capture/fetcher.ts":
    "the guarded fetcher: a page you asked to clip and its pictures, only to checked public addresses",
  "packages/core/src/commands/link-title-commands.ts":
    "says 'fetch' in its refusal words and comments; it reaches the network only through capture/fetcher.ts",
  "packages/core/src/history/git.ts": "runs git on the vault, with Pompom's own settings only",
  "packages/core/src/markdown/picture-copies.ts":
    "runs the computer's own iPhone picture converter (sips, PowerShell, heif-convert) on a copy in the cache; nothing leaves the computer",
  "packages/core/src/service/launchd.ts": "runs launchctl for the launch agent",
  "packages/core/src/service/launcher.ts":
    "builds the launcher with /usr/bin/cc, from source in this file",
  "packages/core/src/service/port.ts":
    "binds 127.0.0.1 and ::1 at a port and lets go at once, to see whether it is free; sends nothing",
  "packages/core/src/commands/server-file.ts": "talks to Pompom's own server over its Unix socket",
  "packages/server/src/server.ts": "the server itself, bound to 127.0.0.1 and a Unix socket",
  "packages/core/src/platform/open-sign-in.ts":
    "opens the browser signed in, for the server alone (docs/signin-plan.md), and reads systemd's version by a fixed path",
  "packages/core/src/platform/screen-env.ts":
    "reads systemd's user environment (`systemctl --user show-environment`, a fixed path, no input) for the screen's variables, shared by the sign-in browser and the file dialog (markdown-reader-step4-plan, part 2)",
  "packages/core/src/notifier/install.ts":
    "opens the notifier once and System Settings at Notifications, by fixed paths; the build is macapp/app.ts",
  "packages/core/src/macapp/app.ts":
    "builds the Pompom app on this Mac with swiftc, cc, sips, iconutil, codesign and its own swap program, and registers it with lsregister, by fixed paths; sends nothing",
  "packages/core/src/macapp/applications-entry.ts":
    "builds Pompom's own alias helper with /usr/bin/xcode-select and /usr/bin/swiftc, then runs it by its fixed path to make or inspect the Finder alias at ~/Applications/Pompom.app (dock step 3.10); sends nothing",
  "packages/core/src/macapp/set-up.ts":
    "asks macOS for Apple's command line tools installer with /usr/bin/xcode-select --install, a fixed path and fixed arguments, at the press on Desk's open button (docs/decisions.md, Finder-app set-up); sends nothing",
  "packages/core/src/macapp/signing.ts":
    "runs /usr/bin/security and /usr/bin/codesign for Pompom's own signing keychain, with HOME at its own folder; the password only on security's input; sends nothing",
  "packages/core/src/helper/job.ts":
    "starts Pompom's own Open app (the program given, inside Pompom's app) for one job in section 8's frames on its input and output; nothing beyond this Mac",
  "packages/core/src/https/local-name.ts":
    "runs /usr/bin/osascript for the system's password window, with two constants as its arguments, to add Pompom's address to /etc/hosts (docs/local-name-plan.md); no note's text reaches it",
  "packages/core/src/platform/browsers.ts":
    "runs /usr/bin/plutil to read which browser macOS gives https links to, from Launch Services' own file; nothing sent anywhere (macOS only)",
  "packages/core/src/opened/find.ts":
    "starts /usr/bin/mdfind with no shell, the query as one argument, only in the home folder, for Pompom's own page; nothing beyond this Mac",
  "packages/core/src/opened/places.ts":
    "runs Windows' reg.exe with fixed arguments to read where OneDrive's folders are, so their tops are refused as grants; nothing sent anywhere (Windows only)",
  "packages/core/src/opened/guarded-find.ts":
    "starts /usr/bin/open with System Settings' fixed address for Files and Folders, on the user's press; nothing beyond this Mac (macOS only)",
  "packages/core/src/opened/peer.ts":
    "starts Pompom's own pompom-peer helper with the socket's other end as descriptor 3, reading one line; nothing beyond this Mac",
  "packages/core/src/opened/volumes.ts":
    "runs /usr/bin/stat for one file's flags, /sbin/mount for the mount table and /usr/bin/brctl to ask macOS to download a cloud file the user opened; fixed programs, nothing sent anywhere by Pompom (macOS only)",
  "packages/core/src/opened/writer.ts":
    "runs /usr/bin/ditto with fixed arguments, the file and its copy beside it, so a save keeps Finder tags and the ACL (macOS only), and getfattr or python3 -I to list one file's extended attributes (Linux only); nothing sent anywhere",
  "packages/core/src/platform/own-group.ts":
    "runs /usr/bin/python3 -I -S with a fixed script to list one folder's extended attributes, so a folder above Pompom's with an access list is never taken as the person's own group's alone (Linux only); nothing sent anywhere",
  "packages/core/src/platform/macos.ts":
    "runs /usr/bin/osascript with a fixed script, the notification's text passed as data, /usr/bin/xcrun to find git, and /bin/ls to read an access list",
  "packages/core/src/platform/linux.ts":
    "runs notify-send with the notification's text as data after --, zenity or kdialog for a folder, and update-desktop-database on the person's applications folder, found in fixed folders (secrets go to the Secret Service over D-Bus through @napi-rs/keyring, in secrets/secret-service.ts)",
  "packages/core/src/secrets/secret-service.ts":
    "runs /usr/bin/busctl --user to read whether the keyring is locked (a property, never a secret); secrets themselves go over D-Bus through @napi-rs/keyring",
  "packages/core/src/service/systemd.ts":
    "runs systemctl --user for the login service and its socket",
  "packages/core/src/platform/windows-programs.ts":
    "runs Windows PowerShell from System32 with a fixed encoded script, its data (a notification's text, a dialog's prompt, the fixed address of Windows' own Settings page) on its input, never in its arguments",
  "packages/core/src/platform/windows.ts":
    "runs reg.exe from System32 to read Git for Windows' install folder (only the key's name in its arguments); toasts, dialogs and access lists go through windows-programs.ts",
  "packages/core/src/service/windows-run.ts":
    "starts the login service's keeper with wscript.exe from System32, and asks Pompom's own server to stop over its pipe",
  "packages/server/src/notify.ts":
    "starts Pompom Notifier as its own child, spoken to through its input and output",
  "packages/server/src/person-quit.ts":
    "runs /bin/ps twice, for this user's loginwindow and then its start time (through window-retiring's processStart), to name the login a Dock Quit belongs to (Dock step 6.1); fixed arguments, no network, no other program",
  "packages/server/src/power.ts":
    "runs /usr/bin/pmset -g ps (macOS) by fixed arguments, at most once a minute, to tell whether the Mac is on battery; sends nothing",
  "packages/core/src/commands/opened-commands.ts":
    "opened reveal runs the system's own file manager (open, explorer, xdg-open) on an opened file or folder Pompom reaches; sends nothing, and the page is told nothing of where it is",
  "packages/core/src/commands/folder-commands.ts":
    "file reveal runs the system's own file manager (open, explorer, xdg-open) on a vault path; sends nothing",
  "packages/core/src/platform/trust.ts":
    "runs /usr/bin/security (macOS) or certutil (Linux) to trust Pompom's own certificate, by fixed arguments; sends nothing",
  "packages/server/src/https-front.ts":
    "types only: the first-byte split hands the server's own connections to its TLS or plain side",
  "packages/server/src/window-copy.ts":
    "the Dock app's window copy (docs/dock-step2-plan.md, 2.2): starts the program the server is given (Pompom.app's own, in the machine folder) with `--window` only, detached, over a pipe of frames; nothing of a note in its arguments or environment, and it opens no connection itself",
  "packages/server/src/window-retiring.ts":
    "runs /bin/ps for a retired copy's start time (Dock step 4.6); no network, no other program",
  "packages/ai/src/anthropic.ts":
    "the model provider: one fixed address, redirects refused (step 15)",
  "packages/core/src/update/version-check.ts":
    "Node run on one of Pompom's own optional parts by its fixed name, so a part that brings the process down does not refuse a version",
  "packages/core/src/update/updater.ts":
    "the update check's steps, fetching only through stage.ts's fetchLimited (its `fetch` is that, or a test's stand-in)",
  "packages/core/src/update/proxy.ts":
    "reads this computer's proxy setting for updates (decision 4): `scutil --proxy` on a Mac, `reg query` of the Internet Settings on Windows, by fixed absolute paths and arguments; it opens no connection itself, and nothing of a note goes in",
  "packages/core/src/update/stage.ts":
    "the update check (docs/auto-update-plan.md): the channel's own hosts only, HTTPS, public addresses, nothing sent but a fixed User-Agent; runs tar on a checked package and the staged version's own pompom version",
  "packages/core/src/related/download.ts":
    "types only: writes to a partial file the IncomingMessage that model.ts got through stage.ts's guarded fetch, for the resumable model download (docs/search-by-meaning-plan.md, section 4); it opens no connection itself",
  "packages/core/src/related/model.ts":
    "related notes' model (docs/related-notes-plan.md, section 4): three fixed files on withpompom.com, fetched only when asked, through stage.ts's guarded fetch with no redirects, each file's size and hash in code; nothing sent but the request",
};

/** File writes outside the vault, kept explicit even though they start no program. */
const OUTSIDE_FILES: Record<string, string> = {
  "packages/core/src/commands/app-config-file.ts":
    "reads and atomically merges only the platform-named app settings, with a sibling backup; command paths and client ids only, never tokens or note text",
};

const MODULES =
  "(?:node:)?(?:http|https|http2|net|tls|dgram|dns|dns/promises|child_process)|undici|ws|@hono/node-server";
/** Any quote style, static or dynamic import, require, fetch, XHR or a WebSocket client. */
const WAYS_OUT = new RegExp(
  [
    // fetch in any form: called, passed along, or given another name.
    "(?<![.\\w])fetch\\b",
    "\\bglobal(?:This)?\\s*(?:\\??\\.\\s*fetch\\b|\\??\\.?\\[\\s*[\"'`]fetch)",
    `\\bfrom\\s*["'\`](?:${MODULES})["'\`]`,
    `\\b(?:import|require)\\s*\\(\\s*["'\`](?:${MODULES})["'\`]`,
    `\\bimport\\s*["'\`](?:${MODULES})["'\`]`,
    "\\bXMLHttpRequest\\b",
    "\\bWebSocket\\s*\\(",
    "\\bprocess\\.binding\\s*\\(",
  ].join("|"),
);

/**
 * The functions that really send to another computer, apart from the model call (which has its own
 * record). Each must record before it sends, checked for each function, so one call cannot cover
 * two. That proves the function records, not that every path through it does: tests count entries
 * against requests. A new sender is a new file above, which brings it to a reviewer.
 */
const SENDERS: { file: string; from: string; to: string; sends: string }[] = [
  {
    file: "packages/core/src/capture/fetcher.ts",
    from: "async #request(",
    to: "async #read(",
    sends: "this.#resolve(host)",
  },
  // The update check and an update's download, then the models' downloads (the second merge).
  {
    file: "packages/core/src/update/stage.ts",
    from: "export async function fetchLimited(",
    to: "function abortedWhy(",
    sends: "lookup(at.hostname",
  },
  {
    file: "packages/core/src/update/stage.ts",
    from: "export async function guardedGet(",
    to: "const onWindows",
    sends: "lookup(at.hostname",
  },
];

/** What is wrong with a sender, or null: the record must come before what sends. */
function senderFault(text: string, s: (typeof SENDERS)[number]): string | null {
  const start = text.indexOf(s.from);
  const end = text.indexOf(s.to, start + 1);
  if (start < 0 || end < 0) return `${s.from} is not in ${s.file}`;
  // Comments do not count: a line saying recordOutbound( records nothing.
  const body = text.slice(start, end).replace(/^\s*\/\/.*$/gm, "");
  const sends = body.indexOf(s.sends);
  if (sends < 0) return `${s.from} no longer sends by ${s.sends}`;
  const record = body.indexOf("recordOutbound(");
  if (record < 0 || record > sends) return `${s.from} does not record before it sends`;
  return null;
}

function files(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx|mts)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("no other way out", () => {
  test("the pattern catches every way of writing an import (finding 13)", () => {
    for (const line of [
      `import { request } from 'node:https';`,
      `import x from "https"`,
      "const h = await import(`node:net`);",
      `const cp = require("child_process");`,
      `import 'node:tls';`,
      `await fetch(url)`,
      `const outbound = fetch; outbound(url)`,
      `await globalThis.fetch(url)`,
      `global.fetch(url)`,
      `globalThis?.fetch(url)`,
      `globalThis["fetch"](url)`,
      `import { lookup } from "node:dns/promises";`,
      `const dns = require("dns");`,
    ])
      expect(WAYS_OUT.test(line), line).toBe(true);
    expect(WAYS_OUT.test(`import { join } from "node:path";`)).toBe(false);
  });

  test("only the listed files reach the network or start programs", () => {
    const scanned = SCANNED.flatMap((d) => files(join(ROOT, d)));
    const found = scanned
      .filter((p) => WAYS_OUT.test(readFileSync(p, "utf8")))
      .map((p) => relative(ROOT, p).split(sep).join("/"))
      .sort();
    expect(found).toEqual(Object.keys(ALLOWED).sort());
    for (const path of Object.keys(OUTSIDE_FILES))
      expect(scanned.map((p) => relative(ROOT, p).split(sep).join("/"))).toContain(path);
  });

  test("every function that sends records first", () => {
    for (const s of SENDERS)
      expect(senderFault(readFileSync(join(ROOT, s.file), "utf8"), s), s.from).toBeNull();
  });

  test("a sender that does not record first is caught", () => {
    const s = { file: "f.ts", from: "async one(", to: "async two(", sends: "lookup(host)" };
    expect(senderFault("async one() { lookup(host); } async two() {}", s)).toMatch(
      /does not record/,
    );
    expect(
      senderFault("async one() { lookup(host); recordOutbound(d); } async two() {}", s),
    ).toMatch(/does not record/);
    expect(
      senderFault("async one() {\n// recordOutbound(d)\nlookup(host);\n} async two() {}", s),
    ).toMatch(/does not record/);
    // A record in the next function does not cover this one.
    expect(
      senderFault("async one() { lookup(host); } async two() { recordOutbound(d); }", s),
    ).toMatch(/does not record/);
    expect(senderFault("async one() {} async two() {}", s)).toMatch(/no longer sends/);
    expect(
      senderFault("async one() { recordOutbound(d); lookup(host); } async two() {}", s),
    ).toBeNull();
  });

  test("the server and the terminal run commands only through the core check", () => {
    for (const f of ["packages/server/src/server.ts", "apps/cli/src/cli.ts"]) {
      const text = readFileSync(join(ROOT, f), "utf8");
      expect(text, f).not.toMatch(/\bcommand\.run\(|\.scoped\(/);
      expect(text, f).toMatch(/runForClient\(/);
    }
    const server = readFileSync(join(ROOT, "packages/server/src/server.ts"), "utf8");
    // Status, files and live events each name their listener's audience.
    expect(server).toMatch(/statusFor\("browser"/);
    expect(server).toMatch(/statusFor\("cli"/);
    expect(server).toMatch(/mayServeFile\("browser"\)/);
    expect(server).toMatch(/eventFor\("browser"/);
    expect(server).not.toMatch(/c\.json\(\{ vault: vault\.root/);
  });
});
