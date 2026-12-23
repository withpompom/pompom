import { describe, expect, test } from "vitest";
import { dictionaries, isSlip, isWord } from "./check.ts";
import { restFrom, withoutTypedCopy } from "./engine.ts";
import { checkable, proseWords } from "./prose.ts";
import { distance, oneEditAway, suggest } from "./suggest.ts";

const words = (text: string) => proseWords(text).map((w) => w.word);
const none = () => false;

describe("the words of a note's own prose (docs/spelling-plan.md, section 1)", () => {
  test("prose is checked; code, maths, HTML, properties, links' targets and tags are not", () => {
    const text = [
      "---",
      "title: Propperty words",
      "---",
      "A paragrafe with `inlyne code` and $$x$$ maths.",
      "",
      "```",
      "codde block",
      "```",
      "",
      "<div>htmll</div>",
      "",
      "See [[Targett note|shown wordz]] and [[Onlytarget]] and [linkk text](https://exampel.com).",
      "",
      "A #tagg here, https://www.addres.com/pathh and someone@mailbox.com and notes/fyle.md too.",
    ].join("\n");
    expect(words(text)).toEqual([
      "paragrafe",
      "with",
      "and",
      "maths",
      "See",
      "shown",
      "wordz",
      "and",
      "and",
      "linkk",
      "text",
      "here",
      "and",
      "and",
      "too",
    ]);
  });

  test("short words, capitals, capitals inside and digits are left alone", () => {
    expect(checkable("NASA")).toBe(false);
    expect(checkable("iPhone")).toBe(false);
    expect(checkable("GitHub")).toBe(false);
    expect(checkable("an")).toBe(false);
    expect(checkable("Teh")).toBe(true);
    expect(words("abc123 and 3rd and v2 word")).toEqual(["and", "and", "word"]);
  });

  test("Chinese is never checked; in mixed text the English words are", () => {
    expect(words("今天我们讨论 graphology 和 recieve 的问题。")).toEqual(["graphology", "recieve"]);
  });

  test("a link's shown words with spaces around them keep their places (Claude review)", () => {
    const text = "See [[Some note| shown wordz ]] here.";
    const found = proseWords(text);
    expect(found.map((w) => w.word)).toEqual(["See", "shown", "wordz", "here"]);
    for (const w of found) expect(text.slice(w.from, w.to)).toBe(w.word);
  });

  test("apostrophes and hyphens stay inside the word; offsets point at it", () => {
    const text = "We don't know Me's well-read friend.";
    const found = proseWords(text);
    expect(found.map((w) => w.word)).toEqual(["don't", "know", "Me's", "well-read", "friend"]);
    for (const w of found) expect(text.slice(w.from, w.to)).toBe(w.word);
  });

  test("a capital counts as a name's sign only in the middle of a sentence, in English or Chinese", () => {
    const mid = (text: string) =>
      proseWords(text)
        .filter((w) => w.midCap)
        .map((w) => w.word);
    expect(mid("Then we met Wenjie at noon. Later the rain.")).toEqual(["Wenjie"]);
    expect(mid("你好。Wenjie came, and so did Pompom")).toEqual(["Pompom"]);
    expect(mid("Wenjie\nAnother line")).toEqual([]);
  });
});

describe("emoji short names are names, not prose (docs/emoji-plan.md, section 3)", () => {
  test(":tada: and a :name being typed are left out; the words around them stay", () => {
    expect(words("Shipped it :tada: today")).toEqual(["Shipped", "today"]);
    expect(words("great work :thumbsup: and :heart_eyes:")).toEqual(["great", "work", "and"]);
    expect(words("then :rocke")).toEqual(["then"]);
    // A colon after a word is ordinary punctuation: the word after it is prose.
    expect(words("Note: remember this")).toEqual(["Note", "remember", "this"]);
    expect(words("ratio 2:1 and time 10:30 here")).toEqual(["ratio", "and", "time", "here"]);
  });
});

describe("whether a word is a word, and what it may have meant (sections 1 and 8)", async () => {
  const d = await dictionaries();

  test("either English is a word, whichever is chosen; slips never are", () => {
    for (const w of [
      "colour",
      "color",
      "organise",
      "organize",
      "don't",
      "Zuvi's",
      "well-read",
      "The",
    ])
      expect(
        isWord(d, w, (x) => x.toLowerCase() === "zuvi"),
        w,
      ).toBe(true);
    for (const w of ["teh", "recieve", "paragrafe"]) expect(isWord(d, w, none), w).toBe(false);
    // A slip never counts, even when your notes use it.
    expect(isWord(d, "recieve", () => true)).toBe(false);
    expect(isSlip("Teh")).toBe(true);
  });

  test("accented spellings of plain words are words: café, naïve", () => {
    expect(isWord(d, "café", none)).toBe(true);
    expect(isWord(d, "naïve", none)).toBe(true);
  });

  test("your words and your dictionary are words, in any capitals", () => {
    const yours = new Set(["wenjie", "pompomify"]);
    const known = (w: string) => yours.has(w.toLowerCase());
    expect(isWord(d, "Wenjie", known)).toBe(true);
    expect(isWord(d, "pompomify", known)).toBe(true);
    expect(isWord(d, "pompomfy", known)).toBe(false);
  });

  test("suggestions: the slip's fix first, capitals kept, the chosen English", () => {
    const yours = new Map<string, number>();
    expect(suggest(d, "british", "teh", { yours })[0]).toBe("the");
    expect(suggest(d, "british", "Teh", { yours })[0]).toBe("The");
    expect(suggest(d, "british", "recieve", { yours })[0]).toBe("receive");
    expect(suggest(d, "british", "colur", { yours })).toContain("colour");
    expect(suggest(d, "american", "colur", { yours })).toContain("color");
    expect(suggest(d, "british", "beautifull", { yours }).length).toBeLessThanOrEqual(5);
  });

  test("suggestions rank your words, the note in front of you and an earlier choice", () => {
    const yours = new Map([["wenjie", 12]]);
    expect(suggest(d, "british", "Wenjei", { yours })[0]).toBe("Wenjie");
    const inNote = new Set(["graphology"]);
    expect(suggest(d, "british", "graphalogy", { yours, inNote })[0]).toBe("graphology");
    expect(suggest(d, "british", "teh", { yours, chosen: "ten" })[0]).toBe("ten");
  });

  test("a swap of two letters is one edit", () => {
    expect(distance("teh", "the")).toBe(1);
    expect(distance("recieve", "receive")).toBe(1);
    expect(distance("abc", "xyz")).toBe(3);
  });
});

describe("the start's half-typed copy (the word drop, 10 November 2026)", () => {
  test("exactly one vault use and NOTE_WEIGHT come off, and the rest are ordered again", () => {
    const found = [
      { word: "car", weight: 6 },
      { word: "carpet", weight: 5 },
    ];
    const less = withoutTypedCopy("Car", found, new Set(["car"]));
    // 6 less 5 leaves "car" at 1: "carpet" leads (5 of 6 uses) and completes.
    expect(less).toEqual([
      { word: "carpet", weight: 5 },
      { word: "car", weight: 1 },
    ]);
    expect(restFrom("car", less)).toBe("pet");
    // Not in the note: nothing comes off, and "car" holds "carpet" off.
    expect(withoutTypedCopy("car", found, new Set())).toBe(found);
    expect(restFrom("car", found)).toBeUndefined();
  });
});

describe("words one edit away, for repeated typos (Hunt P, 12 November 2026)", () => {
  const words = new Set(["the", "because", "necessary", "government", "cat", "cut", "London"]);
  const known = (w: string) => words.has(w);
  test("a swap, a missing letter, an extra letter and a wrong one", () => {
    expect(oneEditAway("teh", known)).toEqual(["the"]);
    expect(oneEditAway("becuase", known)).toEqual(["because"]);
    expect(oneEditAway("necesary", known)).toEqual(["necessary"]);
    expect(oneEditAway("goverment", known)).toEqual(["government"]);
    expect(oneEditAway("governmment", known)).toEqual(["government"]);
  });
  test("kept in the typo's capitals, a name found in its own", () => {
    expect(oneEditAway("Becuase", known)).toEqual(["Because"]);
    expect(oneEditAway("Lodnon", known)).toEqual(["London"]);
    expect(oneEditAway("lodnon", known)).toEqual(["London"]);
    expect(oneEditAway("BECUASE", known)).toEqual(["BECAUSE"]);
  });
  test("a key beside the meant one first, and nothing for a word two edits away", () => {
    // "cyt": u sits beside y, a does not.
    expect(oneEditAway("cyt", known)).toEqual(["cut", "cat"]);
    expect(oneEditAway("bcause", known)).toEqual(["because"]);
    expect(oneEditAway("bcuase", known)).toEqual([]);
  });
});
