// Planning a move from Obsidian: where each file goes, which links are written again, what the user is
// asked, and that reading changes nothing in the source.
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { compileFormat, dateFromPath } from "./moment.ts";
import { readObsidianSettings } from "./obsidian.ts";
import { type Choices, planObsidian, type VaultNow } from "./plan.ts";
import { listFolder, readListed } from "./source.ts";

const FIXTURE = join(import.meta.dirname, "../../../../fixtures/migrate/obsidian");
// `CON.md` is written here, not kept in the fixture: Windows keeps the name for itself, so a
// checkout of the repository there fails on it (GitHub's Windows runner, 21 October 2026).
const RESERVED = (vault: string) =>
  writeFileSync(join(vault, "CON.md"), "# CON\n\nA name Windows keeps for itself.\n");
let dir: string;
let src: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-migrate-"));
  src = join(dir, "My vault");
  cpSync(FIXTURE, src, { recursive: true });
  RESERVED(src);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A vault as Pompom made it, with these notes in it. */
function vaultWith(notes: Record<string, string>): VaultNow {
  const files = ["AGENTS.md", "pompom.yaml", ...Object.keys(notes)];
  return {
    files,
    notes: Object.entries(notes).map(([path, text]) => {
      const p = parseNote(path, text);
      return { path, aliases: p.aliases, headings: p.headings, blockIds: p.blockIds };
    }),
    linkSources: () => Object.keys(notes),
    read: (path) => notes[path] ?? null,
  };
}

function plan(vault: VaultNow = vaultWith({}), choices: Choices = {}) {
  const listing = listFolder(src);
  return planObsidian({
    listing,
    settings: readObsidianSettings(src),
    vault,
    choices,
    read: (f) => readListed(listing, f),
    label: "Obsidian vault",
  });
}

const target = (p: ReturnType<typeof plan>, source: string) =>
  p.files.find((f) => f.source === source)?.target;

describe("dates in Obsidian's formats", () => {
  it("reads a day back from a name, with folders and words in it", () => {
    expect(dateFromPath(compileFormat("YYYY-MM-DD"), "2026-10-01")).toBe("2026-10-01");
    expect(dateFromPath(compileFormat("YYYY/MM/YYYY-MM-DD"), "2026/10/2026-10-01.md")).toBe(
      "2026-10-01",
    );
    expect(dateFromPath(compileFormat("YYYY年MM月DD日"), "2026年10月01日")).toBe("2026-10-01");
    expect(dateFromPath(compileFormat("dddd, MMMM Do YYYY"), "Thursday, October 1st 2026")).toBe(
      "2026-10-01",
    );
    expect(dateFromPath(compileFormat("[Day] D.M.YY"), "Day 1.10.26")).toBe("2026-10-01");
    expect(dateFromPath(compileFormat("YYYY-MM-DD"), "2026-02-30")).toBeNull();
    expect(dateFromPath(compileFormat("YYYY-MM-DD"), "Plan")).toBeNull();
    expect(compileFormat("YYYY-[W]ww").daily).toBe(false);
  });
});

describe("planning a move from Obsidian", () => {
  it("counts converted links only in notes the plan keeps", () => {
    const root = join(dir, "Converted");
    mkdirSync(root);
    const texts = {
      "Kept.md": "See [[Target|target]].\n",
      "Row.md": "See [[Target|target]] and [[Target|target]].\n",
      "Table.md": "| Name |\n| --- |\n| Row |\n",
      "Target.md": "The target.\n",
    };
    for (const [path, text] of Object.entries(texts)) writeFileSync(join(root, path), text);
    const listing = listFolder(root);
    // The converter's record includes a page retained only for source and privacy checks.
    const converted = {
      rewrittenLinks: new Map([
        ["Kept.md", new Map([["Target|target", 1]])],
        ["Row.md", new Map([["Target|target", 2]])],
      ]),
    };
    const p = planObsidian({
      ...converted,
      from: "notion",
      listing,
      settings: { dailyFolder: "", daily: compileFormat("[none]"), read: [] },
      vault: vaultWith({}),
      choices: {},
      read: (f) => readListed(listing, f),
      tableRows: new Map([["Row.md", "Table.md"]]),
      derived: new Map([["Table.md", ["Row.md"]]]),
      label: "Notion export",
    });
    try {
      expect(p.files.map((f) => f.source).sort()).toEqual(["Kept.md", "Table.md", "Target.md"]);
      expect(p.report.counts.linksRewritten).toBe(1);
    } finally {
      p.close?.();
    }
  });

  it("lists notes whose own screenshot property keeps them from the cloud model", () => {
    // Read failing closed, as Pompom reads the mark (capture step 5, card 2): any value but false.
    writeFileSync(join(src, "Shot one.md"), "---\nscreenshot: shot-2024.png\n---\nWords.\n");
    writeFileSync(join(src, "Shot two.md"), "---\ncaptured: screenshot\n---\nWords.\n");
    writeFileSync(join(src, "Not a shot.md"), "---\nscreenshot: false\n---\nWords.\n");
    const marked = plan().report.needs.screenshotMarked;
    expect(marked).toEqual(expect.arrayContaining(["Shot one.md", "Shot two.md"]));
    expect(marked).not.toContain("Not a shot.md");
    expect(marked).toHaveLength(2);
  });

  it("makes notes named by a day in another way daily notes, unless the user says no", () => {
    // An older format kept from before it was changed (2025.07.19), and one in words.
    writeFileSync(join(src, "2025.07.19.md"), "# An older day\n");
    writeFileSync(join(src, "March 3, 2024.md"), "A day named in words.\n");
    // Either the 3rd of April or the 4th of March: never offered.
    writeFileSync(join(src, "03-04-2025.md"), "Which day?\n");
    const offered = plan();
    expect(offered.report.needs.otherDays).toEqual(
      expect.arrayContaining([
        { note: "2025.07.19.md", day: "2025-07-19" },
        { note: "March 3, 2024.md", day: "2024-03-03" },
      ]),
    );
    expect(offered.report.needs.otherDays.some((d) => d.note === "03-04-2025.md")).toBe(false);
    // By default they are daily notes; said no, they keep their names.
    expect(offered.files.find((f) => f.source === "2025.07.19.md")?.target).toBe(
      "Daily/2025-07-19.md",
    );
    const kept = plan(vaultWith({}), { otherDays: false });
    expect(kept.files.find((f) => f.source === "2025.07.19.md")?.target).toBe("2025.07.19.md");
    expect(kept.report.token).not.toBe(offered.report.token);
    const taken = plan(vaultWith({}), { otherDays: true });
    expect(taken.files.find((f) => f.source === "2025.07.19.md")?.target).toBe(
      "Daily/2025-07-19.md",
    );
    expect(taken.files.find((f) => f.source === "March 3, 2024.md")?.day).toBe("2024-03-03");
    expect(taken.report.token).toBe(offered.report.token);
  });

  it("judges instructions and settings by the name they will have, after cleaning (Codex)", () => {
    mkdirSync(join(src, "Topic"), { recursive: true });
    writeFileSync(join(src, "Topic", " AGENTS.md"), "# Not instructions\n");
    mkdirSync(join(src, "Private"), { recursive: true });
    writeFileSync(join(src, "Private", " pins.yaml"), "pins: []\n");
    const p = plan();
    expect(target(p, "Topic/ AGENTS.md")).toBe("Topic/AGENTS (from Obsidian).md");
    expect(target(p, "Private/ pins.yaml")).toBe("Private/pins (from Obsidian).yaml");
    expect(p.report.inert.map((i) => i.to)).toEqual(
      expect.arrayContaining([
        "Topic/AGENTS (from Obsidian).md",
        "Private/pins (from Obsidian).yaml",
      ]),
    );
  });

  it("places daily notes, Pompom's own folder names, odd names and instructions", () => {
    const p = plan();
    expect(target(p, "Journal/Daily/2026-10-01.md")).toBe("Daily/2026-10-01.md");
    expect(target(p, "Daily/Old.md")).toBe("Daily (Obsidian)/Old.md");
    expect(target(p, "CON.md")).toBe("_CON.md");
    expect(target(p, "中文笔记.md")).toBe("中文笔记.md");
    // Instructions never arrive as instructions.
    expect(target(p, "AGENTS.md")).toBe("AGENTS (from Obsidian).md");
    expect(p.report.inert).toEqual([{ from: "AGENTS.md", to: "AGENTS (from Obsidian).md" }]);
    // "Decide for me": the folder named Diary is made private.
    expect(p.report.counts).toMatchObject({ notes: 9, daily: 2, files: 1, private: 1 });
    // Obsidian's trash and settings are not carried, and are said.
    const why = p.report.notCarried.map((n) => n.why).join("\n");
    expect(why).toMatch(/Obsidian's trash \(1 file\)/);
    expect(why).toMatch(/Obsidian's settings/);
  });

  it("writes again only the links that would reach something else, keeping what they show", () => {
    const p = plan();
    const day2 = p.files.find((f) => f.source === "Journal/Daily/2026-10-02.md");
    // [[2026-10-01]] still finds the moved note by name; [[CON]] would not.
    expect(day2?.text).toContain("[[2026-10-01]]");
    expect(day2?.text).toContain("[[_CON|CON]]");
    const planNote = p.files.find((f) => f.source === "Projects/Plan.md");
    // Nothing in Plan moves away from what it reached: kept byte for byte.
    expect(planNote?.text).toBeUndefined();
    expect(p.report.needs.missingLinks).toEqual([
      { note: "Projects/Plan.md", link: "Missing note" },
    ]);
    expect(p.report.counts.linksRewritten).toBe(1);
  });

  it("suggests privacy, and moves chosen notes into Private keeping their folders", () => {
    const p = plan();
    expect(p.report.needs.looksPrivate.folders).toEqual(["Diary"]);
    expect(p.report.needs.looksPrivate.tags).toEqual(["diary"]);
    const chosen = plan(vaultWith({}), { privateFolders: ["Diary"], privateTags: ["project"] });
    expect(target(chosen, "Diary/secret.md")).toBe("Private/Diary/secret.md");
    expect(target(chosen, "Projects/Plan.md")).toBe("Private/Projects/Plan.md");
    // The diagram only the private Plan uses goes with it, so its name is never public.
    expect(chosen.report.counts.private).toBe(3);
    expect(target(chosen, "attachments/diagram.png")).toBe("Private/attachments/diagram.png");
    // A link to a note moved into Private still finds it by name: left as written.
    const day1 = chosen.files.find((f) => f.source === "Journal/Daily/2026-10-01.md");
    expect(day1?.text).toBeUndefined();
  });

  it("a # word Pompom reads as no tag (#3d) still makes an imported note private when chosen private (Codex recheck, 20 November 2026)", () => {
    writeFileSync(join(src, "Secret project.md"), "Printer plans. #3d\n");
    const chosen = plan(vaultWith({}), { privateTags: ["3d"] });
    expect(target(chosen, "Secret project.md")).toBe("Private/Secret project.md");
  });

  it("keeps both of a day, and never takes a link one of the user's notes has now", () => {
    const vault = vaultWith({
      "Daily/2026-10-01.md": "# Already written in Pompom\n",
      // A link that reaches nothing today, which an arriving Plan.md would take.
      "Inbox/Thoughts.md": "Look at [[Plan]] one day.\n",
      "Ideas.md": "# My own ideas\n",
    });
    const p = plan(vault);
    expect(target(p, "Journal/Daily/2026-10-01.md")).toBe("Daily/2026-10-01 2.md");
    expect(p.report.needs.dayClashes).toEqual([
      { day: "2026-10-01", kept: "Daily/2026-10-01 2.md", first: "Daily/2026-10-01.md" },
    ]);
    // The second note of the day says where the first is; the first, the user's, is not touched.
    expect(p.files.find((f) => f.target === "Daily/2026-10-01 2.md")?.text).toMatch(
      /The note already here for this day: \[\[Daily\/2026-10-01\]\]\n$/,
    );
    expect(target(p, "Projects/Plan.md")).toBe("Projects/Plan (from Obsidian).md");
    expect(p.report.needs.existingLinks).toEqual([]);
    // Ideas clashes with the user's own: the arriving one is numbered, and links to it follow.
    expect(target(p, "Ideas.md")).toBe("Ideas 2.md");
    const zh = p.files.find((f) => f.source === "中文笔记.md");
    expect(zh?.text).toContain("[[Ideas 2|Ideas]]");
    const plan2 = p.files.find((f) => f.source === "Projects/Plan.md");
    expect(plan2?.text).toContain("[[Ideas 2|Ideas]]");
    expect(plan2?.text).toContain("[relative](Ideas%202.md)");
    expect(plan2?.text).toContain("[[Ideas 2#Later|Ideas > Later]]");
  });

  it("gives a day opened and left blank to the arriving note, numbering none", () => {
    const blank = "---\nid: abcdefghjk\n---\n\n";
    const p = plan(vaultWith({ "Daily/2026-10-01.md": blank, "Mine.md": "See [[2026-10-01]].\n" }));
    const day = p.files.find((f) => f.source === "Journal/Daily/2026-10-01.md");
    expect(day).toMatchObject({ target: "Daily/2026-10-01.md", fills: expect.any(String) });
    // As it was in the source: no line about another note of the day.
    expect(day?.text).toBeUndefined();
    expect(p.report.needs.dayClashes).toEqual([]);
    expect(p.report.needs.existingLinks).toEqual([]);
    expect(p.report.needs.unclearLinks).toEqual([]);
    // The report approved is for a blank day: the same day gone is another plan.
    expect(p.report.token).not.toBe(
      plan(vaultWith({ "Mine.md": "See [[2026-10-01]].\n" })).report.token,
    );
  });

  it("gives a blank day to the first of two arriving notes, the second numbered and linked to it", () => {
    writeFileSync(join(src, "2026-10-01.md"), "# Another first of October\n");
    const p = plan(vaultWith({ "Daily/2026-10-01.md": "---\nid: abcdefghjk\n---\n\n" }));
    const both = p.files.filter((f) => f.day === "2026-10-01");
    expect(both.map((f) => [f.target, f.fills !== undefined]).sort()).toEqual([
      ["Daily/2026-10-01 2.md", false],
      ["Daily/2026-10-01.md", true],
    ]);
    expect(both.find((f) => !f.fills)?.text).toContain("[[Daily/2026-10-01]]");
    expect(p.report.needs.dayClashes).toHaveLength(1);
  });

  it("fills only the day's own note, never a blank one elsewhere that a dated name came to", () => {
    mkdirSync(join(src, ".obsidian"), { recursive: true });
    writeFileSync(
      join(src, ".obsidian/daily-notes.json"),
      JSON.stringify({ format: "YYYY/MM/DD/[AGENTS]" }),
    );
    mkdirSync(join(src, "2026/12/19"), { recursive: true });
    writeFileSync(join(src, "2026/12/19/AGENTS.md"), "Words\n");
    const there = "2026/12/19/AGENTS (from Obsidian).md";
    const p = plan(vaultWith({ [there]: "" }));
    const f = p.files.find((f) => f.source === "2026/12/19/AGENTS.md");
    expect(f?.fills).toBeUndefined();
    expect(f?.target).not.toBe(there);
  });

  it("keeps a day's note with a word, or a property someone set, and numbers the arriving one", () => {
    for (const own of [
      "---\nid: abcdefghjk\n---\n\nA word\n",
      "---\nid: abcdefghjk\nmood: calm\n---\n\n",
      "---\nid: abcdefghjk\ntags: [private]\n---\n",
      "---\nid: abcdefghjk\n",
      "---\nid: project-alpha\n---\n\n",
    ]) {
      const p = plan(vaultWith({ "Daily/2026-10-01.md": own }));
      expect(target(p, "Journal/Daily/2026-10-01.md"), own).toBe("Daily/2026-10-01 2.md");
    }
  });

  it("rewrites links in notes with a byte-order mark, Windows line endings and tables, intact", () => {
    writeFileSync(
      join(src, "Odd.md"),
      "\uFEFFhello [[CON]] end\r\n\r\n| Note | Why |\r\n| --- | --- |\r\n| [[CON]] | x |\r\n",
    );
    const p = plan();
    const odd = p.files.find((f) => f.source === "Odd.md")?.text ?? "";
    expect(odd.startsWith("\uFEFFhello [[_CON|CON]] end\n")).toBe(true);
    expect(odd).toContain("| [[_CON\\|CON]] | x |");
  });

  it("counts aliases and the vault's own private tags, and rewrites links in properties", () => {
    writeFileSync(join(src, "Tax notes.md"), "---\naliases: [Taxes]\n---\n# Tax\n");
    writeFileSync(join(src, "Doc.md"), '---\nup: "[[CON]]"\n---\nSee [[Taxes]]. #money\n');
    const vault = vaultWith({ "Inbox/Mine.md": "Look up [[Taxes]] one day.\n" });
    vault.privateTags = ["money"];
    const p = plan(vault);
    // An arriving alias would take the user's link that reaches nothing today: said, since a new name
    // cannot stop an alias.
    expect(p.report.needs.existingLinks).toEqual([
      { note: "Inbox/Mine.md", link: "Taxes", now: null, after: "Tax notes.md" },
    ]);
    // Tagged with one of the vault's private tags: private here too.
    expect(target(p, "Doc.md")).toBe("Private/Doc.md");
    // A link in the properties is written again there too, quoted as it was.
    expect(p.files.find((f) => f.source === "Doc.md")?.text).toContain('up: "[[_CON|CON]]"');
    expect(p.report.needs.unclearLinks).toEqual([]);
  });

  it("says when a link that reached nothing in Obsidian would reach one of the user's notes", () => {
    const p = plan(vaultWith({ "Missing note.md": "# Mine\n" }));
    expect(p.report.needs.missingLinks).toEqual([
      { note: "Projects/Plan.md", link: "Missing note", now: "Missing note.md" },
    ]);
  });

  it("follows no link, reads no file iCloud has not brought down, and changes nothing", () => {
    symlinkSync("/etc", join(src, "elsewhere"));
    const before = snapshot(src);
    const p = plan();
    expect(p.report.notCarried.find((n) => /Links to elsewhere/.test(n.why))?.paths).toEqual([
      "elsewhere",
    ]);
    expect(snapshot(src)).toEqual(before);
  });

  it("refuses a file swapped for a link after it was listed", () => {
    const listing = listFolder(src);
    const ideas = listing.files.find((f) => f.path === "Ideas.md");
    // Keep the original inode allocated so the replacement cannot reuse it.
    renameSync(join(src, "Ideas.md"), join(src, "Ideas-original.md"));
    symlinkSync(join(src, "CON.md"), join(src, "Ideas.md"));
    expect(() => readListed(listing, ideas as never)).toThrow(/link|replaced/);
    rmSync(join(src, "Ideas.md"));
    writeFileSync(join(src, "Ideas.md"), "new file, new inode");
    expect(() => readListed(listing, ideas as never)).toThrow(/replaced/);
  });

  it("gives the same token for the same source, and another when a file changes", () => {
    const a = plan().report.token;
    writeFileSync(join(src, ".obsidian/workspace.json"), '{"main":{"id":"y"}}');
    expect(plan().report.token).toBe(a);
    writeFileSync(join(src, "Ideas.md"), "# Ideas\n\nChanged.\n");
    expect(plan().report.token).not.toBe(a);
    expect(plan(vaultWith({}), { privateFolders: [] }).report.token).not.toBe(plan().report.token);
  });
});

/** Every entry's path, size, time and bytes. */
function snapshot(root: string) {
  const out: Record<string, string> = {};
  const walk = (d: string, prefix: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const st = statSync(p, { throwIfNoEntry: false });
      if (e.isSymbolicLink() || !st) out[`${prefix}${e.name}`] = "link";
      else if (e.isDirectory()) {
        out[`${prefix}${e.name}/`] = String(st.mtimeMs);
        walk(p, `${prefix}${e.name}/`);
      } else out[`${prefix}${e.name}`] = `${st.size} ${st.mtimeMs} ${readFileSync(p, "base64")}`;
    }
  };
  walk(root, "");
  mkdirSync(join(dir, "x"), { recursive: true });
  return out;
}
