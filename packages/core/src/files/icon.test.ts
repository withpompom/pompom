import { describe, expect, test } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { editIcon } from "./icon.ts";

describe("editing a note icon", () => {
  test.each(["\n", "\r\n"])("adds properties, keeping the body and %j endings", (eol) => {
    const body = `# Launch${eol}${eol}Words.  ${eol}`;
    expect(editIcon(body, { set: " ❤ " })).toEqual({
      text: `---${eol}icon: "❤"${eol}---${eol}${body}`,
      icon: "❤",
    });
  });
  test.each(["\n", "\r\n"])("changes only the icon with %j endings", (eol) => {
    const head = `---${eol}title:   'Keep this' # exactly${eol}tags: [one,  two]${eol}`;
    const tail = `# next key${eol}odd: { a: 1, b: 'two' }${eol}---${eol}Body  ${eol}`;
    const text = `${head}icon: '🚀' # mine${eol}${tail}`;
    expect(editIcon(text, { set: "👍🏽" }).text).toBe(`${head}icon: "👍🏽" # mine${eol}${tail}`);
    expect(editIcon(text, { clear: true }).text).toBe(head + tail);
    expect(editIcon(text, { set: "🚀" }).text).toBe(text);
  });
  test("adds to an existing or empty block, without rewriting keys or delimiters", () => {
    expect(editIcon("---\nother:  'yes'\n---\nBody", { set: "🚀" }).text).toBe(
      "---\nother:  'yes'\nicon: \"🚀\"\n---\nBody",
    );
    expect(editIcon("---\n---", { set: "🚀" }).text).toBe('---\nicon: "🚀"\n---');
  });
  test("clearing an absent icon changes nothing, including an empty block", () => {
    for (const text of ["Body\n", "---\n---\nBody\n", "---\nx: 1\n---\nBody\n"])
      expect(editIcon(text, { clear: true })).toEqual({ text });
  });
  test.each([
    '"icon": "❤"',
    "icon:",
    "icon: [one, two]",
    "icon: |\n  old words",
    "icon:\n  - one\n  - two",
  ])("replaces or clears %s without touching the following key", (line) => {
    const text = `---\n${line}\n# next\nx:  3\n---\nBody`;
    const set = editIcon(text, { set: "🇮🇪" });
    expect(parseNote("A.md", set.text).icon).toBe("🇮🇪");
    expect(set.text).toContain("\n# next\nx:  3\n---\nBody");
    expect(editIcon(text, { clear: true }).text).toBe("---\n# next\nx:  3\n---\nBody");
  });
  test("refuses invalid input before touching the note", () => {
    for (const value of ["🚀🚀", "rocket", "1", "#", "*", ""])
      expect(() => editIcon("Body", { set: value })).toThrow("An icon is one emoji");
  });
  test("refuses unreadable or shared properties instead of guessing", () => {
    for (const text of [
      "---\nicon: [\n---\n",
      "---\nx: &a 🚀\nicon: *a\n---\n",
      "---\nicon: 🚀\nicon: ❤\n---\n",
      "---\nno closing block",
      "---\n{icon: 🚀, other: 1}\n---\n",
    ])
      expect(() => editIcon(text, { set: "❤" })).toThrow(/by hand/);
  });
});

test("clearing the only property takes the block too, the body byte for byte; set then clear gives the note back", () => {
  expect(editIcon("---\nicon: 🚀\n---\n\nBody  \n", { clear: true }).text).toBe("\nBody  \n");
  const plain = "# Plans\r\n\r\nWords\r\n";
  const set = editIcon(plain, { set: "🚀" }).text;
  expect(set).toBe('---\r\nicon: "🚀"\r\n---\r\n# Plans\r\n\r\nWords\r\n');
  expect(editIcon(set, { clear: true }).text).toBe(plain);
});

test("a byte order mark before the properties is kept, and the icon goes into them (Codex review)", () => {
  const text = "\uFEFF---\ntags: [secret]\n---\nConfidential";
  expect(editIcon(text, { set: "🦷" }).text).toBe(
    '\uFEFF---\ntags: [secret]\nicon: "🦷"\n---\nConfidential',
  );
  expect(editIcon("\uFEFFWords", { set: "🦷" }).text).toBe('\uFEFF---\nicon: "🦷"\n---\nWords');
});

test("clearing the only property keeps the block, empty, when the words start with a fence line (Codex recheck)", () => {
  const text = "---\nicon: 🚀\n---\n---\n#secret\n---\nConfidential";
  expect(editIcon(text, { clear: true }).text).toBe("---\n---\n---\n#secret\n---\nConfidential");
  expect(editIcon("--- \nicon: 🚀\n---\n--- \nWords", { clear: true }).text).toBe(
    "--- \n---\n--- \nWords",
  );
});
