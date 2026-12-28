// No screen that quotes a note away from it shows a repeat's id and date, a notice's bracket or a
// daily note's place (17 December 2026: "🔁 every Monday · m5n6p7 · 2026-12-14" under Backlinks).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { shownWords } from "../tasks/shown-words.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

type Marked = { text: string; highlights: [number, number][] };
type Quote = Marked & { shown?: Marked };
const marks = (q: Marked) => q.highlights.map(([s, e]) => q.text.slice(s, e));

let dir: string;
let ctx: Context;

const CODES = /m5n6p7|k7q2xd|2026-12-14|\(@|🔁|Daily\//;

async function run(name: string, input: Record<string, unknown>) {
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new Error(`no ${name} command`);
  return (await command.run(ctx, command.input.parse(input))) as Record<string, unknown>;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-codes-"));
  const vault = join(dir, "vault");
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), text);
  };
  put("pompom.yaml", "version: 1\n");
  put("Bluebell.md", "# Bluebell\n\nA house.\n");
  put("Daily/2026-12-14.md", "Quiet.\n");
  put(
    "Areas/Home.md",
    "- [ ] Pay rent for [[Bluebell]] [[Daily/2026-12-18]] 🔁 every Monday · m5n6p7 · 2026-12-14 (@2026-12-18 09:00)\n",
  );
  put("Areas/Plain.md", "- [ ] Paint Bluebell 🔁 every Monday · k7q2xd · 2026-12-14\n");
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), now: Date.UTC(2026, 11, 17, 9) });
});
afterEach(() => {
  ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

it("search, and the matches inside a note", async () => {
  for (const query of ["rent", "Monday", "m5n6p7"]) {
    const r = (await run("search", { query })) as {
      results: { path: string; passage: Quote }[];
    };
    const inside = (await run("search", { query, inside: "Areas/Home.md" })) as {
      inside: { matches: Quote[] };
    };
    for (const q of [
      r.results.find((x) => x.path === "Areas/Home.md")?.passage,
      inside.inside.matches[0],
    ]) {
      expect(q?.shown?.text, query).toMatch(/^Pay rent for Bluebell Fri 18 Dec.* ↻ every Monday$/);
      expect(q?.shown && marks(q.shown), query).toEqual(query === "m5n6p7" ? [] : [query]);
      // The note's own words beside them: what is sent and what is marked in the note use those.
      expect(q?.text, query).toContain("m5n6p7 · 2026-12-14");
      expect(q && marks(q), query).toEqual([query]);
    }
  }
});

it("a part of a day's name is marked in the note by its own words", async () => {
  const r = (await run("search", { query: "12-18" })) as { results: { passage: Quote }[] };
  const q = r.results[0]?.passage;
  expect(q && marks(q).join(" ")).toMatch(/12|18/);
  expect(q?.shown && marks(q.shown)).toEqual([expect.stringMatching(/^Fri 18 Dec( 2026)?$/)]);
});

it("Backlinks and unlinked mentions", async () => {
  const r = (await run("links", { note: "Bluebell" })) as {
    backlinks: { text: string }[];
    unlinked: { text: string }[];
  };
  // As written, for agents and guests; the screens clean them with the same reader.
  expect(r.backlinks.map((b) => shownWords(b.text))).toEqual([
    "Pay rent for Bluebell Fri 18 Dec ↻ every Monday",
  ]);
  const links = COMMANDS.find((c) => c.name === "links");
  expect(links?.format?.(r as never)).not.toMatch(CODES);
});

it("a day named only in a repeat's code is no mention of that day", async () => {
  const r = (await run("links", { note: "Daily/2026-12-14" })) as { unlinked: unknown[] };
  expect(r.unlinked).toEqual([]);
});

it("a folder's first lines, and why two notes are linked", async () => {
  const f = (await run("folder view", { path: "Areas" })) as { notes: { firstLine: string }[] };
  expect(f.notes).toHaveLength(2);
  for (const n of f.notes) expect(n.firstLine).not.toMatch(CODES);
  const why = COMMANDS.find((c) => c.name === "graph why");
  const w = why?.format?.((await run("graph why", { a: "Areas/Home", b: "Bluebell" })) as never);
  expect(w).toContain("Pay rent for Bluebell Fri 18 Dec");
  expect(w).not.toMatch(CODES);
});

it("Link never writes inside a repeat's date: only on the words shown, or not at all", async () => {
  const bin = "- [ ] Rent 🔁 every Monday · m5n6p7 · 2026-12-14";
  const put = (path: string, text: string) => writeFileSync(join(dir, "vault", path), text);
  put("Areas/Talk.md", `${bin}\nDiscuss 2026-12-14 again\n`);
  // An indented line's words cannot be linked yet (linkSites): before, Link took the date above it.
  put("Areas/Under.md", `${bin}\n  Discuss 2026-12-14 again\n`);
  ctx.close();
  ctx = new Context({ vault: join(dir, "vault"), cacheDir: join(dir, "cache2") });
  const r = (await run("links", { note: "Daily/2026-12-14" })) as {
    unlinked: { from: string; line?: number }[];
  };
  const of = (path: string) => r.unlinked.filter((u) => u.from === path).map((u) => u.line);
  expect(of("Areas/Talk.md")).toEqual([2]);
  expect(of("Areas/Under.md")).toEqual([undefined]);
});

it("a heading found by search, its daily note said as its day", async () => {
  writeFileSync(join(dir, "vault", "Plan.md"), "# Plan\n\n## Overview [[Daily/2026-12-18]]\n\nx\n");
  ctx.close();
  ctx = new Context({ vault: join(dir, "vault"), cacheDir: join(dir, "cache2") });
  const r = (await run("search", { query: "overview" })) as { results: { passage: Quote }[] };
  const q = r.results[0]?.passage;
  expect((q?.shown ?? q)?.text).toMatch(/^Overview Fri 18 Dec( 2026)?$/);
});

it("the trash, searched from the terminal", async () => {
  await run("note trash", { note: "Areas/Home.md" });
  const r = await run("trash search", { words: "rent" });
  const said = COMMANDS.find((c) => c.name === "trash search")?.format?.(r as never);
  expect(said).toContain("Pay rent for Bluebell Fri 18 Dec");
  expect(said).not.toMatch(CODES);
});
