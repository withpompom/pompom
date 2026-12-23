// Parses kept across Ask's passes (docs/ask-followups-plan.md, section 6): the same bytes at the
// same path are parsed once, the parse is frozen whole so no caller can change what another reads,
// and changed bytes or another path are parsed afresh.

import type { Code } from "mdast";
import { describe, expect, test } from "vitest";
import { parseNote, parseNoteAlone, parseNoteKept, withParseCache } from "./parse.ts";

const TEXT = "---\ntags: [work]\n---\n# Grip\n\nGripper friction matters.\n\n## More\n\nAgain.\n";

describe("parseNoteKept", () => {
  test("the same bytes at the same path are parsed once, as parseNote parses them", () => {
    const a = parseNoteKept("Grip.md", TEXT);
    expect(parseNoteKept("Grip.md", TEXT)).toBe(a);
    const fresh = parseNote("Grip.md", TEXT);
    expect(a).toEqual({
      path: fresh.path,
      title: fresh.title,
      properties: fresh.properties,
      hidden: fresh.hidden,
      paragraphs: fresh.paragraphs,
      headings: fresh.headings,
      tables: [],
      written: [],
      places: [],
    });
  });

  test("a paragraph that is exactly one table is read as rows; a list item mixing words is not (docs/ask-tables-plan.md)", () => {
    const text =
      "# T\n\n| Name | |\n| --- | --- |\n| Car [[Insurance\\|cover]] | 2026.09.14 |\n| | |\n\n- Words first:\n\n  | A | B |\n  | --- | --- |\n  | 1 | 2 |\n\n- | C | D |\n  | --- | --- |\n  | 3 | 4 |\n\n> | E | F |\n> | --- | --- |\n> | 5 | 6 |\n";
    const kept = parseNoteKept("T.md", text);
    const paras = kept.paragraphs;
    expect(kept.tables.map((t) => paras[t.pos]?.line)).toEqual([3, 14, 18]);
    const [first, item, quote] = kept.tables;
    // A blank column name is "Column n"; a link shown by its words; an empty row left out.
    expect(first?.columns).toEqual(["Name", "Column 2"]);
    expect(first?.rows.map((r) => [r.line, r.record])).toEqual([
      [5, "Name: Car cover; Column 2: 2026.09.14"],
    ]);
    const car = first?.rows[0];
    expect(car && car.record.slice(car.cells[1]?.from, car.cells[1]?.to)).toBe("2026.09.14");
    expect(item?.rows[0]?.record).toBe("C: 3; D: 4");
    expect(quote?.rows[0]?.record).toBe("E: 5; F: 6");
    // The same columns give the same table hash; equal values the same row hash, at any line.
    expect(parseNoteKept("U.md", "| C | D |\n| --- | --- |\n| 3 | 4 |\n").tables[0]).toMatchObject({
      table: item?.table,
      rows: [{ hash: item?.rows[0]?.hash, line: 3 }],
    });
  });

  test("changed bytes, or another path, are parsed afresh", () => {
    const a = parseNoteKept("Grip.md", TEXT);
    const changed = parseNoteKept("Grip.md", `${TEXT}\nA new line.\n`);
    expect(changed).not.toBe(a);
    expect(changed.paragraphs.at(-1)?.text).toBe("A new line.");
    expect(parseNoteKept("Other.md", TEXT)).not.toBe(a);
  });

  test("a kept parse cannot be changed by any caller", () => {
    const a = parseNoteKept("Grip.md", TEXT);
    expect(Object.isFrozen(a)).toBe(true);
    expect(() => {
      (a.properties.tags as string[]).push("private");
    }).toThrow(TypeError);
    expect(() => {
      (a.paragraphs[0] as { text: string }).text = "changed";
    }).toThrow(TypeError);
    expect(Object.isFrozen(a.properties)).toBe(true);
    expect(parseNoteKept("Grip.md", TEXT).properties.tags).toEqual(["work"]);
  });

  test("a very long note is not kept, and is frozen all the same", () => {
    const long = `# Long\n\n${"word ".repeat(12_000)}\n`;
    const a = parseNoteKept("Long.md", long);
    expect(parseNoteKept("Long.md", long)).not.toBe(a);
    expect(Object.isFrozen(a.paragraphs)).toBe(true);
  });

  test("the least recently used goes first, past 512 notes", () => {
    const one = "# One\n\nAsked all along.\n";
    const first = parseNoteKept("Evict/0.md", "# Zero\n\nThe first.\n");
    const second = parseNoteKept("Evict/1.md", one);
    for (let i = 2; i < 600; i++) {
      parseNoteKept(`Evict/${i}.md`, `# N${i}\n\nText ${i}.\n`);
      // Asked again each time, so it is never the least recently used.
      expect(parseNoteKept("Evict/1.md", one)).toBe(second);
    }
    expect(parseNoteKept("Evict/0.md", "# Zero\n\nThe first.\n")).not.toBe(first);
  });

  test("a note with a binary property is kept like any other (Codex)", () => {
    const text = "---\nblob: !!binary YQ==\ntags: [work]\n---\n# Blob\n\nWords.\n";
    const a = parseNoteKept("Blob.md", text);
    expect(a.properties.tags).toEqual(["work"]);
    expect(Buffer.isBuffer(a.properties.blob)).toBe(true);
    expect(parseNoteKept("Blob.md", text)).toBe(a);
  });

  test("never built from a tree other code changed in a shared parse (Claude's review)", () => {
    const text = "---\nkind: screenshot\nsource: https://example.com\n---\n# Shot\n\nWords.\n";
    withParseCache(() => {
      // Another caller in the same batch changes the shared tree's properties.
      const shared = parseNote("Shot.md", text);
      const yaml = shared.tree.children[0] as unknown as Code;
      yaml.value = "kind: note";
      expect(parseNoteKept("Shot.md", text).properties).toEqual({
        kind: "screenshot",
        source: "https://example.com",
      });
      expect(parseNoteAlone("Shot.md", text).properties).toEqual({
        kind: "screenshot",
        source: "https://example.com",
      });
    });
  });
});
