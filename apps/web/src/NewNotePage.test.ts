// A new note's second save (12 December 2026): the id `note new` gave it is kept, in the properties
// the words start with, and never a second block above them, where a private tag would turn into
// words (rule 8).
import { expect, it } from "vitest";
import { idOf, withId } from "./NewNotePage.tsx";

it("finds the id the file was given, and none in one that has none", () => {
  expect(idOf("---\nid: abc\n---\n\nWords.\n")).toBe("abc");
  expect(idOf("\uFEFF--- \r\nid: abc\r\ntags: [health]\r\n---\r\nWords.\r\n")).toBe("abc");
  expect(idOf("---\ntags: [health]\nWords.\n")).toBe("");
});

it.each([
  ["words alone", "Words.\n", "---\nid: abc\n---\n\nWords.\n"],
  ["words after a mark", "\uFEFFWords.\n", "\uFEFF---\nid: abc\n---\n\nWords.\n"],
  [
    "properties",
    "\uFEFF---\ntitle: Second\ntags: [health]\n--- \nWords.\n",
    "\uFEFF---\nid: abc\ntitle: Second\ntags: [health]\n--- \nWords.\n",
  ],
  ["an id of its own", "---\nid: mine\n---\nW.\n", "---\nid: mine\n---\nW.\n"],
  ["properties nothing closes", "---\ntags: [health]\nW.\n", "---\ntags: [health]\nW.\n"],
  ["a map in braces", "---\n{tags: [health]}\n---\nW.\n", "---\n{tags: [health]}\n---\nW.\n"],
])("keeps the id in %s", (_, words, file) => expect(withId("abc", words)).toBe(file));
