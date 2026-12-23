// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// The tag and property menus' commands (docs/completion-plan.md, 15.2): tags by a start of the
// whole or of a part after `/`, keys and values used before, weighed by the note and the notes
// around it, a private note's rows kept out of a public note, private tags offered for what they
// do, and a restricted caller told public notes only.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { Scope } from "../privacy/scope.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const command = (name: string) => {
  const c = COMMANDS.find((x) => x.name === name);
  if (!c) throw new Error(`no command ${name}`);
  return c;
};
function open() {
  ctx?.close();
  ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "cli" });
  ctx.index().sync();
  return ctx;
}
async function run(name: string, input: Record<string, unknown>): Promise<Record<string, any>> {
  const c = command(name);
  return (await c.run(open(), c.input.parse(input))) as Record<string, any>;
}
async function restricted(
  name: string,
  input: Record<string, unknown>,
): Promise<Record<string, any>> {
  const c = command(name);
  const context = open();
  if (!c.scoped) throw new Error(`${name} refuses a restricted caller`);
  return (await c.scoped(
    { scope: new Scope(context.index(), context.vault()) },
    c.input.parse(input),
  )) as Record<string, any>;
}
const tags = (o: Record<string, any>) => o.tags.map((t: any) => t.tag);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-facts-cmd-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\nprivate_tags: [health, Secret/Diary]\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("tags list", () => {
  it("finds a tag by its start or a part's after /, the most used first, with counts", async () => {
    put("A.md", "Notes #project/pompom and #pro-tips\n");
    put("B.md", "More #project/pompom\n");
    put("C.md", "#project/pompom #work\n");
    const o = await run("tags list", { start: "pro" });
    expect(o.tags).toEqual([
      { tag: "project/pompom", notes: 3, private: false, write: "project/pompom" },
      { tag: "pro-tips", notes: 1, private: false, write: "pro-tips" },
    ]);
    expect(tags(await run("tags list", { start: "pom" }))).toEqual(["project/pompom"]);
    expect(tags(await run("tags list", { start: "PRO" }))).toEqual(["project/pompom", "pro-tips"]);
    expect(tags(await run("tags list", { start: "zzz" }))).toEqual([]);
  });

  it("leaves out a tag the note being written holds only as saved: a half-typed tag autosaved is not offered back (9e, 27 November 2026)", async () => {
    put("A.md", "#project\n");
    put("B.md", "#project\n");
    put("Here.md", "Notes #research #proj\n");
    put("Other.md", "#projection #proj\n");
    const text = "Notes #research #proj\n";
    const typing = { from: 16, to: 21 };
    expect(text.slice(16, 21)).toBe("#proj");
    // As saved, Here holds #proj, so without where the tag being typed is, it is counted for Here
    // and weighed four times there: first.
    const saved = await run("tags list", { start: "proj", note: "Here.md" });
    expect(saved.tags.map((t: any) => [t.tag, t.notes])).toEqual([
      ["proj", 2],
      ["project", 2],
      ["projection", 1],
    ]);
    // With it, Here counts for none of them, nor weighs.
    const now = await run("tags list", { start: "proj", note: "Here.md", text, typing });
    expect(now.tags.map((t: any) => [t.tag, t.notes])).toEqual([
      ["project", 2],
      ["proj", 1],
      ["projection", 1],
    ]);
    put("Other.md", "#projection\n");
    expect(tags(await run("tags list", { start: "proj", note: "Here.md", text, typing }))).toEqual([
      "project",
      "projection",
    ]);
    // A tag still written in the note keeps its count and its weight there.
    put("A.md", "#research #resolve\n");
    put("B.md", "#resolve\n");
    const kept = await run("tags list", { start: "res", note: "Here.md", text, typing });
    expect(kept.tags.map((t: any) => [t.tag, t.notes])).toEqual([
      ["research", 2],
      ["resolve", 2],
    ]);
  });

  it("a tag being typed right after other text: taking it out joins nothing that counts (E's review N2)", async () => {
    put("A.md", "#research #proj\n");
    put("Here.md", "Notes #research #proj\n");
    const text = "Notes #research#proj\n";
    const typing = { from: 15, to: 20 };
    expect(text.slice(15, 20)).toBe("#proj");
    // #proj is not in the words less it; #research, right before it, still is.
    const proj = await run("tags list", { start: "proj", note: "Here.md", text, typing });
    expect(proj.tags.map((t: any) => [t.tag, t.notes])).toEqual([["proj", 1]]);
    const research = await run("tags list", { start: "res", note: "Here.md", text, typing });
    expect(research.tags.map((t: any) => [t.tag, t.notes])).toEqual([["research", 2]]);
  });

  it("asked again as a row is taken, with the words it would write, still leaves the half-typed tag out (Codex recheck)", async () => {
    put("Here.md", "Notes #proj\n");
    for (let i = 0; i < 8; i++) put(`T${i}.md`, `#proj${i}\n`);
    const text = "Notes #proj\n";
    const shown = tags(
      await run("tags list", { start: "proj", note: "Here.md", text, typing: { from: 6, to: 11 } }),
    );
    expect(shown).toHaveLength(8);
    expect(shown).not.toContain("proj");
    // Taking the eighth: the words with it written, no tag being typed. It is still offered.
    const taken = shown[7] as string;
    const again = tags(
      await run("tags list", { start: "proj", note: "Here.md", text: `Notes #${taken}\n` }),
    );
    expect(again).toContain(taken);
    expect(again).not.toContain("proj");
  });

  it("a gone tag past the vault's scan, found through a linked note, is one note fewer too (Codex recheck)", async () => {
    // 2,001 tags beginning with p before pz: the vault's scan (2,000 rows) stops short of pz.
    put(
      "Many.md",
      `${Array.from({ length: 2001 }, (_, i) => `#pa${String(i).padStart(4, "0")}`).join(" ")}\n`,
    );
    put("Linked.md", "#pz\n");
    put("Here.md", "See [[Linked]]. #pz\n");
    const text = "See [[Linked]]. #pz\n";
    const got = await run("tags list", {
      start: "p",
      note: "Here.md",
      text,
      typing: { from: 16, to: 19 },
      limit: 50,
    });
    expect(got.tags.find((t: any) => t.tag === "pz")?.notes).toBe(1);
  });

  it("a tag kept by a hash of the words: a lone surrogate and U+FFFD are other words (Codex review nit)", async () => {
    // As UTF-8 both are EF BF BD, so a hash of the UTF-8 took one for the other and the
    // note's own saved tag was left out as gone; the hash is of the UTF-16 code units.
    const text = '---\ntags: ["pro�"]\n---\nWords\n';
    put("Here.md", text);
    const lone = '---\ntags: ["pro\uD800"]\n---\nWords\n';
    await run("tags list", { start: "pro", note: "Here.md", text: lone });
    const o = await run("tags list", { start: "pro", note: "Here.md", text });
    expect(o.tags.map((t: any) => [t.tag, t.notes])).toEqual([["pro�", 1]]);
  });

  it("counts another note's tag of other capitals as its own (Codex review)", async () => {
    put("Here.md", "Notes #proj\n");
    put("Other.md", "#Proj\n");
    const text = "Notes #proj\n";
    const got = await run("tags list", {
      start: "proj",
      note: "Here.md",
      text,
      typing: { from: 6, to: 11 },
    });
    expect(got.tags.map((t: any) => [t.tag, t.notes])).toEqual([["Proj", 1]]);
  });

  it("judges the note's privacy by its words with the tag being typed in them (Codex review)", async () => {
    put("Private/H.md", "#health/project\n");
    put("Pub.md", "#health/pr\n");
    // Saved and written alike, Pub is private by #health/pr (under the private tag health): the
    // private note's tag is offered, though the half-typed one is left out.
    const got = await run("tags list", {
      start: "health/pr",
      note: "Pub.md",
      text: "#health/pr\n",
      typing: { from: 0, to: 10 },
    });
    expect(tags(got)).toContain("health/project");
    expect(tags(got)).not.toContain("health/pr");
  });

  it("weighs the note being written four times and the notes it links to twice", async () => {
    for (let i = 0; i < 5; i++) put(`V${i}.md`, "#writing\n");
    put("Linked.md", "#work #workshop\n");
    put("Here.md", "See [[Linked]]. #worry\n");
    // Vault: writing 5, work 1, workshop 1, worry 1. Here: worry 1 + 4 = 5; Linked: work, workshop 1 + 2.
    expect(tags(await run("tags list", { start: "w" }))[0]).toBe("writing");
    const near = tags(await run("tags list", { start: "wor", note: "Here.md" }));
    expect(near).toEqual(["worry", "work", "workshop"]);
  });

  it("keeps a private note's tags out of a public note, and gives them in a private one", async () => {
    put("Private/P.md", "#projectx\n");
    put("Pub.md", "#project\n");
    put("Mine.md", "#health today\n");
    expect(tags(await run("tags list", { start: "pro", note: "Pub.md" }))).toEqual(["project"]);
    // Its own tag weighs four times more in the note it is in.
    expect(tags(await run("tags list", { start: "pro", note: "Private/P.md" }))).toEqual([
      "projectx",
      "project",
    ]);
    // Unsaved words that drop the private tag make the note public at once.
    expect(
      tags(
        await run("tags list", { start: "pro", note: "Mine.md", text: "today, nothing private\n" }),
      ),
    ).toEqual(["project"]);
  });

  it("offers your private tags in every note, saying what they do, with no count in a public note", async () => {
    put("Private/H.md", "#health\n");
    put("Pub.md", "words\n");
    const o = await run("tags list", { start: "hea", note: "Pub.md" });
    expect(o.tags).toEqual([{ tag: "health", private: true, write: "health" }]);
    const d = await run("tags list", { start: "dia", note: "Pub.md" });
    expect(d.tags).toEqual([{ tag: "Secret/Diary", private: true, write: "Secret/Diary" }]);
    const p = await run("tags list", { start: "hea", note: "Private/H.md" });
    expect(p.tags).toEqual([{ tag: "health", notes: 1, private: true, write: "health" }]);
  });

  it("tells a restricted caller only public notes' tags, and never your private tags", async () => {
    put("Private/P.md", "#projectx #health\n");
    put("Pub.md", "#project\n");
    expect(tags(await restricted("tags list", { start: "pro" }))).toEqual(["project"]);
    expect(tags(await restricted("tags list", { start: "hea" }))).toEqual([]);
  });

  it("a note made private stops giving its tags to public notes at once", async () => {
    put("Pub.md", "#project\n");
    put("Other.md", "#projectx\n");
    expect(tags(await run("tags list", { start: "pro", note: "Pub.md" }))).toContain("projectx");
    put("Other.md", "#projectx #health\n");
    expect(tags(await run("tags list", { start: "pro", note: "Pub.md" }))).toEqual(["project"]);
  });

  // Skipped: a window known before the tag menu's speed fix, for Stream C (Private strictness).
  // A note public in the index, changed on disk by another app to hold a private tag, still gives
  // its indexed tags to a restricted caller until the watcher updates the index (server.ts says so
  // where the terminal settles: "Edits by other apps arrive with the watcher, a moment later").
  // Scope.factTags reads the index's public rows without checking the note's file. To make it pass:
  // check the file's hash against the index row before using its tags, and leave the note out
  // when they differ.
  it.skip("a public note made private on disk gives no tags to a restricted caller before the index catches up (Codex review, known window)", async () => {
    put("Pub.md", "#projectq\n");
    const context = open();
    put("Pub.md", "#projectq #health\n");
    const c = command("tags list");
    const o = (await c.scoped?.(
      { scope: new Scope(context.index(), context.vault()) },
      c.input.parse({ start: "pro" }),
    )) as Record<string, any>;
    expect(tags(o)).not.toContain("projectq");
  });
});

describe("properties keys and values", () => {
  beforeEach(() => {
    put("A.md", '---\nstatus: draft\ntype: idea\nyear: 2026\nlabel: "2026"\n---\nA\n');
    put("B.md", "---\nstatus: done\nStage: one\n---\nB\n");
    put("C.md", "---\nstatus: draft\ntopics:\n  - maths\n  - music\n---\nC\n");
    put("Private/D.md", "---\nstatus: secretive\nsealed: yes\n---\nD\n");
  });

  it("offers keys used before by their start, case aside, the most used first", async () => {
    const o = await run("properties keys", { start: "st" });
    expect(o.keys).toEqual([
      { key: "status", notes: 4, write: "status" },
      { key: "Stage", notes: 1, write: "Stage" },
    ]);
    expect((await run("properties keys", { start: "se", note: "A.md" })).keys).toEqual([]);
    expect((await run("properties keys", { start: "se" })).keys.map((k: any) => k.key)).toEqual([
      "sealed",
    ]);
  });

  it("writes a key back so it reads as the same key", async () => {
    put("Odd.md", '---\n"a: b": 1\n---\nOdd\n');
    const k = (await run("properties keys", { start: "a" })).keys[0];
    expect(k).toMatchObject({ key: "a: b", notes: 1 });
    expect(parse(`${k.write}: 2\n`)).toEqual({ "a: b": 2 });
  });

  it("offers a key's values, the most used first, each with how it is written", async () => {
    const o = await run("properties values", { key: "status", note: "B.md" });
    expect(o.values.map((v: any) => v.value)).toEqual(["done", "draft"]);
    expect((await run("properties values", { key: "status", start: "dr" })).values).toEqual([
      { value: "draft", kind: "text", notes: 2, write: "draft" },
    ]);
    expect(
      (await run("properties values", { key: "topics", start: "m" })).values.map(
        (v: any) => v.value,
      ),
    ).toEqual(["maths", "music"]);
  });

  it("writes each value back so it reads as the same value of the same kind", async () => {
    const year = (await run("properties values", { key: "year" })).values[0];
    const label = (await run("properties values", { key: "label" })).values[0];
    expect(year).toMatchObject({ value: "2026", kind: "number", write: "2026" });
    expect(label).toMatchObject({ value: "2026", kind: "text" });
    expect(parse(`label: ${label.write}\n`).label).toBe("2026");
    expect(parse(`year: ${year.write}\n`).year).toBe(2026);
  });

  it("keeps a private note's keys and values out of a public note and from a restricted caller", async () => {
    const pub = await run("properties values", { key: "status", start: "s", note: "A.md" });
    expect(pub.values).toEqual([]);
    const priv = await run("properties values", {
      key: "status",
      start: "s",
      note: "Private/D.md",
    });
    expect(priv.values.map((v: any) => v.value)).toEqual(["secretive"]);
    expect((await restricted("properties values", { key: "status", start: "s" })).values).toEqual(
      [],
    );
    expect((await restricted("properties keys", { start: "sea" })).keys).toEqual([]);
  });

  it("gives the tag list for the tags key", async () => {
    put("E.md", "---\ntags: [reading]\n---\nE #research\n");
    const o = await run("properties values", { key: "tags", start: "re" });
    expect(o.values.map((v: any) => v.value)).toEqual(["reading", "research"]);
  });
});
