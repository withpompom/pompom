import { describe, expect, it } from "vitest";
import { changesBetween, propertyChanges, propertyWords } from "./property-words.ts";

const note = (props: string) => `---\n${props}\n---\n\n# TCD\n\nWords.\n`;
const said = (a: string, b: string) => propertyWords(propertyChanges(note(a), note(b)));

describe("a change to the properties, in words (docs/history-props-plan.md, section 1)", () => {
  it("names a removed alias, a removed tag and a changed value (TCD case)", () => {
    expect(said("aliases:\n  - Trinity College Dublin\n  - TCD\n", "aliases:\n  - TCD\n")).toBe(
      "removed the alias Trinity College Dublin",
    );
    expect(said("tags: [travel, work]", "tags: [work]")).toBe("removed the tag #travel");
    expect(said("status: draft", "status: done")).toBe("changed status from draft to done");
  });

  it("says removals first, then additions, then changes, joined in plain words", () => {
    expect(said("tags: [a]\ndue: 2026-12-01\nstatus: draft", "tags: [b, c]\nstatus: done")).toBe(
      "removed the tag #a and due, added 2 tags and changed status from draft to done",
    );
    expect(said("tags: [a]", "tags: [a, b]")).toBe("added a tag");
    expect(said("aliases: [x]", "aliases: [x, y]")).toBe("added an alias");
  });

  it("counts equal values, and names a field it does not know by its name", () => {
    expect(changesBetween({ aliases: ["A", "A"] }, { aliases: ["A"] })).toEqual([
      { field: "aliases", kind: "listRemoved", value: "A", count: 1 },
    ]);
    expect(said("people: [Sam, Ana]", "people: [Ana]")).toBe("removed Sam from people");
    expect(said("status: draft", "")).toBe("removed status");
    expect(said("", "status: draft")).toBe("set status to draft");
  });

  it("never takes a field gone and one come with the same value for a rename", () => {
    expect(said("status: draft", "category: draft")).toBe(
      "removed status and set category to draft",
    );
  });

  it("says a change of kind, and cuts a long value", () => {
    expect(said("aliases: [A, B]", "aliases: A")).toBe("changed aliases to a single value");
    expect(said(`summary: ${"x".repeat(60)}`, "summary: y")).toBe(
      `changed summary from ${"x".repeat(39)}… to y`,
    );
  });

  it("says nothing when the properties did not change or cannot be read", () => {
    expect(said("status: draft", "status: draft")).toBe("");
    expect(propertyWords(propertyChanges("No properties.\n", "Still none.\n"))).toBe("");
    // Properties being written, caught by a save part way: nothing was removed (Gemini's review of
    // Q2, 10 December 2026: every property was said to be removed, then added again).
    expect(said("tags: [travel, work]\nstatus: draft", "tags: [travel, work\nstatus: draft")).toBe(
      "",
    );
    expect(said("tags: [travel, work\nstatus: draft", "tags: [travel, work]\nstatus: draft")).toBe(
      "",
    );
  });
});
