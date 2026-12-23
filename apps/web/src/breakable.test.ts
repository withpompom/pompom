import { describe, expect, it } from "vitest";
import { namePieces } from "./breakable.tsx";

describe("a long name breaks after its underscores", () => {
  it("each piece ends after an underscore run, and the pieces give the name back", () => {
    for (const name of [
      "VibeCoder_Series_Style_DNA_Merged_v1_1",
      "a__b",
      "_lead",
      "trail_",
      "no underscores",
      "软体_抓手",
    ]) {
      const pieces = namePieces(name);
      expect(pieces.join("")).toBe(name);
      for (const p of pieces.slice(0, -1)) expect(p.endsWith("_")).toBe(true);
    }
    expect(namePieces("VibeCoder_Series_v1")).toEqual(["VibeCoder_", "Series_", "v1"]);
    expect(namePieces("a__b")).toEqual(["a__", "b"]);
  });
});
