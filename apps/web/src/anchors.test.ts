import { describe, expect, it } from "vitest";
import { findAnchorBlock } from "./anchors.ts";

// A note's render map, as core gives it: headings with their words and ids, a raw HTML block with
// the headings it holds, a block with an id.
const blocks = [
  { kind: "heading", from: 0, to: 9, depth: 1, text: "Note", id: "h-note" },
  {
    kind: "html",
    from: 11,
    to: 60,
    headings: [
      { depth: 2, text: "First", id: "h-first" },
      { depth: 2, text: "Details", id: "h-details" },
    ],
  },
  { kind: "heading", from: 62, to: 72, depth: 2, text: "Part two", id: "h-part-two" },
  { kind: "heading", from: 74, to: 85, depth: 3, text: "Details", id: "h-details-1" },
  { kind: "paragraph", from: 87, to: 110, id: "b-tail" },
];
const at = (anchor: string) => findAnchorBlock(blocks, anchor)?.from;

describe("an anchor in the render map lands where Reading lands it", () => {
  it("by the full heading path, the first heading in the note's order, HTML ones included", () => {
    expect(at("Details")).toBe(11);
    expect(at("Part two#Details")).toBe(74);
    expect(at("Note#Part two#Details")).toBe(74);
    expect(at("part  TWO")).toBe(62);
    expect(at("Nowhere")).toBeUndefined();
  });
  it("by block id and by the ids Reading's page has", () => {
    expect(at("^tail")).toBe(87);
    expect(at("^none")).toBeUndefined();
    expect(at("h-details-1")).toBe(74);
    expect(at("h-first")).toBe(11);
    expect(at("b-tail")).toBe(87);
  });
});
