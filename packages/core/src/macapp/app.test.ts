// The Pompom app, built for real on a Mac in a throwaway machine folder: Apple's compilers, the
// signing identity in its own keychain (never the user's), and the real Open and pompom-peer.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applicationsEntryWarning } from "../commands/doctor-command.ts";
import { helperPeerCheck } from "../opened/peer.ts";
import type { SecretStore } from "../platform/types.ts";
import { LAUNCHER_VERSION } from "../service/launcher.ts";
import {
  APP_VERSION,
  appPaths,
  BUILD_RETRY_MS,
  buildApp,
  CAPTURE_KINDS,
  CAPTURE_PLIST,
  OPEN_PLIST,
  openPlist,
  openRequirement,
  readBuildFailure,
  readStamp,
  realCaptures,
  refreshApp,
  type Sources,
  setAppWindowOn,
  settleAppStamp,
  sourcesHash,
  whyFailed,
} from "./app.ts";
import {
  ALIAS_SOURCE,
  APPLICATIONS_CONFLICT,
  applicationsEntryState,
  type EntryOptions,
  ensureApplicationsEntry,
  realHomeInTests,
} from "./applications-entry.ts";

function memoryStore(): SecretStore {
  const map = new Map<string, string>();
  return {
    get: async (a) => map.get(a) ?? null,
    getBytes: async (a) => (map.has(a) ? Buffer.from(map.get(a) as string) : null),
    set: async (a, s) => {
      map.set(a, Buffer.from(s).toString());
    },
    delete: async (a) => map.delete(a),
  };
}

const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const canBuild =
  process.platform === "darwin" && existsSync("/usr/bin/swiftc") && existsSync("/usr/bin/cc");
const ownList = () =>
  execFileSync("/usr/bin/security", ["list-keychains", "-d", "user"]).toString();
const details = (path: string) =>
  execFileSync("/bin/sh", [
    "-c",
    '/usr/bin/codesign -dv --verbose=4 "$1" 2>&1',
    "sh",
    path,
  ]).toString();
const plistValue = (bundle: string, key: string) =>
  execFileSync("/usr/bin/plutil", [
    "-extract",
    key,
    "raw",
    "-o",
    "-",
    join(bundle, "Contents", "Info.plist"),
  ])
    .toString()
    .trim();

describe.skipIf(!canBuild)("the Pompom app, built on this Mac", () => {
  let root: string;
  let machine: string;
  let before: string;
  const secrets = memoryStore();
  beforeAll(async () => {
    before = ownList();
    // A space in the path, as in Application Support.
    root = mkdtempSync(join(tmpdir(), "pompom app-"));
    machine = join(root, "Pompom");
    mkdirSync(machine, { mode: 0o700 });
    // An old notifier, as an install before this step left it.
    const old = join(machine, "Notifier", "Pompom.app", "Contents");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "Info.plist"), "old");
    const built = await buildApp({ secrets, machine, home: root });
    expect(built).toMatchObject({ built: true, identity: "certificate" });
  }, 600_000);
  afterAll(() => {
    expect(ownList()).toBe(before);
    // Starting Open makes macOS register its app: taken out of this Mac's registry again.
    for (const app of [appPaths(machine, root).app, join(root, "Elsewhere", "Pompom.app")])
      spawnSync(LSREGISTER, ["-u", app]);
    rmSync(root, { recursive: true, force: true });
  });

  it("holds Open, the service, the notifier and the peer, each with its own bundle id", () => {
    const p = appPaths(machine, root);
    expect(plistValue(p.app, "CFBundleIdentifier")).toBe("local.pompom.app");
    expect(plistValue(p.service, "CFBundleIdentifier")).toBe("local.pompom.service");
    expect(plistValue(p.notifier, "CFBundleIdentifier")).toBe("local.pompom.notifier");
    expect(plistValue(p.app, "LSUIElement")).toBe("true");
    expect(plistValue(p.service, "CFBundleDisplayName")).toBe("Pompom");
    // Markdown, at rank Alternate: offered in Open With, never the default by itself.
    expect(plistValue(p.app, "CFBundleDocumentTypes.0.LSHandlerRank")).toBe("Alternate");
    expect(plistValue(p.app, "CFBundleDocumentTypes.0.LSItemContentTypes.0")).toBe(
      "net.daringfireball.markdown",
    );
    // Folders too, at the same rank, so Finder's Open With offers Pompom for a folder.
    expect(plistValue(p.app, "CFBundleDocumentTypes.1.LSHandlerRank")).toBe("Alternate");
    expect(plistValue(p.app, "CFBundleDocumentTypes.1.LSItemContentTypes.0")).toBe("public.folder");
    for (const f of [p.open, p.peer, p.launcher, p.notifierProgram])
      expect(statSync(f).mode & 0o111).not.toBe(0);
    for (const b of [p.app, p.service, p.notifier])
      expect(existsSync(join(b, "Contents", "Resources", "AppIcon.icns"))).toBe(true);
  });

  it("signs Open and the peer with the hardened runtime, all with Pompom's identity", () => {
    const p = appPaths(machine, root);
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--deep", p.app]);
    expect(details(p.app)).toMatch(/flags=0x10000\(runtime\)/);
    expect(details(p.peer)).toMatch(/flags=0x10000\(runtime\)/);
    expect(details(p.peer)).toMatch(/Identifier=local\.pompom\.peer/);
    for (const b of [p.app, p.service, p.notifier, p.peer])
      expect(details(b)).toMatch(/Authority=Pompom Local Signing/);
    const stamp = readStamp(p);
    expect(openRequirement(p)).toBe(
      `identifier "local.pompom.app" and certificate leaf = H"${stamp?.signedWith.toLowerCase()}"`,
    );
  });

  it("holds Pompom Read in the App Sandbox, reading only the captures folder", async () => {
    const p = appPaths(machine, root);
    expect(plistValue(p.read, "CFBundleIdentifier")).toBe("local.pompom.read.test");
    expect(plistValue(p.read, "LSBackgroundOnly")).toBe("true");
    expect(details(p.read)).toMatch(/flags=0x10000\(runtime\)/);
    expect(details(p.read)).toMatch(/Authority=Pompom Local Signing/);
    const ent = execFileSync("/bin/sh", [
      "-c",
      '/usr/bin/codesign -d --entitlements - --xml "$1" 2>/dev/null',
      "sh",
      p.read,
    ]).toString();
    expect(ent).toContain("<key>com.apple.security.app-sandbox</key><true/>");
    expect(ent).not.toContain("network");
    expect(ent).toContain(`<string>${realpathSync(p.captures)}/</string>`);
    // It reads a picture staged in a vault's queue, Chinese and English, inside the sandbox.
    const vaultRoot = join(p.captures, "vault-test");
    const { Reader, stageJob } = await import("../capture/read/reader.ts");
    const { createCanvas, GlobalFonts } = await import("@napi-rs/canvas");
    // A Chinese face from macOS itself: the canvas has none of its own, and draws boxes without.
    GlobalFonts.registerFromPath("/System/Library/Fonts/Hiragino Sans GB.ttc", "Hiragino Sans GB");
    const canvas = createCanvas(900, 200);
    const g = canvas.getContext("2d");
    g.fillStyle = "white";
    g.fillRect(0, 0, 900, 200);
    g.fillStyle = "black";
    g.font = "48px sans-serif";
    g.fillText("Pompom reads pictures", 30, 80);
    g.font = "48px Hiragino Sans GB";
    g.fillText("明天下午三点开会", 30, 160);
    const name = stageJob(vaultRoot, { bytes: canvas.toBuffer("image/png") });
    const reader = new Reader({ program: p.readProgram, root: vaultRoot });
    try {
      // Under a loaded Mac this once failed (22 November 2026): the answer and its time are said,
      // so a failure tells a reader's time limit from a refusal.
      const started = Date.now();
      const got = await reader.read(name);
      expect(
        got,
        `Pompom Read answered in ${Date.now() - started} ms: ${JSON.stringify(got).slice(0, 300)}`,
      ).toMatchObject({ ok: true });
      if (!got.ok) return;
      expect(got.width).toBe(900);
      const text = got.lines.map((l) => l.text).join("\n");
      expect(text).toMatch(/Pompom reads pictures/);
      expect(text).toMatch(/明天下午三点开会/);
      expect(got.lines[0]?.box[1]).toBeLessThan(got.lines[1]?.box[1] ?? 0);
      // A name that is not a job file's, and a link out of the folder, are refused.
      writeFileSync(join(vaultRoot, "outside.png"), canvas.toBuffer("image/png"));
      expect(await reader.read("../outside.png")).toEqual({ ok: false, reason: "failed" });
      symlinkSync(join(vaultRoot, "outside.png"), join(vaultRoot, "jobs", "aaaaaaaa-link.png"));
      expect(await reader.read("aaaaaaaa-link.png")).toEqual({ ok: false, reason: "failed" });
    } finally {
      reader.close();
    }
  }, 60_000);

  it("holds Pompom Capture, named Pompom with the hamster, started as its own responsible process", async () => {
    const p = appPaths(machine, root);
    expect(plistValue(p.capture, "CFBundleIdentifier")).toBe("local.pompom.capture.test");
    expect(plistValue(p.capture, "CFBundleDisplayName")).toBe("Pompom");
    expect(plistValue(p.capture, "LSUIElement")).toBe("true");
    expect(existsSync(join(p.capture, "Contents", "Resources", "AppIcon.icns"))).toBe(true);
    for (const b of [p.capture, p.disclaim]) {
      expect(details(b)).toMatch(/flags=0x10000\(runtime\)/);
      expect(details(b)).toMatch(/Authority=Pompom Local Signing/);
    }
    expect(details(p.disclaim)).toMatch(/Identifier=local\.pompom\.disclaim/);
    // Started by the server through pompom-disclaim, on pipes: it becomes Capture (the same
    // process), answers in frames, holds a key and lets it go. Never asked for a capture here:
    // a test never puts a crosshair on the screen.
    const { CaptureHelper } = await import("../capture/screen/helper.ts");
    const { parseKey } = await import("../capture/screen/key.ts");
    const said: string[] = [];
    const h = new CaptureHelper({
      program: p.disclaim,
      // A key no one presses: held for a moment only.
      key: () => parseKey("Ctrl-Option-F19") as never,
      captured: () => {},
      log: (l) => said.push(l),
    });
    try {
      const status = await h.status();
      expect(status, said.join("\n")).toMatchObject({ version: 2, held: true });
      expect(typeof status?.recording).toBe("boolean");
      // Copying (plan item 17): a capture it does not hold is never copied, and the clipboard is
      // left alone; a name or id out of form is refused.
      expect(await h.copy(`${"e5".repeat(16)}.png`, "abc123")).toEqual({ refused: "gone" });
      expect(await h.copy(`${"e5".repeat(16)}.png`)).toEqual({ refused: "gone" });
      expect(await h.status()).toMatchObject({ held: true });
      expect(await h.setKey(null)).toBe(true);
      expect(await h.status()).toMatchObject({ held: false });
      const ps = execFileSync("/bin/ps", ["-axo", "comm="]).toString();
      expect(ps).toContain(p.captureProgram);
      expect(ps).not.toContain(p.disclaim);
    } finally {
      h.close();
    }
    // Started bare (System Settings' Quit & Reopen), it notes it in its own log and ends.
    const bare = spawnSync(p.captureProgram, [], {
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 20_000,
    });
    expect(bare.status).toBe(0);
    expect(readFileSync(join(machine, "logs", "capture.log"), "utf8")).toMatch(
      /started without Pompom/,
    );
    // pompom-disclaim takes no arguments: it starts nothing but the Capture beside it.
    expect(spawnSync(p.disclaim, ["/bin/echo", "x"]).status).toBe(64);
  }, 60_000);

  it("keeps the old paths as links into the app, the old notifier gone", () => {
    const p = appPaths(machine, root);
    expect(lstatSync(p.oldLauncher).isSymbolicLink()).toBe(true);
    expect(readlinkSync(p.oldLauncher)).toBe(p.launcher);
    // The stamp an older Pompom checks, so it never builds over the link.
    expect(readFileSync(`${p.oldLauncher}.version`, "utf8")).toBe(LAUNCHER_VERSION);
    expect(lstatSync(p.oldNotifier).isSymbolicLink()).toBe(true);
    expect(realpathSync(join(p.oldNotifier, "Contents", "MacOS", "PompomNotifier"))).toBe(
      realpathSync(p.notifierProgram),
    );
  });

  it("is not rebuilt when nothing changed; a forced rebuild meets the same requirement", async () => {
    const p = appPaths(machine, root);
    const requirement = openRequirement(p) as string;
    const hash = details(p.app).match(/CDHash=(\w+)/)?.[1];
    expect(await buildApp({ secrets, machine, home: root })).toMatchObject({ built: false });
    expect(details(p.app).match(/CDHash=(\w+)/)?.[1]).toBe(hash);
    // Another build of the same sources, as an update makes: macOS keeps permissions across it.
    expect(await buildApp({ secrets, machine, home: root, force: true })).toMatchObject({
      built: true,
    });
    execFileSync("/usr/bin/codesign", ["--verify", `-R=${requirement}`, p.app]);
  }, 600_000);

  it("builds Open from its two files: a change to rules.swift alone rebuilds it, and the copy refuses arguments it does not take (dock-step3-plan, Steps and 3.5)", async () => {
    const p = appPaths(machine, root);
    const repository = join(import.meta.dirname, "../../../..");
    const read = (f: string) => readFileSync(join(repository, f));
    const sources = {
      open: read("apps/open/main.swift"),
      openRules: Buffer.concat([read("apps/open/rules.swift"), Buffer.from("\n// changed\n")]),
      peer: read("apps/open/peer.swift"),
      notifier: read("apps/notifier/main.swift"),
      read: read("apps/read/main.swift"),
      capture: read("apps/capture/main.swift"),
      icon: read("design/mascot/pompom.png"),
    };
    expect(await buildApp({ secrets, machine, home: root, sources })).toMatchObject({
      built: true,
    });
    // Refused before anything starts: no window, no channel.
    for (const args of [
      ["--window", "-NSAutomaticSpellingCorrectionEnabled", "YES"],
      ["--window", "-AppleLanguages", "NO"],
      ["--window", "-NSAutomaticSpellingCorrectionEnabled"],
    ])
      expect(spawnSync(p.open, args, { timeout: 20_000 }).status).toBe(64);
    // Back to the sources as they are, for the tests after.
    expect(await buildApp({ secrets, machine, home: root, force: true })).toMatchObject({
      built: true,
    });
  }, 900_000);

  it("starts the window copy, the real Open with the writing aids' arguments, and it says hello on its channel (dock-step3-plan 3.12: a menu read before it was set crashed every copy)", async () => {
    const p = appPaths(machine, root);
    const child = spawn(
      p.open,
      [
        "--window",
        "-NSAutomaticSpellingCorrectionEnabled",
        "NO",
        "-WebAutomaticTextReplacementEnabled",
        "NO",
      ],
      { stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, HOME: root } },
    );
    try {
      const said = await new Promise<string>((resolve, reject) => {
        let held = Buffer.alloc(0);
        child.stdout.on("data", (d: Buffer) => {
          held = Buffer.concat([held, d]);
          if (held.length >= 4 && held.length >= 4 + held.readUInt32BE(0))
            resolve(held.subarray(4, 4 + held.readUInt32BE(0)).toString());
        });
        child.on("exit", (code, signal) => reject(new Error(`ended: ${code} ${signal}`)));
        setTimeout(() => reject(new Error("no hello in 20 s")), 20_000).unref();
      });
      expect(JSON.parse(said)).toMatchObject({ pompom: "hello", side: "window" });
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
    } finally {
      child.kill("SIGKILL");
    }
  }, 60_000);

  it("a failed or cut-short build leaves the working app", async () => {
    const p = appPaths(machine, root);
    const hash = details(p.app).match(/CDHash=(\w+)/)?.[1];
    await expect(
      buildApp({ secrets, machine, home: root, force: true, swiftc: "/usr/bin/false" }),
    ).rejects.toThrow("false did not finish");
    // The failure is kept beside the stamp, for these sources, so the server's start waits a day
    // before trying the same again and doctor names it (bug 3, 25 November 2026).
    const failed = readBuildFailure(p);
    expect(failed).toMatchObject({ version: APP_VERSION, message: "false did not finish" });
    expect(failed?.sources).toMatch(/^[0-9a-f]+$/);
    for (const stopAfter of ["staged", "signed"] as const)
      await buildApp({ secrets, machine, home: root, force: true, stopAfter });
    expect(details(p.app).match(/CDHash=(\w+)/)?.[1]).toBe(hash);
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", p.app]);
    // Cut short between the swap and the stamp's move: the stamp read is the one of the app now in
    // place (its Open's code hash), whose requirement that app meets; the next build settles it.
    await buildApp({ secrets, machine, home: root, force: true, stopAfter: "swapped" });
    expect(readStamp(p)?.openCdhash).toBe(details(p.app).match(/CDHash=(\w+)/)?.[1]);
    execFileSync("/usr/bin/codesign", ["--verify", `-R=${openRequirement(p)}`, p.app]);
    expect(existsSync(`${p.stamp}.next`)).toBe(true);
    await buildApp({ secrets, machine, home: root });
    expect(existsSync(`${p.stamp}.next`)).toBe(false);
    // A build that works forgets the failure.
    expect(readBuildFailure(p)).toBeUndefined();
    expect(readStamp(p)?.openCdhash).toBe(details(p.app).match(/CDHash=(\w+)/)?.[1]);
    // As an installed server starts (Stream C): the stamp left by a cut-short swap is settled
    // under the lock, so no peer check asks codesign afterwards.
    await buildApp({ secrets, machine, home: root, force: true, stopAfter: "swapped" });
    expect(existsSync(`${p.stamp}.next`)).toBe(true);
    await settleAppStamp(p);
    expect(existsSync(`${p.stamp}.next`)).toBe(false);
    expect(readStamp(p)?.openCdhash).toBe(details(p.app).match(/CDHash=(\w+)/)?.[1]);
    execFileSync("/usr/bin/codesign", ["--verify", `-R=${openRequirement(p)}`, p.app]);
    // Nothing left of the builds beside it.
    expect(
      execFileSync("/bin/ls", ["-a", machine])
        .toString()
        .split("\n")
        .filter((n) => n.startsWith(".app-build-") || n === ".app-lock"),
    ).toEqual([]);
  }, 600_000);

  it("keeps the certificate-signed app when the certificate does not answer just now", async () => {
    const p = appPaths(machine, root);
    const hash = details(p.app).match(/CDHash=(\w+)/)?.[1];
    const locked: SecretStore = {
      ...secrets,
      get: async () => {
        throw new Error("The Keychain is locked.");
      },
    };
    expect(await buildApp({ secrets: locked, machine, home: root, force: true })).toMatchObject({
      built: false,
      identity: "adhoc",
    });
    expect(details(p.app).match(/CDHash=(\w+)/)?.[1]).toBe(hash);
    expect(details(p.app)).toMatch(/Authority=Pompom Local Signing/);
  }, 60_000);

  it("never takes an ad hoc requirement while a certificate is recorded", () => {
    const p = appPaths(machine, root);
    const stamp = readStamp(p);
    writeFileSync(
      p.stamp,
      JSON.stringify({ ...stamp, signedWith: "adhoc", openCdhash: "a".repeat(40) }),
    );
    try {
      expect(openRequirement(p)).toBeUndefined();
    } finally {
      writeFileSync(p.stamp, JSON.stringify(stamp));
    }
  });

  it("leaves an app newer than its own sources as it is", async () => {
    const p = appPaths(machine, root);
    const stamp = readStamp(p);
    writeFileSync(p.stamp, JSON.stringify({ ...stamp, version: APP_VERSION + 1 }));
    try {
      expect(await buildApp({ secrets, machine, home: root, force: true })).toMatchObject({
        built: false,
      });
    } finally {
      writeFileSync(p.stamp, JSON.stringify(stamp));
    }
  }, 60_000);

  it("two builds at once: one waits for the other, and one app results", async () => {
    const [a, b] = await Promise.all([
      buildApp({ secrets, machine, home: root, force: true }),
      buildApp({ secrets, machine, home: root }),
    ]);
    expect(a.built).toBe(true);
    expect(b.built).toBe(false);
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", appPaths(machine, root).app]);
  }, 600_000);

  describe("the peer check, with the real pompom-peer", () => {
    let vault: string;
    let server: Server;
    let socket: string;
    // Each connection's answer, in the order the connections came.
    const seen: (boolean | undefined)[] = [];
    // How long the server waits before checking a connection (the connect-then-exec case).
    let delay = 0;
    beforeAll(async () => {
      vault = join(root, "vault");
      mkdirSync(vault);
      writeFileSync(join(machine, "config.json"), JSON.stringify({ defaultVault: vault }));
      const p = appPaths(machine, root);
      // Open names the socket as the server does.
      const st = statSync(realpathSync(vault));
      const key = createHash("sha256").update(`${st.dev}:${st.ino}`).digest("hex").slice(0, 16);
      socket = join(machine, "run", `${key}.sock`);
      expect(execFileSync(p.open, ["--where"]).toString().trim()).toBe(socket);
      mkdirSync(join(machine, "run"), { mode: 0o700 });
      const check = helperPeerCheck(p.peer, {
        args: () => [openRequirement(p) as string, p.open],
      });
      server = createServer(async (c: Socket) => {
        c.pause();
        const i = seen.push(undefined) - 1;
        if (delay) await new Promise((r) => setTimeout(r, delay));
        seen[i] = await check(c);
        c.resume();
        c.end("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}");
      });
      await new Promise<void>((r) => server.listen(socket, r));
    });
    afterAll(() => server.close());

    /** Run a program until it ends, and the answer the peer check gave for its first connection. */
    async function peerAnswer(program: string, args: string[] = []): Promise<boolean | undefined> {
      return (await peerAnswers(program, args))[0];
    }

    /** Run a program until it ends, and the answers for each connection it made, in order. */
    async function peerAnswers(
      program: string,
      args: string[] = [],
    ): Promise<(boolean | undefined)[]> {
      const n = seen.length;
      await new Promise<void>((resolve) => {
        const child = spawn(program, args, { stdio: "ignore" });
        const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
        child.on("close", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      // A check still running when the program ended (a delayed one) is waited for.
      for (let t = 0; t < 100 && seen.slice(n).includes(undefined); t++)
        await new Promise((r) => setTimeout(r, 50));
      return seen.slice(n);
    }

    it("on a child's own stdio, trusts the genuine Open as the very process, never another pid", async () => {
      // The window copy's channel is the child's standard input and output, a socket pair
      // (docs/dock-step2-plan.md, 2.2). Open's default-app job answers on it, then waits 0.3 s.
      const p = appPaths(machine, root);
      const check = helperPeerCheck(p.peer, { args: () => [openRequirement(p) as string, p.open] });
      const child = spawn(p.open, ["--default-status"], { stdio: ["pipe", "pipe", "ignore"] });
      const body = Buffer.from(
        JSON.stringify({ v: 1, id: 1, op: "default-app-status", fields: { extensions: [] } }),
      );
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length);
      const answered = new Promise((r) => child.stdout.once("data", r));
      const exited = new Promise((r) => child.on("exit", r));
      child.stdin.write(Buffer.concat([head, body]));
      await answered;
      const [own, other] = await Promise.all([
        check(child.stdout as unknown as Socket, { pid: child.pid as number }),
        check(child.stdout as unknown as Socket, { pid: process.pid }),
      ]);
      child.stdin.end();
      await exited;
      expect(own).toBe(true);
      expect(other).toBe(false);
      // A program that is not Open, on its own stdio: no, whatever pid.
      const node = spawn(
        process.execPath,
        ["-e", "process.stdout.write('x'); setTimeout(() => {}, 3000)"],
        {
          stdio: ["pipe", "pipe", "ignore"],
        },
      );
      await new Promise((r) => node.stdout.once("data", r));
      expect(await check(node.stdout as unknown as Socket, { pid: node.pid as number })).toBe(
        false,
      );
      node.kill();
    }, 30_000);

    it("trusts the genuine Open", async () => {
      // Started with no document: Open asks the server to show Pompom on the vault's socket.
      expect(await peerAnswer(appPaths(machine, root).open)).toBe(true);
    }, 30_000);

    it("refuses Node, curl, and copies of Open elsewhere or signed ad hoc", async () => {
      expect(
        await peerAnswer(process.execPath, [
          "-e",
          `require("node:net").connect(${JSON.stringify(socket)}).on("data",()=>process.exit(0)).write("POST /control/run/open HTTP/1.1\\r\\n\\r\\n")`,
        ]),
      ).toBe(false);
      expect(
        await peerAnswer("/usr/bin/curl", [
          "-s",
          "--unix-socket",
          socket,
          "-X",
          "POST",
          "http://localhost/control/run/open",
        ]),
      ).toBe(false);
      // The same signed app at another place: the right code, not the installed one.
      const elsewhere = join(root, "Elsewhere");
      mkdirSync(elsewhere);
      cpSync(appPaths(machine, root).app, join(elsewhere, "Pompom.app"), {
        recursive: true,
        verbatimSymlinks: true,
      });
      writeFileSync(join(elsewhere, "config.json"), JSON.stringify({ defaultVault: vault }));
      mkdirSync(join(elsewhere, "run"));
      const copy = join(elsewhere, "Pompom.app", "Contents", "MacOS", "Pompom");
      // It sends to its own machine folder's socket: pointed at ours by a link.
      execFileSync("/bin/ln", ["-s", socket, join(elsewhere, "run", socket.replace(/^.*\//, ""))]);
      expect(await peerAnswer(copy)).toBe(false);
      // Signed ad hoc, at the installed place's twin: the requirement's certificate is missing.
      execFileSync("/usr/bin/codesign", ["--force", "-s", "-", "--options", "runtime", copy]);
      expect(await peerAnswer(copy)).toBe(false);
    }, 60_000);

    it("a program that connects, then becomes the genuine Open by exec, is not told apart", async () => {
      // macOS gives the peer's audit token from the process that holds that end now, so after the
      // exec the check finds the genuine Open. Accepted and written down (the plan's "What it does
      // not close": a forged grant does the same in fewer steps). Kept as a tripwire: if macOS
      // starts saying no here, that line of the plan is out of date. The server checks after the exec.
      const src = join(root, "connect-exec.c");
      const fixture = join(root, "connect-exec");
      writeFileSync(
        src,
        `#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
int main(int argc, char **argv) {
  if (argc < 3) return 2;
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  struct sockaddr_un a = {0};
  a.sun_family = AF_UNIX;
  strncpy(a.sun_path, argv[1], sizeof a.sun_path - 1);
  if (fd < 0 || connect(fd, (struct sockaddr *)&a, sizeof a) != 0) return 3;
  const char *req = "POST /control/run/open HTTP/1.1\\r\\nContent-Length: 0\\r\\n\\r\\n";
  if (write(fd, req, strlen(req)) < 0) return 4;
  /* The socket is kept open across the exec: Open now holds it. */
  execv(argv[2], argv + 2);
  return 5;
}
`,
      );
      execFileSync("/usr/bin/cc", ["-o", fixture, src]);
      delay = 500;
      try {
        const answers = await peerAnswers(fixture, [socket, appPaths(machine, root).open]);
        // The fixture's connection first, then Open's own, which is genuine.
        expect(answers[0]).toBe(true);
        expect(answers[1]).toBe(true);
      } finally {
        delay = 0;
      }
    }, 60_000);
  });
});

describe('Pompom Capture\'s identity held out of rc2 (8 December 2026, "Hold")', () => {
  // The per-person id (app version 6) failed on a fresh account in the rc2 walk, so 0.1 keeps the
  // one shared id. The version goes forward, never back: an app newer than its sources is never
  // rebuilt, so an app built at 6 would keep the held identity.
  it("builds Pompom Capture with the one shared id again", () => {
    expect(CAPTURE_PLIST).toContain("<string>local.pompom.capture.test</string>");
    expect(CAPTURE_PLIST).toContain("<key>CFBundleDisplayName</key><string>Pompom</string>");
    expect(CAPTURE_PLIST).not.toMatch(/local\.pompom\.capture\.[0-9a-f]{8}/);
  });

  it("rebuilds an app built at the held version 6", async () => {
    expect(APP_VERSION).toBeGreaterThan(6);
    const machine = mkdtempSync(join(tmpdir(), "pompom-hold-"));
    try {
      const p = appPaths(machine, machine);
      writeFileSync(p.stamp, JSON.stringify({ version: 6, sources: "held", signedWith: "adhoc" }));
      let builds = 0;
      const sources: Sources = {
        open: Buffer.from("open"),
        openRules: Buffer.from("rules"),
        peer: Buffer.from("peer"),
        notifier: Buffer.from("notifier"),
        read: Buffer.from("read"),
        capture: Buffer.from("capture"),
        icon: Buffer.from("icon"),
      };
      await refreshApp(
        p,
        async () => {
          builds++;
        },
        sources,
        () => true,
      );
      expect(builds).toBe(1);
    } finally {
      rmSync(machine, { recursive: true, force: true });
    }
  });
});

describe("the stamp settled at a server's start", () => {
  it("removes a next stamp whose Open is not in place, under the lock, and leaves no lock", async () => {
    const machine = mkdtempSync(join(tmpdir(), "pompom-settle-"));
    try {
      const p = appPaths(machine, machine);
      // Nothing left: nothing done, no lock taken.
      await settleAppStamp(p);
      expect(existsSync(p.lock)).toBe(false);
      const stamp = { version: APP_VERSION, sources: "s", signedWith: "adhoc" };
      writeFileSync(p.stamp, JSON.stringify(stamp));
      writeFileSync(`${p.stamp}.next`, JSON.stringify({ ...stamp, openCdhash: "a".repeat(40) }));
      await settleAppStamp(p);
      expect(existsSync(`${p.stamp}.next`)).toBe(false);
      expect(readStamp(p)).toEqual(stamp);
      expect(existsSync(p.lock)).toBe(false);
    } finally {
      rmSync(machine, { recursive: true, force: true });
    }
  });
});

describe("the app refreshed after an update (refreshAppAfterUpdate)", () => {
  const sources: Sources = {
    open: Buffer.from("open"),
    openRules: Buffer.from("rules"),
    peer: Buffer.from("peer"),
    notifier: Buffer.from("notifier"),
    read: Buffer.from("read"),
    capture: Buffer.from("capture"),
    icon: Buffer.from("icon"),
  };
  it("settles a stamp left by a build cut short before the stamp decides, then builds with the lock free", async () => {
    const machine = mkdtempSync(join(tmpdir(), "pompom-refresh-"));
    try {
      const p = appPaths(machine, machine);
      const stamp = { version: APP_VERSION, sources: "older", signedWith: "adhoc" };
      writeFileSync(p.stamp, JSON.stringify(stamp));
      writeFileSync(`${p.stamp}.next`, JSON.stringify({ ...stamp, openCdhash: "a".repeat(40) }));
      const seen: { next: boolean; lock: boolean }[] = [];
      await refreshApp(
        p,
        async () => {
          seen.push({ next: existsSync(`${p.stamp}.next`), lock: existsSync(p.lock) });
        },
        sources,
        () => true,
      );
      // Built once, after the leftover was settled and its lock let go.
      expect(seen).toEqual([{ next: false, lock: false }]);
      expect(readStamp(p)).toEqual(stamp);
    } finally {
      rmSync(machine, { recursive: true, force: true });
    }
  });

  it("settles even when nothing is built, and builds nothing without a stamp, Apple's tools or a newer app", async () => {
    const machine = mkdtempSync(join(tmpdir(), "pompom-refresh-"));
    try {
      const p = appPaths(machine, machine);
      let builds = 0;
      const build = async () => {
        builds++;
      };
      // Never built and no compilers: nothing (no install window).
      await refreshApp(p, build, sources, () => false);
      // No compilers: the app in place stays.
      const stamp = { version: APP_VERSION, sources: "older", signedWith: "adhoc" };
      writeFileSync(p.stamp, JSON.stringify(stamp));
      await refreshApp(p, build, sources, () => false);
      // An app from a newer Pompom is never built over with an older one; its leftover still settles.
      writeFileSync(p.stamp, JSON.stringify({ ...stamp, version: APP_VERSION + 1 }));
      writeFileSync(`${p.stamp}.next`, JSON.stringify({ ...stamp, openCdhash: "b".repeat(40) }));
      await refreshApp(p, build, sources, () => true);
      expect(existsSync(`${p.stamp}.next`)).toBe(false);
      expect(builds).toBe(0);
      // A build that fails is quiet: the server's start never throws.
      writeFileSync(p.stamp, JSON.stringify(stamp));
      await expect(
        refreshApp(
          p,
          () => Promise.reject(new Error("no")),
          sources,
          () => true,
        ),
      ).resolves.toBeUndefined();
    } finally {
      rmSync(machine, { recursive: true, force: true });
    }
  });
});

describe("an app never built is built as the server starts (bug 3, 25 November 2026)", () => {
  const sources: Sources = {
    open: Buffer.from("open"),
    openRules: Buffer.from("rules"),
    peer: Buffer.from("peer"),
    notifier: Buffer.from("notifier"),
    read: Buffer.from("read"),
    capture: Buffer.from("capture"),
    icon: Buffer.from("icon"),
  };
  const now = Date.UTC(2026, 10, 25, 12);

  // The kept failure is trusted only as an owner-only file, which Windows's mode bits cannot say
  // (every file reads 0o666 there); the app and its record are the Mac's.
  it.skipIf(process.platform === "win32")(
    "builds it once Apple's tools are here, and leaves a build of the same sources that failed for a day",
    async () => {
      const machine = mkdtempSync(join(tmpdir(), "pompom-refresh-"));
      try {
        const p = appPaths(machine, machine);
        let builds = 0;
        const build = async () => {
          builds++;
        };
        const start = (at: number) =>
          refreshApp(
            p,
            build,
            sources,
            () => true,
            {},
            () => at,
          );
        // Kept as the build keeps it: the owner's own file, whatever the umask (Codex recheck).
        const keep = (text: string) => {
          rmSync(`${p.stamp}.failed`, { force: true });
          writeFileSync(`${p.stamp}.failed`, text, { mode: 0o600 });
        };
        // Never built, no failure kept: built (before, never: Finder stayed off for good).
        await start(now);
        expect(builds).toBe(1);
        // Failed an hour ago, for these sources: left.
        const hash = sourcesHash(sources, realCaptures(p), false);
        const failure = { version: APP_VERSION, sources: hash, at: now - 3_600_000, message: "x" };
        keep(JSON.stringify(failure));
        await start(now);
        expect(builds).toBe(1);
        // A day on, tried again; other sources (an update) or another app version, at once.
        await start(now + BUILD_RETRY_MS);
        expect(builds).toBe(2);
        keep(JSON.stringify({ ...failure, sources: "older" }));
        await start(now);
        expect(builds).toBe(3);
        keep(JSON.stringify({ ...failure, version: APP_VERSION - 1 }));
        await start(now);
        expect(builds).toBe(4);
        // A failure before the sources were read (no tools then): tried.
        keep(JSON.stringify({ ...failure, sources: undefined }));
        await start(now);
        expect(builds).toBe(5);
        // A record that is not one is no reason to wait.
        keep("{");
        await start(now);
        expect(builds).toBe(6);
        // Nor one others could have written (Codex review: a planted record must not hold it off).
        keep(JSON.stringify(failure));
        chmodSync(`${p.stamp}.failed`, 0o666);
        await start(now);
        expect(builds).toBe(7);
      } finally {
        rmSync(machine, { recursive: true, force: true });
      }
    },
  );

  it("names the compiler's own first error, cut short", () => {
    expect(whyFailed("warning: a\nmain.swift:3:5: error: cannot find 'x' in scope\n  x()\n")).toBe(
      "main.swift:3:5: error: cannot find 'x' in scope",
    );
    expect(whyFailed("\nld: something went wrong\n\n")).toBe("ld: something went wrong");
    expect(whyFailed("")).toBe("");
    expect(whyFailed(`error: ${"y".repeat(400)}`)).toHaveLength(300);
  });
});

describe.skipIf(process.platform !== "darwin")(
  "the kinds a drop on the Dock tile may bring (docs/dock-steps4-6-plan.md, 4.1)",
  () => {
    const field = (text: string, key: string) => {
      const dir = mkdtempSync(join(tmpdir(), "pompom-plist-"));
      try {
        const f = join(dir, "Info.plist");
        writeFileSync(f, text);
        execFileSync("/usr/bin/plutil", ["-lint", "-s", f]);
        const r = spawnSync("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", f]);
        return r.status === 0 ? r.stdout.toString().trim() : undefined;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it("with the window off, Open's plist is as before: Markdown and folders only", () => {
      expect(openPlist(false)).toBe(OPEN_PLIST);
      expect(field(OPEN_PLIST, "CFBundleDocumentTypes")).toBe("2");
      // Plain text appears only as what Markdown conforms to, never as a kind Open takes.
      for (const kind of CAPTURE_KINDS.filter((k) => k !== "public.plain-text"))
        expect(OPEN_PLIST).not.toContain(kind);
      expect(OPEN_PLIST.match(/public\.plain-text/g)).toHaveLength(1);
      expect(field(OPEN_PLIST, "CFBundleDocumentTypes.0.LSItemContentTypes")).toBe("1");
      expect(field(OPEN_PLIST, "CFBundleDocumentTypes.1.LSItemContentTypes")).toBe("1");
    });

    it("with the window on, PDFs, pictures and plain text at rank None, Markdown still first at Alternate", () => {
      const on = openPlist(true);
      expect(field(on, "CFBundleDocumentTypes")).toBe("3");
      expect(field(on, "CFBundleDocumentTypes.0.LSHandlerRank")).toBe("Alternate");
      expect(field(on, "CFBundleDocumentTypes.0.LSItemContentTypes.0")).toBe(
        "net.daringfireball.markdown",
      );
      expect(field(on, "CFBundleDocumentTypes.1.LSItemContentTypes.0")).toBe("public.folder");
      expect(field(on, "CFBundleDocumentTypes.2.LSHandlerRank")).toBe("None");
      const kinds = CAPTURE_KINDS.map((_, i) =>
        field(on, `CFBundleDocumentTypes.2.LSItemContentTypes.${i}`),
      );
      expect(kinds).toEqual([
        "com.adobe.pdf",
        "public.png",
        "public.jpeg",
        "com.compuserve.gif",
        "org.webmproject.webp",
        "public.heic",
        "public.tiff",
        "com.microsoft.bmp",
        "public.plain-text",
      ]);
    });

    it("a change in the window's answer rebuilds the app, and the same answer does not", async () => {
      const machine = mkdtempSync(join(tmpdir(), "pompom-refresh-"));
      const sources: Sources = {
        open: Buffer.from("open"),
        openRules: Buffer.from("rules"),
        peer: Buffer.from("peer"),
        notifier: Buffer.from("notifier"),
        read: Buffer.from("read"),
        capture: Buffer.from("capture"),
        icon: Buffer.from("icon"),
      };
      try {
        const p = appPaths(machine, machine);
        const off = sourcesHash(sources, realCaptures(p), false);
        expect(sourcesHash(sources, realCaptures(p), true)).not.toBe(off);
        writeFileSync(
          p.stamp,
          JSON.stringify({ version: APP_VERSION, sources: off, signedWith: "adhoc" }),
        );
        let builds = 0;
        const build = async () => {
          builds++;
        };
        setAppWindowOn(false);
        await refreshApp(p, build, sources, () => true);
        expect(builds).toBe(0);
        setAppWindowOn(true);
        await refreshApp(p, build, sources, () => true);
        expect(builds).toBe(1);
      } finally {
        setAppWindowOn(false);
        rmSync(machine, { recursive: true, force: true });
      }
    });
  },
);

describe.skipIf(process.platform === "win32")("the Applications entry", () => {
  it("never reads or writes the real ~/Applications under the test runner", async () => {
    const real = appPaths(join(tmpdir(), "pompom-no-machine"), homedir());
    expect(realHomeInTests(real)).toBe(true);
    expect(realHomeInTests(appPaths(join(tmpdir(), "m"), join(tmpdir(), "home")))).toBe(false);
    const said: string[] = [];
    let made = 0;
    await ensureApplicationsEntry(real, { log: (l) => said.push(l), makeAlias: () => void made++ });
    expect(applicationsEntryState(real)).toBe("current");
    expect([made, said]).toEqual([0, []]);
  });

  let home: string;
  let p: ReturnType<typeof appPaths>;
  let log: string[];
  let options: EntryOptions;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "pompom-entry-"));
    p = appPaths(join(home, "Library", "Application Support", "Pompom"), home);
    mkdirSync(p.app, { recursive: true });
    log = [];
    options = {
      // An alias stood in for by a file: the real Foundation round is below, on a Mac only.
      makeAlias: (target, entry) => writeFileSync(entry, JSON.stringify({ target })),
      aliasTarget: (entry) => {
        try {
          return (JSON.parse(readFileSync(entry, "utf8")) as { target?: string }).target;
        } catch {
          return undefined;
        }
      },
      log: (line) => log.push(line),
    };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("makes the Applications folder and an alias to the built app, and keeps the right entry", async () => {
    await ensureApplicationsEntry(p, options);
    expect(p.applicationsEntry).toBe(join(home, "Applications", "Pompom.app"));
    expect(statSync(join(home, "Applications")).mode & 0o777).toBe(0o755);
    expect(lstatSync(p.applicationsEntry).isSymbolicLink()).toBe(false);
    expect(options.aliasTarget?.(p.applicationsEntry)).toBe(p.app);
    expect(log).toEqual(["Made ~/Applications/Pompom.app as a Finder alias."]);
    const before = statSync(p.applicationsEntry);
    await ensureApplicationsEntry(p, options);
    expect(statSync(p.applicationsEntry).ino).toBe(before.ino);
    expect(statSync(p.applicationsEntry).mtimeMs).toBe(before.mtimeMs);
    expect(log).toHaveLength(1);
    expect(applicationsEntryWarning(p, options)).toBeUndefined();
  });

  it("falls back to a link when the alias maker fails, says which, and keeps that link", async () => {
    await ensureApplicationsEntry(p, {
      ...options,
      makeAlias: (_target, entry) => {
        writeFileSync(entry, "unfinished alias");
        throw new Error("injected failure");
      },
    });
    expect(lstatSync(p.applicationsEntry).isSymbolicLink()).toBe(true);
    expect(readlinkSync(p.applicationsEntry)).toBe(p.app);
    expect(log.join("\n")).toContain("symbolic link (the Finder alias could not be made)");
    const inode = lstatSync(p.applicationsEntry).ino;
    await ensureApplicationsEntry(p, options);
    expect(lstatSync(p.applicationsEntry).ino).toBe(inode);
    expect(log).toHaveLength(1);
  });

  it.each(["alias", "link"])("replaces our stale %s into the machine folder", async (kind) => {
    mkdirSync(join(home, "Applications"));
    const old = join(p.machine, "old", "Pompom.app");
    if (kind === "alias") options.makeAlias?.(old, p.applicationsEntry);
    else symlinkSync(old, p.applicationsEntry);
    expect(applicationsEntryState(p, options)).toBe("stale");
    await ensureApplicationsEntry(p, options);
    expect(options.aliasTarget?.(p.applicationsEntry)).toBe(p.app);
    expect(log).toEqual(["Made ~/Applications/Pompom.app as a Finder alias."]);
  });

  it.each([
    "file",
    "folder",
    "alias",
    "link",
    "dangling",
    "live in machine",
    "escaped",
    "dot parts",
  ])("keeps a foreign %s and gives doctor's plain line", async (kind) => {
    mkdirSync(join(home, "Applications"));
    const other = join(home, "another app");
    mkdirSync(other);
    if (kind === "file") writeFileSync(p.applicationsEntry, "my file");
    else if (kind === "folder") mkdirSync(p.applicationsEntry);
    else if (kind === "alias") options.makeAlias?.(other, p.applicationsEntry);
    else if (kind === "live in machine") {
      const live = join(p.machine, "another app");
      mkdirSync(live);
      symlinkSync(live, p.applicationsEntry);
    } else if (kind === "escaped") {
      symlinkSync(other, join(p.machine, "escape"));
      symlinkSync(join(p.machine, "escape", "missing"), p.applicationsEntry);
    } else if (kind === "dot parts") {
      mkdirSync(join(other, "child"));
      mkdirSync(join(other, "Pompom.app"));
      symlinkSync(join(other, "child"), join(p.machine, "escape"));
      symlinkSync(`${p.machine}/escape/../Pompom.app`, p.applicationsEntry);
    } else symlinkSync(kind === "dangling" ? `${other}-missing` : other, p.applicationsEntry);
    const before = lstatSync(p.applicationsEntry);
    await ensureApplicationsEntry(p, options);
    expect(lstatSync(p.applicationsEntry).ino).toBe(before.ino);
    expect(log).toEqual([APPLICATIONS_CONFLICT]);
    expect(applicationsEntryWarning(p, options)).toBe(
      "~/Applications/Pompom.app is not Pompom's entry; Spotlight may not find Pompom.",
    );
  });

  it("keeps a relative link to the current app and a link through another spelling of its folder", async () => {
    mkdirSync(join(home, "Applications"));
    symlinkSync("../Library/Application Support/Pompom/Pompom.app", p.applicationsEntry);
    const inode = lstatSync(p.applicationsEntry).ino;
    await ensureApplicationsEntry(p, options);
    expect(lstatSync(p.applicationsEntry).ino).toBe(inode);
    rmSync(p.applicationsEntry);
    symlinkSync(p.machine, join(home, "machine"));
    symlinkSync(join(home, "machine", "Pompom.app"), p.applicationsEntry);
    await ensureApplicationsEntry(p, options);
    expect(readlinkSync(p.applicationsEntry)).toBe(join(home, "machine", "Pompom.app"));
    expect(log).toEqual([]);
  });

  it.each([false, true])(
    "leaves an entry changed during alias creation (stale: %s)",
    async (stale) => {
      mkdirSync(join(home, "Applications"));
      if (stale) symlinkSync(join(p.machine, "gone"), p.applicationsEntry);
      await ensureApplicationsEntry(p, {
        ...options,
        makeAlias: (target, entry) => {
          options.makeAlias?.(target, entry);
          rmSync(p.applicationsEntry, { force: true });
          writeFileSync(p.applicationsEntry, "mine now");
        },
      });
      expect(readFileSync(p.applicationsEntry, "utf8")).toBe("mine now");
      expect(log.join("\n")).toContain("changed while Pompom was making its entry");
    },
  );

  it("does not write through a linked Applications folder", async () => {
    const elsewhere = join(home, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(home, "Applications"));
    await ensureApplicationsEntry(p, options);
    expect(existsSync(join(elsewhere, "Pompom.app"))).toBe(false);
    expect(log.join("\n")).toContain("Could not make ~/Applications/Pompom.app");
  });

  it.each([APP_VERSION, APP_VERSION + 1])(
    "repairs the entry on refresh with app version %i and no tools",
    async (version) => {
      writeFileSync(p.stamp, JSON.stringify({ version, sources: "other", signedWith: "adhoc" }));
      let builds = 0;
      await refreshApp(
        p,
        async () => {
          builds++;
        },
        undefined,
        () => false,
        options,
      );
      expect(builds).toBe(0);
      expect(applicationsEntryState(p, options)).toBe("current");
      expect(log).toEqual(["Made ~/Applications/Pompom.app as a Finder alias."]);
    },
  );

  it.skipIf(!canBuild)("repairs the entry when a build keeps a newer app", async () => {
    writeFileSync(
      p.stamp,
      JSON.stringify({ version: APP_VERSION + 1, sources: "newer", signedWith: "adhoc" }),
    );
    const sources: Sources = {
      open: Buffer.from("open"),
      openRules: Buffer.from("rules"),
      peer: Buffer.from("peer"),
      notifier: Buffer.from("notify"),
      read: Buffer.from("read"),
      capture: Buffer.from("capture"),
      icon: Buffer.from("icon"),
    };
    const result = await buildApp({
      secrets: memoryStore(),
      machine: p.machine,
      home,
      sources,
      ...options,
    });
    expect(result.built).toBe(false);
    expect(applicationsEntryState(p, options)).toBe("current");
  });
});

describe.skipIf(!canBuild)("the Applications entry with Foundation", () => {
  let root: string;
  let helper: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "pompom-alias-"));
    helper = join(root, "pompom-alias");
    const source = join(root, "alias.swift");
    writeFileSync(source, ALIAS_SOURCE);
    execFileSync("/usr/bin/swiftc", ["-o", helper, source], { timeout: 120_000 });
  }, 150_000);
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("makes a real Finder alias, keeps it, repairs it after its old target goes, and refuses another alias", async () => {
    const home = join(root, "home");
    const p = appPaths(join(home, "machine"), home);
    mkdirSync(p.app, { recursive: true });
    mkdirSync(join(p.machine, "bin"));
    cpSync(helper, p.aliasHelper);
    const options: EntryOptions = {
      makeAlias: (target, entry) => {
        execFileSync(helper, ["make", target, entry]);
      },
      log: () => {},
    };
    await ensureApplicationsEntry(p, options);
    expect(lstatSync(p.applicationsEntry).isFile()).toBe(true);
    expect(applicationsEntryState(p)).toBe("current");
    const inode = statSync(p.applicationsEntry).ino;
    await ensureApplicationsEntry(p, options);
    expect(statSync(p.applicationsEntry).ino).toBe(inode);
    // A rebuild replaces the bundle's inode, then removes the old bundle before checking the alias.
    renameSync(p.app, join(p.machine, "previous.app"));
    mkdirSync(p.app);
    rmSync(join(p.machine, "previous.app"), { recursive: true });
    await ensureApplicationsEntry(p, options);
    expect(applicationsEntryState(p)).toBe("current");
    rmSync(p.applicationsEntry);
    const old = join(p.machine, "old.app");
    mkdirSync(old);
    options.makeAlias?.(old, p.applicationsEntry);
    rmSync(old, { recursive: true });
    expect(applicationsEntryState(p)).toBe("stale");
    await ensureApplicationsEntry(p, options);
    expect(applicationsEntryState(p)).toBe("current");
    rmSync(p.applicationsEntry);
    const other = join(home, "other.app");
    mkdirSync(other);
    options.makeAlias?.(other, p.applicationsEntry);
    const bytes = readFileSync(p.applicationsEntry);
    await ensureApplicationsEntry(p, options);
    expect(readFileSync(p.applicationsEntry)).toEqual(bytes);
    expect(applicationsEntryWarning(p)).toBe(APPLICATIONS_CONFLICT);
  });
});

// Who counts as the user's own act when Open is sent a file (apps/open/main.swift,
// OWN_ACT_SENDERS): Finder, Spotlight and the Dock, Apple's own, checked against the real apps.
describe.skipIf(process.platform !== "darwin" || !existsSync("/usr/bin/codesign"))(
  "Open's own-act senders",
  () => {
    const source = readFileSync(
      join(import.meta.dirname, "..", "..", "..", "..", "apps", "open", "main.swift"),
      "utf8",
    );
    const literal = /let OWN_ACT_SENDERS =\s*"((?:[^"\\]|\\.)*)"/.exec(source)?.[1];
    const requirement = literal?.replace(/\\"/g, '"') ?? "";
    /** codesign's answer: 0 the app meets the requirement, 3 it does not; anything else is an error. */
    const meets = (app: string) => {
      expect(existsSync(app), app).toBe(true);
      const status = spawnSync("/usr/bin/codesign", ["-v", `-R=${requirement}`, app], {
        stdio: "ignore",
      }).status;
      expect([0, 3], `codesign on ${app}`).toContain(status);
      return status === 0;
    };

    it("are Finder, Spotlight and the Dock", () => {
      expect(requirement).toMatch(/^anchor apple and /);
      for (const app of ["Finder", "Spotlight", "Dock"])
        expect(meets(`/System/Library/CoreServices/${app}.app`), app).toBe(true);
    });

    it("are not Terminal, Script Editor or Shortcuts, which run what any program asks", () => {
      for (const app of [
        "/System/Applications/Utilities/Terminal.app",
        "/System/Applications/Utilities/Script Editor.app",
        "/System/Applications/Shortcuts.app",
      ])
        expect(meets(app), app).toBe(false);
    });
  },
);

// Open started with no document marks the user's own launch (dock-steps4-6-plan 6.1): its own
// open-application event, read while current, sent by the Dock, Spotlight or Finder, sends `finder`,
// which ends a Quit the user kept; any other launch still sends `other`. Read from the source;
// the live check (a terminal's `open -a` sends `other`) is by hand with the app built.
it("Open's launch with no document is the user's own only when the Dock, Spotlight or Finder sent it", () => {
  const source = readFileSync(
    join(import.meta.dirname, "..", "..", "..", "..", "apps", "open", "main.swift"),
    "utf8",
  );
  const start = source.indexOf("func applicationDidFinishLaunching(");
  const body = source.slice(start, source.indexOf("\n  }\n", start));
  const read = body.indexOf("NSAppleEventManager.shared().currentAppleEvent");
  const later = body.indexOf("asyncAfter");
  // Read before the wait: by then the current event is no longer the launch's.
  expect(read).toBeGreaterThan(-1);
  expect(read).toBeLessThan(later);
  expect(body).toContain("AEEventID(kAEOpenApplication)");
  expect(body).toContain("sentByOwnAct(launch)");
  expect(body).toContain('from: ownLaunch ? "finder" : "other"');
  expect(body).not.toMatch(/sendToServer\(paths: \[\], more: 0, from: "other"\)/);
  // With no document, `finder` still reaches the server (the server believes it only from Open).
  const send = source.slice(source.indexOf("func openOnServer("));
  expect(send.slice(0, send.indexOf("\n}\n"))).toMatch(
    /\} else if from == "finder" \{\s*(\/\/[^\n]*\s*)*body\["from"\] = from/,
  );
});
