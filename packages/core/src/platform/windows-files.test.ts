// Windows' Markdown file type, launcher and default app (docs/markdown-reader-step4-plan.md, part 4):
// what is written, checked on every system; running it is checked on the Windows 11 test machine.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { defaultAppStatus } from "../opened/default-app.ts";
import {
  fileTypeValues,
  launcherBytes,
  launcherScript,
  OFFERED_SCRIPT,
  OPEN_SETTINGS_SCRIPT,
  offeredToPompom,
  openCommand,
  openDefaultAppsSettings,
  PROG_ID,
  REFRESH_SCRIPT,
  refreshWindowsFiles,
  settingsLink,
  shortcutOf,
  windowsBuild,
  windowsDefaultApps,
} from "./windows-files.ts";

const ROOT = "C:\\Users\\Zoë %USERNAME%\\AppData\\Local\\Programs\\Pompom";
const WSCRIPT = "C:\\Windows\\System32\\wscript.exe";

describe("the launcher", () => {
  const s = launcherScript(ROOT);

  it("finds the version current.txt names, as the keeper does", () => {
    expect(s).toContain(`Const POINTER = "${ROOT}\\current.txt"`);
    expect(s).toContain(`Const VERSIONS = "${ROOT}\\versions\\"`);
    expect(s).toContain('line = Q(dir & "libexec\\node.exe") & " " & Q(dir & "lib\\main.js")');
    expect(s).toMatch(/If dir = "" Then WScript\.Quit 1/);
  });

  it("runs open --launched with each path quoted, hidden and without waiting", () => {
    expect(s).toContain('" open --launched --"');
    expect(s).toContain("a = WScript.Arguments(i)");
    expect(s).toContain('If InStr(a, """") = 0 And Len(a) > 0 Then line = line & " " & Q(a)');
    expect(s).toMatch(/sh\.Run Replace\(line, "%", "%POMPOM_PERCENT%"\), 0, False/);
    expect(s).toContain('env("POMPOM_PERCENT") = "%"');
    // The variables that would change how the bundle's Node runs are cleared, as by the keeper.
    expect(s).toContain('env.Remove "NODE_OPTIONS"');
  });

  it("is UTF-16 with a byte order mark and Windows line ends, so a Chinese path stays whole", () => {
    const b = launcherBytes("C:\\用户\\Pompom");
    expect([...b.subarray(0, 2)]).toEqual([0xff, 0xfe]);
    const text = b.subarray(2).toString("utf16le");
    expect(text).toContain("C:\\用户\\Pompom\\current.txt");
    expect(text.split("\r\n").length).toBeGreaterThan(10);
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("refuses a root that would break the script", () => {
    expect(() => launcherScript("C:\\a\nb")).toThrow(/line break/);
  });
});

describe("the file type", () => {
  const values = fileTypeValues({ root: ROOT, wscript: WSCRIPT });
  const at = (key: string, name = "") =>
    values.find((v) => v.key === key && v.name === name)?.value;

  it("runs the launcher through wscript, every path as written, %1 for the file", () => {
    expect(at(`Software\\Classes\\${PROG_ID}\\shell\\open\\command`)).toBe(
      `${WSCRIPT} //B //Nologo "${ROOT}\\open.vbs" "%1"`,
    );
    expect(openCommand(WSCRIPT, ROOT)).toContain("%USERNAME%");
    expect(at(`Software\\Classes\\${PROG_ID}`)).toBe("Markdown file");
    expect(at(`Software\\Classes\\${PROG_ID}`, "PompomInstall")).toBe(ROOT);
    expect(at(`Software\\Classes\\${PROG_ID}\\DefaultIcon`)).toBe(`${ROOT}\\pompom.ico,0`);
  });

  it("names Pompom as what opens the type, never the script host (13 December 2026)", () => {
    const type = `Software\\Classes\\${PROG_ID}`;
    expect(at(`${type}\\Application`, "ApplicationName")).toBe("Pompom");
    expect(at(`${type}\\Application`, "ApplicationIcon")).toBe(`${ROOT}\\pompom.ico,0`);
    expect(at(`${type}\\shell\\open`, "FriendlyAppName")).toBe("Pompom");
  });

  it("adds itself beside other apps for each extension, never choosing the default", () => {
    for (const ext of [".md", ".markdown", ".mdown", ".mkd"]) {
      expect(at(`Software\\Classes\\${ext}\\OpenWithProgids`, PROG_ID)).toBe("");
      expect(at("Software\\Pompom\\Capabilities\\FileAssociations", ext)).toBe(PROG_ID);
    }
    // Never the extension's own default, never the user's choice.
    for (const v of values) {
      expect(v.key).not.toMatch(/UserChoice|FileExts/);
      expect(v.key.startsWith("Software\\Classes\\.") && v.name === "").toBe(false);
    }
    expect(at("Software\\RegisteredApplications", "Pompom")).toBe("Software\\Pompom\\Capabilities");
    expect(at("Software\\Pompom\\Capabilities", "ApplicationName")).toBe("Pompom");
  });

  it("owns each registration on its own, and offers none for a root with % in it", async () => {
    expect(new Set(values.map((v) => v.part))).toEqual(
      new Set(["type", "capabilities", "registered"]),
    );
    expect(values.filter((v) => v.key.includes("OpenWithProgids")).map((v) => v.part)).toEqual([
      "type",
      "type",
      "type",
      "type",
    ]);
    // Each part is checked before anything of it is written (Codex review).
    expect(REFRESH_SCRIPT).toContain("if (-not $owns[$v.part]) { continue }");
    // Only a single string counts as a mark: a list holding this root and another does not (Codex recheck).
    expect(REFRESH_SCRIPT).toContain("(($icon -is [string]) -and ($icon -ieq $data.icon))");
    expect(REFRESH_SCRIPT).toContain("(($mark -is [string]) -and ($mark -ieq $data.root))");
    // A shortcut is Pompom's only when it runs exactly this launcher.
    expect(REFRESH_SCRIPT).toContain("($s.Arguments -ieq $data.shortcut.args)");
    // Explorer reads %1, %L and the like in the command: such a root is never registered.
    expect(
      await refreshWindowsFiles({ root: "C:\\Users\\a%1b\\Pompom", icon: Buffer.from("") }),
    ).toBe("percent");
  });

  it("puts a shortcut in the Start menu that opens Pompom through the launcher", () => {
    expect(shortcutOf({ root: ROOT, wscript: WSCRIPT })).toMatchObject({
      target: WSCRIPT,
      args: `//B //Nologo "${ROOT}\\open.vbs"`,
      icon: `${ROOT}\\pompom.ico,0`,
    });
  });
});

describe("Settings", () => {
  it("opens Pompom's own page where the build has it, else Default apps", () => {
    expect(windowsBuild("10.0.22631")).toBe(22631);
    expect(windowsBuild("10.0.26100")).toBe(26100);
    expect(windowsBuild("24.1.0")).toBe(0);
    expect(settingsLink(26100)).toBe("ms-settings:defaultapps?registeredAppUser=Pompom");
    expect(settingsLink(22631)).toBe("ms-settings:defaultapps?registeredAppUser=Pompom");
    expect(settingsLink(22621)).toBe("ms-settings:defaultapps");
    expect(settingsLink(19045)).toBe("ms-settings:defaultapps");
  });

  // 11 December 2026: the button opened nothing, through explorer.exe started hidden.
  it("gives Windows the link to open, as data to a fixed script, never through explorer.exe or hidden", async () => {
    const asked: unknown[][] = [];
    const taken = await openDefaultAppsSettings(async (...a) => {
      asked.push(a);
      return { answer: null, code: 0 };
    }, settingsLink(26100));
    expect(taken).toBe(true);
    expect(asked).toEqual([
      [
        OPEN_SETTINGS_SCRIPT,
        { link: "ms-settings:defaultapps?registeredAppUser=Pompom" },
        { timeoutMs: 30_000 },
      ],
    ]);
    expect(OPEN_SETTINGS_SCRIPT).toMatch(/^Start-Process -FilePath \(\[string\]\$data\.link\)$/);
    const source = readFileSync(join(import.meta.dirname, "windows-files.ts"), "utf8");
    expect(source).not.toMatch(/child_process|windowsHide/);
  });

  it("says when Windows refused it, and does not call running out of time a refusal", async () => {
    expect(await openDefaultAppsSettings(async () => ({ answer: null, code: 1 }))).toBe(false);
    expect(
      await openDefaultAppsSettings(async () => {
        throw new Error("PowerShell could not be run.");
      }),
    ).toBe(false);
    expect(
      await openDefaultAppsSettings(async () => {
        throw new Error("PowerShell could not be run.", { cause: { timedOut: true } });
      }),
    ).toBe(true);
  });
});

describe("the default app on Windows", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-winfiles-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("is read from Explorer's choice for each extension", async () => {
    const asked: string[] = [];
    const apps = windowsDefaultApps(
      async (key) => {
        asked.push(key);
        return key.endsWith("\\.md")
          ? PROG_ID
          : key.endsWith("\\.markdown")
            ? "Typora.md"
            : undefined;
      },
      async () => true,
      async () => new Set(),
    );
    const s = await defaultAppStatus(apps, dir);
    expect(asked[0]).toBe(
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.md",
    );
    expect(s.map((t) => [t.ext, t.pompom, t.app])).toEqual([
      ["md", true, undefined],
      ["markdown", false, "Typora.md"],
      ["mdown", false, undefined],
      ["mkd", false, undefined],
    ]);
  });

  it("is Pompom where nothing was chosen and Windows opens it all the same (13 December 2026)", async () => {
    const asked: string[][] = [];
    const apps = windowsDefaultApps(
      async (key) => (key.endsWith("\\.md") ? "Typora.md" : undefined),
      async () => true,
      async (extensions) => {
        asked.push(extensions);
        return new Set([".markdown"]);
      },
    );
    const s = await defaultAppStatus(apps, dir);
    // A choice is never asked about again: it stands.
    expect(asked).toEqual([[".markdown", ".mdown", ".mkd"]]);
    expect(s.map((t) => [t.ext, t.pompom, t.app])).toEqual([
      ["md", false, "Typora.md"],
      ["markdown", true, undefined],
      ["mdown", false, undefined],
      ["mkd", false, undefined],
    ]);
  });

  it("takes only Windows' plain answer that Pompom opens it, and none when it cannot be asked", async () => {
    const all = [".md", ".markdown", ".mdown"];
    const asked: unknown[][] = [];
    const ours = await offeredToPompom(all, async (...a) => {
      asked.push(a);
      return { answer: { ".md": PROG_ID.toUpperCase(), ".markdown": "Unknown" }, code: 0 };
    });
    expect([...ours]).toEqual([".md"]);
    expect(asked).toEqual([[OFFERED_SCRIPT, { extensions: all }, { timeoutMs: 10_000 }]]);
    expect((await offeredToPompom(all, async () => ({ answer: null, code: 1 }))).size).toBe(0);
    const gone = offeredToPompom(all, async () => {
      throw new Error("PowerShell could not be run.");
    });
    expect((await gone).size).toBe(0);
  });

  it("Use Pompom and Put back open Settings and record nothing", async () => {
    let opened = 0;
    const apps = windowsDefaultApps(
      async () => "Applications\\notepad.exe",
      async () => {
        opened++;
        return opened < 3;
      },
    );
    const ctx = new Context({ cacheDir: join(dir, "cache"), defaultApps: apps, client: "cli" });
    const prior = process.env.POMPOM_HOME;
    process.env.POMPOM_HOME = join(dir, "machine");
    try {
      const set = COMMANDS.find((c) => c.name === "default-app set");
      const restore = COMMANDS.find((c) => c.name === "default-app restore");
      if (!set || !restore) throw new Error("missing commands");
      const a = (await set.run(ctx, set.input.parse({}))) as { settings?: true };
      const b = (await restore.run(ctx, restore.input.parse({}))) as { settings?: true };
      expect(a.settings).toBe(true);
      expect(b.settings).toBe(true);
      expect(opened).toBe(2);
      expect(set.format(a as never)).toBe(
        "Opening Windows Settings: choose Pompom for Markdown files there. It may open behind this window, so check the taskbar. If it isn't there, open Settings, then Apps, then Default apps.",
      );
      expect(restore.format(b as never)).toBe(
        "Opening Windows Settings: choose another app for Markdown files there. It may open behind this window, so check the taskbar. If it isn't there, open Settings, then Apps, then Default apps.",
      );
      // Known not to have opened: said so, with the way by hand.
      await expect(set.run(ctx, set.input.parse({}))).rejects.toThrow(
        "Pompom could not open Windows Settings. Open Settings, then Apps, then Default apps, and choose the app for Markdown files there.",
      );
      expect(() => readFileSync(join(dir, "machine", "default-app.json"))).toThrow();
    } finally {
      if (prior === undefined) delete process.env.POMPOM_HOME;
      else process.env.POMPOM_HOME = prior;
      ctx.close();
    }
  });
});
