import { expect, test } from "vitest";
import { withoutRacedRenders } from "./raced-render.ts";

const status = (note: string) => `status 404: http://127.0.0.1:1/api/render for ${note}`;
const line =
  "console: Failed to load resource: the server responded with a status of 404 (Not Found)";

test("one raced render of the path a note left is let pass, with its console line, and no more", () => {
  const left = ["Shelf/A note.md"];
  expect(withoutRacedRenders([status("Shelf/A note.md"), line], left)).toEqual([]);
  // A second one, another note's, or another question's still fails.
  const twice = [status("Shelf/A note.md"), line, status("Shelf/A note.md"), line];
  expect(withoutRacedRenders(twice, left)).toEqual([status("Shelf/A note.md"), line]);
  const other = [status("Other.md"), line];
  expect(withoutRacedRenders(other, left)).toEqual(other);
  const links = ["status 404: http://127.0.0.1:1/api/links", line];
  expect(withoutRacedRenders(links, left)).toEqual(links);
  expect(withoutRacedRenders(["error: broken"], left)).toEqual(["error: broken"]);
});
