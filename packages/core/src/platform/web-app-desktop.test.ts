import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BrowserFound } from "./browsers.ts";
import { linuxWebApp, webAppId } from "./web-app-desktop.ts";

const HOME = "/home/person";
const APPS = `${HOME}/.local/share/applications`;
/** Pompom's id at its usual address, and at another port. */
const ID = webAppId("http://pompom.localhost:4747");
const OTHER = webAppId("http://pompom.localhost:4748");
const SECURE = webAppId("https://pompom.localhost:4747");
const CHROME: BrowserFound = {
  name: "chrome",
  label: "Chrome",
  program: "/usr/bin/google-chrome",
  args: [],
};
const EDGE: BrowserFound = {
  name: "edge",
  label: "Edge",
  program: "/usr/bin/microsoft-edge",
  args: [],
};
const entry = (id: string, name = "Pompom", exec = `/opt/google/chrome/chrome --app-id=${id}`) =>
  `[Desktop Entry]\nVersion=1.0\nName=${name}\nExec=${exec}\nType=Application\n`;

/** A computer's files as a map: a folder lists the names directly under it. */
function places(files: Record<string, string>, o: { times?: Record<string, number> } = {}) {
  return {
    home: HOME,
    env: {},
    list: async (dir: string) => [
      ...new Set(
        Object.keys(files)
          .filter((f) => f.startsWith(`${dir}/`))
          .map((f) => f.slice(dir.length + 1).split("/")[0] as string),
      ),
    ],
    read: async (file: string) => files[file],
    modified: async (file: string) => o.times?.[file] ?? 0,
    exists: (p: string) => Object.keys(files).some((f) => f === p || f.startsWith(`${p}/`)),
  };
}
const installed = (cfg: string, profile: string, id: string) =>
  `${HOME}/${cfg}/${profile}/Web Applications/Manifest Resources/${id}/Icons/192.png`;
const find = (p: ReturnType<typeof places>, found = [CHROME], browser?: string, scheme = "http:") =>
  linuxWebApp(["pompom.localhost", "127.0.0.1"], 4747, scheme, found, browser, p);

describe("the installed app's id", () => {
  it("is worked out from the address as Chrome 157 and Edge 157 gave it", () => {
    // Seen on 17 November 2026: Linux Chrome and Windows Edge at port 4799, the user's Mac at 4747.
    expect(webAppId("http://pompom.localhost:4799/#/")).toBe("amljdjebkaglgdhgincaiddnicoodlcl");
    expect(SECURE).toBe("eighcpgahcoppcpoolcpncoegllimhbd");
    expect(new Set([ID, OTHER, SECURE]).size).toBe(3);
  });
});

describe("Pompom installed as an app on Linux", () => {
  it("is opened through the browser found here, with the id and profile from the entry's name", async () => {
    const p = places({
      [`${APPS}/chrome-${ID}-Default.desktop`]: entry(ID),
      [installed(".config/google-chrome", "Default", ID)]: "",
    });
    expect(await find(p)).toEqual({
      browser: "chrome",
      program: "/usr/bin/google-chrome",
      args: ["--profile-directory=Default", `--app-id=${ID}`],
    });
  });

  it("finds a profile whose folder has a space, which the entry's name writes as _ (Codex)", async () => {
    const p = places({
      [`${APPS}/chrome-${ID}-Profile_1.desktop`]: entry(ID),
      [installed(".config/google-chrome", "Profile 1", ID)]: "",
    });
    expect((await find(p))?.args).toEqual(["--profile-directory=Profile 1", `--app-id=${ID}`]);
  });

  it("never runs the entry's own command, and takes no entry it cannot trust", async () => {
    const evil = entry(ID, "Pompom", `/tmp/evil --app-id=${ID}`);
    const p = places({
      [`${APPS}/chrome-${ID}-Default.desktop`]: evil,
      [installed(".config/google-chrome", "Default", ID)]: "",
    });
    const got = await find(p);
    expect(got?.program).toBe("/usr/bin/google-chrome");
    expect(got?.args.join(" ")).not.toContain("evil");
    // Another app's entry, one whose browser is not on this computer, a name with odd characters, an
    // app no longer installed in that profile, an entry naming another id inside, Pompom at another
    // port or on HTTPS, a browser started with its own data folder: none is used.
    for (const files of [
      {
        [`${APPS}/chrome-${ID}-Default.desktop`]: entry(ID, "Notes"),
        [installed(".config/google-chrome", "Default", ID)]: "",
      },
      {
        [`${APPS}/msedge-${ID}-Default.desktop`]: entry(ID),
        [installed(".config/microsoft-edge", "Default", ID)]: "",
      },
      {
        [`${APPS}/chrome-${ID}-De;fault.desktop`]: entry(ID),
        [installed(".config/google-chrome", "De;fault", ID)]: "",
      },
      { [`${APPS}/chrome-${ID}-Default.desktop`]: entry(ID) },
      {
        [`${APPS}/chrome-${ID}-Default.desktop`]: entry(OTHER),
        [installed(".config/google-chrome", "Default", ID)]: "",
      },
      {
        [`${APPS}/chrome-${OTHER}-Default.desktop`]: entry(OTHER),
        [installed(".config/google-chrome", "Default", OTHER)]: "",
      },
      {
        [`${APPS}/chrome-${SECURE}-Default.desktop`]: entry(SECURE),
        [installed(".config/google-chrome", "Default", SECURE)]: "",
      },
      {
        [`${APPS}/chrome-${ID}-Default.desktop`]: entry(
          ID,
          "Pompom",
          `/opt/google/chrome/chrome --user-data-dir=/tmp/p --app-id=${ID}`,
        ),
        [installed(".config/google-chrome", "Default", ID)]: "",
      },
    ])
      expect(await find(places(files))).toBeUndefined();
  });

  it("takes the desktop's entry too, and Edge's with Edge's own program", async () => {
    const p = places({
      [`${HOME}/Desktop/msedge-${ID}-Profile_1.desktop`]: entry(ID),
      [installed(".config/microsoft-edge", "Profile 1", ID)]: "",
    });
    expect(await find(p, [CHROME, EDGE])).toEqual({
      browser: "edge",
      program: "/usr/bin/microsoft-edge",
      args: ["--profile-directory=Profile 1", `--app-id=${ID}`],
    });
  });

  it("takes the id of each name the server answers to, on the scheme it is on", async () => {
    const local = webAppId("http://127.0.0.1:4747");
    const p = places({
      [`${APPS}/chrome-${local}-Default.desktop`]: entry(local),
      [installed(".config/google-chrome", "Default", local)]: "",
    });
    expect((await find(p))?.args).toContain(`--app-id=${local}`);
    expect(await find(p, [CHROME], undefined, "https:")).toBeUndefined();
  });

  it("prefers the session's browser, then the newest entry", async () => {
    const files = {
      [`${APPS}/chrome-${ID}-Default.desktop`]: entry(ID),
      [installed(".config/google-chrome", "Default", ID)]: "",
      [`${APPS}/msedge-${ID}-Default.desktop`]: entry(ID),
      [installed(".config/microsoft-edge", "Default", ID)]: "",
    };
    const times = { [`${APPS}/chrome-${ID}-Default.desktop`]: 5 };
    const p = places(files, { times });
    expect((await find(p, [CHROME, EDGE]))?.browser).toBe("chrome");
    expect((await find(p, [CHROME, EDGE], "edge"))?.browser).toBe("edge");
  });

  it.skipIf(process.platform === "win32")(
    "on the real disk, reads a plain entry and never a link to a device (Codex)",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "pompom-webapp-"));
      try {
        const apps = join(home, ".local", "share", "applications");
        mkdirSync(apps, { recursive: true });
        mkdirSync(
          join(home, ".config/google-chrome/Default/Web Applications/Manifest Resources", ID),
          {
            recursive: true,
          },
        );
        const file = join(apps, `chrome-${ID}-Default.desktop`);
        writeFileSync(file, entry(ID));
        const real = () =>
          linuxWebApp(["pompom.localhost"], 4747, "http:", [CHROME], undefined, { home, env: {} });
        expect((await real())?.args).toEqual(["--profile-directory=Default", `--app-id=${ID}`]);
        rmSync(file);
        symlinkSync("/dev/zero", file);
        const started = Date.now();
        expect(await real()).toBeUndefined();
        expect(Date.now() - started).toBeLessThan(2000);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it("finds none in a home with no entries", async () => {
    expect(await find(places({}))).toBeUndefined();
  });
});
