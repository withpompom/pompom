import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context, type ContextOptions } from "../commands/context.ts";
import { FilingStore } from "./store.ts";

let dir: string;
let vault: string;
let ctx: Context;
const NOW = Date.UTC(2026, 9, 16, 12, 0);

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");

// biome-ignore lint/suspicious/noExplicitAny: command outputs vary
type Out = any;
async function run(
  name: string,
  input: Record<string, unknown> = {},
  o: Partial<ContextOptions> = {},
): Promise<Out> {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW, ...o });
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no command ${name}`);
  return command.run(ctx, command.input.parse(input));
}
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("it went ahead");
    },
    (e: { code: string; message: string }) => e,
  );

const GRIPPER = "---\nid: g1\n---\n\n# Gripper\n\nThe soft gripper project.\n";
const DAY = "Daily/2026-10-16.md";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-filing-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
  put("Gripper.md", GRIPPER);
  put("Robot arm build.md", "---\nid: r1\n---\n\nNotes on building the arm.\n");
});
afterEach(() => {
  ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("file accept", () => {
  it("once filed where its link points, a passage is not offered by a name beside the link (Codex review, 21 Nov)", async () => {
    put(
      DAY,
      "Worked on [[Gripper]] throughout the afternoon and checked every finger carefully before discussing Robot arm build.\n",
    );
    const shown = await run("file run");
    expect(shown.suggestions.map((x: { to: string }) => x.to)).toEqual(["Gripper.md"]);
    const r = await run("file accept", { ids: [shown.suggestions[0].id] });
    expect(r.filed).toHaveLength(1);
    const again = await run("file run");
    expect(again.suggestions).toEqual([]);
  });

  it("files a passage as one change for two files, and undo puts both back", async () => {
    const day = "Morning.\n\nTried the new fingers on [[Gripper]] today and they held the cup.\n";
    put(DAY, day);
    const shown = await run("file run");
    const s = shown.suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    expect(r.filed).toHaveLength(1);
    expect(r.lapsed).toEqual([]);
    const id = s.anchor.id;
    expect(read(DAY)).toBe(
      `Morning.\n\nTried the new fingers on [[Gripper]] today and they held the cup. ^${id}\n`,
    );
    expect(read("Gripper.md")).toBe(
      `---\nid: g1\ndays_section: Echoes from your daily notes\n---\n\n# Gripper\n\nThe soft gripper project.\n\n## Echoes from your daily notes\n\n### Friday, 16 October 2026\n\n![[Daily/2026-10-16#^${id}]]\n`,
    );
    // The entry's line comes back, so the result's link opens Gripper at it (plan item 4).
    expect(r.filed[0].line).toBe(14);
    expect(read("Gripper.md").split("\n")[13]).toBe(`![[Daily/2026-10-16#^${id}]]`);
    // Filed once: not suggested again.
    expect((await run("file plan")).suggestions).toEqual([]);
    const u = await run("file undo", { change: r.change });
    expect(u.removed).toHaveLength(1);
    expect(read(DAY)).toBe(day);
    expect(read("Gripper.md")).toBe(GRIPPER);
  });

  it("History's words for an echo: Echoed, never Filed, librarian or no model (history props plan, section 4 items 3 and 6)", async () => {
    put(DAY, "Morning.\n\nTried the new fingers on [[Gripper]] today and they held the cup.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    const list = await run("history list", { note: "Gripper" });
    const said = [
      ...list.versions.map((v: { reason: string }) => v.reason),
      ...list.checkpoints.map((c: { message: string }) => c.message),
    ].join("\n");
    expect(said).toContain(
      "Echoed 1 passage from your days into 1 note, suggested by Pompom, accepted by you",
    );
    expect(said).not.toMatch(/Filed|librarian|no model/);
    await run("file undo", { change: r.change });
    const after = await run("history list", { note: "Gripper" });
    const undone = [
      ...after.versions.map((v: { reason: string }) => v.reason),
      ...after.checkpoints.map((c: { message: string }) => c.message),
    ].join("\n");
    expect(undone).toContain("Took out 1 echoed passage");
    expect(undone).not.toMatch(/Undid filing/);
  });

  it("a day not saved as UTF-8 is read for a passage with its id, and keeps its anchor when undone (Codex, 18 December 2026)", async () => {
    const gbk = Buffer.from([0xd6, 0xd0, 0x0a, 0x0a]);
    const words = "Tried the new fingers on [[Gripper]] today and they held the cup.";
    put(DAY, "");
    const own = Buffer.concat([gbk, Buffer.from(`${words} ^mine\n`)]);
    writeFileSync(join(vault, DAY), own);
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    expect(r.lapsed).toEqual([]);
    expect(read("Gripper.md")).toContain("![[Daily/2026-10-16#^mine]]");
    expect(readFileSync(join(vault, DAY)).equals(own)).toBe(true);

    // One whose id the filing added, saved in another encoding since.
    const other = "Daily/2026-10-15.md";
    put(other, `${words.replace("today", "this morning")}\n`);
    const t = (await run("file run")).suggestions[0];
    const filed = await run("file accept", { ids: [t.id] });
    expect(filed.filed).toHaveLength(1);
    const now = Buffer.concat([gbk, readFileSync(join(vault, other))]);
    writeFileSync(join(vault, other), now);
    const u = await run("file undo", { change: filed.change });
    expect(u.removed).toHaveLength(1);
    expect(u.anchorsKept).toHaveLength(1);
    expect(read("Gripper.md")).not.toContain("2026-10-15");
    expect(readFileSync(join(vault, other)).equals(now)).toBe(true);
  });

  it("a passage from a day not saved as UTF-8 lapses, and the rest are filed (18 December 2026)", async () => {
    const words = "Tried the new fingers on [[Gripper]] today and they held the cup.\n";
    const bad = Buffer.concat([Buffer.from([0xd6, 0xd0, 0x0a, 0x0a]), Buffer.from(words)]);
    put(DAY, words.replace("today", "this morning"));
    writeFileSync(join(vault, "Daily/2026-10-15.md"), bad);
    const shown = await run("file run");
    expect(shown.suggestions).toHaveLength(2);
    const r = await run("file accept", {
      ids: shown.suggestions.map((s: { id: string }) => s.id),
    });
    expect(r.filed).toHaveLength(1);
    expect(r.lapsed).toMatchObject([{ why: "not utf-8" }]);
    expect(readFileSync(join(vault, "Daily/2026-10-15.md")).equals(bad)).toBe(true);
  });

  it("files several at once, one write per file, into their days, the latest first", async () => {
    put("Daily/2026-10-15.md", "Cut the cup holder for [[Gripper]] in the workshop.\n");
    put(DAY, "Tested [[Gripper]] on the glass.\n\nAnd [[Robot arm build]] got its base plate.\n");
    await run("file run");
    const r = await run("file accept", { all: true });
    expect(r.filed).toHaveLength(3);
    const g = read("Gripper.md");
    expect(g.indexOf("Friday, 16 October 2026")).toBeLessThan(
      g.indexOf("Thursday, 15 October 2026"),
    );
    expect(read("Robot arm build.md")).toContain("## Echoes from your daily notes");
    expect(
      ctx
        .writer()
        .changeInfo(r.change)
        ?.files.map((f: { path: string }) => f.path)
        .sort(),
    ).toEqual(["Daily/2026-10-15.md", DAY, "Gripper.md", "Robot arm build.md"].sort());
  });

  it("lapses an answer when the passage's words changed after it was shown", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    put(DAY, "Tried the new softer fingers on [[Gripper]] today.\n");
    const r = await run("file accept", { ids: [s.id] });
    expect(r.filed).toEqual([]);
    expect(r.lapsed[0].why).toBe("changed");
    expect(read(DAY)).toBe("Tried the new softer fingers on [[Gripper]] today.\n");
    expect(read("Gripper.md")).toBe(GRIPPER);
  });

  it("lapses when the section changed, but not for an entry filed just before", async () => {
    put(
      DAY,
      "Tried the new fingers on [[Gripper]] today.\n\nThen [[Gripper]] held the glass too.\n",
    );
    const [a, b] = (await run("file run")).suggestions;
    await run("file accept", { ids: [a.id] });
    // The section changed only by that filing: the second answer still holds.
    expect((await run("file accept", { ids: [b.id] })).filed).toHaveLength(1);
  });

  it("refuses a section the user wrote in since, and leaves both files alone", async () => {
    put(
      DAY,
      "Tried the new fingers on [[Gripper]] today.\n\nThen [[Gripper]] held the glass too.\n",
    );
    const [a, b] = (await run("file run")).suggestions;
    await run("file accept", { ids: [a.id] });
    const g = `${read("Gripper.md")}\nMy own words inside the section.\n`;
    put("Gripper.md", g);
    const dayNow = read(DAY);
    const r = await run("file accept", { ids: [b.id] });
    expect(r.filed).toEqual([]);
    expect(read("Gripper.md")).toBe(g);
    expect(read(DAY)).toBe(dayNow);
  });

  it("waits while a tab has unsaved typing in a file it would write", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const busy = await run(
      "file accept",
      { ids: [s.id] },
      { typingIn: (p) => p.filter((x) => x === "Gripper.md") },
    );
    expect(busy.waiting).toEqual(["Gripper.md"]);
    expect(read("Gripper.md")).toBe(GRIPPER);
    // Still bound: it files once the typing is saved.
    expect((await run("file accept", { ids: [s.id] }, { typingIn: () => [] })).filed).toHaveLength(
      1,
    );
  });

  it("never files a private day into a public note, even when the day turned private after", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    put(DAY, "---\ntags: [secret]\n---\n\nTried the new fingers on [[Gripper]] today.\n");
    const r = await run("file accept", { ids: [s.id] });
    expect(r.filed).toEqual([]);
    expect(read("Gripper.md")).toBe(GRIPPER);
  });

  it("keeps an anchor that was already there, and one something else links to, on undo", async () => {
    put(
      DAY,
      "Tried the new fingers on [[Gripper]] today. ^mine\n\nThen [[Gripper]] held the glass too.\n",
    );
    const [a, b] = (await run("file run")).suggestions;
    const r = await run("file accept", { ids: [a.id, b.id] });
    put("Elsewhere.md", `See ![[Daily/2026-10-16#^${b.anchor.id}]] here.\n`);
    const u = await run("file undo", { change: r.change });
    expect(u.removed).toHaveLength(2);
    expect(read(DAY)).toContain("today. ^mine");
    expect(read(DAY)).toContain(`glass too. ^${b.anchor.id}`);
    expect(read("Gripper.md")).toBe(GRIPPER);
  });

  it("undo keeps everything written since, in the day and in the note", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    put(DAY, `${read(DAY)}\nWritten after filing.\n`);
    put(
      "Gripper.md",
      read("Gripper.md").replace(
        "The soft gripper project.",
        "The soft gripper project, now with notes.",
      ),
    );
    await run("file undo", { change: r.change });
    expect(read(DAY)).toBe(
      "Tried the new fingers on [[Gripper]] today.\n\nWritten after filing.\n",
    );
    expect(read("Gripper.md")).toBe(GRIPPER.replace("project.", "project, now with notes."));
  });

  it("leaves an entry the user wrote around, and says so", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    put("Gripper.md", `${read("Gripper.md")}\nA thought of my own under the entry.\n`);
    const u = await run("file undo", { change: r.change });
    expect(u.removed).toEqual([]);
    expect(u.left).toHaveLength(1);
    expect(read("Gripper.md")).toContain("A thought of my own");
  });

  describe("a note copied outside Pompom, its id with it (12 December 2026)", () => {
    const PASSAGE = "Tried the new fingers on [[Gripper]] today.\n";
    const echo = async () => {
      put(DAY, PASSAGE);
      const s = (await run("file run")).suggestions[0];
      return run("file accept", { ids: [s.id] });
    };

    it("copied after the echo: undo takes it out of the note filed into, and the copy keeps its own", async () => {
      const r = await echo();
      const copy = read("Gripper.md");
      // Before and after the note filed into, in the order of their names.
      for (const path of ["A copy.md", "Z copy.md"]) put(path, copy);
      const listed = await run("file list");
      expect(listed.filed[0].notes).toEqual(["Gripper.md"]);
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([{ note: "Gripper.md", entry: expect.any(String), copies: true }]);
      const said = COMMANDS.find((c) => c.name === "file undo")?.format?.(u);
      expect(said).toContain("Taken out of Gripper.md; a copy of that note still holds it");
      expect(u.left).toEqual([]);
      expect(read("Gripper.md")).toBe(GRIPPER);
      for (const path of ["A copy.md", "Z copy.md"]) expect(read(path)).toBe(copy);
      // The copies still show the paragraph, so its block id stays for them.
      expect(u.anchorsKept).toHaveLength(1);
      expect(read(DAY)).toContain(`^${r.filed[0].anchor}`);
    });

    it("copied before the echo: undo takes it out of the one note that holds it", async () => {
      const r = await echo();
      put("A copy.md", GRIPPER);
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([{ note: "Gripper.md", entry: expect.any(String) }]);
      expect(read("Gripper.md")).toBe(GRIPPER);
      expect(read("A copy.md")).toBe(GRIPPER);
      expect(read(DAY)).toBe(PASSAGE);
    });

    it("the note renamed in Pompom since: still found, the copy under its old name left alone", async () => {
      // With a link to itself the rename writes a new file and takes the old one away.
      for (const own of ["", "\nSee [[Gripper#Pins]] below.\n"]) {
        put("Gripper.md", GRIPPER + own);
        const r = await echo();
        const filed = read("Gripper.md");
        await run("note rename", { note: "Gripper.md", name: "Soft gripper" });
        put("Gripper.md", filed);
        const u = await run("file undo", { change: r.change });
        expect(u.removed.map((x: { note: string }) => x.note)).toEqual(["Soft gripper.md"]);
        expect(read("Soft gripper.md")).toBe(
          GRIPPER + own.replace("[[Gripper#", "[[Soft gripper#"),
        );
        expect(read("Gripper.md")).toBe(filed);
        rmSync(join(vault, "Soft gripper.md"));
      }
    });

    it("which was filed into not known: both are left, and it never says the user wrote around it", async () => {
      const r = await echo();
      const filed = read("Gripper.md");
      // Moved outside Pompom, and copied there too.
      rmSync(join(vault, "Gripper.md"));
      put("One.md", filed);
      put("Two.md", filed);
      // Listed by the name it was filed under, which leads nowhere now, never by the id they share.
      const listed = (await run("file list")).filed[0];
      expect(listed.notes).toEqual(["Gripper.md"]);
      expect(listed.lost).toEqual(["Gripper.md"]);
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([]);
      expect(u.left).toEqual([{ note: "One.md", entry: expect.any(String), why: "copies" }]);
      const said = COMMANDS.find((c) => c.name === "file undo")?.format?.(u);
      expect(said).toContain("a copy of that note holds it too");
      expect(said).not.toContain("edited around");
      for (const path of ["One.md", "Two.md"]) expect(read(path)).toBe(filed);
    });

    it("a stop before the echo was recorded as done: still settled from the journal, with its Undo", async () => {
      const r = await echo();
      put("A copy.md", read("Gripper.md"));
      ctx.writer().records.db.exec("update filing_pairs set state = 'filing', change_id = null");
      const listed = await run("file list");
      expect(listed.filed.map((f: { change: number }) => f.change)).toEqual([r.change]);
      expect((await run("file undo", { change: r.change })).removed).toHaveLength(1);
      expect(read("Gripper.md")).toBe(GRIPPER);
    });

    it("the link written another way still counts: the copy is left, and the note filed into says why", async () => {
      for (const [from, to] of [
        ["![[Daily", "![[ Daily"],
        ["![[Daily/", "![["],
        ["![[Daily/2026-10-16", "![[Friday"],
      ] as const) {
        put("Gripper.md", GRIPPER);
        rmSync(join(vault, "A copy.md"), { force: true });
        const r = await echo();
        put(DAY, `---\naliases: [Friday]\n---\n\n${read(DAY)}`);
        const copy = read("Gripper.md");
        put("A copy.md", copy);
        put("Gripper.md", copy.replace(from, to));
        const u = await run("file undo", { change: r.change });
        expect(read("A copy.md"), to).toBe(copy);
        expect([...u.removed, ...u.left].map((x: { note: string }) => x.note)).toEqual([
          "Gripper.md",
        ]);
      }
    });

    it("an embed of another file's block of the same id is not this echo: the copy that holds it is left", async () => {
      const r = await echo();
      const copy = read("Gripper.md");
      put("A copy.md", copy);
      put("Archive/2026-10-16.md", "Another file.\n");
      put("Gripper.md", copy.replace("![[Daily/", "![[Archive/"));
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([]);
      expect(u.left).toEqual([{ note: "Gripper.md", entry: expect.any(String), why: "gone" }]);
      expect(read("Gripper.md")).toContain("![[Archive/2026-10-16#");
      expect(read("A copy.md")).toBe(copy);
    });

    it("the echo taken out of the note by hand: a copy that still holds it is never written (Gemini, 12 December 2026)", async () => {
      const r = await echo();
      const copy = read("Gripper.md");
      put("Backup.md", copy);
      put("Gripper.md", GRIPPER);
      expect((await run("file list")).filed[0].notes).toEqual(["Gripper.md"]);
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([]);
      expect(u.left).toEqual([{ note: "Gripper.md", entry: expect.any(String), why: "gone" }]);
      expect(read("Backup.md")).toBe(copy);
    });

    it("renamed and then moved in Pompom, with a link to itself, and copied since: still the one filed into (Gemini, 12 December 2026)", async () => {
      put("Gripper.md", `${GRIPPER}\nSee [[Gripper#Pins]] below.\n`);
      const r = await echo();
      await run("note rename", { note: "Gripper.md", name: "Soft gripper" });
      await run("note move", { note: "Soft gripper.md", folder: "Work" });
      const copy = read("Work/Soft gripper.md");
      put("Copy.md", copy);
      expect((await run("file list")).filed[0].notes).toEqual(["Work/Soft gripper.md"]);
      const u = await run("file undo", { change: r.change });
      expect(u.removed.map((x: { note: string }) => x.note)).toEqual(["Work/Soft gripper.md"]);
      expect(read("Copy.md")).toBe(copy);
    });

    it("a folder moved in Pompom with the note and a copy of it in it: still the one filed into (Gemini, 12 December 2026)", async () => {
      rmSync(join(vault, "Gripper.md"));
      put("Work/Gripper.md", `${GRIPPER}\nSee [[Work/Gripper#Pins]] below.\n`);
      const r = await echo();
      put("Work/A copy.md", read("Work/Gripper.md"));
      await run("folder move", { folder: "Work", to: "Archive" });
      const u = await run("file undo", { change: r.change });
      expect(u.removed.map((x: { note: string }) => x.note)).toEqual(["Archive/Work/Gripper.md"]);
    });

    it("the same words of a link that lead elsewhere from the note's own folder are not this echo (Codex, 12 December 2026)", async () => {
      const r = await echo();
      const text = read("Gripper.md");
      // Moved outside Pompom to a folder with a Daily of its own, a copy left at the top.
      put("Archive/Daily/Gripper.md", text);
      put("Archive/Daily/2026-10-16.md", "Another file.\n");
      put("A copy.md", text);
      rmSync(join(vault, "Gripper.md"));
      const u = await run("file undo", { change: r.change });
      expect(read("Archive/Daily/Gripper.md")).toBe(text);
      // Nor is the copy written: holding the echo does not make it the note filed into.
      expect(u.removed).toEqual([]);
      expect(u.left).toEqual([{ note: "A copy.md", entry: expect.any(String), why: "unsure" }]);
      expect(read("A copy.md")).toBe(text);
    });

    it("two notes of one id, neither holding the echo: neither is written, though one has a link of the same words", async () => {
      mkdirSync(join(vault, "Archive/Daily"), { recursive: true });
      put("Archive/Daily/Gripper.md", read("Gripper.md"));
      rmSync(join(vault, "Gripper.md"));
      const r = await echo();
      const text = read("Archive/Daily/Gripper.md");
      expect(text).toContain("![[Daily/2026-10-16#^");
      put("Archive/Daily/2026-10-16.md", "Another file.\n");
      put("A copy.md", text.replace(/!\[\[Daily[^\n]*\n/, ""));
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([]);
      expect(u.left).toMatchObject([{ note: "Archive/Daily/Gripper.md", why: "gone" }]);
      expect(read("Archive/Daily/Gripper.md")).toBe(text);
    });

    it("the day moved outside Pompom to another folder: its echo is still found by the link Pompom wrote", async () => {
      const r = await echo();
      const text = read("Gripper.md");
      put("New.md", text);
      rmSync(join(vault, "Gripper.md"));
      put("Archive/Daily/2026-10-16.md", read(DAY));
      rmSync(join(vault, DAY));
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([{ note: "New.md", entry: expect.any(String) }]);
    });

    it("the note renamed outside Pompom and a copy put at its old path: the note at that path", async () => {
      // Files cannot be told apart then, so the rule is the path the card named; only Pompom's own
      // echo goes, and the other note keeps its own.
      const r = await echo();
      const filed = read("Gripper.md");
      renameSync(join(vault, "Gripper.md"), join(vault, "Moved.md"));
      put("Gripper.md", filed);
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([{ note: "Gripper.md", entry: expect.any(String), copies: true }]);
      expect(read("Gripper.md")).toBe(GRIPPER);
      expect(read("Moved.md")).toBe(filed);
      // Should it be the wrong one of the two, its history puts the echo back.
      const { versions } = await run("history list", { note: "Gripper.md" });
      const texts = await Promise.all(
        versions.map(async (v: { id: number }) => ({
          id: v.id,
          text: (await run("history show", { id: v.id })).text,
        })),
      );
      const before = texts.find((v) => v.text === filed);
      expect(before).toBeDefined();
      const back = { note: "Gripper.md", id: before?.id };
      const { base } = await run("history revert", back);
      await run("history revert", { ...back, base });
      expect(read("Gripper.md")).toBe(filed);
    });

    it("another note of another id at the path the index still knows: never written, whatever its times say (Codex, 13 December 2026)", async () => {
      const r = await echo();
      const filed = read("Gripper.md");
      // A whole second, which the index and the disk keep alike.
      const at = new Date("2026-10-16T12:00:00Z");
      utimesSync(join(vault, "Gripper.md"), at, at);
      await run("file list");
      renameSync(join(vault, "Gripper.md"), join(vault, "Moved.md"));
      const other = filed.replace("id: g1", "id: g2");
      put("Gripper.md", other);
      utimesSync(join(vault, "Gripper.md"), at, at);
      const u = await run("file undo", { change: r.change });
      expect(read("Gripper.md")).toBe(other);
      // It holds the echo too, so which of the two is the note is not known: neither is written.
      expect(u.removed).toEqual([]);
      expect(read("Moved.md")).toBe(filed);
    });

    it.each([
      ["changed", "id: g2"],
      ["taken out", "kind: x"],
    ])(
      "the note's id %s by hand, and a backup still has it: neither is written (Codex, 13 December 2026)",
      async (_what, id) => {
        const r = await echo();
        const filed = read("Gripper.md");
        const day = read(DAY);
        put("A copy.md", filed);
        await run("file list");
        const own = filed.replace("id: g1", id);
        put("Gripper.md", own);
        const u = await run("file undo", { change: r.change });
        expect(u.removed).toEqual([]);
        expect(u.left).toEqual([{ note: "Gripper.md", entry: expect.any(String), why: "copies" }]);
        expect([read("Gripper.md"), read("A copy.md"), read(DAY)]).toEqual([own, filed, day]);
        const listed = (await run("file list")).filed[0];
        expect([listed.notes, listed.lost]).toEqual([["Gripper.md"], ["Gripper.md"]]);
      },
    );

    it("a backup is the only one still holding the echo: left alone, and so is the day (Codex, 13 December 2026)", async () => {
      const r = await echo();
      const filed = read("Gripper.md");
      const day = read(DAY);
      renameSync(join(vault, "Gripper.md"), join(vault, "Moved.md"));
      put("A copy.md", filed);
      put("Gripper.md", "Another note.\n");
      put("Moved.md", GRIPPER);
      const listed = (await run("file list")).filed[0];
      expect([listed.notes, listed.lost]).toEqual([["Gripper.md"], ["Gripper.md"]]);
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([]);
      expect(u.left).toEqual([{ note: "A copy.md", entry: expect.any(String), why: "unsure" }]);
      expect(read("A copy.md")).toBe(filed);
      expect(read(DAY)).toBe(day);
    });

    it("its id changed or taken out by hand: the echo is left, never said to be gone (Codex, 13 December 2026)", async () => {
      const r = await echo();
      const other = read("Gripper.md").replace(/^id: .+$/m, "id: changed");
      put("Gripper.md", other);
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([]);
      expect(u.left).toEqual([{ note: "Gripper.md", entry: expect.any(String), why: "unsure" }]);
      expect(read("Gripper.md")).toBe(other);
    });

    it("the note gone, or its entry taken out by hand: said so, by the note's name", async () => {
      const r = await echo();
      const filed = read("Gripper.md");
      put("Gripper.md", GRIPPER);
      const byHand = await run("file undo", { change: r.change });
      expect(byHand.left).toEqual([{ note: "Gripper.md", entry: expect.any(String), why: "gone" }]);
      put("Gripper.md", filed);
      rmSync(join(vault, "Gripper.md"));
      const u = await run("file undo", { change: r.change });
      expect(u.left).toEqual([{ note: "Gripper.md", entry: expect.any(String), why: "gone" }]);
    });

    it("the note in the trash: named as it was, never by its place there", async () => {
      const r = await echo();
      await run("note trash", { note: "Gripper.md" });
      const u = await run("file undo", { change: r.change });
      expect(u.left).toEqual([{ note: "Gripper.md", entry: expect.any(String), why: "gone" }]);
    });

    it("the note in the trash, and one copy still holding the echo: no copy is written (Codex, 12 December 2026)", async () => {
      const r = await echo();
      const copy = read("Gripper.md");
      put("Copy.md", copy);
      put("Other copy.md", GRIPPER);
      await run("note trash", { note: "Gripper.md" });
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([]);
      expect(u.left).toEqual([{ note: "Gripper.md", entry: expect.any(String), why: "gone" }]);
      expect(read("Copy.md")).toBe(copy);
    });

    it("the note in the trash, and a copy put at its old path: the copy is not written (Codex, 12 December 2026)", async () => {
      const r = await echo();
      const copy = read("Gripper.md");
      await run("note trash", { note: "Gripper.md" });
      put("Gripper.md", copy);
      const u = await run("file undo", { change: r.change });
      expect(u.removed).toEqual([]);
      expect(read("Gripper.md")).toBe(copy);
    });

    it("renamed outside Pompom, and another note put at its old path: the renamed one is undone (Codex, 12 December 2026)", async () => {
      const r = await echo();
      // Without the echo: holding it too, it may be the note itself, its id changed by hand (below).
      const other = GRIPPER.replace("id: g1", "id: other");
      renameSync(join(vault, "Gripper.md"), join(vault, "Moved.md"));
      put("Gripper.md", other);
      const u = await run("file undo", { change: r.change });
      expect(u.removed.map((x: Out) => x.note)).toEqual(["Moved.md"]);
      expect(read("Moved.md")).toBe(GRIPPER);
      expect(read("Gripper.md")).toBe(other);
    });

    it("trashed and put back in Pompom: undone as before", async () => {
      const r = await echo();
      await run("note trash", { note: "Gripper.md" });
      const { deletions } = await run("trash list");
      await run("trash restore", { id: deletions[0].id });
      const u = await run("file undo", { change: r.change });
      expect(u.removed.map((x: Out) => x.note)).toEqual(["Gripper.md"]);
      expect(read("Gripper.md")).toBe(GRIPPER);
    });

    it("one of two notes trashed, the other renamed outside Pompom: the other is still undone (Codex, 12 December 2026)", async () => {
      put(DAY, "Talked about [[Gripper]] and [[Robot arm build]] over lunch with the team.\n");
      const shown = await run("file run");
      const r = await run("file accept", {
        ids: shown.questions[0].choices.map((c: Out) => c.id),
      });
      expect(r.filed).toHaveLength(2);
      await run("note trash", { note: "Robot arm build.md" });
      renameSync(join(vault, "Gripper.md"), join(vault, "Moved.md"));
      const u = await run("file undo", { change: r.change });
      expect(u.removed.map((x: Out) => x.note)).toEqual(["Moved.md"]);
      expect(u.left).toEqual([
        { note: "Robot arm build.md", entry: expect.any(String), why: "gone" },
      ]);
      expect(read("Moved.md")).toBe(GRIPPER);
    });

    it("a note with no id, renamed in Pompom and a copy put at its old path: the renamed one (Codex, 12 December 2026)", async () => {
      put("Gripper.md", "The soft gripper project.\n");
      const r = await echo();
      const copy = read("Gripper.md");
      await run("note rename", { note: "Gripper.md", name: "Moved" });
      put("Gripper.md", copy);
      const u = await run("file undo", { change: r.change });
      expect(u.removed.map((x: Out) => x.note)).toEqual(["Moved.md"]);
      expect(read("Gripper.md")).toBe(copy);
    });

    it("a link that leads to another day by now stays, though one note alone holds it (Codex, 12 December 2026)", async () => {
      rmSync(join(vault, "Gripper.md"));
      put("Archive/Daily/Gripper.md", GRIPPER);
      const r = await echo();
      const filed = read("Archive/Daily/Gripper.md");
      put("Archive/Daily/2026-10-16.md", "Another day.\n");
      await run("file undo", { change: r.change });
      // The link of the same words leads to the archive's day now, or it is the filing's: never both.
      const index = ctx.index();
      const to = index
        .resolver()
        .resolveTarget("Daily/2026-10-16", "Archive/Daily/Gripper.md", false).to;
      if (to === DAY) expect(read("Archive/Daily/Gripper.md")).toBe(GRIPPER);
      else expect(read("Archive/Daily/Gripper.md")).toBe(filed);
      expect(to).toBe("Archive/Daily/2026-10-16.md");
    });

    it("one of two notes gone outside Pompom: the other is still undone (Gemini, 12 December 2026)", async () => {
      put("Plain.md", "A note with no id.\n");
      put(DAY, "Tried the new fingers on [[Gripper]] with [[Plain]] today.\n");
      const shown = await run("file run");
      const choices = shown.questions[0].choices.map((c: Out) => c.id);
      const r = await run("file accept", { ids: choices });
      const into = r.filed.map((f: Out) => f.to).sort();
      expect(into).toEqual(["Gripper.md", "Plain.md"]);
      rmSync(join(vault, "Plain.md"));
      const u = await run("file undo", { change: r.change });
      expect(u.removed.map((x: Out) => x.note)).toEqual(["Gripper.md"]);
      expect(u.left).toMatchObject([{ note: "Plain.md", why: "gone" }]);
      expect(read("Gripper.md")).toBe(GRIPPER);
    });
  });

  it("keep from an older card changes nothing once the passage was echoed there: Undo stays (12 December 2026)", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    // Two windows, each with a card of its own.
    const older = (await run("file run")).suggestions[0];
    const newer = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [newer.id] });
    const k = await run("file keep", { id: older.id });
    expect(k).toEqual({ id: older.id, kept: false, echoed: true });
    expect(COMMANDS.find((c) => c.name === "file keep")?.format?.(k)).toContain("already echoes");
    expect((await run("file list")).filed.map((f: { change: number }) => f.change)).toEqual([
      r.change,
    ]);
    const u = await run("file undo", { change: r.change });
    expect(u.removed).toHaveLength(1);
    expect(read("Gripper.md")).toBe(GRIPPER);
    // Undone, it may be kept in the day as before.
    const again = (await run("file run")).suggestions[0];
    if (again) expect((await run("file keep", { id: again.id })).kept).toBe(true);
  });

  it("keep from an older card after the note was renamed: the echo there still stands (Gemini, 12 December 2026)", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const older = (await run("file run")).suggestions[0];
    const newer = (await run("file run")).suggestions[0];
    await run("file accept", { ids: [newer.id] });
    renameSync(join(vault, "Gripper.md"), join(vault, "Soft gripper.md"));
    const k = await run("file keep", { id: older.id });
    expect(k).toEqual({ id: older.id, kept: false, echoed: true });
  });

  it("keep from a card kept by an older Pompom, with no word of which note it was, keeps nothing (Codex, 12 December 2026)", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    ctx.writer().records.db.exec("update filing_shown set dest_id = ''");
    put("Gripper.md", GRIPPER.replace("id: g1", "id: g2"));
    expect(await run("file keep", { id: s.id })).toEqual({ id: s.id, kept: false });
    expect(new FilingStore(ctx.writer().records.db).pairsOf(DAY)).toEqual([]);
  });

  it("keep looks and writes as one: an echo finished meanwhile by another Pompom is never written over (Codex, 12 December 2026)", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today. ^mine\n");
    const s = (await run("file run")).suggestions[0];
    const pairsOf = FilingStore.prototype.pairsOf;
    let refused = "";
    const spy = vi.spyOn(FilingStore.prototype, "pairsOf").mockImplementation(function (
      this: FilingStore,
      day: string,
    ) {
      const pairs = pairsOf.call(this, day);
      // Another process finishing its echo just after Keep looked.
      const other = new Database(join(dir, "cache", "records.db"), { timeout: 0 });
      try {
        new FilingStore(other).setPair({
          day: DAY,
          passage: "^mine",
          dest: "id:g1",
          state: "filed",
          at: NOW,
          change: 99,
          shape: [],
        });
      } catch (e) {
        refused = (e as { code: string }).code;
      } finally {
        other.close();
      }
      return pairs;
    });
    try {
      await run("file keep", { id: s.id });
    } finally {
      spy.mockRestore();
    }
    const state = new FilingStore(ctx.writer().records.db).pairsOf(DAY)[0]?.state;
    expect([refused, state]).toEqual(["SQLITE_BUSY", "kept"]);
  });

  it("keeps a passage in the day: not suggested for that note again until its words change a lot", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    expect((await run("file keep", { id: s.id })).kept).toBe(true);
    expect((await run("file plan")).suggestions).toEqual([]);
    put(DAY, "Tried the new fingers on [[Gripper]] today, then again.\n");
    expect((await run("file plan")).suggestions).toEqual([]);
    put(DAY, "Completely different words now about the [[Gripper]] and its cup test results.\n");
    expect((await run("file plan")).suggestions).toHaveLength(1);
  });

  it("names nothing it was not shown", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const r = await run("file accept", { ids: ["0123456789ab"] });
    expect(r.lapsed).toEqual([{ id: "0123456789ab", why: "not shown", words: expect.any(String) }]);
    const e = await refusal(run("file accept", {}));
    expect(e.code).toBe("usage");
  });

  it("leaves a filed passage out of the note's backlinks, before counting, and brings it back when the entry goes", async () => {
    put(
      DAY,
      "Tried the new fingers on [[Gripper]] today.\n\nA second thought about [[Gripper]], kept in the day.\n",
    );
    const [a, b] = (await run("file run")).suggestions;
    await run("file keep", { id: b.id });
    const r = await run("file accept", { ids: [a.id] });
    const links = await run("links", { note: "Gripper", mentions: false, limit: 1 });
    expect(links.backlinkCount).toBe(1);
    // The one left out is said beside the count (the review of the Echoes section).
    expect(links.echoed).toBe(1);
    // The header says the passages its Echoes section shows: "1 echo" (24 November 2026).
    expect(links.echoes).toBe(1);
    expect(links.backlinks.map((x: { line: number }) => x.line)).toEqual([3]);
    await run("file undo", { change: r.change });
    const after = await run("links", { note: "Gripper", mentions: false });
    expect(after.backlinkCount).toBe(2);
    expect(after.echoed).toBeUndefined();
    expect(after.echoes).toBeUndefined();
  });

  it("adds a new day before a heading the user wrote after the section, and undo leaves that heading", async () => {
    put("Daily/2026-10-15.md", "Cut the cup holder for [[Gripper]] in the workshop.\n");
    const first = (await run("file run")).suggestions[0];
    await run("file accept", { ids: [first.id] });
    put("Gripper.md", `${read("Gripper.md")}\n## Mine\n\nMy words after.\n`);
    put(DAY, "Tested [[Gripper]] on the glass.\n");
    const s = (await run("file run")).suggestions.find((x: { from: string }) => x.from === DAY);
    const r = await run("file accept", { ids: [s.id] });
    expect(r.filed).toHaveLength(1);
    const g = read("Gripper.md");
    expect(g).toMatch(/#\^f-[a-z0-9]+\]\]\n\n## Mine\n\nMy words after\.\n$/);
    await run("file undo", { change: r.change });
    expect(read("Gripper.md")).toMatch(
      /2026-10-15#\^f-[a-z0-9]+\]\]\n\n## Mine\n\nMy words after\.\n$/,
    );
  });

  it("gives back a note's mixed line endings exactly on undo", async () => {
    const mixed = "---\nid: g1\n---\n\none\ntwo\r\nthree\n";
    put("Gripper.md", mixed);
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    await run("file undo", { change: r.change });
    expect(read("Gripper.md")).toBe(mixed);
  });

  it("does not file into a note whose text is not in composed form", async () => {
    put("Gripper.md", "---\nid: g1\n---\n\nCafe\u0301 notes.\n");
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    expect(s).toBeUndefined();
  });

  it("keeps an anchor the day itself links to, on undo", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    put(DAY, `${read(DAY)}\nSee [[#^${s.anchor.id}]] above.\n`);
    await run("file undo", { change: r.change });
    expect(read(DAY)).toContain(`today. ^${s.anchor.id}`);
  });

  it("leaves an entry the user gave a caption of its own, and one written twice, on undo", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    const entry = `![[Daily/2026-10-16#^${s.anchor.id}]]`;
    put(
      "Gripper.md",
      read("Gripper.md").replace(entry, `![[Daily/2026-10-16#^${s.anchor.id}|My caption]]`),
    );
    const u = await run("file undo", { change: r.change });
    expect(u.removed).toEqual([]);
    expect(read("Gripper.md")).toContain("My caption");
  });

  it("binds an answer to its own run: another run never changes what it files", async () => {
    put(DAY, "Gripper worked well on the cup today #gripper ^p1\n");
    const a = (await run("file run")).suggestions[0];
    put(DAY, "Gripper failed completely on the cup today #gripper ^p1\n");
    await run("file run");
    const r = await run("file accept", { ids: [a.id] });
    expect(r.filed).toEqual([]);
    expect(read("Gripper.md")).toBe(GRIPPER);
  });

  it("lapses when an embed in the passage changed, though its words did not", async () => {
    put("Public.md", "---\nid: pu\n---\n\nPublic.\n");
    put("Other.md", "---\nid: ot\n---\n\nOther.\n");
    put(DAY, "Gripper worked well on the cup today #gripper ![[Public]]\n");
    const s = (await run("file run")).suggestions[0];
    put(DAY, "Gripper worked well on the cup today #gripper ![[Other]]\n");
    const r = await run("file accept", { ids: [s.id] });
    expect(r.filed).toEqual([]);
  });

  it("files into a note with no properties, adding only its record in front", async () => {
    put("Gripper.md", "My gripper notes.\n");
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    expect(r.filed).toHaveLength(1);
    expect(read("Gripper.md")).toMatch(
      /^---\ndays_section: Echoes from your daily notes\n---\n\nMy gripper notes\.\n\n## Echoes from your daily notes/,
    );
    await run("file undo", { change: r.change });
    expect(read("Gripper.md")).toBe("My gripper notes.\n");
  });

  it.each([
    ["no properties", "\uFEFFMy gripper notes.\n"],
    ["properties", "\uFEFF---\ntags: [arm]\n---\nMy gripper notes.\n"],
  ])(
    "files into a note starting with a byte order mark and %s, the record after the mark",
    async (_, text) => {
      // Codex's recheck 2 of e-bom-offsets: the first filing of a marked note was refused, its new
      // record read as a change to its words.
      put("Gripper.md", text);
      put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
      const s = (await run("file run")).suggestions[0];
      const r = await run("file accept", { ids: [s.id] });
      expect(r.filed).toHaveLength(1);
      const now = read("Gripper.md");
      expect(now).toMatch(
        /^\uFEFF---\n[^\uFEFF]*days_section: Echoes from your daily notes\n---\n/,
      );
      expect(now.indexOf("\uFEFF", 1)).toBe(-1);
      await run("file undo", { change: r.change });
      expect(read("Gripper.md")).toBe(text);
    },
  );

  it("undo waits while a tab types in a note it would write, and offers the passage again after", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    const busy = await run(
      "file undo",
      { change: r.change },
      { typingIn: (p) => p.filter((x) => x === DAY) },
    );
    expect(busy.waiting).toEqual([DAY]);
    expect(read("Gripper.md")).toContain("Echoes from your daily notes");
    await run("file undo", { change: r.change });
    // Undone, the same words are not offered for that note again.
    expect((await run("file plan")).suggestions).toEqual([]);
  });

  it("keeps an anchor a note links to that the index has not taken in yet", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    ctx.close();
    // Written by another app; the index is not opened again before undo reads it.
    const c = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    c.index();
    put("Fresh.md", `See [[Daily/2026-10-16#^${s.anchor.id}]].\n`);
    const command = COMMANDS.find((x) => x.name === "file undo");
    if (!command) throw new Error("no undo");
    await command.run(c, command.input.parse({ change: r.change }));
    c.close();
    expect(read(DAY)).toContain(`today. ^${s.anchor.id}`);
  });

  it("binds to the section's own bytes in a note with Windows line endings", async () => {
    const crlf = `---\r\nid: g1\r\n---\r\n\r\n${"A line of my own.\r\n".repeat(20)}`;
    put("Gripper.md", crlf);
    put(
      DAY,
      "Tried the new fingers on [[Gripper]] today.\n\nThen [[Gripper]] held the glass too.\n",
    );
    const [a, b] = (await run("file run")).suggestions;
    await run("file accept", { ids: [a.id] });
    // The user changes the entry's anchor by hand: the section is no longer what b was shown with.
    put("Gripper.md", read("Gripper.md").replace(`#^${a.anchor.id}]]`, "#^new-bb]]"));
    const r = await run("file accept", { ids: [b.id] });
    expect(r.filed).toEqual([]);
  });

  it("leaves an entry the user moved under another day's heading, on undo", async () => {
    put("Daily/2026-10-15.md", "Cut the cup holder for [[Gripper]] in the workshop.\n");
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const shown = (await run("file run")).suggestions;
    const r = await run("file accept", { all: true });
    const s16 = shown.find((x: { from: string }) => x.from === DAY);
    const entry16 = `![[Daily/2026-10-16#^${s16.anchor.id}]]`;
    const g = read("Gripper.md");
    const moved = g
      .replace(`\n\n### Friday, 16 October 2026\n\n${entry16}`, "")
      .replace(
        "### Thursday, 15 October 2026\n\n",
        `### Thursday, 15 October 2026\n\n${entry16}\n\n`,
      );
    expect(moved).not.toBe(g);
    put("Gripper.md", moved);
    const u = await run("file undo", { change: r.change });
    expect(u.left.map((x: { entry: string }) => x.entry)).toEqual([
      `Daily/2026-10-16#^${s16.anchor.id}`,
    ]);
    expect(read("Gripper.md")).toContain(entry16);
  });

  it("lapses when a link definition the passage uses changed", async () => {
    put(
      DAY,
      "Gripper worked well with [the cup][ref] today #gripper\n\n[ref]: https://example.com/old\n",
    );
    const s = (await run("file run")).suggestions[0];
    put(
      DAY,
      "Gripper worked well with [the cup][ref] today #gripper\n\n[ref]: https://example.com/new\n",
    );
    expect((await run("file accept", { ids: [s.id] })).filed).toEqual([]);
  });

  it("keeps an anchor that a note copied in with an old time links to", async () => {
    put(DAY, "Tried the new fingers on [[Gripper]] today.\n");
    const s = (await run("file run")).suggestions[0];
    const r = await run("file accept", { ids: [s.id] });
    ctx.close();
    const c = new Context({ vault, cacheDir: join(dir, "cache"), now: NOW });
    c.index();
    put("Copied.md", `See [[Daily/2026-10-16#^${s.anchor.id}]].\n`);
    utimesSync(join(vault, "Copied.md"), new Date(2020, 0, 1), new Date(2020, 0, 1));
    const command = COMMANDS.find((x) => x.name === "file undo");
    if (!command) throw new Error("no undo");
    await command.run(c, command.input.parse({ change: r.change }));
    c.close();
    expect(read(DAY)).toContain(`today. ^${s.anchor.id}`);
  });
});
