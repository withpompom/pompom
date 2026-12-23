import { describe, expect, it } from "vitest";
import { mathsRanges } from "./inlineMaths.ts";

const spans = (text: string) => mathsRanges(text, 0).map(([a, b]) => text.slice(a, b));

describe("where maths is written, so LaTeX's backslashes are never hidden (E's review)", () => {
  it("finds inline maths and $$ blocks, an open one to the block's end", () => {
    expect(spans("Set $\\{x \\mid x > 0\\} + 1$ here")).toEqual(["$\\{x \\mid x > 0\\} + 1$"]);
    expect(spans("$$\na \\\\ b \\, c\n$$")).toEqual(["$$\na \\\\ b \\, c\n$$"]);
    expect(spans("$$\na \\_ b")).toEqual(["$$\na \\_ b"]);
  });
  it("leaves prices and escaped dollars as words", () => {
    expect(spans("$15 and $30 \\[1\\]")).toEqual([]);
    expect(spans("\\$$x")).toEqual([]);
  });
});
