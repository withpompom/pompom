import { describe, expect, it } from "vitest";
import {
  fieldsOf,
  fullWords,
  lineWords,
  type PropertyChange,
  valueWords,
} from "./agentProperties.ts";

const change = (over: Partial<PropertyChange>): PropertyChange => ({
  field: "status",
  kind: "changed",
  by: "agent",
  name: "Codex",
  names: ["Codex"],
  before: "draft",
  after: "done",
  ...over,
});

describe("the agent properties line", () => {
  it("says set for a changed value, with what it was on hover", () => {
    const c = [change({})];
    expect(lineWords(c)).toBe("Codex set status: done");
    expect(fullWords(c)).toBe("status: done, was: draft (Codex)");
  });

  it("names each agent once, in one line", () => {
    const c = [
      change({}),
      change({
        field: "tags",
        name: "Claude",
        names: ["Claude"],
        before: ["a"],
        after: ["a", "review"],
        added: ["review"],
        removed: [],
      }),
      change({ field: "due", kind: "added", before: null, after: "2026-12-01" }),
    ];
    expect(lineWords(c)).toBe(
      "Codex set status: done, added due: 2026-12-01; Claude added tags review",
    );
  });

  it("says took out for a removed field and list values, never the whole old list", () => {
    const c = [
      change({ field: "draft", kind: "removed", before: true, after: null }),
      change({ field: "tags", before: ["x", "y"], after: ["y"], added: [], removed: ["x"] }),
    ];
    expect(lineWords(c)).toBe("Codex took out draft, took out tags x");
    expect(fullWords(c)).toBe("draft taken out, was: true (Codex)\ntags: took out x (Codex)");
  });

  it("names every agent behind one field", () => {
    const c = [change({ names: ["Codex", "Claude", "Gemini"] })];
    expect(lineWords(c)).toBe("Codex, Claude and Gemini set status: done");
  });

  it("keeps Chinese values whole (the screen cuts by width)", () => {
    const long = "这是一个很长的中文属性值，用来检查截断是否按宽度进行";
    expect(lineWords([change({ after: long })])).toBe(`Codex set status: ${long}`);
  });

  it("writes values plainly", () => {
    expect(valueWords(["a", "b"])).toBe("a, b");
    expect(valueWords({ k: 1 })).toBe('{"k":1}');
    expect(valueWords(null)).toBe("");
    expect(fieldsOf([change({}), change({ field: "tags" })])).toEqual(["status", "tags"]);
  });
});
