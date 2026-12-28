// Small notes that would make a page of gigabytes (25 December 2026): a wide header with a cell a
// line under it, each line filled up with empty cells. No word is hidden by the cap, and real tables
// are drawn as before.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { drawnFiles, type RenderEnvironment, renderedHrefs, renderNote } from "./render.ts";

const env: RenderEnvironment = {
  resolve: (l) => ({ status: "ok", to: `${l.target}.md` }),
  read: () => undefined,
  noteHref: (p) => `/note/${p}`,
  fileHref: (p) => `/file/${p}`,
  tagHref: (t) => `/tag/${t}`,
  mermaid: "code",
};
const count = (html: string, what: RegExp) => html.match(what)?.length ?? 0;
const wide = (columns: number, rows: string) =>
  `${"|a".repeat(columns)}|\n${"|-".repeat(columns)}|\n${rows}`;

test("a wide table of short rows keeps every cell written, and leaves out only empty ones", () => {
  // 5 KB: 1,600 lines of 800 columns were 1,280,000 cells.
  const rows = Array.from({ length: 1_600 }, (_, i) => `r${i} | s${i}\n`).join("");
  for (const e of [env, { ...env, editable: true }]) {
    const r = renderNote("Wide.md", wide(800, rows), e);
    expect(r.warnings).toEqual([]);
    expect(count(r.html, /<th\b/g)).toBe(800);
    for (const i of [0, 1, 62, 63, 800, 1_599]) {
      expect(r.html).toMatch(new RegExp(`>\\s*r${i}</td>`));
      expect(r.html).toMatch(new RegExp(`>\\s*s${i}</td>`));
    }
    expect(count(r.html, />r\d+<\/td>/g)).toBe(1_600);
    expect(count(r.html, />s\d+<\/td>/g)).toBe(1_600);
    expect(count(r.html, /<td\b/g)).toBeLessThan(205_000);
  }
  // The files its cells show are found as before.
  const shown = wide(800, `${rows}![p][p]\n\n[p]: far.png\n`);
  expect(drawnFiles("Wide.md", shown).map((s) => s.target)).toContain("far.png");
}, 60_000);

test("a real table with cells missing is filled up as before, however long", () => {
  const r = renderNote("Long.md", wide(10, "|x|y|\n".repeat(10_000)), env);
  expect(count(r.html, /<td\b/g)).toBe(100_000);
}, 60_000);

test("a cell with raw HTML left open never hides the rows after it, nor the files they show", () => {
  // The parser closes it at the next cell, so the cells a short row is filled up with matter.
  const small = '|Item|Scan|\n|-|-|\n|the <template> tag|\n|knee|<img src="../one.png">|\n';
  expect(drawnFiles("Private/N.md", small).map((s) => s.target)).toEqual(["../one.png"]);
  expect(renderedHrefs(small).map((s) => s.href)).toEqual(["../one.png"]);
  const root = mkdtempSync(join(tmpdir(), "draw-caps-"));
  mkdirSync(join(root, "vault", "Private"), { recursive: true });
  writeFileSync(join(root, "vault", "one.png"), "x");
  writeFileSync(join(root, "vault", "Private", "N.md"), small);
  const index = new SearchIndex(new Vault(join(root, "vault")), join(root, "cache"));
  index.sync();
  expect(index.attachmentPrivacy("one.png")).toBe("private");
  index.close();
  rmSync(root, { recursive: true, force: true });
  // Past the allowance too: with none left, then once a wide table has spent it.
  const after = (open: string) =>
    `| A | B | C |\n|-|-|-|\n|${open}\nFIRST <a href="a.pdf">a</a>\nLAST|c\n`;
  for (const open of ["<template>", "<script>", "<iframe>", "<style>", "<textarea>"]) {
    const html = renderNote("N.md", after(open), { ...env, emptyCells: { left: 0 } }).html;
    expect(html, open).toContain("FIRST");
    expect(html, open).toContain("LAST");
  }
  const text = `${wide(800, "|x|\n".repeat(300))}\n${after("<template>")}`;
  expect(drawnFiles("N.md", text).map((s) => s.target)).toEqual(["a.pdf"]);
}, 60_000);
