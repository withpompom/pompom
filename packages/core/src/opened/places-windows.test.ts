// Part 1's Windows half (docs/markdown-reader-step4-plan.md): the Windows table, path shape and
// name rules, run on every system with Windows paths given.
import { describe, expect, it } from "vitest";
import {
  isWindowsPath,
  parentOf,
  parts,
  prefix,
  relInside,
  rootOf,
  samePlace,
  within,
} from "./path-shape.ts";
import {
  badWindowsName,
  decodeRegFile,
  isMarkdownName,
  type OwnPlaces,
  obsidianVaultOf,
  type PlaceEnv,
  parseOneDriveFolders,
  placeFor,
  windowsPlacesFrom,
} from "./places.ts";
import { checkRel } from "./reach.ts";

const home = "C:\\Users\\person";
const own: OwnPlaces = {
  home,
  vault: "C:\\Users\\person\\Pompom",
  cache: "C:\\Users\\person\\AppData\\Local\\Pompom\\vaults\\abc",
  machine: "C:\\Users\\person\\AppData\\Local\\Pompom",
  backups: "C:\\Users\\person\\Pompom Backups",
  drop: "C:\\Users\\person\\iCloudDrive\\Pompom Inbox",
};
const vars = {
  SystemRoot: "C:\\Windows",
  ProgramFiles: "C:\\Program Files",
  "ProgramFiles(x86)": "C:\\Program Files (x86)",
  ProgramData: "C:\\ProgramData",
  USERPROFILE: home,
  OneDrive: "C:\\Users\\person\\OneDrive",
  OneDriveCommercial: "C:\\Users\\person\\OneDrive - Contoso",
};
const hiddenSet = new Set<string>();
const win: PlaceEnv = {
  system: "win32",
  mounts: () => [],
  windows: () => windowsPlacesFrom(vars, ["D:\\OneDrive - Fabrikam"]),
  hidden: (ps) => ps.map((p) => hiddenSet.has(p)),
};
const at = (p: string, kind: "file" | "folder" = "folder", env = win) =>
  placeFor(p, kind, own, "cli", env);
const reason = (a: ReturnType<typeof placeFor>) => ("reason" in a ? a.reason : "ok" in a && a.ok);

describe("a Windows path's shape", () => {
  it("is told by the path itself", () => {
    expect(isWindowsPath("C:\\Users")).toBe(true);
    expect(isWindowsPath("c:/Users")).toBe(true);
    expect(isWindowsPath("\\\\server\\share")).toBe(true);
    expect(isWindowsPath("/Users/person")).toBe(false);
    expect(isWindowsPath("C:")).toBe(false);
  });

  it("has a drive or a share for its root, and names below it", () => {
    expect(rootOf("C:\\Users\\person")).toBe("C:\\");
    expect(rootOf("\\\\srv\\notes\\a.md")).toBe("\\\\srv\\notes\\");
    expect(parts("C:\\Users\\\\person\\")).toEqual(["Users", "person"]);
    expect(parts("C:\\")).toEqual([]);
    expect(prefix("C:\\a\\b\\c.md", 2)).toBe("C:\\a\\b");
    expect(prefix("C:\\a", 0)).toBe("C:\\");
    expect(parentOf("C:\\a")).toBe("C:\\");
    expect(parentOf("/a/b")).toBe("/a");
    expect(relInside("C:\\g\\sub\\a.md", "C:\\g")).toBe("sub/a.md");
  });

  it("compares folded for refusals, exactly for containment, at folder boundaries", () => {
    expect(within("c:\\users\\PERSON\\a.md", "C:\\Users\\person")).toBe(true);
    expect(within("C:\\Users\\person2", "C:\\Users\\person")).toBe(false);
    expect(within("C:\\Users\\PERSON\\a.md", "C:\\Users\\person", false)).toBe(false);
    expect(within("C:\\anything", "C:\\")).toBe(true);
    expect(within("D:\\x", "C:\\")).toBe(false);
    expect(within("C:/Users/person/a.md", "C:\\Users\\person")).toBe(true);
    // A POSIX path is never inside a Windows one, nor the reverse.
    expect(within("/Users/person", "C:\\")).toBe(false);
    expect(within("C:\\Users", "/")).toBe(false);
    expect(samePlace("C:\\Users\\", "c:\\users")).toBe(true);
  });

  it("reads a Windows file's extension as Windows does", () => {
    expect(isMarkdownName("C:\\a.b\\note.md")).toBe(true);
    expect(isMarkdownName("C:\\notes.md\\file")).toBe(false);
  });
});

describe("Windows' names (part 1, Windows' own path forms)", () => {
  it("refuses streams, a dot or space at the end, device names and what no name holds", () => {
    expect(badWindowsName("a.md:Zone.Identifier")).toMatch(/colon/);
    expect(badWindowsName("a.md.")).toMatch(/dot or space/);
    expect(badWindowsName("a.md ")).toMatch(/dot or space/);
    for (const n of ["CON", "con.md", "NUL.txt", "COM1.md", "lpt9", "AUX .md", "COM¹.md"])
      expect(badWindowsName(n), n).toMatch(/device/);
    expect(badWindowsName("a|b.md")).toMatch(/does not allow/);
    for (const n of ["console.md", "a.md", "笔记.md", "COM10.md", "conference.md"])
      expect(badWindowsName(n), n).toBeUndefined();
  });

  it("applies them to every name below a folder grant on Windows alone", () => {
    expect(checkRel("sub/a.md.", "win32")).toMatch(/dot or space/);
    expect(checkRel("CON.md", "win32")).toMatch(/device/);
    expect(checkRel("aux/a.md", "win32")).toMatch(/device/);
    expect(checkRel("a.md:x", "win32")).toMatch(/colon/);
    expect(checkRel("sub/a.md", "win32")).toBeUndefined();
    // Elsewhere these are ordinary names.
    expect(checkRel("CON.md", "linux")).toBeUndefined();
    expect(checkRel("a.md.", "darwin")).toBeUndefined();
  });

  it("refuses a share, a device prefix, a path with no drive, and bad names on the way", () => {
    expect(reason(at("\\\\server\\share\\a.md", "file"))).toBe("network");
    expect(reason(at("\\\\?\\C:\\Users\\person\\a.md", "file"))).toBe("path");
    expect(reason(at("\\\\.\\C:\\a.md", "file"))).toBe("path");
    expect(reason(at("/Users/person/a.md", "file"))).toBe("path");
    expect(reason(at("C:\\Users\\person\\notes.\\a.md", "file"))).toBe("name");
    expect(reason(at("C:\\Users\\person\\a.md:hidden.md", "file"))).toBe("name");
    expect(reason(at("C:\\Users\\person\\nul\\a.md", "file"))).toBe("name");
  });
});

describe("the places table on Windows (part 1)", () => {
  it("allows a folder or a file below the home folder", () => {
    expect(at("C:\\Users\\person\\Documents\\Notes")).toEqual({ ok: true });
    expect(at("C:\\Users\\person\\Desktop\\a.md", "file")).toEqual({ ok: true });
    expect(at("D:\\Work\\notes")).toEqual({ ok: true });
  });

  it("names nothing guarded: the terminal is the user there", () => {
    expect(at("C:\\Users\\person\\Downloads\\a.md", "file")).toEqual({ ok: true });
  });

  it("refuses system folders from the variables, the usual ones on C: besides", () => {
    for (const p of [
      "C:\\Windows\\System32\\x.md",
      "C:\\Program Files\\App\\README.md",
      "C:\\Program Files (x86)\\App",
      "C:\\ProgramData\\x",
      "C:\\Users\\person\\AppData\\Roaming\\x.md",
      "D:\\$Recycle.Bin\\S-1\\a.md",
      "E:\\System Volume Information",
    ])
      expect(reason(at(p, p.endsWith(".md") ? "file" : "folder")), p).toBe("system");
    // Windows on another drive, named by its variables: refused there, and C:'s still refused.
    const elsewhere = windowsPlacesFrom({ SystemRoot: "D:\\Windows", ProgramFiles: "D:\\Apps" });
    const env: PlaceEnv = { ...win, windows: () => elsewhere };
    expect(reason(at("D:\\Windows\\x", "folder", env))).toBe("system");
    expect(reason(at("D:\\Apps\\x", "folder", env))).toBe("system");
    expect(reason(at("C:\\Program Files\\x", "folder", env))).toBe("system");
  });

  it("refuses a folder that holds a system folder, as Pompom's own places (Codex)", () => {
    const apps = windowsPlacesFrom({ ...vars, ProgramFiles: "D:\\Apps\\Programs" });
    const env: PlaceEnv = { ...win, windows: () => apps };
    expect(at("D:\\Apps", "folder", env)).toEqual({
      ok: false,
      message: "That folder holds system folders. Choose a folder inside it.",
      reason: "system",
    });
    expect(reason(at("D:\\Apps\\Notes", "folder", env))).toBe(true);
    expect(reason(at("D:\\Apps\\Programs\\x", "folder", env))).toBe("system");
  });

  it("keeps the vault and Pompom's own places, folded as Windows compares", () => {
    expect(at("c:\\users\\PERSON\\pompom\\Daily\\a.md", "file")).toEqual({
      ok: false,
      note: "Daily/a.md",
    });
    expect(reason(at("C:\\Users\\person\\Pompom Backups\\x"))).toBe("own-place");
    expect(reason(at("C:\\Users\\person\\Pompom\\Daily"))).toBe("inside-vault");
  });

  it("refuses the broad tops: a drive's root, the home and its parent, OneDrive's tops", () => {
    expect(reason(at("C:\\"))).toBe("whole-disk");
    expect(reason(at("D:\\"))).toBe("whole-disk");
    expect(reason(at("C:\\Users"))).toBe("broad");
    expect(reason(at("C:\\Users\\person"))).toBe("broad");
    expect(reason(at("C:\\Users\\person\\OneDrive"))).toBe("cloud-top");
    expect(reason(at("C:\\Users\\person\\OneDrive - Contoso"))).toBe("cloud-top");
    expect(reason(at("D:\\OneDrive - Fabrikam"))).toBe("cloud-top");
    // Below OneDrive's top, Documents kept there by Windows included, is any folder.
    expect(at("C:\\Users\\person\\OneDrive\\Documents")).toEqual({ ok: true });
    expect(at("C:\\Users\\person\\OneDrive\\a.md", "file")).toEqual({ ok: true });
  });

  it("refuses a folder grant hidden by attribute anywhere on the way, never asking of the root", () => {
    const asked: string[] = [];
    const env: PlaceEnv = {
      ...win,
      hidden: (ps) => {
        asked.push(...ps);
        return ps.map((p) => p === "C:\\Users\\person\\Work\\Secret");
      },
    };
    expect(reason(at("C:\\Users\\person\\Work\\Secret\\inner", "folder", env))).toBe("hidden");
    expect(asked).not.toContain("C:\\");
    expect(asked[0]).toBe("C:\\Users");
    expect(at("C:\\Users\\person\\Work\\Open", "folder", env)).toEqual({ ok: true });
    // A single file named by the user may open in a hidden folder, as on a Mac.
    expect(at("C:\\Users\\person\\Work\\Secret\\a.md", "file", env)).toEqual({ ok: true });
    // Not told: refused, saying so.
    const unknown: PlaceEnv = { ...win, hidden: (ps) => ps.map(() => undefined) };
    expect(at("D:\\Work", "folder", unknown)).toMatchObject({ reason: "hidden" });
    expect(at("C:\\Users\\person\\.config", "folder")).toMatchObject({ reason: "hidden" });
  });

  it("finds an Obsidian vault above a Windows path", () => {
    const has = (p: string) => p === "C:\\Users\\person\\Vault\\.obsidian";
    expect(obsidianVaultOf("C:\\Users\\person\\Vault\\sub\\a.md", "file", has)).toBe(
      "C:\\Users\\person\\Vault",
    );
  });
});

describe("Windows' places from its variables and OneDrive's record", () => {
  it("takes full paths on a drive only, adding real paths where given", () => {
    const p = windowsPlacesFrom(
      { SystemRoot: "relative\\x", ProgramData: "C:\\ProgramData\\", USERPROFILE: "\\\\srv\\u" },
      [],
      (x) => (x === "C:\\ProgramData" ? "C:\\Real\\ProgramData" : undefined),
    );
    expect(p.trees).toContain("C:\\ProgramData");
    expect(p.trees).toContain("C:\\Real\\ProgramData");
    expect(p.trees).not.toContain("relative\\x");
    expect(p.trees.some((t) => t.startsWith("\\\\"))).toBe(false);
  });

  it("reads OneDrive's UserFolder values from reg export's UTF-16 file, any script kept whole (Codex)", () => {
    const text = [
      "Windows Registry Editor Version 5.00",
      "",
      "[HKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\Personal]",
      '"UserFolder"="C:\\\\Users\\\\person\\\\OneDrive"',
      "",
      "[HKEY_CURRENT_USER\\Software\\Microsoft\\OneDrive\\Accounts\\Business1]",
      '"UserFolder"="C:\\\\Users\\\\胡\\\\OneDrive - Contoso \\"Ltd\\""',
      '"Other"="C:\\\\nope"',
      '"UserFolder"="relative"',
      "",
    ].join("\r\n");
    const file = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
    expect(parseOneDriveFolders(decodeRegFile(file))).toEqual([
      "C:\\Users\\person\\OneDrive",
      'C:\\Users\\胡\\OneDrive - Contoso "Ltd"',
    ]);
  });
});
