// Pompom installed as an app on Windows: the shortcut reader ([MS-SHLLINK]) and the finder built on it.
// The shortcuts are made here byte by byte, laid out as the specification and the one Edge 157 wrote on
// 17 November 2026: a LinkInfo with the program's local path, then the
// arguments as counted UTF-16 text.
import { readFileSync } from "node:fs";
import { join, win32 } from "node:path";
import { describe, expect, it } from "vitest";
import type { BrowserFound } from "./browsers.ts";
import { readShellLink } from "./shell-link.ts";
import { splitWindowsArgs, webAppId, windowsWebApp } from "./web-app-desktop.ts";

const CLSID = "0114020000000000c000000000000046";

/** A shortcut to `target` with `args`, as Windows writes one (ANSI path, and UTF-16 too if `unicodePath`). */
function shortcut(
  target: string,
  args: string,
  o: { unicodePath?: boolean; name?: string; workingDir?: string; icon?: string } = {},
): Buffer {
  const header = Buffer.alloc(0x4c);
  header.writeUInt32LE(0x4c, 0);
  Buffer.from(CLSID, "hex").copy(header, 4);
  let flags = 0x2 | 0x20 | 0x80; // link info, arguments, Unicode strings
  if (o.name !== undefined) flags |= 0x4;
  if (o.workingDir !== undefined) flags |= 0x10;
  if (o.icon !== undefined) flags |= 0x40;
  header.writeUInt32LE(flags, 0x14);
  // An item id list is not written (flag 0x1 off); readers that need one use the link info.
  const volume = Buffer.alloc(0x11);
  volume.writeUInt32LE(0x11, 0);
  volume.writeUInt32LE(3, 4); // a fixed drive
  volume.writeUInt32LE(0x1234, 8);
  volume.writeUInt32LE(0x10, 12);
  const ansi = Buffer.from(`${target}\0`, "latin1");
  const suffix = Buffer.from("\0", "latin1");
  const wide = o.unicodePath ? Buffer.from(`${target}\0`, "utf16le") : Buffer.alloc(0);
  const wideSuffix = o.unicodePath ? Buffer.from("\0", "utf16le") : Buffer.alloc(0);
  const headerSize = o.unicodePath ? 0x24 : 0x1c;
  const volumeAt = headerSize;
  const ansiAt = volumeAt + volume.length;
  const suffixAt = ansiAt + ansi.length;
  const wideAt = suffixAt + suffix.length;
  const wideSuffixAt = wideAt + wide.length;
  const size = wideSuffixAt + wideSuffix.length;
  const info = Buffer.alloc(headerSize);
  info.writeUInt32LE(size, 0);
  info.writeUInt32LE(headerSize, 4);
  info.writeUInt32LE(1, 8); // VolumeIDAndLocalBasePath
  info.writeUInt32LE(volumeAt, 12);
  info.writeUInt32LE(ansiAt, 16);
  info.writeUInt32LE(0, 20);
  info.writeUInt32LE(suffixAt, 24);
  if (o.unicodePath) {
    info.writeUInt32LE(wideAt, 28);
    info.writeUInt32LE(wideSuffixAt, 32);
  }
  const counted = (s: string) => {
    const n = Buffer.alloc(2);
    n.writeUInt16LE(s.length, 0);
    return Buffer.concat([n, Buffer.from(s, "utf16le")]);
  };
  return Buffer.concat([
    header,
    info,
    volume,
    ansi,
    suffix,
    wide,
    wideSuffix,
    ...(o.name !== undefined ? [counted(o.name)] : []),
    ...(o.workingDir !== undefined ? [counted(o.workingDir)] : []),
    counted(args),
    ...(o.icon !== undefined ? [counted(o.icon)] : []),
    Buffer.alloc(4), // the terminal block
  ]);
}

const EDGE_DIR = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application";
const CHROME_DIR = "C:\\Program Files\\Google\\Chrome\\Application";
const EDGE: BrowserFound = {
  name: "edge",
  label: "Edge",
  program: `${EDGE_DIR}\\msedge.exe`,
  args: [],
};
const CHROME: BrowserFound = {
  name: "chrome",
  label: "Chrome",
  program: `${CHROME_DIR}\\chrome.exe`,
  args: [],
};
/** Pompom's ids at its two usual names, and Pompom at another port. */
const ID = webAppId("http://pompom.localhost:4747");
const ID2 = webAppId("http://127.0.0.1:4747");
const OTHER = webAppId("http://pompom.localhost:4748");

describe("reading a Windows shortcut", () => {
  it("reads the program and its arguments, from the ANSI or the Unicode path", () => {
    const args = `--profile-directory=Default --app-id=${ID} --app-url=http://pompom.localhost:4747/`;
    for (const unicodePath of [false, true])
      expect(
        readShellLink(shortcut(`${EDGE_DIR}\\msedge_proxy.exe`, args, { unicodePath })),
      ).toEqual({ target: `${EDGE_DIR}\\msedge_proxy.exe`, args });
    // The strings before and after the arguments are stepped over, whatever they hold.
    expect(
      readShellLink(
        shortcut(`${EDGE_DIR}\\msedge_proxy.exe`, "--x", {
          name: "Pompom",
          workingDir: EDGE_DIR,
          icon: "C:\\icon.ico",
        }),
      )?.args,
    ).toBe("--x");
    // A path outside Latin-1 survives in the Unicode copy.
    expect(
      readShellLink(shortcut("C:\\Programme\\Ünïcødé\\浏览器.exe", "", { unicodePath: true }))
        ?.target,
    ).toBe("C:\\Programme\\Ünïcødé\\浏览器.exe");
  });

  it("reads the shortcut Edge 157 wrote on Windows when it installed an app (the Windows Server test machine, 17 November 2026)", () => {
    const real = readShellLink(
      readFileSync(join(import.meta.dirname, "fixtures", "edge-157-app.lnk")),
    );
    expect(real?.target).toBe(
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge_proxy.exe",
    );
    expect(splitWindowsArgs(real?.args ?? "")).toEqual([
      "--user-data-dir=C:\\Users\\testuser1\\wa\\prof-edge",
      "--profile-directory=Default",
      "--app-id=amljdjebkaglgdhgincaiddnicoodlcl",
      "--app-url=http://pompom.localhost:4799/#/",
    ]);
    // The id Edge gave is the one Pompom works out from the address.
    expect(webAppId("http://pompom.localhost:4799")).toBe("amljdjebkaglgdhgincaiddnicoodlcl");
  });

  it("reads anything else as no shortcut, never throwing", () => {
    const good = shortcut(`${EDGE_DIR}\\msedge_proxy.exe`, "--x");
    const wrongClass = Buffer.from(good);
    wrongClass[5] = 0xff;
    expect(readShellLink(wrongClass)).toBeUndefined();
    expect(readShellLink(Buffer.from("not a shortcut"))).toBeUndefined();
    expect(readShellLink(Buffer.alloc(0))).toBeUndefined();
    // Cut short anywhere: undefined, never a partial read or an error.
    for (let n = 0; n < good.length - 4; n++)
      expect(readShellLink(good.subarray(0, n))).toBeUndefined();
    // A link info block whose header size, offset or size is not the specification's (Codex).
    const headerZero = Buffer.from(good);
    headerZero.writeUInt32LE(0, 0x4c + 4);
    expect(readShellLink(headerZero)).toBeUndefined();
    const pathOutside = Buffer.from(good);
    pathOutside.writeUInt32LE(0x4000, 0x4c + 16);
    expect(readShellLink(pathOutside)).toBeUndefined();
    // The local path's offset outside the block even when a UTF-16 copy is given (Codex).
    const unicodeGood = shortcut(`${EDGE_DIR}\\msedge_proxy.exe`, "--x", { unicodePath: true });
    const ansiOutside = Buffer.from(unicodeGood);
    ansiOutside.writeUInt32LE(0x4000, 0x4c + 16);
    expect(readShellLink(unicodeGood)?.args).toBe("--x");
    expect(readShellLink(ansiOutside)).toBeUndefined();
    const pathInHeader = Buffer.from(good);
    pathInHeader.writeUInt32LE(4, 0x4c + 16);
    expect(readShellLink(pathInHeader)).toBeUndefined();
    const sizeBeyond = Buffer.from(good);
    sizeBeyond.writeUInt32LE(0xffff, 0x4c);
    expect(readShellLink(sizeBeyond)).toBeUndefined();
    // An argument count that runs past the end.
    const long = Buffer.from(good);
    long.writeUInt16LE(0xffff, good.length - 4 - 2 * 3 - 2);
    expect(readShellLink(long)).toBeUndefined();
  });
});

describe("splitting a Windows command line", () => {
  it("follows the C runtime's quoting and backslash rules", () => {
    expect(splitWindowsArgs(`--a=1  "--b=two words" --c="x y"`)).toEqual([
      "--a=1",
      "--b=two words",
      "--c=x y",
    ]);
    expect(splitWindowsArgs(String.raw`a\\b "c\"d" e\\\"f "g\\"`)).toEqual([
      String.raw`a\\b`,
      'c"d',
      String.raw`e\"f`,
      "g\\",
    ]);
    // Two quotes inside quotes are one quote.
    expect(splitWindowsArgs('"a""b" c')).toEqual(['a"b', "c"]);
    expect(splitWindowsArgs("   ")).toEqual([]);
  });
});

const HOME = "C:\\Users\\person";
const PROGRAMS = `${HOME}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs`;
const LOCAL = `${HOME}\\AppData\\Local`;

/** A Windows computer's files as a map; shortcuts are given as bytes and read back as Latin-1. */
function places(
  files: Record<string, string | Buffer>,
  o: { times?: Record<string, number> } = {},
) {
  return {
    home: HOME,
    env: {},
    list: async (dir: string) =>
      Object.keys(files)
        .filter((f) => f.startsWith(`${dir}\\`) && !f.slice(dir.length + 1).includes("\\"))
        .map((f) => f.slice(dir.length + 1)),
    read: async (file: string) => {
      const v = files[file];
      return typeof v === "string" || v === undefined ? v : v.toString("latin1");
    },
    modified: async (file: string) => o.times?.[file] ?? 0,
    exists: (p: string) => Object.keys(files).some((f) => f === p || f.startsWith(`${p}\\`)),
  };
}
const edgeLink = (id: string, url = "http://pompom.localhost:4747/", extra = "") =>
  shortcut(
    `${EDGE_DIR}\\msedge_proxy.exe`,
    `--profile-directory=Default --app-id=${id} --app-url=${url}${extra}`,
    { unicodePath: true },
  );
const chromeLink = (id: string, profile = "Default") =>
  shortcut(`${CHROME_DIR}\\chrome_proxy.exe`, `--profile-directory="${profile}" --app-id=${id}`);
const chromeInstalled = (profile: string, id: string) =>
  win32.join(
    LOCAL,
    "Google\\Chrome\\User Data",
    profile,
    "Web Applications\\Manifest Resources",
    id,
    "Icons\\192.png",
  );
const HOSTS = ["pompom.localhost", "127.0.0.1", "localhost"];

describe("Pompom installed as an app on Windows", () => {
  it("is opened through Edge found here, with the profile and id from Edge's shortcut", async () => {
    const p = places({ [`${PROGRAMS}\\Pompom.lnk`]: edgeLink(ID) });
    expect(await windowsWebApp(HOSTS, 4747, "http:", [EDGE], undefined, p)).toEqual({
      browser: "edge",
      program: `${EDGE_DIR}\\msedge.exe`,
      args: ["--profile-directory=Default", `--app-id=${ID}`],
    });
  });

  it("finds Chrome's in Chrome Apps, when the app is still installed in that profile", async () => {
    const files = { [`${PROGRAMS}\\Chrome Apps\\Pompom.lnk`]: chromeLink(ID, "Profile 1") };
    expect(
      await windowsWebApp(HOSTS, 4747, "http:", [CHROME], undefined, places(files)),
    ).toBeUndefined();
    expect(
      await windowsWebApp(
        HOSTS,
        4747,
        "http:",
        [CHROME],
        undefined,
        places({ ...files, [chromeInstalled("Profile 1", ID)]: "" }),
      ),
    ).toEqual({
      browser: "chrome",
      program: `${CHROME_DIR}\\chrome.exe`,
      args: ["--profile-directory=Profile 1", `--app-id=${ID}`],
    });
  });

  it("never runs the shortcut's own program, and takes no shortcut it cannot trust", async () => {
    const cases: Record<string, string | Buffer>[] = [
      // Another program, or a launcher beside no browser found here.
      {
        [`${PROGRAMS}\\Pompom.lnk`]: shortcut(
          "C:\\Temp\\msedge_proxy.exe",
          `--profile-directory=Default --app-id=${ID} --app-url=http://pompom.localhost:4747/`,
        ),
      },
      {
        [`${PROGRAMS}\\Pompom.lnk`]: shortcut(
          `${EDGE_DIR}\\evil.exe`,
          `--profile-directory=Default --app-id=${ID} --app-url=http://pompom.localhost:4747/`,
        ),
      },
      // Another address, another port, an odd profile or id, a browser with its own data folder.
      { [`${PROGRAMS}\\Pompom.lnk`]: edgeLink(ID, "http://evil.example/") },
      { [`${PROGRAMS}\\Pompom.lnk`]: edgeLink(ID, "http://pompom.localhost:4748/") },
      {
        [`${PROGRAMS}\\Pompom.lnk`]: shortcut(
          `${EDGE_DIR}\\msedge_proxy.exe`,
          `--profile-directory=..\\x --app-id=${ID} --app-url=http://pompom.localhost:4747/`,
        ),
      },
      {
        [`${PROGRAMS}\\Pompom.lnk`]: shortcut(
          `${EDGE_DIR}\\msedge_proxy.exe`,
          `--profile-directory=Default --app-id=${ID}x --app-url=http://pompom.localhost:4747/`,
        ),
      },
      {
        [`${PROGRAMS}\\Pompom.lnk`]: shortcut(
          `${EDGE_DIR}\\msedge_proxy.exe`,
          `--profile-directory=Default --app-id=${ID} --app-id=${ID2} --app-url=http://pompom.localhost:4747/`,
        ),
      },
      {
        [`${PROGRAMS}\\Pompom.lnk`]: edgeLink(
          ID,
          "http://pompom.localhost:4747/",
          " --user-data-dir=C:\\Temp\\p",
        ),
      },
      // Another installed app's id with Pompom's address beside it (Codex), or Pompom at another port.
      { [`${PROGRAMS}\\Pompom.lnk`]: edgeLink(OTHER) },
      {
        [`${PROGRAMS}\\Pompom.lnk`]: edgeLink("abcdefghijklmnopabcdefghijklmnop"),
      },
      // Another app's shortcut, and a file that is not a shortcut.
      { [`${PROGRAMS}\\Notes.lnk`]: edgeLink(ID) },
      { [`${PROGRAMS}\\Pompom.lnk`]: "[InternetShortcut]\nURL=http://pompom.localhost:4747/\n" },
    ];
    for (const files of cases)
      expect(
        await windowsWebApp(HOSTS, 4747, "http:", [EDGE], undefined, places(files)),
      ).toBeUndefined();
    // Edge's own launcher but Edge itself not found here: none.
    expect(
      await windowsWebApp(
        HOSTS,
        4747,
        "http:",
        [CHROME],
        undefined,
        places({ [`${PROGRAMS}\\Pompom.lnk`]: edgeLink(ID) }),
      ),
    ).toBeUndefined();
  });

  it("prefers the app window's own browser, then a shortcut naming our address, then the newest", async () => {
    const files = {
      [`${PROGRAMS}\\Chrome Apps\\Pompom.lnk`]: chromeLink(ID2),
      [chromeInstalled("Default", ID2)]: "",
      [`${PROGRAMS}\\Pompom (1).lnk`]: edgeLink(ID),
    };
    const times = { [`${PROGRAMS}\\Chrome Apps\\Pompom.lnk`]: 9 };
    expect(
      (
        await windowsWebApp(
          HOSTS,
          4747,
          "http:",
          [CHROME, EDGE],
          "chrome",
          places(files, { times }),
        )
      )?.browser,
    ).toBe("chrome");
    // With no browser of the app window's own known, the shortcut naming our address.
    expect(
      (
        await windowsWebApp(
          HOSTS,
          4747,
          "http:",
          [CHROME, EDGE],
          undefined,
          places(files, { times }),
        )
      )?.browser,
    ).toBe("edge");
    const noUrl = {
      [`${PROGRAMS}\\Chrome Apps\\Pompom.lnk`]: chromeLink(ID2),
      [chromeInstalled("Default", ID2)]: "",
      [`${PROGRAMS}\\Pompom.lnk`]: shortcut(
        `${EDGE_DIR}\\msedge_proxy.exe`,
        `--profile-directory=Default --app-id=${ID}`,
      ),
      [win32.join(
        LOCAL,
        "Microsoft\\Edge\\User Data\\Default\\Web Applications\\Manifest Resources",
        ID,
      )]: "",
    };
    expect(
      (
        await windowsWebApp(
          HOSTS,
          4747,
          "http:",
          [CHROME, EDGE],
          undefined,
          places(noUrl, { times }),
        )
      )?.browser,
    ).toBe("chrome");
    expect(
      (await windowsWebApp(HOSTS, 4747, "http:", [CHROME, EDGE], "edge", places(noUrl, { times })))
        ?.browser,
    ).toBe("edge");
  });

  it("takes the address's scheme as part of it, and the very copy of the browser that holds the launcher", async () => {
    const secure = webAppId("https://pompom.localhost:4747");
    const files = {
      [`${PROGRAMS}\\Pompom.lnk`]: edgeLink(secure, "https://pompom.localhost:4747/"),
    };
    expect(
      await windowsWebApp(HOSTS, 4747, "http:", [EDGE], undefined, places(files)),
    ).toBeUndefined();
    expect(
      (await windowsWebApp(HOSTS, 4747, "https:", [EDGE], undefined, places(files)))?.browser,
    ).toBe("edge");
    const ownEdge: BrowserFound = {
      ...EDGE,
      program: `${HOME}\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe`,
    };
    expect(
      (
        await windowsWebApp(
          HOSTS,
          4747,
          "http:",
          [ownEdge, EDGE],
          undefined,
          places({ [`${PROGRAMS}\\Pompom.lnk`]: edgeLink(ID) }),
        )
      )?.program,
    ).toBe(EDGE.program);
  });

  it("finds none with no shortcuts", async () => {
    expect(
      await windowsWebApp(HOSTS, 4747, "http:", [EDGE], undefined, places({})),
    ).toBeUndefined();
  });
});

it("the recorded shortcut keeps its size and neutral tracker nodes", () => {
  const bytes = readFileSync(join(import.meta.dirname, "fixtures/edge-157-app.lnk"));
  expect(bytes.length).toBe(2926);
  for (const offset of [2491, 2523]) {
    expect(bytes.subarray(offset, offset + 6)).toEqual(Buffer.alloc(6));
  }
});
