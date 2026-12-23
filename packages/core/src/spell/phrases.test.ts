// Completion's phrases (docs/completion-plan.md, section 2): runs read from the Markdown, counted
// per paragraph, and the rules that decide when the next words show.
import { describe, expect, test } from "vitest";
import {
  addNote,
  contextCounts,
  END,
  emptyCounts,
  lessTaken,
  nextWords,
  notePhrases,
  phraseKeysOf,
  removeNote,
  runsOf,
  viewOf,
  wordsBefore,
  yourPhrases,
} from "./phrases.ts";

/** A context made of notes, each a list of paragraphs. */
const context = (...notes: string[][]) =>
  contextCounts(notes.map((paras) => notePhrases(paras.join("\n\n"))));

describe("runs", () => {
  test("punctuation and line breaks end a run; every word is kept, lower-cased", () => {
    expect(runsOf("Dark forest theory, and then.\nNext line")).toEqual([
      ["dark", "forest", "theory"],
      ["and", "then"],
      ["next", "line"],
    ]);
  });

  test("Chinese and digits end a run; an apostrophe stays inside a word", () => {
    expect(runsOf("We don’t read 三体 twice 3 times")).toEqual([
      ["we", "don't", "read"],
      ["twice"],
      ["times"],
    ]);
  });

  test("code, maths and a link's target are not prose; a link's shown text is", () => {
    const ps = notePhrases(
      "Use `gold coin` here and $x y$ there, see [[Some Note|the dark forest]] now.\n\n```\ncode words here\n```",
    );
    const keys = ps.flatMap((p) => [...p.counts.keys()]);
    expect(keys).not.toContain("gold\u0001coin");
    expect(keys.some((k) => k.startsWith("code"))).toBe(false);
    expect(keys.some((k) => k.startsWith("some"))).toBe(false);
    expect(keys).toContain(`the\u0001dark`);
  });

  test("a sentence's end counts as nothing following", () => {
    const [p] = notePhrases("Dark forest.");
    expect(p?.counts.get(`forest\u0001${END}`)).toBe(1);
    expect(p?.counts.get(`dark forest\u0001${END}`)).toBe(1);
  });
});

describe("the next words", () => {
  test("a phrase in three paragraphs of two notes shows, word by word, up to its end", () => {
    const c = context(
      ["Dark forest theory. One.", "Dark forest theory. Two."],
      ["Dark forest theory. Three."],
    );
    expect(nextWords(c, ["dark"])).toEqual(["forest", "theory"]);
    expect(nextWords(c, ["the", "dark", "forest"])).toEqual(["theory"]);
  });

  test("one paragraph copied into many notes counts once", () => {
    const c = context(["Dark forest theory."], ["Dark forest theory."], ["Dark forest theory."]);
    expect(nextWords(c, ["dark"])).toEqual([]);
  });

  test("three uses in one paragraph are not enough: two paragraphs at least", () => {
    const c = context(["Dark forest theory, dark forest theory, dark forest theory."]);
    expect(nextWords(c, ["dark"])).toEqual([]);
  });

  test("nothing is a rival: a context that mostly ends a sentence shows no ghost", () => {
    const ended = Array.from({ length: 6 }, (_, i) => `Dark forest. Note ${"abcdef"[i]}.`);
    const went = Array.from({ length: 3 }, (_, i) => `Dark forest theory ${"xyz"[i]}.`);
    const c = context(ended, went);
    expect(nextWords(c, ["dark", "forest"])).toEqual([]);
    // The word before still goes on clearly.
    expect(nextWords(c, ["dark"])).toEqual(["forest"]);
  });

  test("a one-word context never overrules a two-word one that has shown rivals", () => {
    const c = context(
      ["The dark forest one.", "The dark night two."],
      Array.from({ length: 8 }, (_, i) => `A dark forest ${"abcdefgh"[i]}.`),
    );
    expect(nextWords(c, ["the", "dark"])).toEqual([]);
    // Unseen two words: the one word is asked, and goes on to what follows it nine times in ten.
    expect(nextWords(c, ["some", "dark"])).toEqual(["forest"]);
  });

  test("a context of function words only never leads", () => {
    const c = context(Array.from({ length: 5 }, (_, i) => `Out of the forest ${"abcde"[i]}.`));
    expect(nextWords(c, ["of", "the"])).toEqual([]);
    // Nor does a ghost run on through one: after "out of", "the" alone adds too little.
    expect(nextWords(c, ["out", "of"])).toEqual([]);
  });

  test("a ghost of fewer than four letters, or of function words only, never shows", () => {
    const c = context(Array.from({ length: 5 }, (_, i) => `My dog is. ${"abcde"[i]}`));
    expect(nextWords(c, ["dog"])).toEqual([]);
  });
});

describe("step 2: keeping a context current, and the rules' finer points", () => {
  const three = [
    ["Dark forest theory. One."],
    ["Dark forest theory. Two."],
    ["Dark forest theory. Three."],
  ].map((paras) => notePhrases(paras.join("\n\n")));

  test("a note taken away again leaves the counts as they were without it", () => {
    const c = emptyCounts();
    for (const n of three) addNote(c, n);
    expect(nextWords(c, ["dark"])).toEqual(["forest", "theory"]);
    removeNote(c, three[2] as never);
    expect(nextWords(c, ["dark"])).toEqual([]);
    const fresh = contextCounts(three.slice(0, 2));
    expect([...c.byContext].sort()).toEqual([...fresh.byContext].sort());
    expect([...c.seen].sort()).toEqual([...fresh.seen].sort());
    expect(c.words).toBe(fresh.words);
  });

  test("a paragraph two notes hold counts once, and still counts when one copy goes", () => {
    const same = notePhrases("Dark forest theory. Four.");
    const c = emptyCounts();
    for (const n of [...three, same, same]) addNote(c, n);
    expect(c.byContext.get("dark")?.get("forest")).toEqual([4, 4]);
    removeNote(c, same);
    expect(c.byContext.get("dark")?.get("forest")).toEqual([4, 4]);
    removeNote(c, same);
    expect(c.byContext.get("dark")?.get("forest")).toEqual([3, 3]);
  });

  test("a phrase holding a common slip is not counted", () => {
    const c = context(
      ["Teh forest burns. One."],
      ["Teh forest burns. Two."],
      ["Teh forest burns. Three."],
    );
    expect(c.byContext.has("teh")).toBe(false);
    expect(c.byContext.get("forest")?.get("burns")).toEqual([3, 3]);
    expect(c.byContext.has("teh forest")).toBe(false);
  });

  test("each paragraph knows its lines", () => {
    const ps = notePhrases("---\ntags: [x]\n---\nFirst words here.\n\nSecond words\nrun on.\n");
    expect(ps.map((p) => [p.from, p.to])).toEqual([
      [4, 4],
      [6, 7],
    ]);
  });

  test("a clip or an agent's note gives no phrases", () => {
    expect(yourPhrases("A.md", "Dark forest theory here.")).not.toEqual([]);
    expect(
      yourPhrases("A.md", "---\nsource: https://example.com/x\n---\nDark forest theory."),
    ).toEqual([]);
  });

  test("the words a phrase goes on from reach the end, with only spaces after", () => {
    expect(wordsBefore("We read the dark forest ")).toEqual([
      "we",
      "read",
      "the",
      "dark",
      "forest",
    ]);
    expect(wordsBefore("One. Dark forest ")).toEqual(["dark", "forest"]);
    expect(wordsBefore("Dark forest. ")).toEqual([]);
    expect(wordsBefore("Dark forest")).toEqual([]);
    expect(wordsBefore("我们读了 dark ")).toEqual(["dark"]);
    expect(wordsBefore("dark 三体 ")).toEqual([]);
  });

  test("one letter typed narrows to a phrase; letters that fit nothing show nothing", () => {
    const c = contextCounts(three);
    expect(nextWords(c, ["dark", "forest"], "t")).toEqual(["theory"]);
    expect(nextWords(c, ["dark"], "f")).toEqual(["forest", "theory"]);
    expect(nextWords(c, ["dark", "forest"], "x")).toEqual([]);
    // The word typed whole has nothing left to add.
    expect(nextWords(c, ["dark", "forest"], "theory")).toEqual([]);
  });

  test("letters typed rule out the rivals that do not begin with them, and the sentence's end", () => {
    const ended = Array.from({ length: 6 }, (_, i) => `Dark forest. Note ${"abcdef"[i]}.`);
    const went = Array.from({ length: 3 }, (_, i) => `Dark forest theory ${"xyz"[i]}.`);
    const c = context(ended, went);
    expect(nextWords(c, ["dark", "forest"])).toEqual([]);
    expect(nextWords(c, ["dark", "forest"], "th")).toEqual(["theory"]);
  });

  test("the note in front of you ranks double but never stands in for real uses", () => {
    const base = contextCounts([notePhrases("Dark forest theory. One.\n\nDark forest law. Two.")]);
    const mine = contextCounts([notePhrases("Dark forest theory. Mine.")]);
    // Theory: 2 real uses, weighted 3; law 1: three times as likely, but two real uses only.
    expect(nextWords(viewOf(base, mine), ["dark", "forest"])).toEqual([]);
    addNote(base, notePhrases("Dark forest theory. Again."));
    // Theory: 3 real uses in 3 paragraphs, weighted 4, against law's 1.
    expect(nextWords(viewOf(base, mine), ["dark", "forest"])).toEqual(["theory"]);
    // Law in the note in front of you weighs 3 against theory's 2: no clear winner.
    const law = contextCounts([notePhrases("Dark forest law. Mine.")]);
    expect(nextWords(viewOf(base, law), ["dark", "forest"])).toEqual([]);
  });
});

describe("step 7: a phrase Tab wrote, left out", () => {
  test("the counts a ghost's words add: each word with the word before and the two before", () => {
    expect(phraseKeysOf(["now", "the", "dark"], ["forest", "theory"])).toEqual([
      "dark\u0001forest",
      "the dark\u0001forest",
      "forest\u0001theory",
      "dark forest\u0001theory",
    ]);
    // One word before: no two-word context for the first.
    expect(phraseKeysOf(["dark"], ["forest"])).toEqual(["dark\u0001forest"]);
  });

  test("taken uses come off a follower's uses and weight, its paragraphs as far as they go, and the context's seen", () => {
    const base = context(
      ["Dark forest theory one."],
      ["Dark forest theory two."],
      ["Dark forest theory three."],
      ["Dark forest law four."],
    );
    const view = viewOf(base);
    expect(view.followers("dark forest").map((f) => [f.next, f.uses, f.paras])).toEqual([
      ["theory", 3, 3],
      ["law", 1, 1],
    ]);
    const less = lessTaken(view, (ctx, next) =>
      ctx === "dark forest" && next === "theory" ? { uses: 2, weight: 2 } : undefined,
    );
    expect(less.followers("dark forest").map((f) => [f.next, f.uses, f.weight, f.paras])).toEqual([
      ["law", 1, 1, 1],
      ["theory", 1, 1, 1],
    ]);
    expect(less.seen("dark forest")).toBe(view.seen("dark forest") - 2);
    expect(nextWords(view, ["dark", "forest"])).toEqual(["theory"]);
    expect(nextWords(less, ["dark", "forest"])).toEqual([]);
    // All of a follower's uses taken: it goes, never below nothing.
    const gone = lessTaken(view, (_ctx, next) =>
      next === "law" ? { uses: 5, weight: 5 } : undefined,
    );
    expect(gone.followers("dark forest").map((f) => f.next)).toEqual(["theory"]);
  });
});
