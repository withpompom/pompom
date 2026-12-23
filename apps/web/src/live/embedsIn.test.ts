// The pictures a picture opens among (Desk, 3 December 2026, after the picture-open review): a
// Markdown picture whose address has a space written as %20 (Notion's exports, many clippings) or a
// title is in the list, as the note's resolved links key it, by its address as written.
import { describe, expect, test } from "vitest";
import { type LiveLinks, picturesIn } from "./livePreview.ts";

/** Resolved links keyed as LiveEditor.tsx keys them: a Markdown link by its address as written. */
const links = (keys: Record<string, string>) =>
  ({ resolve: (t: string) => keys[t] }) as unknown as LiveLinks;

describe("the note's pictures, for the viewer", () => {
  test("a Markdown picture with %20 in its address, or a title, is in the list in its place", () => {
    const text = [
      "![[First.png]]",
      "![](Shot%201.png)",
      '![A title](Shot%202.png "Taken at noon")',
      "![](Plain.png)",
    ].join("\n\n");
    const got = picturesIn(
      text,
      links({
        "First.png": "First.png",
        "Shot%201.png": "Pictures/Shot 1.png",
        "Shot%202.png": "Pictures/Shot 2.png",
        "Plain.png": "Plain.png",
      }),
    ).map((p) => p.path);
    expect(got).toEqual(["First.png", "Pictures/Shot 1.png", "Pictures/Shot 2.png", "Plain.png"]);
  });

  test("a map keyed by the decoded name (the first frame's, before the links arrive) still finds it", () => {
    const got = picturesIn("![](Shot%203.png)", links({ "Shot 3.png": "Shot 3.png" }));
    expect(got.map((p) => p.path)).toEqual(["Shot 3.png"]);
  });
});
