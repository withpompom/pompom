// A note's outside links, as the server checks an address the Dock app's window was asked to open
// from a click in the note's text (docs/dock-step3-plan.md, 3.2, after Codex's review).
import { expect, test } from "vitest";
import { outsideAddress, textHasOutsideLink } from "./outside-link.ts";

const NOTE = [
  "# Reading",
  "A [paper](https://example.com/a?b=1) and [wiki](https://en.wikipedia.org/wiki/Moon_(disambiguation)).",
  "Bare: https://example.org/x, and **https://bold.example/y**.",
  "Mail <mailto:me@example.net> and www.plain.example/z.",
  "[ref]: https://ref.example/r 'Title'",
  "中文链接：https://例子.example/路径。",
].join("\n");

test("each kind of outside link in a note is found by its parsed address", () => {
  for (const url of [
    "https://example.com/a?b=1",
    "https://en.wikipedia.org/wiki/Moon_(disambiguation)",
    "https://example.org/x",
    "https://bold.example/y",
    "mailto:me@example.net",
    // A bare www. address is http, as GFM (and so the editor) reads it.
    "http://www.plain.example/z",
    "https://ref.example/r",
    // Core links a domain of Chinese characters written bare; the editor's parser does not.
    new URL("https://例子.example/路径").href,
  ])
    expect(textHasOutsideLink(NOTE, url), url).toBe(true);
});

test("an address the note does not hold is refused, however close", () => {
  for (const url of [
    "https://example.com/a",
    "https://example.com/a?b=2",
    "https://evil.example/",
    "https://example.org/x/more",
    "http://example.org/x",
    // The full stop after it is not part of it (address-end.ts).
    new URL("https://例子.example/路径。").href,
    "file:///etc/passwd",
    "javascript:alert(1)",
    "",
  ])
    expect(textHasOutsideLink(NOTE, url), url).toBe(false);
  expect(textHasOutsideLink("", "https://example.com/")).toBe(false);
});

test("the addresses read as the editor reads them", () => {
  expect(outsideAddress("//x.example/a")).toBe("https://x.example/a");
  expect(outsideAddress("www.x.example")).toBe("https://www.x.example/");
  expect(outsideAddress("ftp://x.example")).toBeNull();
  expect(outsideAddress("x.example")).toBeNull();
});

// Codex xhigh and Claude review (19 November 2026): an address is a link's destination as core's
// parse reads it, never a piece of the text around it.
test("a link's address is its destination, whatever text follows it, and nothing in code counts", () => {
  const text = [
    "见[论文](https://example.com/p)里说，又见[书](https://example.com/q)、[乐](https://example.com/r)）。",
    "[x](https://example.com/a!) and [y](https://example.com/b'c) and [z](ftp://evil.example/)",
    "```",
    "https://code.example/in-fence",
    "```",
    "Inline `https://code.example/inline` too.",
  ].join("\n");
  for (const url of [
    "https://example.com/p",
    "https://example.com/q",
    "https://example.com/r",
    "https://example.com/a!",
    "https://example.com/b'c",
  ])
    expect(textHasOutsideLink(text, url), url).toBe(true);
  for (const url of [
    "https://example.com/p)%E9%87%8C%E8%AF%B4",
    "https://example.com/a",
    "https://example.com/b",
    "https://evil.example/",
    "https://code.example/in-fence",
    "https://code.example/inline",
  ])
    expect(textHasOutsideLink(text, url), url).toBe(false);
});

test("only an address already in the form the editor opens is approved", () => {
  const text = "[a](https://good.example/@evil.example/) [b](https://Example.com:443/x)";
  expect(textHasOutsideLink(text, "https://good.example/@evil.example/")).toBe(true);
  expect(textHasOutsideLink(text, "https://good.example\\@evil.example/")).toBe(false);
  expect(textHasOutsideLink(text, "https://example.com/x")).toBe(true);
  expect(textHasOutsideLink(text, "https://Example.com:443/x")).toBe(false);
});

test("a long run of punctuation is read once, quickly", () => {
  const text = `https://example.com/a${"!".repeat(200_000)}`;
  const start = performance.now();
  expect(textHasOutsideLink(text, "https://example.com/b")).toBe(false);
  expect(performance.now() - start).toBeLessThan(5_000);
});

// Codex recheck (19 November 2026): the address is the href the render gives the editor.
test("an address is read as the render gives it to the editor", () => {
  const text = [
    "[enc](https://example.com/a[b]) [path](www.example.org) [ref][r] [p](//a.example/x)",
    "![pic](//pics.example/p.png)",
    "",
    "[r]: https://first.example/",
    "[r]: https://second.example/",
  ].join("\n");
  expect(textHasOutsideLink(text, "https://example.com/a%5Bb%5D")).toBe(true);
  expect(textHasOutsideLink(text, "https://example.com/a[b]")).toBe(false);
  // A path as the render takes it, not an address.
  expect(textHasOutsideLink(text, "https://www.example.org/")).toBe(false);
  // Only the definition a reference uses.
  expect(textHasOutsideLink(text, "https://first.example/")).toBe(true);
  expect(textHasOutsideLink(text, "https://second.example/")).toBe(false);
  // `//` is https for a picture only.
  expect(textHasOutsideLink(text, "https://pics.example/p.png")).toBe(true);
  expect(textHasOutsideLink(text, "https://a.example/x")).toBe(false);
});

// Codex's last recheck: a footnote's definition drawn in place keeps its link; HTML the render's
// sanitiser drops gives no address.
test("a footnote's link counts, and HTML the render drops does not", () => {
  const text =
    '[^f]: [Open](https://foot.example/)\n\n<noscript><a href="https://hidden.example/">x</a></noscript>\n';
  expect(textHasOutsideLink(text, "https://foot.example/")).toBe(true);
  expect(textHasOutsideLink(text, "https://hidden.example/")).toBe(false);
});
