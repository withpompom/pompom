import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { propertyKeyText, propertyValueText, type ValueKind } from "./property-value.ts";

/** Written after `key: ` and as a list item, then read back: the same value of the same kind. */
function roundTrip(value: string, kind: ValueKind) {
  const w = propertyValueText(value, kind) as string;
  expect(w).toBeTypeOf("string");
  expect(w).not.toContain("\n");
  const want = kind === "number" ? Number(value) : kind === "bool" ? value === "true" : value;
  expect((parse(`status: ${w}\n`) as { status: unknown }).status).toStrictEqual(want);
  expect((parse(`tags:\n  - ${w}\n  - other\n`) as { tags: unknown[] }).tags).toStrictEqual([
    want,
    "other",
  ]);
  return w;
}

describe("a property's value written back (15.2)", () => {
  it("keeps a plain word plain", () => {
    expect(roundTrip("draft", "text")).toBe("draft");
    expect(roundTrip("In progress", "text")).toBe("In progress");
    expect(roundTrip("中文 mixed 值", "text")).toBe("中文 mixed 值");
  });

  it("quotes text that would read as something else", () => {
    for (const v of [
      "2026",
      "3.5",
      "true",
      "false",
      "yes",
      "no",
      "null",
      "~",
      "a: b",
      "x #y",
      "#tag",
      "[x]",
      "{x}",
      "*ref",
      "&anchor",
      "!tag",
      "- item",
      "-",
      "?",
      "'single'",
      '"double"',
      "@me",
      "`tick`",
      "%x",
      " lead",
      "trail ",
      "a\tb",
      "back\\slash",
      "|",
      ">",
      "emoji 🐹",
    ])
      roundTrip(v, "text");
    expect(roundTrip("2026", "text")).not.toBe("2026");
  });

  it("keeps dates written as text, text", () => {
    expect(roundTrip("2026-11-05", "date")).toBe("2026-11-05");
    roundTrip("2026-11-05T10:00:00Z", "date");
  });

  it("offers nothing that no one line writes back the same", () => {
    expect(propertyValueText("12abc", "number")).toBeUndefined();
  });

  it("writes numbers and truths as they were", () => {
    expect(roundTrip("2026", "number")).toBe("2026");
    expect(roundTrip("3.5", "number")).toBe("3.5");
    expect(roundTrip("true", "bool")).toBe("true");
    expect(roundTrip("false", "bool")).toBe("false");
  });
});

describe("a property's key written back", () => {
  it("is plain when it reads back as itself, quoted otherwise", () => {
    expect(propertyKeyText("status")).toBe("status");
    expect(propertyKeyText("中文 键")).toBe("中文 键");
    for (const k of ["a: b", "#x", "- y", "true", "2026", "[k]", "x #y", '"q"']) {
      const w = propertyKeyText(k) as string;
      expect(w).toBeTypeOf("string");
      expect(parse(`${w}: v\nother: 1\n`)).toEqual({ [k]: "v", other: 1 });
    }
  });
});
