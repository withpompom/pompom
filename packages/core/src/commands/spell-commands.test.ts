// biome-ignore-all lint/suspicious/noExplicitAny: command output is read loosely in these tests

// The spell commands (docs/spelling-plan.md, section 7): every audience told only from what it may
// see, the dictionary the user's alone and written safely.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Scope } from "../privacy/scope.ts";
import { DICTIONARY_PATH } from "../spell/dictionary.ts";
import { nextInSequence } from "../spell/sequence.ts";
import { COMMANDS } from "./all.ts";
import { Context } from "./context.ts";
import { slipsAmong } from "./spell-commands.ts";

let dir: string;
let vault: string;
let ctx: Context | undefined;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(vault, path)), { recursive: true });
  writeFileSync(join(vault, path), text);
};
const read = (path: string) => readFileSync(join(vault, path), "utf8");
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
async function keyed(name: string, input: Record<string, unknown>): Promise<Record<string, any>> {
  const c = command(name);
  return (await c.run(open(), c.input.parse(input))) as Record<string, any>;
}
/**
 * As `keyed`, without the answer's learning key and a phrase's counts, which "learning from you"
 * checks on its own.
 */
async function run(name: string, input: Record<string, unknown>): Promise<Record<string, any>> {
  const { key: _key, taken: _taken, ...rest } = await keyed(name, input);
  return rest;
}
/** As a caller that may not see private notes: the command's scoped form. */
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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-spell-"));
  vault = join(dir, "vault");
  mkdirSync(vault);
  put("pompom.yaml", "version: 1\n");
});
afterEach(() => {
  ctx?.close();
  ctx = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("spell check", () => {
  it("marks typos in a note's prose with suggestions and lines; your words are not marked", async () => {
    put("A.md", "We met Wenjie today.\n\nI recieve teh post. `codde` stays.\n");
    put("B.md", "Then Wenjie called.");
    const o = await run("spell check", { note: "A.md" });
    expect(o.checked).toBe(true);
    expect(o.marks.map((m: any) => [m.word, m.line, m.suggestions[0]])).toEqual([
      ["recieve", 3, "receive"],
      ["teh", 3, "the"],
    ]);
  });

  it("checks text given instead of the saved file, with offsets into that text", async () => {
    put("A.md", "Saved words.\n");
    const text = "Unsaved wrods here.";
    const o = await run("spell check", { note: "A.md", text, suggestions: false });
    expect(o.marks).toEqual([{ word: "wrods", from: 8, to: 13, line: 1 }]);
  });

  it("does not check a clip, a capture or an agent's note", async () => {
    put("Clip.md", "---\nsource: https://example.com\n---\nTeh clipped wrods.\n");
    put("Answer.md", "---\ncreated_by: claude\n---\nTeh agent's wrods.\n");
    expect((await run("spell check", { note: "Clip.md" })).checked).toBe(false);
    expect((await run("spell check", { note: "Answer.md" })).marks).toEqual([]);
    // Only the properties block is read, and it ends at its own closing line, not a rule further on.
    put(
      "Long clip.md",
      `---\ntitle: x\nsource: https://example.com\n---\n${"Teh wrods.\n\n---\n\n".repeat(200)}`,
    );
    expect((await run("spell check", { note: "Long clip.md" })).checked).toBe(false);
    put("Ruled.md", "Teh wrods.\n\n---\nsource: not a property\n---\n");
    expect((await run("spell check", { note: "Ruled.md" })).checked).toBe(true);
    put("Open.md", "---\nsource: never closed\nTeh wrods.\n");
    expect((await run("spell check", { note: "Open.md" })).checked).toBe(true);
  });

  it("a word in your dictionary is not marked; adding and removing are written safely and sorted", async () => {
    put("A.md", "The zorbleworth sang.");
    expect((await run("spell check", { note: "A.md" })).marks.length).toBe(1);
    expect((await run("spell add", { word: "zorbleworth" })).changed).toBe(true);
    expect((await run("spell add", { word: "Abacus-ish" })).changed).toBe(true);
    expect((await run("spell add", { word: "zorbleworth" })).changed).toBe(false);
    expect(read(DICTIONARY_PATH)).toBe("Abacus-ish\nzorbleworth\n");
    expect((await run("spell check", { note: "A.md" })).marks).toEqual([]);
    expect((await run("spell remove", { word: "ZORBLEWORTH" })).changed).toBe(true);
    expect(read(DICTIONARY_PATH)).toBe("Abacus-ish\n");
    // A hand edit is read back.
    put(DICTIONARY_PATH, "zorbleworth\n");
    expect((await run("spell check", { note: "A.md" })).marks).toEqual([]);
    await expect(run("spell add", { word: "two words" })).rejects.toThrow(/one word/);
  });
});

describe("a caller that may not see private notes (rule 8)", () => {
  beforeEach(() => {
    put("Private/A.md", "Then Yolandine called.");
    put("Private/B.md", "Again Yolandine called.");
    put("Public.md", "We met Yolandine and Quilford.");
    put("Private/dictionary.txt", "Quilford\n");
    put("Private/C.md", "We saw Morwenna. Then Morwenna left.");
    put("Private/D.md", "Later Morwenna wrote.");
  });

  it("is told from public notes only: a private name in a public note comes back marked", async () => {
    // Pompom's own screens: known from the private notes and the dictionary.
    expect((await run("spell check", { note: "Public.md" })).marks).toEqual([]);
    const o = await restricted("spell check", { note: "Public.md" });
    expect(o.marks.map((m: any) => m.word)).toEqual(["Yolandine", "Quilford"]);
    for (const m of o.marks) expect(m.suggestions).not.toContain("Yolandine");
  });

  it("is refused a private note, and suggestions and words leave private words out", async () => {
    await expect(restricted("spell check", { note: "Private/A.md" })).rejects.toThrow(
      /no such note/,
    );
    expect((await run("spell suggest", { word: "Morwena" })).suggestions[0]).toBe("Morwenna");
    expect((await restricted("spell suggest", { word: "Morwena" })).suggestions).not.toContain(
      "Morwenna",
    );
    const words = (await restricted("spell words", {})).words.map((w: any) => w.word);
    expect(words).not.toContain("Morwenna");
    expect((await run("spell words", {})).words.map((w: any) => w.word)).toContain("Morwenna");
  });

  it("a guest granted private notes is still not told about the dictionary", async () => {
    const c = command("spell check");
    ctx?.close();
    ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      client: "guest",
      guest: { id: "g1" },
    });
    ctx.index().sync();
    const o = (await c.run(ctx, c.input.parse({ note: "Public.md" }))) as Record<string, any>;
    expect(o.marks.map((m: any) => m.word)).toContain("Quilford");
  });

  it("a restricted caller's suggestions are the same whatever private notes hold", async () => {
    const before = (await restricted("spell suggest", { word: "Quilferd" })).suggestions;
    // Many private words near it, sorting before it.
    for (let i = 0; i < 80; i++)
      put(
        `Private/Near ${i}.md`,
        `Then Quilfer${String.fromCharCode(97 + (i % 26))}${i} came. Again Quilfer${String.fromCharCode(97 + (i % 26))}${i}.`,
      );
    put("Private/Q.md", "Then Quilfard came. Again Quilfard. And Quilfard.");
    expect((await restricted("spell suggest", { word: "Quilferd" })).suggestions).toEqual(before);
  });

  it("a private note's word changes no restricted answer, before or after it is added and deleted (Codex review)", async () => {
    put("Tagged.md", "---\ntags: [quilford]\n---\nWords.\n");
    const ask = async () => [
      (await restricted("spell suggest", { word: "quilferd" })).suggestions,
      (await restricted("spell fix", { word: "quilferd" })).fix ?? null,
      (await restricted("spell complete", { start: "quilf" })).rest ?? null,
    ];
    const before = await ask();
    put("Private/Many.md", "Then Quilford came. Again Quilford. Quilford, Quilford.");
    put("Private/Many 2.md", "Later Quilford wrote.");
    expect(await ask()).toEqual(before);
    rmSync(join(vault, "Private/Many.md"));
    expect(await ask()).toEqual(before);
  });

  it("a restricted caller's questions read only the index of public rows", () => {
    const context = open();
    const plan = (sql: string) =>
      (context.index().db.prepare(`explain query plan ${sql}`).all() as { detail: string }[])
        .map((r) => r.detail)
        .join(" | ");
    expect(plan("select wk from spell_words s where s.pub = 1 and s.wk in ('a', 'b')")).toMatch(
      /spell_pub_wkw/,
    );
    // Each word's public totals, and its form one seek among public rows (step 4).
    expect(plan("select wk, uses from spell_total_pub where wk >= 'ph' and wk < 'pi'")).toMatch(
      /SEARCH spell_total_pub/,
    );
    expect(
      plan("select w from spell_words where wk = 'a' and pub = 1 order by w desc limit 1"),
    ).toMatch(/SEARCH spell_words USING COVERING INDEX spell_pub_wkw/);
    expect(plan("select w from spell_words where wk = 'a' order by w desc limit 1")).toMatch(
      /SEARCH spell_words USING COVERING INDEX spell_words_wkw/,
    );
    expect(plan("select wk from spell_words s where s.pub = 1 and s.wp in ('a', 'b')")).toMatch(
      /spell_pub_wp/,
    );
  });

  it("cannot change the dictionary", () => {
    expect(command("spell add").scoped).toBeUndefined();
    expect(command("spell remove").scoped).toBeUndefined();
    expect(command("spell add").guest).toBeUndefined();
  });

  it("is offered to no connected app: no spell command is a guest's or an MCP tool (rule 8: a new route stays closed until the Trust list opens it)", () => {
    for (const c of COMMANDS.filter((c) => c.name.startsWith("spell ")))
      expect([c.name, c.guest]).toEqual([c.name, undefined]);
  });
});

describe("completion and repeated typos", () => {
  it("never fixes to, or offers, a typo one note repeats (Claude review)", async () => {
    put("A.md", "The accomodation was fine.\n");
    expect((await run("spell fix", { word: "acomodation" })).fix).toBeUndefined();
    expect((await run("spell suggest", { word: "acomodation" })).suggestions).not.toContain(
      "accomodation",
    );
  });

  it("completes nothing after a word that is far commoner than its longer ones", async () => {
    put("A.md", `${"the ".repeat(60)}there there therefore\n`);
    expect((await run("spell complete", { start: "the" })).rest).toBeUndefined();
  });

  it("fixes a clear typo only: a slip, or one near word of yours", async () => {
    put("A.md", "We met Wenjie. Then Wenjie left. Later Wenjie came.\n");
    put("B.md", "Again Wenjie wrote.\n");
    expect((await run("spell fix", { word: "teh" })).fix).toBe("the");
    expect((await run("spell fix", { word: "Teh" })).fix).toBe("The");
    expect((await run("spell fix", { word: "Wenjei" })).fix).toBe("Wenjie");
    expect((await run("spell fix", { word: "house" })).fix).toBeUndefined();
    expect((await run("spell fix", { word: "zxqv" })).fix).toBeUndefined();
  });

  it("never fixes a word written with a capital to a plain word: it may be a name not written before", async () => {
    // A plain word one letter from a name: "- call Mei tomorrow" became "Met" in
    // Safari's engine, where the fix's answer came before the next key (4 December 2026).
    put("A.md", "We saw Wenjie by the elephant. Then Wenjie left. Later Wenjie came.\n");
    put("B.md", "Again Wenjie wrote of the elephant.\n");
    expect((await run("spell fix", { word: "elephnt" })).fix).toBe("elephant");
    expect((await run("spell fix", { word: "Elephnt" })).fix).toBeUndefined();
    // Nor to a word your notes only ever begin a sentence with: written "Met", it is no name.
    put("C.md", "Met him at ten.\n");
    put("D.md", "Met her later.\n");
    put("E.md", "Met them both.\n");
    expect((await run("spell fix", { word: "Mei" })).fix).toBeUndefined();
    // A slip is fixed with its capital, and a near name of yours still is.
    expect((await run("spell fix", { word: "Teh" })).fix).toBe("The");
    expect((await run("spell fix", { word: "Wenjei" })).fix).toBe("Wenjie");
  });

  it("never fixes a word that reads as Pinyin, whatever its case: it is a name or a Chinese word", async () => {
    // "mei" one letter from "met", a word of yours: a name typed in lower case, never a typo.
    put(
      "A.md",
      "We met at ten by the elephant. They met again. Then we met once more, and wet the paint.\n",
    );
    for (const word of ["mei", "Mei", "wei", "Wei"])
      expect((await run("spell fix", { word })).fix, word).toBeUndefined();
    // A common slip is still fixed, and a plain typo that is no Pinyin.
    expect((await run("spell fix", { word: "teh" })).fix).toBe("the");
    expect((await run("spell fix", { word: "elephnt" })).fix).toBe("elephant");
  });

  it("completes a word's start when one word is clearly likeliest", async () => {
    put("A.md", "Philosophy matters. More philosophy, philosophy, philosophy, philosophy.\n");
    put("B.md", "Philosophers argue.\n");
    expect((await run("spell complete", { start: "philo" })).rest).toBe("sophy");
    expect((await run("spell complete", { start: "ph" })).rest).toBeUndefined();
  });

  it("completes a note's name whole from its start of two words or more, begun as it is written", async () => {
    put("People/Ye Wenjie.md", "A physicist.\n");
    put("Sci-fi.md", "---\naliases: [Red Coast Base]\n---\nNotes.\n");
    put("A.md", "Some words with philosophy, philosophy and more philosophy.\n");
    expect((await run("spell complete", { start: "Ye W" })).rest).toBe("enjie");
    expect((await run("spell complete", { start: "about Ye W" })).rest).toBe("enjie");
    expect((await run("spell complete", { start: "Red Coast B" })).rest).toBe("ase");
    // Typed in lower case mid-sentence, a title's first words call nothing up.
    expect((await run("spell complete", { start: "ye w" })).rest).toBeUndefined();
    // Two names going on from the same start: nothing.
    put("People/Ye Wenhuan.md", "Another.\n");
    expect((await run("spell complete", { start: "Ye W" })).rest).toBeUndefined();
    expect((await run("spell complete", { start: "Ye Wenh" })).rest).toBe("uan");
    // A name adding fewer than three letters is not offered; the last word still completes alone.
    expect((await run("spell complete", { start: "Ye Wenji" })).rest).toBeUndefined();
    expect((await run("spell complete", { start: "Some philo" })).rest).toBe("sophy");
  });

  it("a completed name names its one note, to link to it (step 5)", async () => {
    put("People/Ye Wenjie.md", "A physicist.\n");
    put("Places/Red Coast Base.md", "---\naliases: [Red Coast]\n---\nA base.\n");
    put("Here.md", "Words.\n");
    expect(await run("spell complete", { start: "Ye W", note: "Here.md" })).toEqual({
      rest: "enjie",
      kind: "name",
      link: { path: "People/Ye Wenjie.md", target: "Ye Wenjie", length: 4 },
    });
    // After other words, only the name's own characters count.
    expect((await run("spell complete", { start: "We met Ye W", note: "Here.md" })).link).toEqual({
      path: "People/Ye Wenjie.md",
      target: "Ye Wenjie",
      length: 4,
    });
    // An alias, linked by the alias.
    expect((await run("spell complete", { start: "Red Co", note: "Here.md" })).link).toEqual({
      path: "Places/Red Coast Base.md",
      target: "Red Coast",
      length: 6,
    });
    // Never from a note to itself; a name that is only the start of a title is no link.
    expect(
      (await run("spell complete", { start: "Ye W", note: "People/Ye Wenjie.md" })).link,
    ).toBeUndefined();
    expect((await run("spell complete", { start: "Red Coast B", note: "Here.md" })).link).toEqual({
      path: "Places/Red Coast Base.md",
      target: "Red Coast Base",
      length: 11,
    });
    // Two notes with the name: no link, as Pompom cannot know which.
    put("Archive/Ye Wenjie.md", "An older note.\n");
    const two = await run("spell complete", { start: "Ye W", note: "Here.md" });
    expect(two.rest).toBe("enjie");
    expect(two.link).toBeUndefined();
  });

  it("a completed name in a public note never links to a private note of that name", async () => {
    put("Private/Ye Wenjie.md", "Secret.\n");
    put("People/Ye Wenjie.md", "A physicist.\n");
    put("Here.md", "Words.\n");
    const r = await run("spell complete", { start: "Ye W", note: "Here.md" });
    expect(r.link).toEqual({ path: "People/Ye Wenjie.md", target: "Ye Wenjie", length: 4 });
    put("Private/Diary.md", "Words.\n");
    expect((await run("spell complete", { start: "Ye W", note: "Private/Diary.md" })).link).toBe(
      undefined,
    );
  });

  it("completes a name only to the end of the word being typed, and names that agree on it count as one", async () => {
    put("People/Dr Okafor meeting.md", "Notes.\n");
    put("Work/World model eval harness.md", "Notes.\n");
    // Not the rest of the title: "Dr Okafor" goes on in the sentence with words of its own.
    expect((await run("spell complete", { start: "Dr Oka" })).rest).toBe("for");
    expect((await run("spell complete", { start: "World mo" })).rest).toBe("del");
    // Fewer than three letters to the word's end: nothing, as for any word.
    expect((await run("spell complete", { start: "World mod" })).rest).toBeUndefined();
    // A second title with the same word does not stop it.
    put("People/Dr Okafor.md", "Notes.\n");
    expect((await run("spell complete", { start: "Dr Oka" })).rest).toBe("for");
    // With the word typed whole and a space, nothing as a name: its further words come only as a
    // phrase, when the phrase rules allow (step 7: "The " went on to "Information").
    expect(await run("spell complete", { start: "World model " })).toEqual({});
  });

  it("offers no name when more names share the start than it reads, nor one read past the first word's accent", async () => {
    for (let i = 0; i < 50; i++) put(`Many/${i}.md`, "---\naliases: [Ye Wenjie]\n---\nA.\n");
    put("People/Ye Wenshan.md", "B.\n");
    // Fifty names alike and one other: never offered as though there were one.
    expect((await run("spell complete", { start: "Ye W" })).rest).toBeUndefined();
    put("People/Émile Zola.md", "C.\n");
    // Typed decomposed, as some keyboards write it: the same name, and nothing of the rest lost.
    expect((await run("spell complete", { start: "E\u0301mile Z" })).rest).toBe("ola");
  });

  it("with none of your words going on from a start, completes the language's commonest word, spelt as the English chosen", async () => {
    expect((await run("spell complete", { start: "experi" })).rest).toBe("ence");
    expect((await run("spell complete", { start: "Experi" })).rest).toBe("ence");
    // Three times the next but under 80% of the start's uses: nothing (philosophy, step 7).
    expect((await run("spell complete", { start: "philo" })).rest).toBeUndefined();
    // British by default: a longer form of the leader is no rival.
    expect((await run("spell complete", { start: "organisa" })).rest).toBe("tion");
    expect((await run("spell complete", { start: "organiza" })).rest).toBeUndefined();
    // Your words come first: one you wrote wins over the language's commoner one.
    put("A.md", "Philology, philology and philology.\n");
    expect((await run("spell complete", { start: "philo" })).rest).toBe("logy");
    put("pompom.yaml", "version: 1\nenglish: american\n");
    expect((await run("spell complete", { start: "organiza" })).rest).toBe("tion");
    expect((await run("spell complete", { start: "organisa" })).rest).toBeUndefined();
    // A word far commoner than its longer ones still completes nothing.
    expect((await run("spell complete", { start: "the" })).rest).toBeUndefined();
  });

  it("weighs a word by nearness: the vault, twice the note's context, four times the note (step 4)", async () => {
    // Across the vault "philosophy" is used 12 times, "philosophers" 3 times.
    for (const n of [1, 2, 3])
      put(`Far ${n}.md`, "Philosophy, philosophy, philosophy, philosophy. Philosophers.\n");
    put("Here.md", "Notes. [[Near]]\n");
    put("Near.md", "Words.\n");
    const rest = async (note?: string) =>
      (await run("spell complete", { start: "philo", ...(note ? { note } : {}) })).rest ?? null;
    expect(await rest()).toBe("sophy");
    expect(await rest("Here.md")).toBe("sophy");
    // The linked note uses "philosophers" 4 times: 7 + 2 * 4 = 15 against 12, neither twice the other.
    put("Near.md", "Philosophers, philosophers, philosophers, philosophers.\n");
    expect(await rest("Here.md")).toBeNull();
    // Used 9 times in the note itself as well: 12 + 8 + 4 * 9 = 56 against 12, clearly likeliest
    // (three times as used, and more than 80% of the start's uses, step 7).
    put(
      "Here.md",
      "Philosophers, philosophers, philosophers, philosophers, philosophers, philosophers, philosophers, philosophers, philosophers. [[Near]]\n",
    );
    expect(await rest("Here.md")).toBe("sophers");
    // With no note, the vault alone: 12 against 12, no clear winner.
    expect(await rest()).toBeNull();
  });

  it("a word clearly likeliest also holds 80% of its start's uses, not only three times the next's (step 7)", async () => {
    // philosophy 9 times, philology, philomath and philodendron 3 each: three times the next, but
    // only half of all.
    for (const n of [1, 2, 3])
      put(
        `Many ${n}.md`,
        "Philosophy, philosophy, philosophy, philology, philomath, philodendron.\n",
      );
    const rest = async () => (await run("spell complete", { start: "philo" })).rest ?? null;
    expect(await rest()).toBeNull();
    // Without the two others, 15 of 18: offered.
    for (const n of [1, 2, 3])
      put(
        `Many ${n}.md`,
        "Philosophy, philosophy, philosophy, philosophy, philosophy, philology.\n",
      );
    expect(await rest()).toBe("sophy");
  });

  it("the start half typed and saved in the note does not count against the word it begins (step 7)", async () => {
    for (const n of [1, 2, 3]) put(`Learn ${n}.md`, "Philosophy and philosophy again.\n");
    // Saved with "philo" half typed: its own copy counts double, but is not a share of the start.
    put("Here.md", "Start.\n\nSome philo\n");
    expect((await run("spell complete", { start: "philo", note: "Here.md" })).rest).toBe("sophy");
  });

  it('a start that is a word you use stays a rival: nothing after "the" (the word drop, 10 November)', async () => {
    for (const n of [1, 2, 3])
      put(`Days ${n}.md`, "The theory of the day, the night and the sea, the end.\n");
    // "the" 15 times against "theory" 3: no word is clearly next, in or out of a note using "the".
    expect((await run("spell complete", { start: "the" })).rest ?? null).toBeNull();
    put("Here.md", "Start the day.\n\nSome the\n");
    expect(
      (await run("spell complete", { start: "the", note: "Here.md" })).rest ?? null,
    ).toBeNull();
  });

  it("only the half-typed copy comes off: the note's own use of the start still holds off a longer word", async () => {
    for (const n of [1, 2, 3]) put(`Rooms ${n}.md`, "Carpet, carpet and carpet.\n");
    // "car" once written and once half typed: 2 + 4 x 2 = 10, less the copy's 5, against "carpet" 9.
    put("Here.md", "My car.\n\nSome car\n");
    expect(
      (await run("spell complete", { start: "car", note: "Here.md" })).rest ?? null,
    ).toBeNull();
  });

  it("in a public note, a private note's uses weigh nothing, even linked from it", async () => {
    put(
      "Private/Near.md",
      "Philosophers, philosophers, philosophers, philosophers, philosophers.\n",
    );
    put("Here.md", "Notes. [[Private/Near]] [[Private/Near.md]]\n");
    put("Far.md", "Philosophy, philosophy, philosophy.\n");
    put("Private/Diary.md", "Notes. [[Near]]\n");
    const rest = async (note: string) =>
      (await run("spell complete", { start: "philo", note })).rest ?? null;
    expect(await rest("Here.md")).toBe("sophy");
    // In a private note linking to it, the private note's uses count, twice.
    expect(await rest("Private/Diary.md")).toBe("sophers");
  });

  it("a private note's name or word completes only in a private note, and never for a restricted caller", async () => {
    put(
      "Private/Quilford Manor.md",
      "Secret. Quilfordshire, Quilfordshire, Quilfordshire, Quilfordshire, Quilfordshire.\n",
    );
    put("Private/Diary.md", "Words.\n");
    put("Public.md", "Words.\n");
    const inNote = async (note: string, start: string) =>
      (await run("spell complete", { start, note })).rest ?? null;
    expect(await inNote("Private/Diary.md", "Quilford M")).toBe("anor");
    expect(await inNote("Private/Diary.md", "quilf")).toBe("ordshire");
    // In a public note, or one not yet saved, nothing private comes up.
    expect(await inNote("Public.md", "Quilford M")).toBeNull();
    expect(await inNote("Public.md", "quilf")).toBeNull();
    expect(await inNote("New note.md", "Quilford M")).toBeNull();
    expect((await restricted("spell complete", { start: "Quilford M" })).rest).toBeUndefined();
    // A restricted caller completes no names at all, public ones included, so neither its answer
    // nor its time depends on private names; its words still complete.
    put("People/Ye Wenjie.md", "A physicist.\n");
    expect((await run("spell complete", { start: "Ye W", note: "Public.md" })).rest).toBe("enjie");
    expect((await restricted("spell complete", { start: "Ye W" })).rest).toBeUndefined();
  });

  it("a fix as you type and a suggestion in a public note never bring in a private word", async () => {
    // Known from private notes only: a name mid-sentence in two of them.
    put("Private/A.md", "We met Quilfordine there.\n");
    put("Private/B.md", "Later Quilfordine wrote.\n");
    put("Private/Diary.md", "Words.\n");
    put("Public.md", "Words.\n");
    const fix = async (note: string) =>
      (await run("spell fix", { word: "Quilfordime", note })).fix ?? null;
    const suggested = async (note: string) =>
      (await run("spell suggest", { word: "Quilfordime", note })).suggestions;
    expect(await fix("Private/Diary.md")).toBe("Quilfordine");
    expect(await suggested("Private/Diary.md")).toContain("Quilfordine");
    // Written once in a public note it is there to find, but only private notes make it a word:
    // in a public note, or one not yet saved, it is neither fixed to nor offered.
    put("Notes.md", "Once Quilfordine came.\n");
    for (const note of ["Public.md", "New note.md", ""]) {
      expect(await fix(note)).toBeNull();
      expect(await suggested(note)).not.toContain("Quilfordine");
    }
    // A private word written in a public note is still a word: not marked, and not fixed away.
    put("Public.md", "We met Quilfordine.\n");
    expect((await run("spell check", { note: "Public.md" })).marks).toEqual([]);
    expect(
      (await run("spell fix", { word: "Quilfordine", note: "Public.md" })).fix,
    ).toBeUndefined();
    // Asked in the terminal with no note, every note counts.
    expect((await run("spell suggest", { word: "Quilfordime" })).suggestions).toContain(
      "Quilfordine",
    );
  });

  it("finds a typo repeated across notes", async () => {
    put("A.md", "The goverment said.\n");
    put("B.md", "A seperately written word: becuase.\n");
    put("C.md", "It is necesary.\n");
    put("D.md", "Still necesary.\n");
    put("E.md", "Another probabely, done qucikly.\n");
    const slips = (await run("spell slips", {})).slips.map((s: any) => [s.word, s.likely]);
    expect(slips).toContainEqual(["necesary", "necessary"]);
    expect(slips).toContainEqual(["seperately", "separately"]);
    expect(slips).toContainEqual(["probabely", "probably"]);
    expect(slips).toContainEqual(["qucikly", "quickly"]);
  });

  it("goes through 2,000 rare words in seconds, letting the server answer meanwhile (Hunt P)", async () => {
    // Long strings of letters that are no word: the word list's own search for suggestions took seconds on
    // each, so 2,000 of them held the server's one thread for minutes.
    let seed = 7;
    const letter = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return "abcdefghijklmnopqrstuvwxyz"[seed % 26];
    };
    const rare = Array.from({ length: 2000 }, (_, i) => ({
      word: Array.from({ length: 12 + (i % 6) }, letter).join(""),
      paths: ["A.md"],
    }));
    rare.push({ word: "necesary", paths: ["C.md", "D.md"] });
    // Too short or too long to be taken for a slip: "x" is one letter from "a".
    rare.push({ word: "x", paths: ["E.md"] }, { word: "necesary".repeat(5), paths: ["E.md"] });
    let turns = 0;
    const tick = setInterval(() => turns++, 1);
    const start = performance.now();
    const slips = await slipsAmong(rare, "british");
    const took = performance.now() - start;
    clearInterval(tick);
    expect(slips.map((s) => s.word)).toEqual(["necesary"]);
    expect(slips).toContainEqual({
      word: "necesary",
      likely: "necessary",
      paths: ["C.md", "D.md"],
    });
    expect(took).toBeLessThan(20_000);
    // The thread was let go while it worked, more than once.
    expect(turns).toBeGreaterThan(3);
  }, 60_000);
});

describe("the next words of your phrases (docs/completion-plan.md, step 2)", () => {
  /** Three notes linked from Here.md, each going on "dark forest theory" in its own words. */
  function around(folder = "") {
    for (const n of [1, 2, 3])
      put(`${folder}Around ${n}.md`, `We met the dark forest theory. Book ${n}.\n`);
    put("Here.md", `Links: [[${folder}Around 1]], [[${folder}Around 2]], [[${folder}Around 3]].\n`);
  }

  it("offers the next words after a space, and the rest of a word begun, from the notes around", async () => {
    around();
    expect(
      await run("spell complete", { start: "about the dark ", note: "Here.md", next: true }),
    ).toEqual({ rest: "forest theory", kind: "phrase" });
    expect(
      await run("spell complete", { start: "about the dark f", note: "Here.md", next: true }),
    ).toEqual({ rest: "orest theory", kind: "phrase" });
    // Without --next, nothing after a space.
    expect(await run("spell complete", { start: "about the dark ", note: "Here.md" })).toEqual({});
    // A note none of them is around: nothing.
    put("Alone.md", "Nothing here.\n");
    expect(
      await run("spell complete", { start: "the dark ", note: "Alone.md", next: true }),
    ).toEqual({});
  });

  it("a word's rest is still a word's when no phrase goes on", async () => {
    put("A.md", "Philosophy matters. More philosophy, philosophy.\n");
    expect(await run("spell complete", { start: "some philo", note: "A.md", next: true })).toEqual({
      rest: "sophy",
      kind: "word",
    });
  });

  it("a name comes first, then a phrase", async () => {
    around();
    put("People/Dark Matter.md", "A note.\n");
    expect(await run("spell complete", { start: "Dark M", note: "Here.md", next: true })).toEqual({
      rest: "atter",
      kind: "name",
      link: { path: "People/Dark Matter.md", target: "Dark Matter", length: 6 },
    });
  });

  it("keeps the capitals your notes give a word", async () => {
    for (const n of [1, 2, 3]) put(`Met ${n}.md`, `Today we met Ye Wenjie. Day ${n}.\n`);
    put("Here.md", "[[Met 1]] [[Met 2]] [[Met 3]]\n");
    expect(
      await run("spell complete", { start: "so we met ye ", note: "Here.md", next: true }),
    ).toEqual({
      rest: "Wenjie",
      kind: "phrase",
    });
  });

  it("in a public note, a private note's phrases never count; in a private note they do", async () => {
    around("Private/");
    expect(
      await run("spell complete", { start: "the dark ", note: "Here.md", next: true }),
    ).toEqual({});
    put("Private/Here.md", read("Here.md"));
    expect(
      await run("spell complete", { start: "the dark ", note: "Private/Here.md", next: true }),
    ).toEqual({ rest: "forest theory", kind: "phrase" });
  });

  it("the note's own phrases count, less the paragraph at the caret, and not when unsaved or changed", async () => {
    put("Around 1.md", "We met the dark forest theory in book one.\n");
    put("Around 2.md", "We met the dark forest theory in book two.\n");
    const text =
      "Links: [[Around 1]], [[Around 2]].\n\nHere the dark forest theory again.\n\nNow the dark\n";
    put("Here.md", text);
    const revision = createHash("sha256").update(text).digest("hex");
    const ask = (o: Record<string, unknown>) =>
      run("spell complete", { start: "now the dark ", note: "Here.md", next: true, ...o });
    expect(await ask({ revision, line: 5 })).toEqual({ rest: "forest theory", kind: "phrase" });
    // The caret in the paragraph that says it: two left, not enough.
    expect(await ask({ revision, line: 3 })).toEqual({});
    // Unsaved changes, or a file that differs from what the editor saved: the note's own left out.
    expect(await ask({ revision, line: 5, dirty: true })).toEqual({});
    expect(await ask({ revision: "0".repeat(64), line: 5 })).toEqual({});
  });

  it("a sequence's next item for the saved note's line, agreeing with the editor's own rule (15.6)", async () => {
    const text =
      "# Week 1\n## Monday\n### Morning\n## \n\n# Week 2\n## Sunday\n## \n## Monday\n\n- Week 3: reading\n- W\n";
    put("Plan.md", text);
    const revision = createHash("sha256").update(text).digest("hex");
    const ask = (start: string, line: number, o: Record<string, unknown> = {}) =>
      run("spell complete", { start, note: "Plan.md", revision, line, ...o });
    // Nested headings: the sibling of the same level under the same parent.
    expect(await ask("## ", 4)).toEqual({ rest: "Tuesday", kind: "sequence" });
    expect(nextInSequence(text, 4)?.rest).toBe("Tuesday");
    // Between siblings: Monday is already the next one below.
    expect(await ask("## ", 8)).toEqual({});
    expect(nextInSequence(text, 8)).toBeNull();
    // A list item with a letter typed.
    expect(await ask("- W", 12)).toEqual({ rest: "eek 4", kind: "sequence" });
    // Not for a file the editor did not save, with unsaved changes, or a start not on that line.
    expect(await ask("## ", 4, { revision: "0".repeat(64) })).toEqual({});
    expect(await ask("## ", 4, { dirty: true })).toEqual({});
    expect(await ask("- W", 4)).toEqual({});
  });

  it("a daily note's context is the last 14 days and the notes they link to", async () => {
    for (const d of ["01", "02", "03"])
      put(`Daily/2026-11-${d}.md`, `Read the dark forest theory. Day ${d}.\n`);
    put("Daily/2026-11-04.md", "Today.\n");
    expect(
      await run("spell complete", { start: "the dark ", note: "Daily/2026-11-04.md", next: true }),
    ).toEqual({ rest: "forest theory", kind: "phrase" });
  });

  it("a restricted caller is told no phrases, as before", async () => {
    around();
    expect(
      await restricted("spell complete", { start: "the dark ", note: "Here.md", next: true }),
    ).toEqual({});
  });
});

describe("learning from you (docs/completion-plan.md, sections 5 and 6, step 6)", () => {
  const DAY = 86_400_000;
  // The start of today (UTC), not a fixed day: opening the records lets go of anything older than
  // 30 days by the real clock, so a fixed 4 November was pruned from 4 December 2026 on (the
  // year-end lane, d-test-dates).
  const T0 = Math.floor(Date.now() / DAY) * DAY;
  const at = (now: number, name: string, input: Record<string, unknown>) => {
    const c = command(name);
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "cli", now });
    ctx.index().sync();
    return c.run(ctx, c.input.parse(input)) as Promise<Record<string, any>>;
  };
  const seed = () => {
    for (let i = 0; i < 3; i++) put(`Words ${i}.md`, "Philosophy and philosophy again.\n");
    put("Here.md", "Words.\n");
  };
  let n = 0;
  const event = (outcome: string, key?: string, kind = "word", letters = 0) => ({
    id: `e0e0${String(++n).padStart(8, "0")}`,
    kind,
    outcome,
    letters,
    ...(key ? { key } : {}),
  });

  it("an answer turned down twice within 30 days is not offered for 30 days; once is not enough; a restricted caller is told as before", async () => {
    seed();
    const t0 = T0;
    const first = await at(t0, "spell complete", { start: "Some philo", note: "Here.md" });
    expect(first).toMatchObject({ rest: "sophy", kind: "word" });
    expect(first.key).toMatch(/^[0-9a-f]{64}$/);
    // A hash, holding no words; other words before the start make another key.
    expect((await at(t0, "spell complete", { start: "the philo", note: "Here.md" })).key).not.toBe(
      first.key,
    );
    await at(t0, "spell complete record", { events: [event("declined", first.key)] });
    expect(
      await at(t0 + 1000, "spell complete", { start: "Some philo", note: "Here.md" }),
    ).toMatchObject({
      rest: "sophy",
    });
    // The same batch sent again counts once.
    const twice = event("declined", first.key);
    await at(t0 + 2000, "spell complete record", { events: [twice] });
    expect((await at(t0 + 2000, "spell complete record", { events: [twice] })).recorded).toBe(0);
    expect(await at(t0 + 3000, "spell complete", { start: "Some philo", note: "Here.md" })).toEqual(
      {},
    );
    // Other words before it are another start: still offered there.
    expect(
      (await at(t0 + 3000, "spell complete", { start: "the philo", note: "Here.md" })).rest,
    ).toBe("sophy");
    // A caller that may not see private notes is told as before.
    const c = command("spell complete");
    const scoped = await c.scoped?.(
      { scope: new Scope(ctx?.index() as never, ctx?.vault() as never) },
      c.input.parse({ start: "Some philo", note: "Here.md" }),
    );
    expect(scoped).toMatchObject({ rest: "sophy" });
    // Thirty days after the second, offered again.
    expect(
      (await at(t0 + 2000 + 31 * DAY, "spell complete", { start: "Some philo", note: "Here.md" }))
        .rest,
    ).toBe("sophy");
  });

  it("a name turned down twice does not come back as a word with the same rest", async () => {
    put("People/Ye Wenhuan.md", "A person.\n");
    for (let i = 0; i < 3; i++) put(`Met ${i}.md`, "We met Wenhuan and Wenhuan again.\n");
    put("Here.md", "Words.\n");
    const t0 = T0;
    const first = await at(t0, "spell complete", { start: "Ye Wenh", note: "Here.md" });
    expect(first).toMatchObject({ rest: "uan", kind: "name" });
    // As a word alone, the same letters complete too.
    expect(await at(t0, "spell complete", { start: "so Wenh", note: "Here.md" })).toMatchObject({
      rest: "uan",
      kind: "word",
    });
    await at(t0, "spell complete record", {
      events: [event("declined", first.key, "name"), event("declined", first.key, "name")],
    });
    expect(await at(t0 + 1000, "spell complete", { start: "Ye Wenh", note: "Here.md" })).toEqual(
      {},
    );
  });

  it("the key is salted per records: another cache gives another key for the same answer", async () => {
    seed();
    const one = (await at(T0, "spell complete", { start: "Some philo", note: "Here.md" })).key;
    ctx?.close();
    ctx = undefined;
    rmSync(join(dir, "cache"), { recursive: true, force: true });
    const two = (await at(T0, "spell complete", { start: "Some philo", note: "Here.md" })).key;
    expect(two).toMatch(/^[0-9a-f]{64}$/);
    expect(two).not.toBe(one);
  });

  it("a phrase Tab wrote is not counted as yours for 30 days, nor taken from what the notes around say", async () => {
    put("Around 1.md", "We met the dark forest theory in book one.\n");
    put("Around 2.md", "We met the dark forest theory in book two.\n");
    // Line 3's "forest theory" was written by Tab, after "Here the dark ".
    const text =
      "Links: [[Around 1]], [[Around 2]].\n\nHere the dark forest theory again.\n\nNow the dark\n";
    put("Here.md", text);
    const revision = createHash("sha256").update(text).digest("hex");
    const t0 = T0;
    const ask = (now: number) =>
      at(now, "spell complete", {
        start: "now the dark ",
        note: "Here.md",
        next: true,
        revision,
        line: 5,
      });
    // Two around and the note's own third: offered, with the phrase's counts as hashes.
    const first = await ask(t0);
    expect(first).toMatchObject({ rest: "forest theory", kind: "phrase" });
    expect(first.taken.note).toMatch(/^[0-9a-f]{64}$/);
    // Word by word: "forest" after "dark" and "the dark", "theory" after "forest" and "dark forest".
    expect(first.taken.keys.map((w: string[]) => w.length)).toEqual([2, 2]);
    for (const k of first.taken.keys.flat()) expect(k).toMatch(/^[0-9a-f]{64}$/);
    // Tab took the same phrase on line 3 (after "Here the dark ", the same counts as after "now
    // the dark "): no evidence for itself, so two are left, not enough.
    const taken = { note: first.taken.note, keys: first.taken.keys.flat() };
    await at(t0, "spell complete record", {
      events: [{ ...event("taken", undefined, "phrase", 13), taken }],
    });
    expect(await ask(t0 + 1000)).toEqual({});
    // Thirty days on, it counts as written.
    expect(await ask(t0 + 31 * DAY)).toMatchObject({ rest: "forest theory" });
    // Forgotten, it counts again at once.
    await at(t0 + 2000, "spell complete record", {
      events: [{ ...event("taken", undefined, "phrase", 13), taken }],
    });
    expect(await ask(t0 + 3000)).toEqual({});
    await at(t0 + 3000, "spell complete forget", {});
    expect(await ask(t0 + 4000)).toMatchObject({ rest: "forest theory" });
  });

  it("a phrase taken in the paragraph at the caret, not counted, takes nothing: neither from the note's other paragraphs nor from the notes around", async () => {
    put("Around 1.md", "We met the dark forest theory in book one.\n");
    put("Around 2.md", "We met the dark forest theory in book two.\n");
    // Line 3 is yours; line 5, where the caret is, Tab has just written.
    const text =
      "Links: [[Around 1]], [[Around 2]].\n\nHere the dark forest theory again.\n\nNow the dark forest theory\n";
    put("Here.md", text);
    const revision = createHash("sha256").update(text).digest("hex");
    const t0 = T0;
    const ask = () =>
      at(t0 + 1000, "spell complete", {
        start: "so the dark ",
        note: "Here.md",
        next: true,
        revision,
        line: 5,
      });
    const got = (await ask()).taken;
    const taken = { note: got.note, keys: got.keys.flat() };
    expect(taken.keys.length).toBeGreaterThan(0);
    await at(t0, "spell complete record", {
      events: [{ ...event("taken", undefined, "phrase", 13), taken }],
    });
    // Two around and line 3 still count.
    expect(await ask()).toMatchObject({ rest: "forest theory", kind: "phrase" });
  });

  it("two turn-downs more than 30 days apart do not add up", async () => {
    seed();
    const t0 = T0;
    const { key } = await at(t0, "spell complete", { start: "Some philo", note: "Here.md" });
    await at(t0, "spell complete record", { events: [event("declined", key)] });
    await at(t0 + 31 * DAY, "spell complete record", { events: [event("declined", key)] });
    expect(
      (await at(t0 + 31 * DAY + 1, "spell complete", { start: "Some philo", note: "Here.md" }))
        .rest,
    ).toBe("sophy");
  });

  it("stats count each kind's outcomes and letters saved over the days asked, keep 30 days, and forget clears them and what was turned down", async () => {
    seed();
    const t0 = T0;
    const { key } = await at(t0, "spell complete", { start: "Some philo", note: "Here.md" });
    await at(t0, "spell complete record", {
      events: [
        event("taken", undefined, "word", 5),
        event("taken", undefined, "phrase", 13),
        event("declined", key),
        event("declined", key),
        event("past"),
        event("typed", undefined, "name"),
        event("left", undefined, "phrase"),
        event("taken", undefined, "sequence", 6),
      ],
    });
    const s = await at(t0 + DAY, "spell complete stats", {});
    expect(s.days).toBe(30);
    expect(s.word).toEqual({
      shown: 4,
      taken: 1,
      declined: 2,
      typed: 0,
      past: 1,
      left: 0,
      letters: 5,
    });
    expect(s.phrase).toMatchObject({ shown: 2, taken: 1, left: 1, letters: 13 });
    expect(s.name).toMatchObject({ shown: 1, typed: 1, letters: 0 });
    expect(s.sequence).toMatchObject({ shown: 1, taken: 1, letters: 6 });
    // A day asked for that the events are older than.
    await at(t0 + 3 * DAY, "spell complete record", {
      events: [event("taken", undefined, "word", 2)],
    });
    expect((await at(t0 + 3 * DAY, "spell complete stats", { days: 1 })).word).toMatchObject({
      shown: 1,
      letters: 2,
    });
    expect(await at(t0 + DAY, "spell complete", { start: "Some philo", note: "Here.md" })).toEqual(
      {},
    );
    // Kept 30 days: a record made later lets the old ones go.
    await at(t0 + 40 * DAY, "spell complete record", { events: [event("left")] });
    expect((await at(t0 + 40 * DAY, "spell complete stats", {})).word.shown).toBe(1);
    // Forget clears both.
    await at(t0 + DAY, "spell complete record", {
      events: [event("declined", key), event("declined", key)],
    });
    expect(await at(t0 + DAY, "spell complete", { start: "Some philo", note: "Here.md" })).toEqual(
      {},
    );
    expect((await at(t0 + DAY, "spell complete forget", {})).forgotten).toBeGreaterThan(0);
    expect(
      (await at(t0 + DAY, "spell complete", { start: "Some philo", note: "Here.md" })).rest,
    ).toBe("sophy");
    expect((await at(t0 + DAY, "spell complete stats", {})).word.shown).toBe(0);
  });

  it("a record refuses a key that is not a hash and more than 50 events", () => {
    const c = command("spell complete record");
    expect(() => c.input.parse({ events: [event("declined", "Some philosophy")] })).toThrow();
    // An id is the editor's random hex: a path or a word is never kept (Codex, step 7).
    expect(() =>
      c.input.parse({ events: [{ ...event("left"), id: "Private/Secret.md" }] }),
    ).toThrow();
    expect(() =>
      c.input.parse({ events: Array.from({ length: 51 }, () => event("left")) }),
    ).toThrow();
  });
});

describe("the date hint (docs/completion-plan.md, 15.1)", () => {
  // Wednesday 4 November 2026, midday.
  const t0 = Date.UTC(2026, 10, 4, 12);
  const at = (now: number, name: string, input: Record<string, unknown>) => {
    const c = command(name);
    ctx?.close();
    ctx = new Context({ vault, cacheDir: join(dir, "cache"), client: "cli", now });
    ctx.index().sync();
    return c.run(ctx, c.input.parse(input)) as Promise<Record<string, any>>;
  };
  const ask = (start: string, note = "Here.md", now = t0) =>
    at(now, "spell complete", { start, note, date: true });

  it("names the day, the words and where they begin, the target and the day as said", async () => {
    put("Here.md", "Notes.\n");
    const r = await ask("call Mei tomorrow ");
    expect(r).toMatchObject({
      kind: "date",
      day: {
        date: "2026-11-05",
        words: "tomorrow",
        from: 9,
        target: "Daily/2026-11-05",
        label: "Thu 5 Nov",
      },
    });
    expect(r.key).toMatch(/^[0-9a-f]{64}$/);
    expect(r.rest).toBeUndefined();
    expect((await ask("back on 3 Nov 2027")).day.label).toBe("Wed 3 Nov 2027");
  });

  it("in a daily note, relative to its day; never its own day", async () => {
    put("Daily/2026-11-01.md", "Sunday.\n");
    expect((await ask("call Mei tomorrow", "Daily/2026-11-01.md")).day.date).toBe("2026-11-02");
    expect(await ask("back on 1 Nov 2026", "Daily/2026-11-01.md")).toEqual({});
  });

  it("links by the daily note's path, whatever other notes are named, a private one too (Codex review)", async () => {
    put("Here.md", "Notes.\n");
    expect((await ask("call Mei tomorrow")).day.target).toBe("Daily/2026-11-05");
    put("Private/Plans.md", "---\naliases: [2026-11-05]\n---\nSecret.\n");
    put("2026-11-05.md", "Not the day.\n");
    expect((await ask("call Mei tomorrow")).day.target).toBe("Daily/2026-11-05");
  });

  it("turned down twice for the same words in the same kind of note: not offered for 30 days", async () => {
    put("Here.md", "Notes.\n");
    // Midday today (UTC), not the fixed day: opening the records lets go of turn-downs older than
    // 30 days by the real clock (4 November's were gone from 4 December 2026, d-test-dates).
    const now = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 12 * 3_600_000;
    const { key } = await ask("call Mei tomorrow", "Here.md", now);
    const event = (n: number) => ({
      id: `da7e${String(n).padStart(8, "0")}`,
      kind: "date",
      outcome: "declined",
      key,
    });
    await at(now, "spell complete record", { events: [event(1), event(2)] });
    expect(await ask("see Bo tomorrow", "Here.md", now)).toEqual({});
    // In a daily note, the same words are another kind of place.
    put("Daily/2026-11-04.md", "Wednesday.\n");
    expect((await ask("see Bo tomorrow", "Daily/2026-11-04.md", now)).kind).toBe("date");
    expect((await ask("see Bo tomorrow", "Here.md", now + 31 * 86_400_000)).kind).toBe("date");
  });

  it("a restricted caller is told no date", async () => {
    put("Here.md", "Notes.\n");
    expect(
      await restricted("spell complete", {
        start: "call Mei tomorrow",
        note: "Here.md",
        date: true,
      }),
    ).toEqual({});
  });
});
