import { describe, expect, test } from "vitest";
import type { ResolvedLink } from "../links/resolve.ts";
import { drawnFiles, type RenderEnvironment, renderNote } from "../render/render.ts";
import { parseNote } from "./parse.ts";

// The Private rule counts a note among those that show a file only where the screen really draws
// it (hunt P). The index counts a note's Markdown links and what drawnFiles finds; this holds both
// to the page the app draws: for each way of writing a picture or a link, the note counts as
// showing the file exactly when its rendered page reaches the file.
const FILE = "Attachments/secret.png";
const decode = (t: string) => {
  try {
    return decodeURIComponent(t);
  } catch {
    return t;
  }
};
const env: RenderEnvironment = {
  resolve: (l): ResolvedLink =>
    decode(l.target) === FILE
      ? { ...l, to: FILE, status: "ok" }
      : { ...l, to: null, status: "broken" },
  read: () => undefined,
  noteHref: (p) => `/note/${encodeURIComponent(p)}`,
  fileHref: (p) => `/file/${encodeURIComponent(p)}`,
  tagHref: (t) => `/tag/${encodeURIComponent(t)}`,
  mermaid: "code",
  asNote: true,
  editable: true,
};
// As the editor draws the note: the page's HTML and each block drawn on its own.
const drawn = (text: string) =>
  ((r) => [r.html, ...(r.blocks ?? []).map((b) => b.html ?? "")].join("\n"))(
    renderNote("Note.md", text, env),
  ).includes(`/file/${encodeURIComponent(FILE)}`);
const shown = (text: string) =>
  parseNote("Note.md", text).links.some(
    (l) => l.source === "markdown" && decode(l.target) === FILE,
  ) || drawnFiles("Note.md", text).some((s) => decode(s.target) === FILE);

const WAYS = [
  `<img src="${FILE}">`,
  `<a href="${FILE}">open</a>`,
  `<!-- <img src="${FILE}"> -->`,
  `<title><img src="${FILE}"></title>`,
  `<object><img src="${FILE}"></object>`,
  `<form><a href="${FILE}">open</a></form>`,
  `<applet><img src="${FILE}"></applet>`,
  `<iframe><img src="${FILE}"></iframe>`,
  `<noscript><img src="${FILE}"></noscript>`,
  `<template><img src="${FILE}"></template>`,
  `<script>"<img src='${FILE}'>"</script>`,
  `<style>a{background:url(${FILE})}</style>`,
  `<div data-src="${FILE}">x</div>`,
  `<img alt='src="${FILE}"' src="other.png">`,
  `<pre>&lt;img src="${FILE}"&gt;</pre>`,
  `<img src="${FILE}#part">`,
  `<a href="${FILE}#part">open</a>`,
  `<img src="${FILE}?download">`,
  `<img src="Attachments/secret&#46;png">`,
  `<img src="Attachments/secret%2Epng">`,
  `![x][r]\n\n[r]: ${FILE}`,
  `[x][r]\n\n[r]: ${FILE}`,
  `[unused]: ${FILE}`,
  `![x][ref]\n\n[ref]: other.png\n[REF]: ${FILE}`,
  `![x][r]\n\n[r]: ${FILE}#part`,
  `\`<img src="${FILE}">\``,
  // Codex's third look: code inside a title ends it, a footnote is drawn in place, an unclosed
  // tag is closed where its block ends, and no attribute the note writes is Pompom's own mark.
  `<title>\`x\`<img src="${FILE}"></title>`,
  `Text[^n]\n\n[^n]: <img src="${FILE}">`,
  `<select>\n\n<img src="${FILE}">`,
  `<img data-pompom-markdown="yes" src="${FILE}">`,
  `![x](${FILE})`,
  `[x](${FILE})`,
  // Codex's fourth look: a callout title of only a picture becomes "Note"; a block the whole
  // note's HTML swallows is drawn on its own in the editor.
  `> [!note] <img src="${FILE}">`,
  `<select>\n\n<img src="${FILE}">\n\n</select>`,
  // Codex's fifth look: a callout title of only a picture by reference, and pictures inside code
  // that maths or code colour then replace.
  `> [!note] ![x][r]\n\n[r]: ${FILE}`,
  `<pre><code class="language-math">x<img src="${FILE}"></code></pre>`,
  `<pre><code class="language-js">const x = 1;<img src="${FILE}"></code></pre>`,
  `<a href="${FILE}?download">open</a>`,
];

describe("what a note shows is what its page draws (review of hunt P)", () => {
  for (const way of WAYS)
    for (const [where, text] of [
      ["alone", way],
      ["in a sentence", `Before ${way} after.`],
    ] as const)
      test(`${where}: ${JSON.stringify(way)}`, () => {
        expect(shown(text)).toBe(drawn(text));
      });
});
