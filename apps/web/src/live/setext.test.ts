import { describe, expect, it } from "vitest";
import { loneDashLine } from "./setext.ts";

describe("a lone - under words is no underline (15 October 2026; list writing 3.1)", () => {
  it("counts a lone dash after quote marks or an item's own indent", () => {
    for (const line of ["-", " - ", "   -", "\t- ", "  -  ", "> -", ">   - ", "> > -", "-\r"])
      expect(loneDashLine(line), JSON.stringify(line)).toBe(true);
  });
  it("leaves real underlines and other lines alone", () => {
    for (const line of ["--", "---", "> --", "=", "- a", "", "> "])
      expect(loneDashLine(line), JSON.stringify(line)).toBe(false);
  });
});
