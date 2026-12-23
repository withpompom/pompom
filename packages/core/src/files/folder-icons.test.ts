// Folder icons' file (docs/icons-plan.md, sections 3 and 7, step 7a): read, set and clear; the
// emoji check; a bad line ignored and the rest kept; a damaged file never replaced; comments kept;
// entries following a folder's move and rename, nested ones too, a stale entry at the destination
// cleared; the pair an undo moved back; capitals and numeric names; a reader without Private given
// nothing, the file never opened.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Context } from "../commands/context.ts";
import { Vault } from "../vault/vault.ts";
import {
  FOLDER_ICONS,
  folderIconsBefore,
  followFolderIcons,
  iconOfFolder,
  readFolderIcons,
  setFolderIcon,
} from "./folder-icons.ts";

let dir: string;
let vault: string;
let ctx: Context;

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const file = () => readFileSync(join(vault, FOLDER_ICONS), "utf8");
const icons = () => readFolderIcons(new Vault(vault), { full: true });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-folder-icons-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "cli" });
});
afterEach(() => {
  ctx.close();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("reading", () => {
  it("reads each folder's emoji, keys as strings, matched by capitals and Unicode form", () => {
    put(FOLDER_ICONS, "Projects: 🚀\nProjects/Garden: 🌱\n2024: 📅\n007: 🕵️\nCafé: ☕\n");
    const got = icons();
    expect(iconOfFolder(got, "Projects")).toBe("🚀");
    expect(iconOfFolder(got, "projects/garden")).toBe("🌱");
    expect(iconOfFolder(got, "2024")).toBe("📅");
    expect(iconOfFolder(got, "007")).toBe("🕵️");
    expect(iconOfFolder(got, "Café")).toBe("☕");
    expect(iconOfFolder(got, "Other")).toBeUndefined();
  });

  it("ignores a line that is not one emoji and keeps the others", () => {
    put(FOLDER_ICONS, "A: 🚀\nB: rocket\nC: 🚀🚀\nD:\nE: [🚀]\nF: 🌱\n");
    const got = icons();
    expect([...got.values()].map((e) => e.path)).toEqual(["A", "F"]);
  });

  it("shows no icons for a file that does not read as one map, and logs nothing of it", () => {
    const logs = [
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "log").mockImplementation(() => {}),
    ];
    for (const text of ["A: 🚀\n  bad: [\n", "- A\n- B\n", "secret words\n", "A: 🚀\nA: : :\n"]) {
      put(FOLDER_ICONS, text);
      expect(icons().size).toBe(0);
    }
    for (const l of logs) expect(l).not.toHaveBeenCalled();
  });

  it("gives a reader without Private nothing, without opening the file", () => {
    put(FOLDER_ICONS, "A: 🚀\n");
    const v = new Vault(vault);
    const spy = vi.spyOn(v, "readBytes");
    const read = vi.spyOn(v, "read");
    expect(readFolderIcons(v, { full: false }).size).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("reads a missing file as no icons", () => {
    expect(icons().size).toBe(0);
  });
});

describe("setting and clearing", () => {
  const w = () => ctx.writer();

  it("sets, changes and clears, the file emptied when the last goes", () => {
    expect(setFolderIcon(w(), { folder: "Projects", icon: "🚀", author: "you" })).toBe("🚀");
    expect(iconOfFolder(icons(), "Projects")).toBe("🚀");
    setFolderIcon(w(), { folder: "Projects", icon: "🌱", author: "you" });
    expect(file()).toBe("Projects: 🌱\n");
    expect(setFolderIcon(w(), { folder: "projects", icon: null, author: "you" })).toBeNull();
    expect(file()).toBe("");
  });

  it("refuses what is not one emoji", () => {
    expect(() => setFolderIcon(w(), { folder: "A", icon: "rocket", author: "you" })).toThrow(
      "An icon is one emoji.",
    );
  });

  it("keeps comments and other lines, and writes numeric names that read back as names", () => {
    put(FOLDER_ICONS, "# my icons\nA: 🚀 # the rocket\nB: not one\n");
    setFolderIcon(w(), { folder: "2024", icon: "📅", author: "you" });
    expect(file()).toContain("# my icons");
    expect(file()).toContain("# the rocket");
    expect(file()).toContain("B: not one");
    expect(iconOfFolder(icons(), "2024")).toBe("📅");
    expect(iconOfFolder(icons(), "A")).toBe("🚀");
  });

  it("refuses a file that does not read, and never replaces it", () => {
    const damaged = "A: 🚀\n  bad: [\n";
    put(FOLDER_ICONS, damaged);
    expect(() => setFolderIcon(w(), { folder: "A", icon: "🌱", author: "you" })).toThrow(
      /fix it by hand first/,
    );
    expect(file()).toBe(damaged);
  });

  it("one line per folder: a second spelling of the same folder is folded into the new one", () => {
    put(FOLDER_ICONS, "projects: 🚀\nPROJECTS: 🌱\n");
    setFolderIcon(w(), { folder: "Projects", icon: "📅", author: "you" });
    expect(file()).toBe("Projects: 📅\n");
  });
});

describe("following a folder's move", () => {
  const w = () => ctx.writer();
  const follow = (from: string, to: string) => followFolderIcons(w(), { from, to, author: "you" });

  it("carries a folder's entry and those below it to the new place", () => {
    put(FOLDER_ICONS, "A: 🚀\nA/B: 🌱\nA/B/C: 📅\nAB: ☕\nOther: 🎉\n");
    expect(follow("A", "Z/A2")).toBe(3);
    const got = icons();
    expect(iconOfFolder(got, "Z/A2")).toBe("🚀");
    expect(iconOfFolder(got, "Z/A2/B")).toBe("🌱");
    expect(iconOfFolder(got, "Z/A2/B/C")).toBe("📅");
    expect(iconOfFolder(got, "A")).toBeUndefined();
    // A folder whose name only starts the same is not below it.
    expect(iconOfFolder(got, "AB")).toBe("☕");
    expect(iconOfFolder(got, "Other")).toBe("🎉");
  });

  it("clears a stale entry at the destination, also when the moved folder has none", () => {
    put(FOLDER_ICONS, "Old: 🚀\nOld/Sub: 🌱\nA/Sub: 📅\n");
    follow("A", "Old");
    const got = icons();
    // The moved folder had no icon of its own, so the old one at its new place goes.
    expect(iconOfFolder(got, "Old")).toBeUndefined();
    // Its subfolder's icon comes with it, in place of the stale one.
    expect(iconOfFolder(got, "Old/Sub")).toBe("📅");
    expect(iconOfFolder(got, "A/Sub")).toBeUndefined();
    expect([...got.keys()]).toEqual(["old/sub"]);
  });

  it("follows a rename that changes only capitals, matched by path key", () => {
    put(FOLDER_ICONS, "projects: 🚀\nprojects/garden: 🌱\n");
    follow("Projects", "PROJECTS");
    expect(file()).toBe("PROJECTS: 🚀\nPROJECTS/garden: 🌱\n");
  });

  it("does nothing when nothing is at either place, or the file is missing", () => {
    expect(follow("A", "B")).toBe(0);
    put(FOLDER_ICONS, "Other: 🚀\n");
    const before = file();
    expect(follow("A", "B")).toBe(0);
    expect(file()).toBe(before);
  });

  it("leaves a damaged file alone and never fails", () => {
    const damaged = "A: 🚀\n  bad: [\n";
    put(FOLDER_ICONS, damaged);
    expect(follow("A", "B")).toBe(0);
    expect(file()).toBe(damaged);
  });

  it("without clearing, entries around the destination stay and only those replaced go", () => {
    put(FOLDER_ICONS, "Projects: 🚀\nProjects/Garden: 🌿\nProjects/Shed: 🔧\nArchive/Garden: 🌱\n");
    followFolderIcons(w(), { from: "Archive", to: "Projects", author: "you", clear: false });
    const got = icons();
    expect(iconOfFolder(got, "Projects")).toBe("🚀");
    expect(iconOfFolder(got, "Projects/Shed")).toBe("🔧");
    expect(iconOfFolder(got, "Projects/Garden")).toBe("🌱");
    expect(iconOfFolder(got, "Archive/Garden")).toBeUndefined();
  });

  it("an entry spelt in another Unicode form follows by its parts", () => {
    put(FOLDER_ICONS, "Cafe\u0301/Sub: 🌱\n");
    follow("Café", "New");
    expect(iconOfFolder(icons(), "New/Sub")).toBe("🌱");
  });

  it("a comment typed below the last entry survives clearing it", () => {
    put(FOLDER_ICONS, "A: 🚀\n# keep me\n");
    setFolderIcon(w(), { folder: "A", icon: null, author: "you" });
    expect(file()).toContain("# keep me");
  });

  it("a rename keeps a comment and a bad line typed by hand, renamed with the folder (Codex's review)", () => {
    put(FOLDER_ICONS, "Projects: 🚀 # my explanation\nProjects/Draft: undecided\nOther: 🎉\n");
    expect(follow("Projects", "Work")).toBe(1);
    expect(file()).toBe("Work: 🚀 # my explanation\nWork/Draft: undecided\nOther: 🎉\n");
  });

  it("a line written since the move began is a newer choice and wins (Codex's review)", () => {
    put(FOLDER_ICONS, "A: 🚀\n");
    const before = folderIconsBefore(w());
    // Someone sets B's icon between the move and the step after it.
    put(FOLDER_ICONS, "A: 🚀\nB: 🌱\n");
    followFolderIcons(w(), { from: "A", to: "B", author: "you", before });
    expect(file()).toBe("B: 🌱\n");
    // Without knowing what was there before, B's line reads as stale and the move's icon replaces it.
    put(FOLDER_ICONS, "A: 🚀\nB: 🌱\n");
    followFolderIcons(w(), { from: "A", to: "B", author: "you" });
    expect(file()).toBe("B: 🚀\n");
  });

  it("an icon taken away since the move began stays away (Codex's recheck)", () => {
    put(FOLDER_ICONS, "A: 🚀\nB: 🌱\n");
    const before = folderIconsBefore(w());
    // B's stale icon is cleared between the move and the step after it.
    put(FOLDER_ICONS, "A: 🚀\n");
    followFolderIcons(w(), { from: "A", to: "B", author: "you", before });
    expect(file()).toBe("");
  });

  it("an icon is not set when the folder is gone by the time the file is written (Codex's recheck)", () => {
    put(FOLDER_ICONS, "Other: 🎉\n");
    expect(() =>
      setFolderIcon(w(), { folder: "Gone", icon: "🚀", author: "you", stillThere: () => false }),
    ).toThrow('No folder called "Gone".');
    expect(file()).toBe("Other: 🎉\n");
  });

  it("never throws, even when writing is refused", () => {
    put(FOLDER_ICONS, "A: 🚀\n");
    const writer = w();
    vi.spyOn(writer, "write").mockImplementation(() => {
      throw new Error("locked");
    });
    expect(followFolderIcons(writer, { from: "A", to: "B", author: "you" })).toBe(0);
  });
});
