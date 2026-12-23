// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// Your own abbreviations (docs/completion-plan.md, 15.5): `spell abbreviations` lists them with
// where each is defined; `spell complete` gives the rest of a long form begun and the definition
// after a short form, in its order (a name first, a sequence after); spell check spares a defined
// short form's plural; and a private note's definitions never reach a public note or a restricted
// caller.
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
const listed = (o: Record<string, any>) =>
  o.abbreviations.map((a: any) => `${a.short}=${a.long}`).sort();

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-abbrev-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("spell abbreviations", () => {
  it("lists your abbreviations with where each is defined, by a start of either form", async () => {
    put("A.md", "We train a world model (WM) first.\n");
    put("B.md", "The Department of Energy (DOE) funds it. Again a world model (WM).\n");
    put("C.md", "It is in IT (information technology) and AI (artificial intelligence).\n");
    const o = await run("spell abbreviations", {});
    expect(listed(o)).toEqual([
      "AI=artificial intelligence",
      "DOE=Department of Energy",
      "WM=world model",
    ]);
    const wm = o.abbreviations.find((a: any) => a.short === "WM");
    expect(wm).toMatchObject({ zh: false, uses: 2, defined: 2, notes: ["A.md", "B.md"] });
    expect(listed(await run("spell abbreviations", { start: "wor" }))).toEqual(["WM=world model"]);
    expect(listed(await run("spell abbreviations", { start: "D" }))).toEqual([
      "DOE=Department of Energy",
    ]);
    // The note being written first among where it is defined.
    const near = await run("spell abbreviations", { start: "WM", note: "B.md" });
    expect(near.abbreviations[0].notes).toEqual(["B.md", "A.md"]);
  });

  it("keeps a private note's abbreviations from a public note and from a restricted caller", async () => {
    put("Private/Secret.md", "The quiet harbour plan (QHP) stays.\n");
    put("Public.md", "A world model (WM) here.\n");
    expect(listed(await run("spell abbreviations", {}))).toEqual([
      "QHP=quiet harbour plan",
      "WM=world model",
    ]);
    expect(listed(await run("spell abbreviations", { note: "Public.md" }))).toEqual([
      "WM=world model",
    ]);
    expect(listed(await run("spell abbreviations", { note: "Private/Other.md" }))).toEqual([
      "WM=world model",
    ]);
    put("Private/Other.md", "Mine.\n");
    expect(listed(await run("spell abbreviations", { note: "Private/Other.md" }))).toEqual([
      "QHP=quiet harbour plan",
      "WM=world model",
    ]);
    expect(listed(await restricted("spell abbreviations", {}))).toEqual(["WM=world model"]);
    expect(listed(await restricted("spell abbreviations", { start: "Q" }))).toEqual([]);
  });

  it("tells a restricted caller nothing of a note made private before the index caught up", async () => {
    put("pompom.yaml", "version: 1\nprivate_tags: [secret]\n");
    put("Public.md", "A world model (WM) here.\n");
    const context = open();
    // A private tag added in another editor, not yet read by the index.
    put("Public.md", "---\ntags: [secret]\n---\nA world model (WM) here.\n");
    const c = command("spell abbreviations");
    const o = (await c.scoped?.(
      { scope: new Scope(context.index(), context.vault()) },
      c.input.parse({}),
    )) as Record<string, any>;
    expect(o.abbreviations).toEqual([]);
    // And for a public note being written, which the editor asks before Tab writes.
    const p = (await c.run(context, c.input.parse({ start: "WM", note: "Now.md" }))) as Record<
      string,
      any
    >;
    expect(p.abbreviations).toEqual([]);
  });

  it("lists a Chinese long form only once two notes define it", async () => {
    put("A.md", "大语言模型（LLM）很强。\n");
    expect(listed(await run("spell abbreviations", {}))).toEqual([]);
    put("B.md", "我们用大语言模型（LLM）写作。\n");
    expect(listed(await run("spell abbreviations", {}))).toEqual(["LLM=大语言模型"]);
  });
});

describe("spell complete, abbreviations", () => {
  beforeEach(() => {
    put("A.md", "We train a world model (WM) first.\n");
  });

  it("completes a long form begun with two of its words, and names its short form", async () => {
    put("Now.md", "Something else.\n");
    const o = await run("spell complete", { start: "a world m", note: "Now.md", next: true });
    expect(o).toMatchObject({
      rest: "odel",
      kind: "abbreviation",
      abbrev: { short: "WM", long: "world model" },
    });
    expect(typeof o.key).toBe("string");
    expect(
      (await run("spell complete", { start: "the m", note: "Now.md", next: true })).kind,
    ).not.toBe("abbreviation");
  });

  it("offers the definition after the short form and a space, in a note that does not define it", async () => {
    put("Now.md", "Something else.\n");
    expect(
      await run("spell complete", { start: "We use WM ", note: "Now.md", next: true }),
    ).toMatchObject({
      rest: "(world model) ",
      kind: "abbreviation",
    });
    expect(
      (await run("spell complete", { start: "We use WM ", note: "A.md", next: true })).kind,
    ).not.toBe("abbreviation");
  });

  it("passes over a short form the editor does not want defined, and says when a private note was read", async () => {
    put("Now.md", "Something else.\n");
    expect(
      (
        await run("spell complete", {
          start: "We use WM ",
          note: "Now.md",
          next: true,
          skip: ["WM"],
        })
      ).kind,
    ).not.toBe("abbreviation");
    put("Private/Defs.md", "The quiet harbour plan (QHP) stays.\n");
    put("Private/Now.md", "Mine.\n");
    const o = await run("spell complete", { start: "We use QHP ", note: "Private/Now.md" });
    expect(o).toMatchObject({
      rest: "(quiet harbour plan) ",
      abbrev: { short: "QHP", long: "quiet harbour plan", define: true, private: true },
    });
    expect(
      (await run("spell complete", { start: "We use WM ", note: "Private/Now.md" })).abbrev.private,
    ).toBeUndefined();
  });

  it("asks a note's name first", async () => {
    put("World model makers.md", "A note.\n");
    put("Now.md", "Something else.\n");
    const o = await run("spell complete", { start: "World mo", note: "Now.md" });
    expect(o.kind).toBe("name");
  });

  it("never offers a private note's abbreviation in a public note, or to a restricted caller", async () => {
    put("Private/Secret.md", "The quiet harbour plan (QHP) stays.\n");
    put("Now.md", "Something else.\n");
    expect(
      (await run("spell complete", { start: "the quiet h", note: "Now.md", next: true })).kind,
    ).not.toBe("abbreviation");
    expect(
      (await run("spell complete", { start: "We use QHP ", note: "Now.md", next: true })).kind,
    ).not.toBe("abbreviation");
    put("Private/Now.md", "Mine.\n");
    expect(
      await run("spell complete", { start: "the quiet h", note: "Private/Now.md", next: true }),
    ).toMatchObject({ rest: "arbour plan", kind: "abbreviation" });
    expect((await restricted("spell complete", { start: "We use WM ", note: "Now.md" })).kind).toBe(
      undefined,
    );
  });
});

describe("spell check and abbreviations", () => {
  it("spares a defined short form's plural, defined in any note", async () => {
    put("Private/Defs.md", "Several quorx lattice models (QLMs) exist.\n");
    put("Public.md", "We compared QLMs and ZZTs today.\n");
    const o = await run("spell check", { note: "Public.md" });
    const words = o.marks.map((m: any) => m.word);
    expect(words).not.toContain("QLMs");
    expect(words).toContain("ZZTs");
  });
});
