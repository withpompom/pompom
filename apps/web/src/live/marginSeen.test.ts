import { describe, expect, it } from "vitest";
import { readSeen, seenAfter } from "./margin";

describe("what was looked at of a note's agent changes", () => {
  it("a card opened is added to what is kept, never in place of it", () => {
    const one = seenAfter(readSeen(null), ["a"], "tip1");
    expect(one).toEqual({ properties: "tip1", ids: ["a"] });
    expect(seenAfter(one, ["b"], "tip2")).toEqual({ properties: "tip2", ids: ["a", "b"] });
    expect(seenAfter(one, ["b"], null)).toEqual({ properties: "tip1", ids: ["a", "b"] });
  });
  it("reads the record of before, a checkpoint alone, and nothing from a spoilt one", () => {
    expect(readSeen("4292f3035")).toEqual({
      tip: "4292f3035",
      properties: "4292f3035",
      ids: [],
    });
    expect(readSeen(JSON.stringify({ tip: "t", ids: ["a", 3] }))).toEqual({ tip: "t", ids: ["a"] });
    expect(readSeen("{not")).toEqual({ ids: [] });
  });
  it("keeps the newest 500", () => {
    const ids = Array.from({ length: 500 }, (_, i) => `${i}`);
    const kept = seenAfter({ ids }, ["new"], "t").ids;
    expect(kept).toHaveLength(500);
    expect(kept.at(-1)).toBe("new");
  });
});
