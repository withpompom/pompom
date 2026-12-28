// The headings the `[[Note#` menu offers (docs/completion-plan.md, 15.4): found by a link's name
// as the resolver finds it, what a link writes for each, the section's first words, and a private
// note's headings kept out of a public note.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findHeading, headingKey, linkHeading } from "../links/heading-path.ts";
import { parseNote } from "../markdown/parse.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let ctx: Context;

const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};

interface Out {
  path: string;
  hidden: boolean;
  headings: { level: number; text: string; anchor: string; same: boolean; words: string }[];
}
async function run(input: Record<string, unknown>) {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache") });
  const command = COMMANDS.find((c) => c.name === "note headings");
  if (!command) throw new Error("no note headings");
  return command.run(ctx, command.input.parse(input)) as Promise<Out>;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-headings-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
});
afterEach(() => {
  ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a link's heading, as a link writes and finds it", () => {
  it("leaves out | # [ ] ^ and repeated spaces, keeping case", () => {
    expect(linkHeading("Results | Discussion")).toBe("Results Discussion");
    expect(linkHeading("  C# and [[F#]]  ^x ")).toBe("C and F x");
    expect(linkHeading("|#[]^")).toBe("");
    expect(headingKey("Results | Discussion")).toBe(headingKey("results discussion"));
  });

  it("finds a heading holding them by the words a link holds", () => {
    const hs = [
      { level: 1, text: "Intro" },
      { level: 2, text: "Results | Discussion" },
    ];
    expect(findHeading(hs, "Results Discussion")).toBe(1);
    expect(findHeading(hs, "Intro#Results Discussion")).toBe(1);
  });

  it("goes to the first of headings that become the same", () => {
    const hs = [
      { level: 2, text: "A | B" },
      { level: 2, text: "A B" },
      { level: 2, text: "a  b" },
    ];
    expect(findHeading(hs, "A B")).toBe(0);
  });

  it("a nested heading with the same words is reached by its parents' path", () => {
    const hs = [
      { level: 1, text: "One" },
      { level: 2, text: "Notes" },
      { level: 1, text: "Two" },
      { level: 2, text: "Notes" },
    ];
    expect(findHeading(hs, "Notes")).toBe(1);
    expect(findHeading(hs, "Two#Notes")).toBe(3);
  });

  it("every heading of the sample and messy vaults is found again by what a link writes", () => {
    const root = join(import.meta.dirname, "..", "..", "..", "..", "fixtures");
    let checked = 0;
    for (const v of ["sample-vault", "realistic-vault"]) {
      const walk = (d: string): string[] =>
        readdirSync(d, { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".md") ? [join(d, e.name)] : [],
        );
      for (const file of walk(join(root, v))) {
        const { headings } = parseNote(file, readFileSync(file, "utf8"));
        headings.forEach((h) => {
          const anchor = linkHeading(h.text);
          if (!anchor) return;
          const first = headings.findIndex((g) => headingKey(g.text) === headingKey(h.text));
          expect(findHeading(headings, anchor), `${file}: ${h.text}`).toBe(first);
          checked++;
        });
      }
    }
    expect(checked).toBeGreaterThan(100);
    // Every heading of two vaults: slow on the Windows PC in a whole run (19 December 2026).
  }, 90_000);
});

describe("note headings for the [[Note# menu", () => {
  it("finds the note by a link's name from the note being written, with anchors and words", async () => {
    put(
      "Projects/Arm.md",
      "# Arm\n\nThe arm's overview, which is long enough to be cut somewhere after sixty characters of text.\n\n## Results | Discussion\n\nShort.\n\n## Results Discussion\n\n### Empty\n",
    );
    put("Today.md", "See [[Arm#\n");
    const o = await run({ link: "arm", from: "Today.md" });
    expect(o.path).toBe("Projects/Arm.md");
    expect(o.hidden).toBe(false);
    expect(o.headings.map((h) => [h.level, h.anchor, h.same])).toEqual([
      [1, "Arm", false],
      [2, "Results Discussion", false],
      [2, "Results Discussion", true],
      [3, "Empty", false],
    ]);
    expect(o.headings[0]?.words).toMatch(/^The arm's overview, which is long enough to be cut.*…$/);
    expect(o.headings[0]?.words.length).toBeLessThanOrEqual(61);
    expect(o.headings[1]?.words).toBe("Short.");
    expect(o.headings[3]?.words).toBe("");
  });

  it("finds a note by its alias, as a link does", async () => {
    put("People/Ye Wenjie.md", "---\naliases: [Ye]\n---\n# Early life\n");
    put("Today.md", "x\n");
    expect((await run({ link: "Ye", from: "Today.md" })).path).toBe("People/Ye Wenjie.md");
  });

  it("refuses a name that finds no note", async () => {
    put("Today.md", "x\n");
    await expect(run({ link: "Nothing here", from: "Today.md" })).rejects.toThrow(/No note/);
  });

  it("keeps a private note's headings out of a public note, and gives them in a private one", async () => {
    put("Private/Diary.md", "# Secret heading\n\nwords\n");
    put("Health.md", "---\ntags: [health]\n---\n# Pills\n");
    put("Today.md", "x\n");
    put("Private/Other.md", "x\n");
    const fromPublic = await run({ link: "Diary", from: "Today.md" });
    expect(fromPublic.hidden).toBe(true);
    expect(fromPublic.headings).toEqual([]);
    expect((await run({ link: "Health", from: "Today.md" })).headings).toEqual([]);
    const fromPrivate = await run({ link: "Diary", from: "Private/Other.md" });
    expect(fromPrivate.hidden).toBe(false);
    expect(fromPrivate.headings.map((h) => h.text)).toEqual(["Secret heading"]);
  });

  it("treats a note whose privacy is unknown as private, whichever side it is on", async () => {
    // Tags in a shape Pompom cannot read: the note may be private.
    put("Odd.md", "---\ntags: {health: true}\n---\n# Odd heading\n");
    put("Today.md", "x\n");
    expect((await run({ link: "Odd", from: "Today.md" })).hidden).toBe(true);
    put("Private/Other.md", "x\n");
    expect((await run({ link: "Odd", from: "Private/Other.md" })).hidden).toBe(false);
    // A public note's headings in a note whose privacy is unknown: given, they are public.
    put("Pub.md", "# Open heading\n");
    expect((await run({ link: "Pub", from: "Odd.md" })).headings.map((h) => h.text)).toEqual([
      "Open heading",
    ]);
  });

  it("judges the note being written by its words as they are now", async () => {
    put("Health.md", "---\ntags: [health]\n---\n# Pills\n");
    put("Mine.md", "---\ntags: [health]\n---\nx\n");
    // Saved private, its private tag just deleted in the editor: no longer given.
    expect((await run({ link: "Health", from: "Mine.md" })).hidden).toBe(false);
    expect((await run({ link: "Health", from: "Mine.md", fromText: "x\n" })).hidden).toBe(true);
    // Saved public, a private tag just typed: given.
    put("Open.md", "x\n");
    const typed = await run({ link: "Health", from: "Open.md", fromText: "x #health\n" });
    expect(typed.hidden).toBe(false);
  });

  it("names the note being written by its exact path, never by a title", async () => {
    put("Private/Draft.md", "x\n");
    put("Health.md", "---\ntags: [health]\n---\n# Pills\n");
    // Draft.md is not saved yet: it is not the private Private/Draft.md.
    expect((await run({ link: "Health", from: "Draft.md" })).hidden).toBe(true);
    expect((await run({ link: "Health", from: "Draft.md", fromText: "#health\n" })).hidden).toBe(
      false,
    );
  });

  it("asks for a note, or a link's name with the note it is in", async () => {
    const command = COMMANDS.find((c) => c.name === "note headings");
    expect(() => command?.input.parse({})).toThrow();
    expect(() => command?.input.parse({ link: "A" })).toThrow();
    expect(() => command?.input.parse({ note: "A", link: "A", from: "B" })).toThrow();
    expect(command?.input.parse({ note: "A" })).toEqual({ note: "A" });
  });
});
