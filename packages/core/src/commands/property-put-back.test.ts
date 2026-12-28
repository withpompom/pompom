// Put back changes only the claimed fields' own lines (rule 5): untouched properties keep every byte,
// spacing, quoting, comments and list indents included (22 November 2026: written whole through the
// YAML library, an untouched `title:   Hello` became `title: Hello` and an Obsidian list was re-indented).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import type { ClaimedProperty } from "../history/property-claims.ts";
import { propertiesBack } from "./property-put-back.ts";

const claim = (field: string, back?: unknown): ClaimedProperty =>
  back === undefined
    ? { field, agents: ["Codex"], kind: "added" }
    : { field, agents: ["Codex"], kind: "changed", back };

const BLOCK = [
  "title:   Hello",
  "status: done   # an agent set this",
  "tags:",
  "- reading",
  "-   papers",
  "flow: [a,  b]",
  "quote: 'single'",
  "# a comment line of yours",
  "note: |",
  "  line one",
  "  # not a comment",
  "when: 2026-11-22",
  "",
].join("\n");

describe("propertiesBack keeps every untouched byte", () => {
  it("changes only the claimed field's line", () => {
    const text = `---\n${BLOCK}---\n# Body\n`;
    const was = text.replace("status: done   # an agent set this", "status: draft");
    const out = propertiesBack(text, was, [claim("status", "draft")]);
    expect(out).toBe(text.replace("status: done   # an agent set this", "status: draft"));
  });

  it("copies a value given back as the checkpoint wrote it, spacing and all", () => {
    const text = `---\n${BLOCK}---\nBody\n`;
    const was = text.replace("status: done   # an agent set this", "status:    'draft'");
    const out = propertiesBack(text, was, [claim("status", "draft")]);
    expect(out).toBe(was);
  });

  it("takes out an added field and leaves the comment lines around it", () => {
    const text = `---\n${BLOCK}agent: yes\n---\nBody\n`;
    const was = `---\n${BLOCK}---\nBody\n`;
    expect(propertiesBack(text, was, [claim("agent")])).toBe(was);
    const mid = text.replace("quote: 'single'\n", "quote: 'single'\nadded: 1\n");
    expect(propertiesBack(mid, was.replace("agent", ""), [claim("added")])).toBe(
      mid.replace("added: 1\n", ""),
    );
  });

  it("puts a removed field back at the end, the rest untouched", () => {
    const was = `---\n${BLOCK}---\nBody\n`;
    const text = was.replace("quote: 'single'\n", "");
    const out = propertiesBack(text, was, [claim("quote", "single")]);
    expect(out).toBe(text.replace("---\nBody", "quote: 'single'\n---\nBody"));
  });

  it("keeps Windows line endings in the untouched lines and the new one", () => {
    const crlf = (s: string) => s.replace(/\n/g, "\r\n");
    const text = crlf(`---\n${BLOCK}---\nBody\n`);
    const was = text.replace("status: done   # an agent set this", "status: draft");
    expect(propertiesBack(text, was, [claim("status", "x y")])).toBe(
      text.replace("status: done   # an agent set this", "status: x y"),
    );
  });

  it("refuses, and writes nothing, when the properties would not read back (an alias left without its anchor; Claude review)", () => {
    const text = "---\na: &x two\nb: *x\n---\nBody\n";
    expect(() => propertiesBack(text, "---\na: one\n---\nBody\n", [claim("a", "one")])).toThrow(
      /could not be put back/,
    );
    // A value copied from the checkpoint keeps its anchor, so that one goes ahead.
    const was = "---\na: &x one\nb: *x\n---\nBody\n";
    expect(propertiesBack(text, was, [claim("a", "one")])).toBe(was);
  });

  it("writes an indented block whole, so it still reads (Claude review)", () => {
    const text = "---\n  title: Hello\n  status: done\n---\nBody\n";
    const out = propertiesBack(text, text, [claim("status", "draft")]);
    const props = parseDocument(out.split("---\n")[1] ?? "");
    expect(props.errors).toEqual([]);
    expect(props.toJS()).toEqual({ title: "Hello", status: "draft" });
  });

  it("never writes a number key an agent added as null (Claude review)", () => {
    const text = "---\ntitle:   Hello\n1: yes\n---\nBody\n";
    const out = propertiesBack(text, "---\ntitle:   Hello\n---\nBody\n", [claim("1")]);
    expect(out).not.toContain("null");
  });

  it("keeps your comment line when the agent's only property is taken out (Claude review)", () => {
    const text = "---\n# my reading notes\nagent: yes\n---\nBody\n";
    expect(propertiesBack(text, "Body\n", [claim("agent")])).toBe(
      "---\n# my reading notes\n---\nBody\n",
    );
  });

  it("puts back a block scalar and a nested map, keeping the rest", () => {
    const rest = "title:   Hello\ntags:\n- a\n";
    const was = `---\n${rest}note: |\n  line\n  # kept\nmeta:\n  x:   1\n---\nBody\n`;
    const text = `---\n${rest}note: changed\nmeta: {}\n---\nBody\n`;
    expect(
      propertiesBack(text, was, [claim("note", "line\n# kept\n"), claim("meta", { x: 1 })]),
    ).toBe(was);
  });

  it("never gives back a checkpoint's date for a string that prints the same (Codex review)", () => {
    const was = "---\na: !!timestamp 2026-11-22\n---\nBody\n";
    const text = "---\ntitle:   Hi\na: changed\n---\nBody\n";
    const out = propertiesBack(text, was, [claim("a", "2026-11-22T00:00:00.000Z")]);
    expect(out).not.toContain("!!timestamp");
    expect(out).toContain("title:   Hi\n");
  });

  it("never gives back a checkpoint's date for an object that looks like a marked date (Codex recheck)", () => {
    const was = "---\na: !!timestamp 2026-11-22\n---\nBody\n";
    const text = "---\ntitle:   Hi\na: changed\n---\nBody\n";
    const out = propertiesBack(text, was, [claim("a", { $date: "2026-11-22T00:00:00.000Z" })]);
    expect(out).not.toContain("!!timestamp");
    expect(out).toContain("$date");
    expect(out).toContain("title:   Hi\n");
  });

  it("an alias that cannot be written alone is refused as a command error, never a crash (Codex review)", () => {
    const was = "---\n{base: &x one, status: *x}\n---\nBody\n";
    const text = "---\nbase: &x one\nstatus: two\n---\nBody\n";
    let out = "";
    try {
      out = propertiesBack(text, was, [claim("status", "one")]);
    } catch (e) {
      expect((e as Error).message).toMatch(/could not be put back/);
      return;
    }
    expect(parseDocument(out.split("---\n")[1] ?? "").toJS()).toEqual({
      base: "one",
      status: "one",
    });
  });

  it("keeps a comment line after an empty value once, neither lost nor doubled (Codex review)", () => {
    const one = "---\na:\n# keep\nb: y\n---\nBody\n";
    expect(propertiesBack(one, "---\na: z\n# keep\nb: y\n---\nBody\n", [claim("a", "z")])).toBe(
      "---\na: z\n# keep\nb: y\n---\nBody\n",
    );
    const two = "---\na: changed\n# keep\nb: y\n---\nBody\n";
    const out = propertiesBack(two, one, [claim("a", null)]);
    expect(out.split("# keep").length).toBe(2);
  });

  it("never rewrites untouched properties to put back a kept-newline scalar (Codex review)", () => {
    const text = "---\ntitle:   Hi\na: changed\n\n# yours\nb: y\n---\nBody\n";
    const was = "---\na: |+\n  old\n\nb: y\n---\nBody\n";
    let out: string | null = null;
    try {
      out = propertiesBack(text, was, [claim("a", "old\n\n")]);
    } catch (e) {
      expect((e as Error).message).toMatch(/could not be put back/);
    }
    if (out !== null) expect(out).toContain("title:   Hi\n");
  });

  it("takes out a number key an agent added, the rest untouched (Codex review)", () => {
    const text = "---\ntitle:   Hello\n1: yes\n---\nBody\n";
    expect(propertiesBack(text, "---\ntitle:   Hello\n---\nBody\n", [claim("1")])).toBe(
      "---\ntitle:   Hello\n---\nBody\n",
    );
  });

  it("keeps a true/false key's lines as they are, and puts back the claimed field beside it (Codex recheck, pre-existing)", () => {
    const block =
      "true:   yes\nstatus: done   # an agent set this\nFalse:  [a,  b]\ntitle:   Hello\n";
    const text = `---\n${block}---\nBody\n`;
    const was = text.replace("status: done   # an agent set this", "status: draft");
    const out = propertiesBack(text, was, [claim("status", "draft")]);
    expect(out).toBe(was);
    // The true key itself claimed: only its own line changes.
    const was2 = text.replace("true:   yes", "true: no");
    expect(propertiesBack(text, was2, [claim("true", "no")])).toBe(was2);
  });

  it("keeps a key as the note wrote it, comes back under the checkpoint's key, and refuses two keys of one name (Claude review)", () => {
    const text = "---\nTrue:   x\n0x10:  y\ntitle:  a\n---\nBody\n";
    const was = "---\nTrue:   z\n0x10:  w\ntitle:  a\n---\nBody\n";
    expect(propertiesBack(text, was.replace("z", "z # theirs"), [claim("true", "q")])).toBe(
      text.replace("True:   x", "True: q"),
    );
    expect(propertiesBack(text, was, [claim("16", "v")])).toBe(text.replace("0x10:  y", "0x10: v"));
    // Taken out since: back under its own key, not a quoted one.
    const gone = "---\ntitle:  a\n---\nBody\n";
    const had = "---\ntitle:  a\nTrue: y\n---\nBody\n";
    expect(propertiesBack(gone, had, [claim("true", "z")])).toBe(
      "---\ntitle:  a\nTrue: z\n---\nBody\n",
    );
    // `true:` and `"true":` name one field: refused, never the wrong one changed.
    const two = '---\ntrue: a\n"true":   b\ntitle:  a\n---\nBody\n';
    expect(() => propertiesBack(two, two.replace("b", "c"), [claim("true", "c")])).toThrow(
      "could not be put back",
    );
  });

  it('puts back a False: key as written, then another field beside it, and never takes a null key for the field "null" (Codex review)', () => {
    const text = "---\nFalse: changed\ntitle:   Hello\nstatus: done\n---\nBody\n";
    const was = "---\nFalse: old\ntitle:   Hello\nstatus: draft\n---\nBody\n";
    const one = propertiesBack(text, was.replace("old", "old # theirs"), [claim("false", "back")]);
    expect(one).toBe(text.replace("False: changed", "False: back"));
    expect(propertiesBack(one, was, [claim("status", "draft")])).toBe(
      one.replace("status: done", "status: draft"),
    );
    // A null key is the field "", not "null": "null" comes back as a key of its own.
    const now = "---\ntitle: Hello\n---\nBody\n";
    const then = "---\nnull: checkpoint\ntitle: Hello\n---\nBody\n";
    const out = propertiesBack(now, then, [claim("null", "back")]);
    expect(parseDocument(out.split("---\n")[1] as string).toJS()).toEqual({
      title: "Hello",
      null: "back",
    });
  });

  it("generated blocks: every untouched field's lines are the same bytes, and the values read back", () => {
    const key = fc.constantFrom("title", "tags", "status", "due", "aliases", "标题", "note");
    const scalar = fc.oneof(
      fc.constantFrom(
        "plain",
        "'quoted'",
        '"double"',
        "2026-11-22",
        "# hash",
        "a: b",
        "中文 words",
      ),
      fc.integer({ min: 0, max: 999 }).map(String),
    );
    const line = fc
      .tuple(key, fc.constantFrom(" ", "   "), scalar, fc.boolean())
      .map(([k, gap, v, comment]) => {
        const value = v === "# hash" || v === "a: b" ? `"${v}"` : v;
        return { k, text: `${k}:${gap}${value}${comment ? "   # yours" : ""}\n` };
      });
    const list = fc
      .tuple(
        key,
        fc.constantFrom("- ", "  - ", "-   "),
        fc.array(scalar, { minLength: 1, maxLength: 3 }),
      )
      .map(([k, dash, items]) => ({
        k,
        text: `${k}:\n${items.map((i) => `${dash}${i === "# hash" || i === "a: b" ? `"${i}"` : i}\n`).join("")}`,
      }));
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.oneof(line, list), { minLength: 1, maxLength: 6, selector: (e) => e.k }),
        fc.nat(),
        fc.constantFrom("changed", "removed", "added"),
        (entries, pick, kind) => {
          const block = entries.map((e) => e.text).join("");
          const target = entries[pick % entries.length] as { k: string; text: string };
          let text: string;
          let was: string;
          let c: ClaimedProperty;
          if (kind === "changed") {
            text = `---\n${block}---\nBody\n`;
            was = text;
            c = claim(target.k, "put back");
          } else if (kind === "added") {
            text = `---\n${block}agentfield: 1\n---\nBody\n`;
            was = `---\n${block}---\nBody\n`;
            c = claim("agentfield");
          } else {
            was = `---\n${block}---\nBody\n`;
            text = was.replace(target.text, "");
            c = claim(target.k, parseDocument(block).toJS()[target.k]);
          }
          const out = propertiesBack(text, was, [c]);
          for (const e of entries)
            if (e.k !== c.field && text.includes(e.text)) expect(out).toContain(e.text);
          const after = parseDocument(out.split("---\n")[1] ?? "").toJS() ?? {};
          if (kind === "added") expect(after).not.toHaveProperty("agentfield");
          else expect(after[c.field]).toEqual(c.back);
          expect(out.endsWith("---\nBody\n")).toBe(true);
        },
      ),
      { numRuns: 300, seed: 20261122 },
    );
  });

  it("keeps the block, empty, when the words under it start as a block does: they stay words", () => {
    const was = "Keep\n";
    for (const words of ["---\n名: 茶\n---\nKeep\n", "---\n名: 茶\n", "\uFEFF---\nid: b\n---\n"])
      expect(propertiesBack(`---\nagent: 1\n---\n${words}`, was, [claim("agent")])).toBe(
        `---\n---\n${words}`,
      );
    expect(propertiesBack("---\nagent: 1\n---\nKeep\n", was, [claim("agent")])).toBe(was);
  });

  it("keeps the opening line as it was written, spaces after its dashes too", () => {
    const now = "\uFEFF--- \t\nagent: 1\nid: a\n---\nKeep\n";
    expect(propertiesBack(now, "---\nid: a\n---\nKeep\n", [claim("agent")])).toBe(
      "\uFEFF--- \t\nid: a\n---\nKeep\n",
    );
  });
});
