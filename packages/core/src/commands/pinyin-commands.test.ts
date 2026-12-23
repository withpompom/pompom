// Chinese names and terms from Pinyin through `spell complete` and `spell pinyin`
// (docs/completion-plan.md, 15.3, step 13).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  const { key: _key, ...rest } = (await c.run(open(), c.input.parse(input))) as Record<string, any>;
  return rest;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-pinyin-cmd-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
  put("叶文洁.md", "她的故事。\n");
  put("A.md", "我读了刘慈欣。刘慈欣很好。\n");
  put("B.md", "刘慈欣的书。\n");
  put("Private/P.md", "红岸基地。红岸。红岸。\n");
  put("Private/Q.md", "红岸又来了。\n");
  put("Notes.md", "今天的笔记。\n");
  put("English.md", "Only English words here.\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("Pinyin in spell complete", () => {
  it("offers a note's name for its initials or full Pinyin, replacing the letters", async () => {
    expect(await run("spell complete", { start: "我见到了ywj", note: "Notes.md" })).toEqual({
      rest: "叶文洁",
      kind: "pinyin",
      replace: 3,
      link: { path: "叶文洁.md", target: "叶文洁", length: 0 },
    });
    const full = await run("spell complete", { start: "about yewenj", note: "Notes.md" });
    expect(full.rest).toBe("叶文洁");
    expect(full.replace).toBe(6);
  });

  it("offers a term of your prose, but not in a note written only in English unless it names a note", async () => {
    expect((await run("spell complete", { start: "读 liucixin", note: "Notes.md" })).rest).toBe(
      "刘慈欣",
    );
    expect(await run("spell complete", { start: "I read liucixin", note: "English.md" })).toEqual(
      {},
    );
    expect((await run("spell complete", { start: "I met ywj", note: "English.md" })).rest).toBe(
      "叶文洁",
    );
  });

  it("keeps private notes' terms out of a public note, and gives them in a private one", async () => {
    expect(await run("spell complete", { start: "看 hongan", note: "Notes.md" })).toEqual({});
    expect((await run("spell complete", { start: "看 hongan", note: "Private/Q.md" })).rest).toBe(
      "红岸",
    );
  });

  it("never turns an English word, or a short word of yours written twice, into Chinese", async () => {
    put("舍得.md", "x\n");
    expect((await run("spell complete", { start: "我 shede", note: "Notes.md" })).rest).toBe(
      "舍得",
    );
    // "shed" is English, though it begins 舍得's Pinyin.
    expect((await run("spell complete", { start: "我 shed", note: "Notes.md" })).kind).not.toBe(
      "pinyin",
    );
    put("C.md", "我们 ywj here and ywj there.\n");
    expect(await run("spell complete", { start: "看 ywj", note: "Notes.md" })).toEqual({});
  });

  it("is off with its switch", async () => {
    put("pompom.yaml", "version: 1\ncomplete_pinyin: off\n");
    expect(await run("spell complete", { start: "我见到了ywj", note: "Notes.md" })).toEqual({});
  });
});

describe("spell pinyin", () => {
  it("links a name only to a note the note's words as they are now may name (review)", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
    put("Private/刘慈欣.md", "他的事。\n");
    put("Diary.md", "#health 今天。\n");
    // Saved private, so a private note's name may be linked.
    expect(await run("spell complete", { start: "今天 liucixin", note: "Diary.md" })).toMatchObject(
      {
        rest: "刘慈欣",
        link: { path: "Private/刘慈欣.md" },
      },
    );
    // Its private tag taken out and not yet saved: the term still, but no link to a private note.
    const now = await run("spell pinyin", {
      start: "今天 liucixin",
      note: "Diary.md",
      text: "今天 liucixin",
    });
    expect(now.rest).toBe("刘慈欣");
    expect(now.link).toBeUndefined();
  });

  it("gives no private term to a private note whose properties, as they are now, cannot be read (Codex r3)", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [diary]\n");
    put("Diary.md", "---\ntags: [diary]\n---\n今天。\n");
    const saved = "---\ntags: [diary]\n---\n看 hongan";
    expect(
      (await run("spell pinyin", { start: "看 hongan", note: "Diary.md", text: saved })).rest,
    ).toBe("红岸");
    const broken = "---\ntags: [diary\n---\n看 hongan";
    expect(
      await run("spell pinyin", { start: "看 hongan", note: "Diary.md", text: broken }),
    ).toEqual({});
  });

  it("answers for the text as it is now, and tells a restricted caller nothing", async () => {
    expect((await run("spell pinyin", { start: "ywj", note: "Notes.md", text: "ywj" })).rest).toBe(
      "叶文洁",
    );
    const c = command("spell pinyin");
    const context = open();
    expect(
      await c.scoped?.(
        { scope: new Scope(context.index(), context.vault()) },
        c.input.parse({ start: "ywj", note: "Notes.md" }),
      ),
    ).toEqual({});
  });
});
