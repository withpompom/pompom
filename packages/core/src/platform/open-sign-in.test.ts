// Sign-in links stay with the server (docs/signin-plan.md): it opens the browser itself, from its
// own list of browsers and its own screen, and the terminal is told only whether it did.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSignedIn } from "../commands/open-command.ts";
import { PlainError } from "../commands/registry.ts";
import { type BrowserFound, browserForProgId, progIdFrom, type WindowsChoice } from "./browsers.ts";
import {
  launcherFailed,
  outOfService,
  screenEnv,
  signInOpener,
  spawnDetached,
} from "./open-sign-in.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-signin-"));
  // INVOCATION_ID: a CI runner is itself a systemd service, which would move the browser into
  // systemd's scope; that case has its own tests (outOfService).
  for (const name of [
    "SSH_CONNECTION",
    "SSH_CLIENT",
    "SSH_TTY",
    "WSL_DISTRO_NAME",
    "INVOCATION_ID",
  ])
    vi.stubEnv(name, undefined);
  vi.stubEnv("DISPLAY", ":0");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const FIREFOX: BrowserFound = {
  name: "firefox",
  label: "Firefox",
  program: "/usr/bin/open",
  args: ["-a", "/Applications/Firefox.app"],
};

function opener(
  spawned: string[][],
  now = (() => {
    let t = 0;
    return () => (t += 3000);
  })(),
  spawn?: (program: string, args: string[], env: NodeJS.ProcessEnv) => void | Promise<void>,
) {
  let n = 0;
  return signInOpener({
    link: () => `http://127.0.0.1:4747/signin?code=secret${++n}`,
    address: () => "http://pompom.localhost:4747",
    dir: () => join(dir, "run"),
    browsers: () => [FIREFOX],
    spawn:
      spawn ??
      ((program, args) => {
        spawned.push([program, ...args]);
      }),
    now,
  });
}

describe("the server's sign-in opener", () => {
  it("opens the browser named from its own list, with a page that forwards to the link", async () => {
    const spawned: string[][] = [];
    const answer = await opener(spawned)({ browser: "firefox" });
    expect(answer).toEqual({
      opened: true,
      address: "http://pompom.localhost:4747",
      browser: "Firefox",
    });
    expect(JSON.stringify(answer)).not.toMatch(/code=|signin/);
    expect(spawned).toHaveLength(1);
    const run = spawned[0] as string[];
    // The program is the one this computer's list holds, never one the caller named.
    expect(run.slice(0, 3)).toEqual(["/usr/bin/open", "-a", "/Applications/Firefox.app"]);
    // The link is in no program's arguments: only an owner-only page holds it.
    expect(run.join(" ")).not.toContain("code=");
    const page = run.at(-1) as string;
    expect(readFileSync(page, "utf8")).toContain("code=secret1");
    if (process.platform !== "win32") {
      expect(statSync(page).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, "run")).mode & 0o777).toBe(0o700);
    }
  });

  it("on Windows, gives the page to the default browser by name, never to the program set for .html (Word, on a friend's computer)", async () => {
    const EDGE: BrowserFound = {
      name: "edge",
      label: "Edge",
      program: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      args: [],
    };
    const CHROME: BrowserFound = {
      ...EDGE,
      name: "chrome",
      label: "Chrome",
      program: "C:\\c\\chrome.exe",
    };
    const FX: BrowserFound = {
      ...EDGE,
      name: "firefox",
      label: "Firefox",
      program: "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
    };
    const run = async (found: BrowserFound[], choice: WindowsChoice, request = {}) => {
      const spawned: string[][] = [];
      const links: { browser?: string }[] = [];
      const answer = await signInOpener({
        link: (w) => {
          links.push(w);
          return "http://127.0.0.1:4747/signin?code=x";
        },
        address: () => "http://127.0.0.1:4747",
        dir: () => join(dir, "run"),
        browsers: () => found,
        system: "win32",
        windowsChoice: async () => choice,
        spawn: (program, args) => {
          spawned.push([program, ...args]);
        },
      })(request);
      return { answer, program: spawned[0]?.[0], links };
    };
    const both = [EDGE, CHROME];
    // The friend's computer: Edge for links, Word for .html. Edge by its own program.
    const friend = await run(both, { https: "MSEdgeHTM", html: "Word.Document.12" });
    expect(friend.program).toBe(EDGE.program);
    expect(friend.answer).toMatchObject({ opened: true, browser: "Edge" });
    // The browser chosen for links, a per-user install's suffix too; the session keeps its name.
    const chrome = await run(both, { https: "ChromeHTML.ABC123", html: "Word.Document.12" });
    expect(chrome.program).toBe(CHROME.program);
    expect(chrome.links).toEqual([{ browser: "chrome" }]);
    // One program chosen for both, Pompom knowing it: by its own program too, since Windows' own
    // way asked which app to use once another took .html files (the Windows 11 test machine, 3 November 2026).
    const same = await run(both, { https: "MSEdgeHTM", html: "MSEdgeHTM" });
    expect(same.program).toBe(EDGE.program);
    expect((await run(both, { https: "ChromeHTML", html: "ChromeHTML" })).program).toBe(
      CHROME.program,
    );
    // Firefox in its usual folder (its ProgId's hash names that folder): by its program.
    const usual = "-308046B0AF4A39CB";
    expect(
      (await run([EDGE, FX], { https: `FirefoxURL${usual}`, html: `FirefoxHTML${usual}` })).program,
    ).toBe(FX.program);
    expect(
      (await run([EDGE, FX], { https: `FirefoxURL${usual}`, html: "Word.Document.12" })).program,
    ).toBe(FX.program);
    // Firefox's own pair for another installation (a Nightly): Windows' own way reaches it.
    const nightly = await run([EDGE, FX], {
      https: "FirefoxURL-6F193CCC56814779",
      html: "FirefoxHTML-6F193CCC56814779",
    });
    expect(nightly.links).toEqual([{}]);
    expect([EDGE.program, FX.program]).not.toContain(nightly.program);
    // The usual hash names C:'s folder alone: one on another drive is not taken for it.
    const onD = { ...FX, program: "D:\\Program Files\\Mozilla Firefox\\firefox.exe" };
    expect(
      (await run([EDGE, onD], { https: `FirefoxURL${usual}`, html: `FirefoxHTML${usual}` })).links,
    ).toEqual([{}]);
    // The usual hash but a Firefox found in another folder: not taken for it.
    const x86 = { ...FX, program: "C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe" };
    expect(
      (await run([EDGE, x86], { https: `FirefoxURL${usual}`, html: `FirefoxHTML${usual}` })).links,
    ).toEqual([{}]);
    // A Firefox elsewhere (per user, 32-bit) with .html elsewhere: the Firefox found, as before.
    expect(
      (await run([EDGE, x86], { https: "FirefoxURL-E7CF176E110C211B", html: "Word.Document.12" }))
        .program,
    ).toBe(x86.program);
    // Another installation with .html elsewhere: the Firefox found, the best Pompom can do.
    const two = await run([EDGE, FX], {
      https: "FirefoxURL-6F193CCC56814779",
      html: "Word.Document.12",
    });
    expect(two.program).toBe(FX.program);
    // One Pompom does not know (Opera) that also takes .html: Windows' own way reaches it.
    const opera = await run(both, { https: "OperaStable", html: "OperaStable" });
    expect(opera.links).toEqual([{}]);
    expect([EDGE.program, CHROME.program]).not.toContain(opera.program);
    // Not known, with .html going elsewhere, or nothing chosen: Edge, which Windows has.
    expect((await run(both, { https: "OperaStable", html: "Word.Document.12" })).program).toBe(
      EDGE.program,
    );
    expect((await run(both, {})).program).toBe(EDGE.program);
    // Known but not found here: as one not known.
    expect((await run([EDGE], { https: "ChromeHTML", html: "Word.Document.12" })).program).toBe(
      EDGE.program,
    );
    // One named by the asker still wins.
    expect((await run(both, { https: "MSEdgeHTM" }, { browser: "chrome" })).program).toBe(
      CHROME.program,
    );
    // Neither found: the system's own way, as before, with no browser named.
    expect((await run([], { https: "ChromeHTML" })).links).toEqual([{}]);
  });

  it("reads the browser from the ProgId Windows keeps for a choice", () => {
    expect(browserForProgId("MSEdgeHTM")).toBe("edge");
    expect(browserForProgId("ChromeHTML")).toBe("chrome");
    expect(browserForProgId("ChromeHTML.ABC123")).toBe("chrome");
    expect(browserForProgId("FirefoxURL-308046B0AF4A39CB")).toBe("firefox");
    expect(browserForProgId("FirefoxHTML-308046B0AF4A39CB")).toBe("firefox");
    expect(browserForProgId("BraveHTML")).toBe("brave");
    expect(browserForProgId("ChromiumHTM.ABC123")).toBe("chromium");
    // Other channels, other browsers, other programs, none: not known.
    for (const other of [
      "ChromeBHTML",
      "MSEdgeDHTML",
      "OperaStable",
      "Word.Document.12",
      "AppXq0fevzme2pys62n3e0fbqa7peapykr8v",
      "",
      undefined,
    ])
      expect(browserForProgId(other)).toBeUndefined();
    // reg query's own output: the newer Windows 11 key wins over the older one.
    const key =
      "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https";
    const older = `\r\n${key}\\UserChoice\r\n    Hash    REG_SZ    abc=\r\n    ProgId    REG_SZ    MSEdgeHTM\r\n\r\n`;
    expect(progIdFrom(older)).toBe("MSEdgeHTM");
    const newer = `${older}${key}\\UserChoiceLatest\r\n    Hash    REG_SZ    x\r\n\r\n${key}\\UserChoiceLatest\\ProgId\r\n    ProgId    REG_SZ    ChromeHTML\r\n`;
    expect(progIdFrom(newer)).toBe("ChromeHTML");
    expect(progIdFrom(`${key}\r\n    (Default)    REG_SZ    x\r\n`)).toBeUndefined();
  });

  it("refuses a browser not in its list, a program path, or what is not a request, and opens nothing", async () => {
    const spawned: string[][] = [];
    const open = opener(spawned);
    const chrome = await open({ browser: "chrome" });
    expect(chrome).toMatchObject({ opened: false, why: /Chrome is not installed/ });
    expect(await open({ browser: "/tmp/evil.app" })).toMatchObject({ opened: false });
    expect(await open({ browser: 42 })).toMatchObject({ opened: false });
    for (const r of [null, "x", [1], undefined])
      expect(await open(r)).toMatchObject({ opened: false, why: /not a request to open Pompom/ });
    // A program and arguments sent along are not looked at.
    expect(await open({ program: "/tmp/evil", args: ["x"] })).toMatchObject({ opened: true });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.[0]).not.toBe("/tmp/evil");
  });

  it("opens at most one browser every two seconds, so a program asking in a loop cannot flood the screen", async () => {
    const spawned: string[][] = [];
    let t = 10_000;
    const open = opener(spawned, () => t);
    expect((await open({})).opened).toBe(true);
    t += 500;
    expect(await open({})).toMatchObject({ opened: false, why: /opening already/ });
    t += 2000;
    expect((await open({})).opened).toBe(true);
    expect(spawned).toHaveLength(2);
  });

  it("counts the two seconds from when an open ends, so a slow look for the screen lets nothing straight in", async () => {
    let t = 10_000;
    const spawned: string[][] = [];
    const open = signInOpener({
      link: () => "http://127.0.0.1:1/signin?code=x",
      address: () => "http://127.0.0.1:1",
      dir: () => join(dir, "run"),
      env: {},
      system: "linux",
      // The user manager takes three seconds to answer.
      readUserEnv: () => {
        t += 3000;
        return "DISPLAY=:1";
      },
      spawn: (program) => {
        spawned.push([program]);
      },
      now: () => t,
    });
    const first = open({});
    // While it is under way, another is refused.
    expect(await open({})).toMatchObject({ opened: false, why: /opening already/ });
    expect((await first).opened).toBe(true);
    expect(await open({})).toMatchObject({ opened: false, why: /opening already/ });
    expect(spawned).toHaveLength(1);
  });

  it("a page that cannot be removed after its minute never takes the server down", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const spawned: string[][] = [];
      await opener(spawned)({});
      const page = spawned[0]?.at(-1) as string;
      // Something else now stands where the page was: removing it fails.
      rmSync(page);
      mkdirSync(page);
      writeFileSync(join(page, "x"), "");
      expect(() => vi.advanceTimersByTime(61_000)).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so when it cannot reach a screen, and opens nothing", async () => {
    vi.stubEnv("SSH_CONNECTION", "10.0.0.2 50000 10.0.0.1 22");
    const spawned: string[][] = [];
    expect(await opener(spawned)({})).toMatchObject({ opened: false, why: /cannot reach/ });
    expect(spawned).toEqual([]);
  });

  it("says a browser that could not be started was not opened", async () => {
    const failed = opener([], undefined, async () => {
      throw new Error("xdg-open ended with 3");
    });
    expect(await failed({})).toEqual({
      opened: false,
      why: "The browser could not be opened: xdg-open ended with 3",
      reason: "failed",
    });
  });

  it("gives the link the browser's name, and a landing only when the server itself asks (step 3)", async () => {
    const asked: { browser?: string; landing?: string }[] = [];
    let t = 0;
    const open = signInOpener({
      link: (w) => {
        asked.push(w);
        return "http://127.0.0.1:4747/signin?code=x";
      },
      address: () => "http://pompom.localhost:4747",
      dir: () => join(dir, "run"),
      browsers: () => [FIREFOX],
      spawn: () => {},
      now: () => (t += 3000),
    });
    await open({ browser: "firefox", landing: "#/opened/evil" });
    await open({}, { landing: "#/opened/aaaaaaaaaaaa/README.md" });
    expect(asked).toEqual([{ browser: "firefox" }, { landing: "#/opened/aaaaaaaaaaaa/README.md" }]);
  });

  it("never starts a real browser from a test, or a screenshot run, without a stand-in", async () => {
    const open = () =>
      signInOpener({
        link: () => "http://127.0.0.1:1/signin?code=x",
        address: () => "http://127.0.0.1:1",
        dir: () => join(dir, "run"),
      })({});
    expect(await open()).toMatchObject({ opened: false, why: /No browser is opened from a test/ });
    vi.stubEnv("VITEST", undefined);
    vi.stubEnv("POMPOM_NO_DIALOGS", "1");
    expect(await open()).toMatchObject({ opened: false, why: /No browser is opened from a test/ });
  });
});

describe("the screen a Linux service opens the browser on", () => {
  const userManager = [
    "HOME=/home/person",
    "DISPLAY=:1",
    "WAYLAND_DISPLAY=wayland-0",
    "XDG_RUNTIME_DIR=/run/user/1000",
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus",
    "XAUTHORITY=/run/user/1000/gdm/Xauthority",
    "SECRET=nope",
  ].join("\n");

  it("comes from the user manager when the service has none, and only the screen's variables", () => {
    const env = screenEnv({ PATH: "/usr/bin" }, "linux", () => userManager);
    expect(env).toEqual({
      PATH: "/usr/bin",
      DISPLAY: ":1",
      WAYLAND_DISPLAY: "wayland-0",
      XDG_RUNTIME_DIR: "/run/user/1000",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
      XAUTHORITY: "/run/user/1000/gdm/Xauthority",
    });
  });

  it("is the server's own when it has one, and on a Mac or Windows the user manager is not asked", () => {
    const read = vi.fn(() => userManager);
    expect(screenEnv({ DISPLAY: ":0" }, "linux", read)).toEqual({ DISPLAY: ":0" });
    expect(screenEnv({}, "darwin", read)).toEqual({});
    expect(screenEnv({}, "win32", read)).toEqual({});
    expect(read).not.toHaveBeenCalled();
  });

  it("drops a value systemd had to quote", () => {
    const env = screenEnv({}, "linux", () => "DISPLAY=$':0\\nX'\nWAYLAND_DISPLAY=wayland-1");
    expect(env).toEqual({ WAYLAND_DISPLAY: "wayland-1" });
  });

  it("starts the browser out of Pompom's service, so stopping Pompom does not close it", () => {
    const cmd: [string, string[]] = ["xdg-open", ["/home/a${HOME}/p.html"]];
    const v = (n: number) => () => n;
    // systemd 254 and later are told not to expand a $NAME in the command.
    expect(outOfService(cmd, { INVOCATION_ID: "abc" }, "linux", () => true, v(258))).toEqual([
      "/usr/bin/systemd-run",
      [
        "--user",
        "--scope",
        "--collect",
        "--quiet",
        "--expand-environment=no",
        "--",
        "xdg-open",
        "/home/a${HOME}/p.html",
      ],
    ]);
    // Older ones neither expand nor know the switch.
    expect(outOfService(cmd, { INVOCATION_ID: "abc" }, "linux", () => true, v(252))[1]).toEqual([
      "--user",
      "--scope",
      "--collect",
      "--quiet",
      "--",
      "xdg-open",
      "/home/a${HOME}/p.html",
    ]);
    expect(outOfService(cmd, {}, "linux", () => true, v(258))).toEqual(cmd);
    expect(outOfService(cmd, { INVOCATION_ID: "abc" }, "linux", () => false, v(258))).toEqual(cmd);
    expect(outOfService(cmd, { INVOCATION_ID: "abc" }, "darwin", () => true, v(258))).toEqual(cmd);
  });
});

describe("whether a launcher failed", () => {
  it("never counts Windows' explorer.exe as failed by its exit, which is 1 even when it opened the page", () => {
    expect(launcherFailed("C:\\Windows\\explorer.exe", 1, "win32")).toBe(false);
    expect(launcherFailed("C:\\WINDOWS\\Explorer.EXE", 0, "win32")).toBe(false);
  });

  it("counts any other launcher, and explorer.exe elsewhere, as failed unless it ended with 0", () => {
    expect(launcherFailed("C:\\Program Files\\Mozilla Firefox\\firefox.exe", 1, "win32")).toBe(
      true,
    );
    expect(launcherFailed("C:\\tools\\notexplorer.exe", 1, "win32")).toBe(true);
    expect(launcherFailed("/usr/bin/open", 1, "darwin")).toBe(true);
    expect(launcherFailed("/usr/bin/explorer.exe", 1, "linux")).toBe(true);
    expect(launcherFailed("/usr/bin/xdg-open", 0, "linux")).toBe(false);
    expect(launcherFailed("/usr/bin/xdg-open", null, "linux")).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("starting a browser", () => {
  it("counts a launcher that fails, or a program that is not there, as not started", async () => {
    await expect(spawnDetached("/usr/bin/false", [], process.env)).rejects.toThrow(/ended with 1/);
    await expect(spawnDetached(join(dir, "none"), [], process.env)).rejects.toThrow(/ENOENT/);
    await expect(spawnDetached("/usr/bin/true", [], process.env)).resolves.toBeUndefined();
  });

  it("counts a program still running after a moment, as a browser or a scope is, as started", async () => {
    const t = Date.now();
    await expect(spawnDetached("/bin/sleep", ["3"], process.env)).resolves.toBeUndefined();
    expect(Date.now() - t).toBeLessThan(2900);
  });
});

// The terminal reaches the server over a Unix socket here; Windows' loopback way in has its own tests.
describe.skipIf(process.platform === "win32")("the terminal's side", () => {
  let server: Server;
  let answer: unknown;
  let got: unknown[];
  const socket = () => join(dir, "s.sock");
  const record = () => ({
    pid: process.pid,
    port: 4747,
    instance: "i",
    vault: "v",
    socket: socket(),
  });
  beforeEach(async () => {
    got = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => {
        body += d;
      });
      req.on("end", () => {
        got.push(JSON.parse(body || "{}"));
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(answer));
      });
    });
    await new Promise<void>((r) => server.listen(socket(), r));
  });
  afterEach(async () => {
    await new Promise((r) => server.close(r));
  });

  it("sends the browser's name, never a program, and opens nothing itself", async () => {
    answer = { opened: true, address: "http://pompom.localhost:4747", browser: "Firefox" };
    const spawned: string[][] = [];
    const r = await openSignedIn(record(), FIREFOX, (p, a) => spawned.push([p, ...a]));
    expect(r).toEqual({ address: "http://pompom.localhost:4747", browser: "Firefox" });
    expect(got).toEqual([{ browser: "firefox" }]);
    expect(spawned).toEqual([]);
  });

  it("says why when the server would not open one", async () => {
    answer = { opened: false, why: "A browser is opening already. Try again in a moment." };
    await expect(openSignedIn(record())).rejects.toThrow(/opening already/);
  });

  it("says a server that does not answer in fixed words, which reach a terminal without the grant", async () => {
    const gone = { ...record(), socket: join(dir, "gone.sock") };
    const error = await openSignedIn(gone).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlainError);
    expect((error as Error).message).toMatch(/does not answer/);
  });

  it("says a server whose process ended meanwhile is restarting, not stuck", async () => {
    const gone = { ...record(), pid: 2 ** 30, socket: join(dir, "gone.sock") };
    const error = await openSignedIn(gone).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlainError);
    expect((error as Error).message).toMatch(/stopped just then/);
  });

  it("opens an older server's link through an owner-only page, as before", async () => {
    answer = { url: "http://127.0.0.1:4747/signin?code=old" };
    vi.stubEnv("POMPOM_HOME", dir);
    const spawned: string[][] = [];
    const r = await openSignedIn(record(), undefined, (p, a) => spawned.push([p, ...a]));
    expect(r).toEqual({ address: "http://127.0.0.1:4747" });
    expect(spawned).toHaveLength(1);
    expect(spawned[0]?.join(" ")).not.toContain("code=old");
    expect(readFileSync(spawned[0]?.at(-1) as string, "utf8")).toContain("code=old");
  });
});
