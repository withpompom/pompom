import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { typedPathFor } from "../commands/init.ts";
import { checkFolder, checkName, newFolders, portableName } from "../files/names.ts";
import {
  type NameDisk,
  nameAsOnDisk,
  nameIsItself,
  notPortable,
  openedAsKey,
  realOrParent,
  type SpellingDisk,
  spelledOnDisk,
} from "./paths.ts";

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

describe("a name the disk takes for another (21 December 2026; on real disks in disk-names.test)", () => {
  // A made-up disk that passes over a zero-width joiner; `Second.md` is another name of `a.md`.
  const plain = (p: string) => p.replaceAll("\u200d", "").normalize("NFC");
  const folders: Record<string, string[]> = {
    "/v": ["Private", "Second.md", "é"],
    [join("/v", "Private")]: ["a.md"],
  };
  const link = join("/v", "é");
  const disk: SpellingDisk = {
    names: (dir) =>
      Object.entries(folders).find(([f]) => f.toLowerCase() === plain(dir).toLowerCase())?.[1] ??
      [],
    there: () => true,
    real: (p) => {
      const at = plain(p);
      if (at === join("/v", "Second.md")) return join("/v", "Private", "a.md");
      return at.startsWith(link) ? at.replace(link, join("/v", "Private")) : at;
    },
    spells: true,
    followed: (p) => p.normalize("NFC").replace(link, join("/v", "Private")),
    isAlso: (p, other) => plain(p) === plain(other),
  };
  const says = (path: string, real = join("/v", ...path.split("/"))) =>
    nameAsOnDisk("/v", real, path, disk);
  it("refuses it, for a file and for a folder on the way", () => {
    expect(says("Pri\u200dvate/a.md")).toBe(false);
    expect(says("Private/a\u200d.md")).toBe(false);
  });
  it("takes the name itself, another case, a link and a second name of one file", () => {
    expect(says("Private/a.md")).toBe(true);
    expect(says("PRIVATE/A.md")).toBe(true);
    expect(says("e\u0301/a.md", join("/v", "Private", "a.md"))).toBe(true);
    expect(says("Second.md")).toBe(true);
  });
  it("refuses a link whose target is written in such a name", () => {
    expect(says("é/a.md", join("/v", "Pri\u200dvate", "a.md"))).toBe(false);
  });
  // Linux gives a name back as it was asked for, and some drives cannot say even for the vault.
  const silent = {
    ...disk,
    real: () => {
      throw new Error("not on this drive");
    },
  };
  for (const [what, d] of [
    ["gives back the name asked for", { ...disk, spells: false, real: (p: string) => p }],
    ["cannot say", silent],
  ] as const) {
    const told = (path: string, real = join("/v", ...path.split("/"))) =>
      nameAsOnDisk("/v", real, path, d);
    it(`looks the names up in their folders where the disk ${what} and opens others`, () => {
      expect(told("Pri\u200dvate/a.md")).toBe(false);
      expect(told("Private/a\u200d.md")).toBe(false);
      expect(told("é/a.md", join("/v", "Pri\u200dvate", "a.md"))).toBe(false);
      expect(told("PRIVATE/A.md")).toBe(true);
      expect(told("é/a.md", join("/v", "Private", "a.md"))).toBe(true);
    });
    it(`lists no folder where the disk ${what} and opens a file by its own name alone`, () => {
      const plainDisk = {
        ...d,
        isAlso: () => false,
        names: () => {
          throw new Error("listed");
        },
      };
      expect(nameAsOnDisk("/v", join("/v", "汉字.md"), "汉字.md", plainDisk)).toBe(true);
    });
  }
  // A FAT drive on Linux: capitals, a dot at the end and the short name are all passed over.
  it("refuses a name a FAT drive cuts or shortens, though it takes no joiner", () => {
    const held = (name: string) => {
      const n = name.toLowerCase().replace(/\.+$/, "");
      return n === "privat~1" ? "private" : n;
    };
    const same = (p: string) => p.split(sep).map(held).join(sep);
    const fat: SpellingDisk = {
      ...disk,
      spells: false,
      real: (p) => p,
      followed: (p) => p,
      isAlso: (p, other) => same(p) === same(other),
      names: (dir) => (same(dir) === same("/v") ? ["Private", "2026"] : ["a.md"]),
    };
    const told = (path: string) => nameAsOnDisk("/v", join("/v", ...path.split("/")), path, fat);
    for (const path of ["Private./a.md", "PRIVAT~1/a.md", "Private/a.md.", "2026./a.md"])
      expect(told(path), path).toBe(false);
    for (const path of ["Private/a.md", "private/A.md", "2026/a.md"])
      expect(told(path), path).toBe(true);
  });
  it("sees a name changed in a folder that had been still when it was listed", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "pompom-listed-")));
    try {
      writeFileSync(join(dir, "One.md"), "");
      // A listing is kept only of a folder still for two seconds (`listedNames`).
      await new Promise((r) => setTimeout(r, 2100));
      for (let i = 0; i < 2; i++) expect(spelledOnDisk(dir, "One.md")).toBe(true);
      renameSync(join(dir, "One.md"), join(dir, "Two.md"));
      writeFileSync(join(dir, "Three.md"), "");
      expect(spelledOnDisk(dir, "Two.md")).toBe(true);
      expect(spelledOnDisk(dir, "Three.md")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("refuses where the disk answers for the vault's folder and not for the file", () => {
    const partly = {
      ...disk,
      real: (p: string) => {
        if (p === "/v") return p;
        throw Object.assign(new Error("no"), { code: "EACCES" });
      },
    };
    expect(nameAsOnDisk("/v", join("/v", "a.md"), "a.md", partly)).toBe(false);
  });
  it("knows the letters a disk may open a kept name by", () => {
    for (const name of ["AGENTS", "agent\u017f", "\u200dAgents", "ＡＧＥＮＴＳ"])
      expect(openedAsKey(name), JSON.stringify(name)).toBe("agents");
    expect(openedAsKey("小结")).toBe("小结");
  });
});
