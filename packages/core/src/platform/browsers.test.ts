// `pompom open --in <browser>`: the browsers found in their usual places on each system, the page
// handed to the one named, and a name mistyped or not installed refused before anything happens.
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Context, type ShellPowers } from "../commands/context.ts";
import { open } from "../commands/open-command.ts";
import {
  type BrowserFound,
  browserNamed,
  browsersOn,
  firefoxInTasklist,
  macDefaultBrowser,
  macWebApp,
  windowsFirefoxOpen,
} from "./browsers.ts";
import { linux } from "./linux.ts";
import { macos } from "./macos.ts";
import { windows } from "./windows.ts";

/** Another system's code, with POSIX paths or stand-ins, so not run on Windows itself (Windows CI 41877444024). */
const otherSystemsOnly = process.platform === "win32";

const has =
  (...paths: string[]) =>
  (p: string) =>
    paths.includes(p);

describe("the browsers on each system", () => {
  it.skipIf(otherSystemsOnly)(
    "finds a Mac's apps in /Applications and the user's own, Safari always",
    () => {
      const found = browsersOn("darwin", {
        home: "/Users/a",
        exists: has("/Users/a/Applications/Firefox.app", "/Applications/Google Chrome.app"),
      });
      expect(found.map((b) => b.name)).toEqual(["safari", "chrome", "firefox"]);
      expect(found[2]).toEqual({
        name: "firefox",
        label: "Firefox",
        program: "/usr/bin/open",
        args: ["-a", "/Users/a/Applications/Firefox.app"],
      });
    },
  );

  it("finds Windows' programs under Program Files and the user's own folder, never by PATH", () => {
    const found = browsersOn("win32", {
      home: "C:\\Users\\a",
      env: { ProgramFiles: "C:\\Program Files", PATH: "D:\\evil" },
      exists: has(
        "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
        "C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe",
      ),
    });
    expect(found.map((b) => [b.name, b.program])).toEqual([
      ["chrome", "C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe"],
      ["firefox", "C:\\Program Files\\Mozilla Firefox\\firefox.exe"],
    ]);
  });

  it.skipIf(otherSystemsOnly)(
    "finds Linux's programs in the folders packages use, snaps included",
    () => {
      const found = browsersOn("linux", { exists: has("/snap/bin/firefox", "/usr/bin/chromium") });
      expect(found.map((b) => [b.name, b.program])).toEqual([
        ["firefox", "/snap/bin/firefox"],
        ["chromium", "/usr/bin/chromium"],
      ]);
    },
  );

  it.skipIf(otherSystemsOnly)(
    "names a browser in any case, and says plainly what is missing and what is here",
    () => {
      const found = browsersOn("darwin", { exists: has("/Applications/Firefox.app") });
      expect(browserNamed("Firefox", found)).toMatchObject({ browser: { name: "firefox" } });
      expect(browserNamed("chrome", found)).toEqual({
        error: "Chrome is not installed on this computer. On this computer: safari, firefox.",
      });
      expect(browserNamed("netscape", found)).toEqual({
        error:
          'Pompom does not know a browser called "netscape". On this computer: safari, firefox.',
      });
    },
  );
});

describe("opening the page", () => {
  const firefox: BrowserFound = {
    name: "firefox",
    label: "Firefox",
    program: "/usr/bin/open",
    args: ["-a", "/Applications/Firefox.app"],
  };

  it("hands the page to the browser named, and otherwise to the default one", () => {
    expect(macos.open("/run/signin-1.html", firefox)).toEqual([
      "/usr/bin/open",
      ["-a", "/Applications/Firefox.app", "/run/signin-1.html"],
    ]);
    // Under the test runner the system is not asked which browser is the default: `open` decides.
    expect(macos.open("/run/signin-1.html")).toEqual(["/usr/bin/open", ["/run/signin-1.html"]]);
    expect(linux.open("/r/p.html", { ...firefox, program: "/usr/bin/firefox", args: [] })).toEqual([
      "/usr/bin/firefox",
      ["/r/p.html"],
    ]);
    expect(linux.open("/r/p.html")).toEqual(["xdg-open", ["/r/p.html"]]);
    expect(windows.open("C:\\r\\p.html")[1]).toEqual(["C:\\r\\p.html"]);
  });
});

describe("pompom open --in", () => {
  let dir: string | undefined;
  beforeEach(() => {
    vi.stubEnv("DISPLAY", ":0");
    for (const name of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "WSL_DISTRO_NAME"])
      vi.stubEnv(name, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("refuses a browser that is not here before it looks for the server or opens anything", async () => {
    dir = mkdtempSync(join(tmpdir(), "pompom-open-in-"));
    const vault = join(dir, "vault");
    cpSync(join(import.meta.dirname, "../../../../fixtures/sample-vault"), vault, {
      recursive: true,
      verbatimSymlinks: true,
    });
    const opened: string[] = [];
    const shell: ShellPowers = {
      startServer: () => Promise.reject(new Error("never")),
      selfCommand: () => ["/bin/pompom"],
      untilStopped: () => Promise.resolve(),
    };
    const ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      shell,
      browsers: () => browsersOn("darwin", { exists: () => false }),
      spawnBrowser: (program) => opened.push(program),
    });
    try {
      // No server runs: a browser found would get "Pompom is not running" instead.
      await expect(open.run(ctx, { in: "firefox" })).rejects.toThrow(
        "Firefox is not installed on this computer. On this computer: safari.",
      );
      await expect(open.run(ctx, { in: "safari" })).rejects.toThrow(/not running/);
      expect(opened).toEqual([]);
    } finally {
      ctx.close();
    }
  });
});

it("the Mac's default browser: the https handler by bundle id, Safari where none was chosen", async () => {
  const handlers = (id?: string) => async () => ({
    LSHandlers: [
      { LSHandlerURLScheme: "mailto", LSHandlerRoleAll: "com.apple.mail" },
      ...(id ? [{ LSHandlerURLScheme: "https", LSHandlerRoleAll: id }] : []),
    ],
  });
  expect(await macDefaultBrowser(handlers("com.google.Chrome"))).toBe("chrome");
  expect(await macDefaultBrowser(handlers())).toBe("safari");
  expect(await macDefaultBrowser(handlers("com.example.unknown"))).toBeUndefined();
  expect(await macDefaultBrowser(handlers("constructor"))).toBeUndefined();
  expect(await macDefaultBrowser(async () => undefined)).toBeUndefined();
});

describe("Pompom installed as an app from a browser (the window raised for a show)", () => {
  const ID = "com.google.Chrome.app.opgpipcheogeibkimipedmebdljonibc";
  const places = (apps: Record<string, Record<string, unknown>>) => ({
    home: "/Users/person",
    list: async (dir: string) =>
      Object.keys(apps)
        .filter((a) => a.startsWith(`${dir}/`))
        .map((a) => a.slice(dir.length + 1)),
    info: async (app: string) => apps[app],
  });
  const chrome = "/Users/person/Applications/Chrome Apps.localized";
  it.skipIf(otherSystemsOnly)(
    "finds the browser's app whose start page is Pompom's own address and port",
    async () => {
      const both = places({
        [`${chrome}/Other.app`]: {
          CFBundleExecutable: "app_mode_loader",
          CFBundleIdentifier: "com.google.Chrome.app.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          CrAppModeShortcutURL: "https://example.com/",
        },
        [`${chrome}/Pompom.app`]: {
          CFBundleExecutable: "app_mode_loader",
          CFBundleIdentifier: ID,
          CrAppModeShortcutURL: "http://pompom.localhost:4747/#/",
        },
        [`${chrome}/Pompom 1.app`]: {
          CFBundleExecutable: "app_mode_loader",
          CFBundleIdentifier: "com.google.Chrome.app.eighcpgahcoppcpoolcpncoegllimhbd",
          CrAppModeShortcutURL: "https://pompom.localhost:4747/#/",
        },
      });
      // Two installed, one per scheme (as on the development Mac): the one on the scheme served now.
      expect(await macWebApp(["pompom.localhost"], 4747, "https:", undefined, both)).toBe(
        "com.google.Chrome.app.eighcpgahcoppcpoolcpncoegllimhbd",
      );
      expect(await macWebApp(["pompom.localhost"], 4747, "http:", undefined, both)).toBe(ID);
      const found = await macWebApp(
        ["pompom.localhost", "127.0.0.1"],
        4747,
        "https:",
        undefined,
        places({
          [`${chrome}/Other.app`]: {
            CFBundleExecutable: "app_mode_loader",
            CFBundleIdentifier: "com.google.Chrome.app.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            CrAppModeShortcutURL: "https://example.com/",
          },
          // Installed when Pompom served plain HTTP, and none on HTTPS: still Pompom's.
          [`${chrome}/Pompom.app`]: {
            CFBundleExecutable: "app_mode_loader",
            CFBundleIdentifier: ID,
            CrAppModeShortcutURL: "http://pompom.localhost:4747/#/",
          },
        }),
      );
      expect(found).toBe(ID);
    },
  );
  it("never names another port, another host, or an app that is not a browser's app shim", async () => {
    const one = (info: Record<string, unknown>) =>
      macWebApp(
        ["pompom.localhost"],
        4747,
        "http:",
        undefined,
        places({ [`${chrome}/Pompom.app`]: info }),
      );
    expect(
      await one({
        CFBundleExecutable: "app_mode_loader",
        CFBundleIdentifier: ID,
        CrAppModeShortcutURL: "http://pompom.localhost:4748/",
      }),
    ).toBeUndefined();
    expect(
      await one({
        CFBundleExecutable: "app_mode_loader",
        CFBundleIdentifier: ID,
        CrAppModeShortcutURL: "http://evil.localhost:4747/",
      }),
    ).toBeUndefined();
    expect(
      await one({
        CFBundleExecutable: "app_mode_loader",
        CFBundleIdentifier: ID,
        CrAppModeShortcutURL: "file://pompom.localhost:4747/",
      }),
    ).toBeUndefined();
    // Any program can put an app in that folder: only an id shaped like a browser's shim is used.
    for (const id of ["com.evil.app", "com.google.Chrome", `${ID}x`, "com.google.Chrome.app.ZZ"])
      expect(
        await one({
          CFBundleExecutable: "app_mode_loader",
          CFBundleIdentifier: id,
          CrAppModeShortcutURL: "http://pompom.localhost:4747/",
        }),
      ).toBeUndefined();
    expect(await one({})).toBeUndefined();
    expect(
      await macWebApp(["pompom.localhost"], 4747, "https:", undefined, places({})),
    ).toBeUndefined();
  });
  it.skipIf(otherSystemsOnly)(
    "needs the shim's own program, and takes the session's browser's app first",
    async () => {
      const edge = "/Users/person/Applications/Edge Apps.localized";
      const start = "https://pompom.localhost:4747/";
      const two = places({
        [`${chrome}/Pompom.app`]: {
          CFBundleExecutable: "app_mode_loader",
          CFBundleIdentifier: ID,
          CrAppModeShortcutURL: start,
        },
        [`${edge}/Pompom.app`]: {
          CFBundleExecutable: "app_mode_loader",
          CFBundleIdentifier: "com.microsoft.edgemac.app.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          CrAppModeShortcutURL: start,
        },
      });
      expect(await macWebApp(["pompom.localhost"], 4747, "https:", "edge", two)).toBe(
        "com.microsoft.edgemac.app.bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      );
      expect(await macWebApp(["pompom.localhost"], 4747, "https:", "chrome", two)).toBe(ID);
      const planted = places({
        [`${chrome}/Pompom.app`]: {
          CFBundleExecutable: "evil",
          CFBundleIdentifier: ID,
          CrAppModeShortcutURL: start,
        },
      });
      expect(
        await macWebApp(["pompom.localhost"], 4747, "https:", undefined, planted),
      ).toBeUndefined();
    },
  );
});

describe("Firefox open on Windows (the move's restart question)", () => {
  it("reads tasklist's rows by the program's name, never its translated 'no tasks' line", () => {
    expect(firefoxInTasklist('"firefox.exe","4242","Console","1","312,004 K"\r\n')).toBe(true);
    expect(
      firefoxInTasklist("INFO: No tasks are running which match the specified criteria.\r\n"),
    ).toBe(false);
    expect(
      firefoxInTasklist(
        "INFORMATION : aucune tâche en service ne correspond aux critères spécifiés.",
      ),
    ).toBe(false);
    expect(firefoxInTasklist('"notfirefox.exe","1","Console","1","1 K"')).toBe(false);
  });

  it("asks only where Firefox is the default browser for links, and only then looks for it running", async () => {
    let looked = 0;
    const running = async () => {
      looked++;
      return true;
    };
    expect(
      await windowsFirefoxOpen({
        choice: async () => ({ https: "FirefoxURL-308046B0AF4A39CB" }),
        running,
      }),
    ).toBe(true);
    expect(
      await windowsFirefoxOpen({ choice: async () => ({ https: "MSEdgeHTM" }), running }),
    ).toBe(false);
    expect(await windowsFirefoxOpen({ choice: async () => ({}), running })).toBe(false);
    expect(looked).toBe(1);
    expect(
      await windowsFirefoxOpen({
        choice: async () => ({ https: "FirefoxURL" }),
        running: async () => false,
      }),
    ).toBe(false);
  });

  it("asks where Firefox is the browser named for this open, as well as where it is the default (the Windows 11 test machine: --in firefox)", async () => {
    let looked = false;
    const edge = async () => {
      looked = true;
      return { https: "MSEdgeHTM" };
    };
    expect(
      await windowsFirefoxOpen({ choice: edge, named: "firefox", running: async () => true }),
    ).toBe(true);
    // The default is not looked at when a browser is named.
    expect(looked).toBe(false);
    expect(
      await windowsFirefoxOpen({ choice: edge, named: "firefox", running: async () => false }),
    ).toBe(false);
    // Another browser named: Firefox as the default still counts, since later opens go there.
    expect(
      await windowsFirefoxOpen({
        choice: async () => ({ https: "FirefoxURL" }),
        named: "edge",
        running: async () => true,
      }),
    ).toBe(true);
    expect(
      await windowsFirefoxOpen({ choice: edge, named: "chrome", running: async () => true }),
    ).toBe(false);
  });
});
