// A question finds the note that holds its words (Whiskers kind 8, docs/hand-checks-plan.md, part 8;
// the bug of 24 November 2026: "宽带什么时候续?" found nothing by its words). Questions in English,
// Chinese and mixed, made by the test kit from each note's own words, are searched by words: each
// must bring its note back (or, for words many notes hold, a full page of others).
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type GeneratedQuestion,
  generateVault,
  type NoteText,
  questionsFrom,
  readNotes,
} from "@pompom/testkit";
import { afterAll, describe, expect, test } from "vitest";
import { looksLikeQuestion as barLooksLikeQuestion } from "../../../../apps/web/src/question.ts";
import { parseNote } from "../markdown/parse.ts";
import { Vault } from "../vault/vault.ts";
import { looksLikeQuestion } from "./question.ts";
import { search } from "./search.ts";
import { SearchIndex } from "./store.ts";
import { chineseWords, identifierParts } from "./text.ts";

const SAMPLE = fileURLToPath(new URL("../../../../fixtures/sample-vault", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "pompom-questions-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A note's text as the index holds it: its paragraphs as core's parser reads them. */
const readable = (n: NoteText) =>
  parseNote(n.path, n.text)
    .paragraphs.map((p) => p.text)
    .join("\n");

/** Words search gives at most this many notes; a word in more of them may crowd a note out. */
const SHOWN = 50;

/**
 * Each question whose note words search did not bring back, with what came back. Never empty is
 * the promise; a note crowded out by a full page of others, each holding all the same words, is
 * not a miss (a page of notes without them would be: Claude's review, 27 November 2026).
 */
function missed(index: SearchIndex, notes: NoteText[], questions: GeneratedQuestion[]) {
  // A note's path is searched too (its title and folders), so its words count as held.
  // With the words the index adds for names in code style (getPassport holds "passport": Codex's
  // recheck, 27 November 2026).
  const texts = new Map(
    notes.map((n) => {
      const raw = `${n.path}\n${n.text}`.normalize("NFC");
      return [n.path, `${raw}\n${identifierParts(raw)}`.toLowerCase()];
    }),
  );
  // An English key as a whole word ("passports" does not hold "passport": Codex, 27 November
  // 2026), bounded by any letter not Latin too ("喜world风" holds "world", as the index splits
  // it); a Chinese one as written, as its character pairs are searched.
  const holds = (text: string, key: string) =>
    /^\p{Script=Han}+$/u.test(key)
      ? text.includes(key)
      : new RegExp(
          `(?<![\\p{Script=Latin}\\p{N}])${key.toLowerCase()}(?![\\p{Script=Latin}\\p{N}])`,
          "u",
        ).test(text);
  const holdsAll = (path: string, keys: string[]) =>
    keys.every((k) => holds(texts.get(path) ?? "", k));
  const out: { query: string; path: string; got: string[]; without?: string[] }[] = [];
  for (const q of questions) {
    const got = search(index, q.query, { limit: SHOWN }).map((r) => r.path);
    if (got.includes(q.path)) continue;
    const without = got.filter((p) => !holdsAll(p, q.keys));
    if (got.length >= SHOWN && without.length === 0) continue;
    out.push({
      query: q.query,
      path: q.path,
      got: got.slice(0, 3),
      ...(got.length >= SHOWN ? { without: without.slice(0, 3) } : {}),
    });
  }
  return out;
}

describe("a question finds the note that holds its words", () => {
  test("the test kit's questions read as questions, in all three kinds, the same for one seed", () => {
    const notes = readNotes(SAMPLE);
    const questions = questionsFrom(notes, { seed: 8, words: chineseWords, readable });
    expect(questions.length).toBeGreaterThan(notes.length);
    for (const kind of ["en", "zh", "mixed"] as const)
      expect(questions.some((q) => q.kind === kind)).toBe(true);
    // The bar puts its Ask row first by the same rule, so the walker's typed questions read as such.
    for (const q of questions) {
      expect(looksLikeQuestion(q.query), q.query).toBe(true);
      expect(barLooksLikeQuestion(q.query), q.query).toBe(true);
    }
    expect(questionsFrom(notes, { seed: 8, words: chineseWords, readable })).toEqual(questions);
    expect(questionsFrom(notes, { seed: 9, words: chineseWords, readable })).not.toEqual(questions);
    // A note added first changes no other note's questions, so a known failure can name one by id
    // (Claude's review, 27 November 2026).
    expect(new Set(questions.map((q) => q.id)).size).toBe(questions.length);
    const more = questionsFrom(
      [{ path: "a.md", text: "Extra passport words 新的护照" }, ...notes],
      { seed: 8, words: chineseWords, readable },
    );
    expect(more.filter((q) => q.path !== "a.md")).toEqual(questions);
    // Words the index leaves out (a comment or a pre block past a blank line) are never keys.
    const hidden = questionsFrom(
      [
        {
          path: "h.md",
          text: "My passport.\n\n<!--\nold\n\nforgotten wordings\n-->\n\n<pre>\nx\n\nhiddenpre\n</pre>\n",
        },
      ],
      { seed: 8 },
    );
    expect(hidden.flatMap((q) => q.keys)).toEqual(["passport"]);
    // Reference definitions, reference pictures' labels and entities are never keys; decomposed
    // letters make one word, as the index reads them (Codex, 27 November 2026).
    const keys = new Set(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].flatMap((seed) =>
        questionsFrom(
          [
            {
              path: "r.md",
              text: "Wait&hellip; pre\u0301paration\n\n![hiddenlabel][x] [shown][hiddenref]\n\n[x]: /x.png\n[hiddenref]: /y\n",
            },
          ],
          { seed },
        ).flatMap((q) => q.keys),
      ),
    );
    expect([...keys].sort()).toEqual(["préparation", "shown"]);
    // Notes with a capital .MD are notes too, as the vault reads them.
    const upper = join(root, "upper");
    mkdirSync(upper);
    writeFileSync(join(upper, "Passport.MD"), "My passport.\n");
    expect(readNotes(upper).map((n) => n.path)).toEqual(["Passport.MD"]);
    // Keys are in the question's own order.
    for (const q of questions) {
      const at = q.keys.map((k) => q.query.indexOf(k));
      expect(at, q.id).toEqual([...at].sort((x, y) => x - y));
    }
  });

  test("in the sample vault", () => {
    const vault = join(root, "sample");
    cpSync(SAMPLE, vault, { recursive: true });
    const index = new SearchIndex(new Vault(vault), join(root, "sample-cache"));
    try {
      index.sync();
      for (const seed of [8, 9, 10]) {
        const notes = readNotes(vault);
        const questions = questionsFrom(notes, { seed, words: chineseWords, readable });
        expect(missed(index, notes, questions), `seed ${seed}`).toEqual([]);
      }
    } finally {
      index.close();
    }
  }, 60_000);

  test("in a generated vault of 300 notes, English, Chinese and mixed", () => {
    const vault = join(root, "generated");
    generateVault({ out: vault, notes: 300, seed: 21 });
    const index = new SearchIndex(new Vault(vault), join(root, "generated-cache"));
    try {
      index.sync();
      const notes = readNotes(vault);
      const questions = questionsFrom(notes, { seed: 8, words: chineseWords, readable });
      expect(missed(index, notes, questions)).toEqual([]);
    } finally {
      index.close();
    }
  }, 120_000);
});
