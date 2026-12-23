// A note an older writer damaged (Codex's recheck 2 of e-bom-offsets, 4 December 2026): an alias or
// an id added to a note starting with a byte order mark put a new properties block before the mark,
// so the note's own block, its private tag among them, read as words. Such a note must never read
// as public (Desk and Stream A, 4 December 2026): its hidden block's tags count for privacy, in every
// shape the older writers left (12 December), while a plain note reads as before.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DAMAGED } from "@pompom/testkit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COMMANDS } from "../commands/all.ts";
import { Context } from "../commands/context.ts";
import { parseNote } from "../markdown/parse.ts";
import { SearchIndex } from "../search/store.ts";
import { privacyNow, screenshotText } from "./boundary.ts";
import { classifyNote, policyFromSettings } from "./classify.ts";
import { Scope } from "./scope.ts";

const SETTINGS = "version: 1\nprivate_tags: [health]\n";
const policy = policyFromSettings(Buffer.from(SETTINGS));
const CLINIC =
  "---\naliases:\n  - Clinic\n---\n\n\uFEFF---\ntags: [health]\n---\nPOMEGRANATE visit notes.\n";
const PLAIN_BREAK = "---\nid: x\n---\n---\ntags: [health]\n---\nPOMEGRANATE words.\n";

const hidden = (text: string) => parseNote("Clinic.md", text).hidden;

describe("a note an older writer damaged", () => {
  it.each(Object.entries(DAMAGED))("reads as private: %s", (_, text) => {
    expect(classifyNote("Clinic.md", text, policy)).toBe("private");
    expect(parseNote("Clinic.md", text).held).toContain("health");
    // For privacy alone: the note's tags are still those of its own properties.
    expect(parseNote("Clinic.md", text).tags).not.toContain("health");
  });

  // OpenAI's review of a-bom-private, 13 December 2026.
  it.each([
    ["never closed, its opening line with a space", "--- \ntags: [health]\n"],
    ["never closed, a map in braces", "---\t\n{tags: [health]}\nBody.\n"],
    [
      "too long to read, a long name first",
      `--- \n${"k".repeat(70)}: x\ntags: [health]\nbody: ${"a".repeat(50_000)}\n---\nBody.\n`,
    ],
    // Codex's check of these fixes, the same day.
    ["never closed, a map in braces over several lines", "--- \n{\ntitle: A, tags: [health]\n}\n"],
    [
      "too long to read, its key written ? tags with a comment",
      `--- \n"title": A\n? tags # category\n: [health]\nbody: ${"a".repeat(50_000)}\n---\n`,
    ],
    [
      "too long to read, its key on the line under ?",
      `--- \ntitle: A\n?\n  tags\n: [health]\nbody: ${"a".repeat(50_000)}\n---\n`,
    ],
    ["broken, a numbered name first", "--- \n1. Plan: x\ntags: [health\n---\nBody.\n"],
    [
      "too long to read, a numbered name first, indented whole",
      `--- \n  1. Plan: x\n  tags: [health]\n  notes: ${"a".repeat(50_000)}\n---\nBody.\n`,
    ],
    [
      "too long to read, its key in escapes with a comment",
      `--- \n? "ta\\u0067s" # mine\n: [health]\nnotes: ${"a".repeat(50_000)}\n---\nBody.\n`,
    ],
    [
      "broken, its key between two texts that look like code",
      "--- \na: |\n  ~~~\ntags: [health]\nb: |\n  ~~~\nc: [\n---\nBody.\n",
    ],
    ["broken, and indented whole", "--- \n  title: A\n  tags: [health\n---\nBody.\n"],
  ])("is never public: %s", (_, block) => {
    expect(classifyNote("Clinic.md", `---\nid: x\n---\n\n${block}`, policy)).toBe("unknown");
  });

  it.each([
    ["a rule with a space after it, then words", "Words.\n\n--- \n\nMore words: a few.\n"],
    ["such a rule, and tags spoken of further on", "Words.\n\n--- \n\nMore words.\ntags: some\n"],
    [
      "such a rule, and properties shown in code",
      "Words.\n\n--- \n\nNote: how to\n\n```yaml\ntags: [health]\n```\n",
    ],
    ["such a rule, then a list", "Shopping\n\n--- \n\n- Buy fruit, kind: pear.\n"],
    ["such a rule, then a sentence", "Shopping\n\n--- \n\nBuy: fruit, kind: pear.\n"],
    [
      "such a rule, then a numbered list",
      "Review\n\n--- \n\n1. Discuss: rollout\n   Tags: follow-up\n",
    ],
    ["such a rule, then a path in quotes", 'Do\n\n--- \n"Open C:\\Work and select the file."\n'],
    ["such a rule, then Stage 1", "Hike plan\n\n--- \n\nStage 1: Dublin to Bray.\n"],
    ["two such rules around words", "Words.\n\n--- \n\nMore words.\n\n--- \n\nThe end: done.\n"],
  ])("leaves an ordinary note public: %s", (_, text) => {
    expect(classifyNote("Plain.md", text, policy)).toBe("public");
  });

  it("is not hidden by a code fence closed by a shorter one", () => {
    const text = "````md\n--- \ntags: [health]\n---\nBody.\n```";
    expect(classifyNote("Clinic.md", text, policy)).toBe("private");
    expect(classifyNote("Plain.md", `${text}\``, policy)).toBe("public");
  });

  it("is not hidden by a code fence a quote only seems to close", () => {
    const text = "~~~\n--- \ntags: [health]\n---\nBody.\n> ~~~";
    expect(classifyNote("Clinic.md", text, policy)).toBe("private");
  });

  it.each(Object.entries(DAMAGED))("keeps its screenshot mark: %s", (_, text) => {
    for (const mark of ["screenshot: true", "captured: screenshot"]) {
      const marked = text.replace(/tags: \[?health\]?/, mark);
      expect(marked).toContain(mark);
      expect(screenshotText("Clinic.md", marked)).toBe(true);
    }
  });

  it("is unknown when its own block cannot be read or is never closed", () => {
    const broken = CLINIC.replace("tags: [health]", "tags: [health");
    expect(classifyNote("Clinic.md", broken, policy)).toBe("unknown");
    expect(screenshotText("Clinic.md", broken)).toBe(true);
    const open = "---\nid: X\n---\n\n\uFEFF---\ntags: [health]\nBody text.\n";
    expect(classifyNote("Clinic.md", open, policy)).toBe("unknown");
  });

  it("a saved answer's properties left among its words: unknown, as its sources are not followed", () => {
    const text = "---\nid: X\n---\n\n\uFEFF---\nkind: answer\ncites: ['[[Clinic]]']\n---\nWords.\n";
    expect(classifyNote("Answer.md", text, policy)).toBe("unknown");
  });

  it("a key written with an escape counts as the key it is (Codex, 12 December 2026)", () => {
    const tag = '---\nid: X\n---\n\n--- \n{"ta\\u0067s": [health]}\n---\nWords.\n';
    expect(classifyNote("Clinic.md", tag, policy)).toBe("private");
    const answer = `---\nid: X\n---\n\n--- \n{"ki\\u006ed": answer, cites: ["[[Clinic]]"]}\n---\nWords.\n`;
    expect(classifyNote("Answer.md", answer, policy)).toBe("unknown");
  });

  it("one very long block is unknown, not read key by key; long words between rules stay words", () => {
    const keys = Array.from({ length: 20_000 }, (_, i) => `k${i}: 1`).join(", ");
    const text = `Words.\n\n--- \n{tags: [health], ${keys}}\n---\n`;
    const start = performance.now();
    expect(classifyNote("Clinic.md", text, policy)).toBe("unknown");
    expect(performance.now() - start).toBeLessThan(2000);
    const block = (yaml: string) => `Intro\n\n--- \n${yaml}\n---\n`;
    const x = "x".repeat(51_000);
    expect(classifyNote("Clinic.md", block(`  # ${x}\ntags: [health]`), policy)).toBe("unknown");
    expect(classifyNote("Clinic.md", block(`a: ${x}\n? tags\n: [health]`), policy)).toBe("unknown");
    expect(classifyNote("Long.md", block(`title: tag${x}`), policy)).toBe("public");
    const before = performance.now();
    hidden(block(`"${"\\".repeat(40_000)}`));
    expect(performance.now() - before).toBeLessThan(1000);
    const words = `Words.\n\n--- \n\n${"A stage of the tour.\n\n".repeat(4000)}---\n\nEnd.\n`;
    expect(classifyNote("Tour.md", words, policy)).toBe("public");
  });

  it("many openings cost in step with their number, not its square", () => {
    const took = (n: number) => {
      const start = performance.now();
      hidden(`x\n${"\uFEFF---\na: b\n".repeat(n)}---\n`);
      return performance.now() - start;
    };
    took(500);
    expect(took(4000)).toBeLessThan(took(1000) * 10 + 500);
  });

  it("plain notes read as before: rules, examples in code, a rule written with a space", () => {
    for (const text of [
      PLAIN_BREAK,
      "---\nid: x\n---\nHow it looked:\n\n```\n---\n\uFEFF---\ntags: [health]\n---\n```\n",
      "Words.\n\n--- \n\nMore: words here.\n\n---\n\nEnd.\n",
      "Words.\r\r---\r\rNote: one.\r\r---\r\rEnd.\r",
      "---\nid: x\n---\n\n--- \n\nPOMEGRANATE words.\n\n--- \n",
    ]) {
      expect(hidden(text), JSON.stringify(text)).toEqual([]);
      expect(classifyNote("Plain.md", text, policy), JSON.stringify(text)).toBe("public");
    }
  });

  describe("on every closed route", () => {
    let dir: string;
    let vault: string;
    let ctx: Context | undefined;
    const put = (p: string, t: string) => {
      mkdirSync(dirname(join(vault, p)), { recursive: true });
      writeFileSync(join(vault, p), t);
    };
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "pompom-damaged-"));
      vault = join(dir, "vault");
      mkdirSync(vault);
      put("pompom.yaml", SETTINGS);
      put(
        "Clinic.md",
        CLINIC.replace("POMEGRANATE visit notes.", "POMEGRANATE visit, see [[Topic]]."),
      );
      put("Topic.md", "# Topic\n\nPOMEGRANATE in public.\n");
      ctx = new Context({ vault, cacheDir: join(dir, "cache") });
    });
    afterEach(() => {
      ctx?.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it("scoped search and links leave it out", async () => {
      const c = ctx as Context;
      const scope = new Scope(c.index(), c.vault());
      const found = scope.search("pomegranate", { limit: 10 }).map((r) => r.path);
      expect(found).toEqual(["Topic.md"]);
      const links = COMMANDS.find((x) => x.name === "links");
      if (!links?.scoped) throw new Error("no links command");
      const out = await links.scoped(
        { scope } as never,
        links.input.parse({ note: "Topic", mentions: true }),
      );
      expect(JSON.stringify(out)).not.toMatch(/Clinic|visit/);
    });

    it("while an index from before is read again, it is answered for by its own words, never the old public", () => {
      const c = ctx as Context;
      const i = c.index();
      i.sync();
      // As parser 7 left it: public, and sure of it.
      i.db.prepare("update notes set held = null, own = 0, private = 0").run();
      i.db.prepare("update meta set v = '7' where k = 'parser'").run();
      c.close();
      ctx = undefined;
      const after = new SearchIndex(c.vault(), join(dir, "cache"));
      try {
        // Nothing read yet: no row from before is left to answer from.
        expect(after.noteCount()).toBe(0);
        expect(after.privacyByKey("Clinic.md")).toBeUndefined();
        const scope = new Scope(after, c.vault());
        expect(scope.shows("Clinic.md")).toBe(false);
        expect(scope.search("pomegranate", { limit: 10 })).toEqual([]);
        const text = readFileSync(join(vault, "Clinic.md"), "utf8");
        expect(privacyNow(c.vault(), "Clinic.md", text, after)).toBe("private");
        after.sync();
        expect(after.privacyByKey("Clinic.md")).toBe("private");
        expect(after.privacyByKey("Topic.md")).toBe("public");
      } finally {
        after.close();
      }
    });
  });
});
