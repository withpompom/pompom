// The tag menu asks again as each letter of a tag is typed, with the note's words, unsaved changes
// and all (E's review of a-tag-own, N1: two whole parses per ask, about half a second each on a
// 100 KB note on a busy Mac). The words are read once per tag being typed, not once per ask: the
// note's tags less the one being typed are the same for every ask while it is typed, and a note
// that is not private as saved needs no reading of its words for privacy at all.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ words: 0 }));
vi.mock("../markdown/parse.ts", async (original) => {
  const real = await original<typeof import("../markdown/parse.ts")>();
  const counted =
    <A extends unknown[], R>(f: (...a: A) => R) =>
    (...a: A): R => {
      if (String(a[1]).includes("WORDS-BEING-WRITTEN")) reads.words++;
      return f(...a);
    };
  return {
    ...real,
    parseNote: counted(real.parseNote),
    parseNoteAlone: counted(real.parseNoteAlone),
  };
});

const { COMMANDS } = await import("./all.ts");
const { Context } = await import("./context.ts");

let dir: string;
let vault: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-facts-parse-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\nprivate_tags: [health]\n");
  writeFileSync(join(vault, "A.md"), "#project\n");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Types `#pro`, `#proj`, `#proje` after the words, asking the menu each time; how often the words were read. */
async function typeTag(saved: string): Promise<{ reads: number; tags: string[][] }> {
  writeFileSync(join(vault, "Here.md"), saved);
  const ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "cli" });
  ctx.index().sync();
  const c = COMMANDS.find((x) => x.name === "tags list");
  if (!c) throw new Error("no tags list");
  const words = saved.replace(/ #proje\n$/, "");
  reads.words = 0;
  const tags: string[][] = [];
  for (const typed of ["#pro", "#proj", "#proje"]) {
    const text = `${words} ${typed}\n`;
    const from = words.length + 1;
    const o = (await c.run(
      ctx,
      c.input.parse({
        start: typed.slice(1),
        note: "Here.md",
        text,
        typing: { from, to: from + typed.length },
      }),
    )) as { tags: { tag: string }[] };
    tags.push(o.tags.map((t) => t.tag));
  }
  ctx.close();
  return { reads: reads.words, tags };
}

describe("tags list reads the note's words once per tag being typed", () => {
  it("in a public note: once, for the tags gone from it, and none for privacy", async () => {
    // Saved half typed: #proje is in the saved copy and goes on from each start, so on every ask
    // the words are needed for what is gone; they are the same each time.
    const r = await typeTag("WORDS-BEING-WRITTEN and more words #research #proje\n");
    expect(r.tags[0]).toEqual(["project"]);
    expect(r.reads).toBe(1);
  });

  it("in a private note: the words are still judged on every ask, the gone tags read once", async () => {
    const r = await typeTag("WORDS-BEING-WRITTEN #health #proje\n");
    // One read of the words less the tag, and one per ask for privacy (cached when asked again).
    expect(r.reads).toBe(4);
    expect(r.tags[0]).toContain("project");
  });
});
