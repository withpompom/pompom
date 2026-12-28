import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { iconEdit, iconIn, inLines } from "./noteIcon.ts";

const apply = (text: string, icon: string | null) => {
  const c = iconEdit(text, icon);
  return c ? text.slice(0, c.from) + c.insert + text.slice(c.to) : null;
};

describe("a note's icon, written in the open editor (docs/emoji-plan.md, section 6)", () => {
  it("adds a properties block when the note has none, after a BOM, with the note's line breaks", () => {
    expect(apply("# Plans\n", "🚀")).toBe("---\nicon: 🚀\n---\n# Plans\n");
    expect(apply("﻿Words\r\nMore\r\n", "🚀")).toBe("﻿---\r\nicon: 🚀\r\n---\r\nWords\r\nMore\r\n");
    expect(apply("", "🚀")).toBe("---\nicon: 🚀\n---\n");
  });
  it("adds the line as the block's last, keeping every other byte", () => {
    expect(apply("---\ntags: [a]\nicon2: x\n---\nText", "🚀")).toBe(
      "---\ntags: [a]\nicon2: x\nicon: 🚀\n---\nText",
    );
    expect(apply("---\r\ntags: a\r\n---\r\nText", "🚀")).toBe(
      "---\r\ntags: a\r\nicon: 🚀\r\n---\r\nText",
    );
  });
  it("changes an icon already set, quoted or not, and leaves the same one alone", () => {
    expect(apply("---\nicon: 📝\ntags: a\n---\n", "🚀")).toBe("---\nicon: 🚀\ntags: a\n---\n");
    expect(apply('---\nicon: "📝"\n---\n', "🚀")).toBe("---\nicon: 🚀\n---\n");
    expect(iconEdit("---\nicon: 🚀\n---\n", "🚀")).toBeNull();
    expect(apply("---\r\nicon: 📝\r\n---\r\n", "🚀")).toBe("---\r\nicon: 🚀\r\n---\r\n");
  });
  it("quotes an emoji YAML would read as something else", () => {
    expect(apply("Text", "#️⃣")).toBe('---\nicon: "#️⃣"\n---\nText');
    expect(apply("Text", "*️⃣")).toBe('---\nicon: "*️⃣"\n---\nText');
  });
  it("removes the line and its line break, wherever it is, and nothing when there is none", () => {
    expect(apply("---\nicon: 🚀\ntags: a\n---\nT", null)).toBe("---\ntags: a\n---\nT");
    expect(apply("---\ntags: a\nicon: 🚀\n---\nT", null)).toBe("---\ntags: a\n---\nT");
    expect(apply("---\r\ntags: a\r\nicon: 🚀\r\n---\r\nT", null)).toBe(
      "---\r\ntags: a\r\n---\r\nT",
    );
    // The icon alone in the block: the block goes, so setting and removing leaves the note as it was.
    expect(apply("---\nicon: 🚀\n---\nT", null)).toBe("T");
    expect(apply(apply("# Plans\n", "🚀") as string, null)).toBe("# Plans\n");
    expect(iconEdit("---\ntags: a\n---\nT", null)).toBeNull();
    expect(iconEdit("No block", null)).toBeNull();
  });
  it("reads only a top-level icon line, not one nested or in the text", () => {
    expect(apply("---\nmeta:\n  icon: x\n---\nicon: y", "🚀")).toBe(
      "---\nmeta:\n  icon: x\nicon: 🚀\n---\nicon: y",
    );
  });
  it("a list or block value is replaced or removed whole, a quoted key found, a comment kept (reviews)", () => {
    expect(apply("---\nicon:\n  - x\n  - y\ntags: a\n---\nT", "🚀")).toBe(
      "---\nicon: 🚀\ntags: a\n---\nT",
    );
    expect(apply("---\nicon: |\n  words\n---\nT", "🚀")).toBe("---\nicon: 🚀\n---\nT");
    expect(apply("---\ntags: a\nicon:\n- x\n---\nT", null)).toBe("---\ntags: a\n---\nT");
    expect(apply('---\n"icon": 📝\ntags: [secret]\n---\nBody', "🚀")).toBe(
      "---\nicon: 🚀\ntags: [secret]\n---\nBody",
    );
    expect(apply("---\nicon: 📝 # my pick\n---\nT", "🚀")).toBe("---\nicon: 🚀 # my pick\n---\nT");
    expect(iconIn("---\nicon: 📝 # my pick\n---\nT")).toBe("📝");
  });
  it("leaves a {...} map to be edited by hand, and puts the icon into an empty block", () => {
    expect(iconEdit("---\n{tags: a}\n---\nT", "🚀")).toBeNull();
    expect(apply("---\n---\nT", "🚀")).toBe("---\nicon: 🚀\n---\nT");
  });
  it("finds a fence with spaces after it, takes a block value with a gap whole, and keeps the block when the words start with a fence (Codex recheck)", () => {
    expect(apply("--- \ntags: [secret]\n---\nConfidential", "🚀")).toBe(
      "--- \ntags: [secret]\nicon: 🚀\n---\nConfidential",
    );
    expect(iconIn("--- \nicon: 📝\n---  \nT")).toBe("📝");
    expect(apply("---\nicon: |\n  first\n\n  second\ntags: [secret]\n---\nBody", "🚀")).toBe(
      "---\nicon: 🚀\ntags: [secret]\n---\nBody",
    );
    expect(apply("---\nicon: |\n  first\n\n  second\ntags: [secret]\n---\nBody", null)).toBe(
      "---\ntags: [secret]\n---\nBody",
    );
    expect(apply("---\nicon: 🚀\n---\n---\n#secret\n---\nConfidential", null)).toBe(
      "---\n---\n---\n#secret\n---\nConfidential",
    );
  });

  it("keeps the block, empty, when a byte order mark and a fence follow it: a tag there stays a tag", () => {
    const text = "---\nicon: \u{1F4DD}\n---\n\uFEFF---\n\n#health\n\n---\nWords\n";
    const e = iconEdit(text, null);
    if (!e) throw new Error("no edit");
    expect(text.slice(0, e.from) + e.insert + text.slice(e.to)).toBe(
      "---\n---\n\uFEFF---\n\n#health\n\n---\nWords\n",
    );
  });

  it("takes only the line break before the last line, where a note's breaks are mixed", () => {
    const text = "---\r\ntitle: T\r\ntags: private\nicon: \u{1F4DD}\r\n---\r\nWords";
    const e = iconEdit(text, null);
    if (!e) throw new Error("no edit");
    expect(text.slice(0, e.from) + e.insert + text.slice(e.to)).toBe(
      "---\r\ntitle: T\r\ntags: private\r\n---\r\nWords",
    );
  });

  it("an empty block ends where the parser ends it: a rule under it is words", () => {
    const text = "---\n---\n\nicon: my example\n---\nMore.";
    expect(iconEdit(text, "🌱")).toEqual({ from: 4, to: 4, insert: "icon: 🌱\n" });
  });
  it("keeps a comment under the icon, indented or not, and takes a # that is the value's own word", () => {
    const text = "---\nicon: 📝\n  # keep these words\n标题: 家\n---\nBody";
    expect(apply(text, "🚀")).toBe("---\nicon: 🚀\n  # keep these words\n标题: 家\n---\nBody");
    const cleared = "---\n  # keep these words\n标题: 家\n---\nBody";
    expect(apply(text, null)).toBe(cleared);
    // And the note that comment now starts can still be given an icon.
    expect(apply(cleared, "🚀")).toBe("---\n  # keep these words\n标题: 家\nicon: 🚀\n---\nBody");
    expect(apply("---\nicon:\n  - x\n  # mine\n  - y\n  # kept\na: b\n---\nT", "🚀")).toBe(
      "---\nicon: 🚀\n  # kept\na: b\n---\nT",
    );
    expect(apply("---\nicon: |\n  words\n  # more words\na: b\n---\nT", "🚀")).toBe(
      "---\nicon: 🚀\na: b\n---\nT",
    );
    expect(apply('---\nicon: "one\n  # two"\na: b\n---\nT', "🚀")).toBe(
      "---\nicon: 🚀\na: b\n---\nT",
    );
  });
  it("knows a # that is the value's word in a list, and a comment after quotes that closed", () => {
    expect(apply("---\nicon:\n  - |\n    first\n    # second\na: b\n---\nT", "🚀")).toBe(
      "---\nicon: 🚀\na: b\n---\nT",
    );
    expect(apply('---\nicon:\n  - "one\n    # two"\na: b\n---\nT', "🚀")).toBe(
      "---\nicon: 🚀\na: b\n---\nT",
    );
    // Less far in than the value's own words, it is a comment again (Codex, 19 December 2026).
    expect(apply("---\nicon:\n  - |\n      text\n    # keep\nid: x\n---\nT", "🚀")).toBe(
      "---\nicon: 🚀\n    # keep\nid: x\n---\nT",
    );
    for (const value of ["📝 # old >", "A |"])
      expect(apply(`---\nicon: ${value}\n  # mine\na: b\n---\nT`, "🚀"), value).toContain(
        "\n  # mine\na: b\n---\nT",
      );
    for (const value of ['"one\n  two"', "'it''s\n  two'", "\n  - |\n    first\n  - y"])
      expect(apply(`---\nicon: ${value}\n  # mine\na: b\n---\nT`, "🚀"), value).toBe(
        "---\nicon: 🚀\n  # mine\na: b\n---\nT",
      );
  });
  it("writes a Windows file's own line breaks in the open editor", () => {
    const state = EditorState.create({
      doc: "---\r\nid: a\r\n---\r\nBody",
      extensions: EditorState.lineSeparator.of("\r\n"),
    });
    const change = iconEdit(state.doc.toString(), "🚀");
    if (!change) throw new Error("no edit");
    expect(state.update({ changes: inLines(change) }).state.sliceDoc()).toBe(
      "---\r\nid: a\r\nicon: 🚀\r\n---\r\nBody",
    );
  });
  // Codex and Claude reviews, 19 December 2026.
  it("refuses an icon whose value a tag may refer to, and to leave a comment in another's words", () => {
    const tagged = "---\n  # mine\na: &x garden\nicon: &x health\ntags: [*x]\n---\nT";
    expect(iconEdit(tagged, "🌱")).toBeNull();
    expect(iconEdit(tagged, null)).toBeNull();
    const under = "---\nsummary: |\n  words\nicon: 🌱\n  # keep\n---\nT";
    expect(iconEdit(under, null)).toBeNull();
    expect(apply(under, "🚀")).toBe(under.replace("🌱", "🚀"));
    // Blank lines between change nothing: the comment would still be the summary's words (an outside
    // read, 24 December 2026).
    for (const gap of ["\n", "  \n\n"]) {
      const apart = `---\nsummary: |\n  words\nicon: 🌱\n${gap}  # keep\n---\nT`;
      expect(iconEdit(apart, null)).toBeNull();
      expect(iconEdit(apart.replaceAll("\n", "\r\n"), null)).toBeNull();
      expect(apply(apart, "🚀")).toBe(apart.replace("🌱", "🚀"));
    }
  });
  it("leaves properties indented whole, or nothing closes, to be edited by hand", () => {
    expect(iconEdit("---\n  title: a\n---\nT", "🌱")).toBeNull();
    expect(iconEdit("---\ntags: [health]\nT", "🌱")).toBeNull();
  });
});
