import { markdown } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { dayOf, daysSection, monthLabel, monthNow, monthOf, monthsIn } from "./daysSection.ts";

const state = (doc: string) => {
  const s = EditorState.create({ doc, extensions: [markdown()] });
  // ensureSyntaxTree parses on, but the state keeps the tree it was made with (cut short after
  // 20 ms, which a loaded Mac can hit): one empty update hands it the whole tree.
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s.update({}).state;
};

const NOTE = [
  "---",
  "days_section: Echoes from your daily notes",
  "---",
  "",
  "# Gripper",
  "",
  "### Monday, 3 August 2026",
  "",
  "Not in the section.",
  "",
  "## Echoes from your daily notes",
  "",
  "### Friday, 18 September 2026",
  "",
  "![[Daily/2026-09-18#^a1]]",
  "",
  "![[Daily/2026-09-18#^a2]]",
  "",
  "### Tuesday, 29 September 2026",
  "",
  "![[Daily/2026-09-29#^b1]]",
  "",
  "### Thursday, 1 October 2026",
  "",
  "![[Daily/2026-10-01#^c1]]",
  "",
].join("\n");

describe("the months of an Echoes from your daily notes section", () => {
  it("reads a date heading's month, and none from other words", () => {
    expect(monthOf("Friday, 18 September 2026")).toBe("2026-09");
    expect(monthOf("Thursday, 1 October 2026")).toBe("2026-10");
    expect(monthOf("Notes from September")).toBeNull();
    expect(monthNow(new Date(2026, 0, 31))).toBe("2026-01");
  });

  it("says the month and its count, its year only when not this year", () => {
    expect(monthLabel("2026-10", 6, "2026-11")).toBe("October · 6 entries");
    expect(monthLabel("2026-11", 1, "2026-11")).toBe("November · 1 entry");
    expect(monthLabel("2025-12", 14, "2026-01")).toBe("December 2025 · 14 entries");
  });

  it("reads a date heading's day, and none from other words", () => {
    expect(dayOf("Friday, 18 September 2026")).toBe("2026-09-18");
    expect(dayOf("Thursday, 1 October 2026")).toBe("2026-10-01");
    expect(dayOf("Notes from September")).toBeNull();
  });

  it("groups the section's date headings by month, from the first heading to the last entry", () => {
    const s = state(NOTE);
    const months = monthsIn(s);
    expect(months.map((m) => [m.month, m.entries])).toEqual([
      ["2026-09", 3],
      ["2026-10", 1],
    ]);
    const [sep] = months;
    expect(s.sliceDoc(sep?.from, sep?.to)).toMatch(/^### Friday, 18 September 2026[\s\S]*\^b1]]$/);
  });

  it("ends at a heading of the note's own that follows the section", () => {
    const s = state(`${NOTE}\n## Later\n\n![[Somewhere else]]\n`);
    expect(monthsIn(s).map((m) => m.entries)).toEqual([3, 1]);
  });

  it("finds the months of a section still under its earlier name, by its record", () => {
    const prev = NOTE.replaceAll("Echoes from your daily notes", "From your daily notes");
    expect(monthsIn(state(prev)).map((m) => m.entries)).toEqual([3, 1]);
    // The record names one section; a heading of another of Pompom's names is not it.
    const other = NOTE.replace(
      "days_section: Echoes from your daily notes",
      "days_section: From your days",
    );
    expect(monthsIn(state(other))).toEqual([]);
  });

  it("finds nothing in a note that does not own its section", () => {
    expect(
      monthsIn(state(NOTE.replace("days_section: Echoes from your daily notes", "kind: note"))),
    ).toEqual([]);
    expect(
      monthsIn(state(NOTE.replace("## Echoes from your daily notes", "## From my days"))),
    ).toEqual([]);
  });
});

describe("a place after the section (docs/where-it-belongs-plan.md, 9b item 1)", () => {
  const clock = () => new Date(2026, 9, 2);
  const at = (doc: string) => {
    const s = EditorState.create({
      doc,
      extensions: [markdown(), daysSection("Gripper.md", clock)],
    });
    ensureSyntaxTree(s, s.doc.length, 5000);
    return s.update({}).state;
  };
  const writing = NOTE.indexOf("Not in the section.") + "Not in the section.".length;

  it("is the end of the note's own words before the section: from the end of the note and a line below the last entry", () => {
    const s = at(NOTE);
    expect(s.update({ selection: { anchor: s.doc.length } }).state.selection.main.head).toBe(
      writing,
    );
    const s2 = at(`${NOTE}\n\n`);
    expect(s2.update({ selection: { anchor: s2.doc.length - 1 } }).state.selection.main.head).toBe(
      writing,
    );
    // A key down from the last words stays there; a click below the last entry goes up to them.
    const last = s.update({ selection: { anchor: writing } }).state;
    expect(
      last.update({ selection: { anchor: writing + 2 }, userEvent: "select" }).state.selection.main
        .head,
    ).toBe(writing);
    expect(
      last.update({ selection: { anchor: NOTE.length - 1 }, userEvent: "select.pointer" }).state
        .selection.main.head,
    ).toBe(writing);
    // The file is not changed for it.
    expect(s.update({ selection: { anchor: s.doc.length } }).state.doc.toString()).toBe(NOTE);
  });

  it("is never in the section, and leaves a selection, words after the section and a note without one", () => {
    const s = at(NOTE);
    const inEntry = NOTE.indexOf("^c1]]");
    // The section is read-only: no caret in it (29 November 2026).
    expect(s.update({ selection: { anchor: inEntry } }).state.selection.main.head).toBe(writing);
    const sel = s.update({ selection: { anchor: 0, head: s.doc.length } }).state.selection.main;
    expect([sel.anchor, sel.head]).toEqual([0, s.doc.length]);
    const later = `${NOTE}\n## Later\n\nMine.\n`;
    const s3 = at(later);
    expect(s3.update({ selection: { anchor: later.length } }).state.selection.main.head).toBe(
      later.length,
    );
    // With no words of the note's own: the blank line after its properties.
    const bare = NOTE.slice(0, NOTE.indexOf("# Gripper")) + NOTE.slice(NOTE.indexOf("## Echoes"));
    const s5 = at(bare);
    expect(s5.update({ selection: { anchor: bare.length } }).state.selection.main.head).toBe(
      bare.indexOf("---\n\n") + 4,
    );
    const notOurs = NOTE.replace("days_section: Echoes from your daily notes", "kind: note");
    const s4 = at(notOurs);
    expect(s4.update({ selection: { anchor: notOurs.length } }).state.selection.main.head).toBe(
      notOurs.length,
    );
  });
});
