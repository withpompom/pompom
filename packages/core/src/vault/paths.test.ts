import { join, parse, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { typedPathFor } from "../commands/init.ts";
import { checkFolder, checkName, newFolders, portableName } from "../files/names.ts";
import { type NameDisk, nameIsItself, notPortable, realOrParent, spelledOnDisk } from "./paths.ts";

describe("names on every system (D7)", () => {
  it("knows the names Windows cannot take or opens as something else", () => {
    for (const name of [
      "a:b.md",
      "what?.md",
      'say "hi"',
      "a|b",
      "tab\there",
      "Notes.",
      "Notes ",
      "CON",
      "nul.md",
      "Com1.txt",
      "lpt9",
      "NUL .md",
      "COM¹",
    ])
      expect(notPortable(name), name).not.toBeNull();
    for (const name of [
      "Robot arm.md",
      "Console.md",
      "Nullable",
      "a.b.md",
      "COM10",
      "Draft~one",
      "Private",
      "会议记录.md",
      "Long name~1 here.md",
      // Windows' short forms are checked by the path policy there, not refused as names.
      "Draft~1",
      "PRIVAT~1",
    ])
      expect(notPortable(name), name).toBeNull();
  });

  it("refuses such a name for anything new, with a plain reason", () => {
    expect(() => checkName("CON", "A note's name")).toThrow(
      /A note's name cannot be "CON": Windows keeps names like that/,
    );
    expect(() => checkName("Draft.", "A note's name")).toThrow(/cannot end with a dot/);
    expect(checkName("  Café  ")).toBe("Café");
    expect(checkName("Café")).toBe("Café");
  });

  it("lets a person name a folder that is already there, and checks only the ones to be made", () => {
    expect(checkFolder("Notes./CON")).toBe("Notes./CON");
    const there = new Set(["Notes.", "Notes./CON"]);
    const exists = (f: string) => there.has(f);
    expect(() => newFolders("Notes./CON", exists)).not.toThrow();
    expect(() => newFolders("Notes./CON/Aux", exists)).toThrow(/cannot be "Aux"/);
    expect(() => newFolders("Notes./New/End.", exists)).toThrow(/cannot end with a dot/);
    expect(() => newFolders("", exists)).not.toThrow();
  });

  it("sees names that differ only in case as Windows does", async () => {
    const { clashKey } = await import("./paths.ts");
    expect(clashKey("σ.md")).toBe(clashKey("ς.md"));
    expect(clashKey("Σ.md")).toBe(clashKey("σ.md"));
    expect(clashKey("Straße")).not.toBe(clashKey("Strasse"));
    expect(clashKey("Cafe\u0301")).toBe(clashKey("CAFÉ"));
  });

  it("makes a portable name from text it was given, never refusing it", () => {
    expect(portableName("Meeting: Q3?")).toBe("Meeting- Q3-");
    expect(portableName("What is it?...", " ")).toBe("What is it");
    expect(portableName("nul")).toBe("_nul");
    expect(portableName("con.png")).toBe("_con.png");
    expect(portableName("Draft~1.md")).toBe("Draft~1.md");
    expect(portableName("...why?", " ")).toBe("why");
    expect(portableName(". nul")).toBe("_nul");
    expect(portableName(" . ")).toBe("");
    for (const n of ["Meeting: Q3?", "nul", "..con", "a\u0000b", "x. "])
      expect(notPortable(portableName(n)), n).toBeNull();
  });
});

describe("paths at the top of a drive", () => {
  it("keep the whole name of something not there yet in a drive's own folder", () => {
    // A drive's own folder ends with its separator (`/`, `D:\\`): nothing of the name is cut.
    const root = parse(resolve("/")).root;
    const missing = join(root, "zzz-not-there-pompom");
    expect(
      realOrParent(missing, (p) => {
        if (p === root) return root;
        throw Object.assign(new Error("no"), { code: "ENOENT" });
      }),
    ).toBe(missing);
  });

  it.skipIf(process.platform === "win32")(
    "keep a backslash that begins a name on a Mac or Linux, where it is part of the name",
    () => {
      const real = (p: string) => {
        if (p === "/a") return "/real-a";
        throw Object.assign(new Error("no"), { code: "ENOENT" });
      };
      expect(realOrParent("/a/\\x", real)).toBe("/real-a/\\x");
      expect(realOrParent("/a/b", real)).toBe("/real-a/b");
    },
  );

  it("read a typed Windows path as it is, and take off a Mac terminal's backslashes", () => {
    expect(typedPathFor("C:\\Users\\a\\My Notes", "\\")).toBe("C:\\Users\\a\\My Notes");
    expect(typedPathFor('"C:\\Users\\a\\My Notes"', "\\")).toBe("C:\\Users\\a\\My Notes");
    expect(typedPathFor("/Users/a/My\\ Notes", "/")).toBe("/Users/a/My Notes");
  });
});

describe("a link inside the vault on Windows (keep.test's link into Private failed there, 8 November 2026)", () => {
  // /v holds Private (short form PRIVAT~1) with Stuff in it, and "Looks public", a link to Stuff.
  const links: Record<string, string> = {
    [join("/v", "Looks public")]: join("/v", "Private", "Stuff"),
    [join("/v", "PRIVAT~1")]: join("/v", "Private"),
  };
  const folders: Record<string, string[]> = {
    "/v": ["Private", "Looks public"],
    [join("/v", "Private")]: ["Stuff", "a.md"],
    [join("/v", "Private", "Stuff")]: ["b.md"],
  };
  const real = (p: string) => links[p] ?? p;
  const disk: NameDisk = {
    names: (dir) => folders[dir] ?? [],
    there: (p) =>
      p in links ||
      p in folders ||
      Object.entries(folders).some(([d, ns]) => ns.some((n) => join(d, n) === p)),
    real,
  };
  it("takes each name asked for, through a link", () => {
    expect(spelledOnDisk("/v", "Looks public/b.md", disk)).toBe(true);
    expect(spelledOnDisk("/v", "Private/Stuff/b.md", disk)).toBe(true);
  });
  it("takes a name not there yet, and a difference of case only", () => {
    expect(spelledOnDisk("/v", "Looks public/new.md", disk)).toBe(true);
    expect(spelledOnDisk("/v", "private/a.md", disk)).toBe(true);
  });
  it("refuses a short form, however reached", () => {
    expect(spelledOnDisk("/v", "PRIVAT~1/a.md", disk)).toBe(false);
  });
  it("refuses a look-alike that only NFC makes the same", () => {
    const named = { ...disk, names: () => ["\u212AEEP"], there: () => true };
    expect(spelledOnDisk("/v", "KEEP", named)).toBe(false);
  });
  it("refuses a link whose target is written with a short form (Node's real path keeps it)", () => {
    // `x` is listed, so spelledOnDisk alone would pass; the landing place is really .git.
    const short = join("/v", "GIT~1", "config");
    const shortDisk: NameDisk = {
      names: () => ["x", "config", ".git"],
      there: () => true,
      real: (p) => (p === short ? join("/v", ".git", "config") : p),
    };
    expect(nameIsItself("/v", short, "x/config", shortDisk)).toBe(false);
  });
  it("takes the path itself, and a link landing somewhere written in full", () => {
    const b = join("/v", "Private", "Stuff", "b.md");
    expect(nameIsItself("/v", b, "Private/Stuff/b.md", disk)).toBe(true);
    expect(nameIsItself("/v", b, "Looks public/b.md", disk)).toBe(true);
  });
  it("refuses what cannot be checked", () => {
    expect(
      spelledOnDisk("/v", "Private/a.md", {
        ...disk,
        real: () => {
          throw new Error("gone");
        },
      }),
    ).toBe(false);
  });
});
