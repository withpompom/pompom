// Completion's phrases held between answers (docs/completion-plan.md, section 3): a context kept
// current note by note, the note in front of you laid over it less the paragraph at the caret,
// public notes only for a public audience, and memory kept within its bound.
import { describe, expect, test } from "vitest";
import { type PhraseAsk, type PhraseCounter, PhraseHolder } from "./phrase-context.ts";
import { nextWords, yourPhrases } from "./phrases.ts";

/** A vault in memory: each note's text, whether it is public, and a stamp per change. */
function vault(notes: Record<string, string>) {
  const texts = new Map(Object.entries(notes));
  const stamps = new Map<string, number>();
  const secret = new Set<string>();
  return {
    set(path: string, text: string) {
      texts.set(path, text);
      stamps.set(path, (stamps.get(path) ?? 0) + 1);
    },
    hide: (path: string) => secret.add(path),
    member: (path: string) => ({
      path,
      stamp: String(stamps.get(path) ?? 0),
      size: Buffer.byteLength(texts.get(path) ?? ""),
    }),
    read: (path: string) => {
      const text = texts.get(path);
      return text === undefined ? undefined : { text, public: !secret.has(path) };
    },
  };
}

/** A counter that tallies which notes it counted. */
function tally() {
  const counted: string[] = [];
  const count: PhraseCounter = async (path, text) => {
    counted.push(path);
    return yourPhrases(path, text);
  };
  return { counted, count };
}

/** A paragraph of its own each time (the same paragraph in two notes would count once). */
let made = 0;
const phrase = (word: string) => `Dark forest ${word}. Note ${made++}.`;

function ask(v: ReturnType<typeof vault>, paths: string[], o: Partial<PhraseAsk> = {}): PhraseAsk {
  return {
    path: "Here.md",
    members: paths.map((p) => v.member(p)),
    read: v.read,
    publicOnly: false,
    ...o,
  };
}

describe("a context held between answers", () => {
  test("a changed note is counted again on its own; the others are not", async () => {
    const v = vault({
      "A.md": phrase("theory"),
      "B.md": phrase("theory"),
      "C.md": phrase("theory"),
    });
    const t = tally();
    const holder = new PhraseHolder({ count: t.count });
    const paths = ["A.md", "B.md", "C.md"];
    expect(nextWords(await holder.view(ask(v, paths)), ["dark", "forest"])).toEqual(["theory"]);
    expect(t.counted.sort()).toEqual(paths);
    v.set("C.md", phrase("law"));
    t.counted.length = 0;
    expect(nextWords(await holder.view(ask(v, paths)), ["dark", "forest"])).toEqual([]);
    expect(t.counted).toEqual(["C.md"]);
    // A note leaving the context takes its counts with it.
    v.set("C.md", phrase("theory"));
    expect(nextWords(await holder.view(ask(v, paths)), ["dark", "forest"])).toEqual(["theory"]);
    expect(nextWords(await holder.view(ask(v, ["A.md", "B.md"])), ["dark", "forest"])).toEqual([]);
  });

  test("the note in front of you counts, less the paragraph at the caret", async () => {
    const v = vault({
      "A.md": phrase("theory"),
      "Here.md": `${phrase("theory")}\n\nMore words.\n\n${phrase("theory")}\n`,
    });
    const holder = new PhraseHolder();
    const own = { stamp: "0", size: 10 };
    const here = (line?: number) =>
      holder.view(
        ask(v, ["A.md"], { own: line === undefined ? own : { ...own, leaveOutLine: line } }),
      );
    // One note around, and two paragraphs here: three.
    expect(nextWords(await here(), ["dark", "forest"])).toEqual(["theory"]);
    // The caret in the last paragraph: it is left out, and only two paragraphs remain.
    expect(nextWords(await here(5), ["dark", "forest"])).toEqual([]);
    // In the paragraph between, nothing is lost.
    expect(nextWords(await here(3), ["dark", "forest"])).toEqual(["theory"]);
    // Not counted at all (unsaved changes): one.
    expect(nextWords(await holder.view(ask(v, ["A.md"])), ["dark", "forest"])).toEqual([]);
  });

  test("for a public audience, a note whose own bytes say private is left out", async () => {
    const v = vault({
      "A.md": phrase("theory"),
      "B.md": phrase("theory"),
      "C.md": phrase("theory"),
    });
    const holder = new PhraseHolder();
    const paths = ["A.md", "B.md", "C.md"];
    // Counted first for every note, so its counts are held.
    expect(nextWords(await holder.view(ask(v, paths)), ["dark", "forest"])).toEqual(["theory"]);
    v.hide("C.md");
    v.set("C.md", phrase("theory"));
    expect(
      nextWords(await holder.view(ask(v, paths, { publicOnly: true })), ["dark", "forest"]),
    ).toEqual([]);
    expect(nextWords(await holder.view(ask(v, paths)), ["dark", "forest"])).toEqual(["theory"]);
  });

  test("memory is kept within its bound, the newest context always held", async () => {
    const notes: Record<string, string> = {};
    for (let i = 0; i < 40; i++)
      notes[`N${i}.md`] = `${phrase("theory")} Word${i} more${i} here${i}.`;
    const v = vault(notes);
    const holder = new PhraseHolder({ memory: 8_000 });
    for (let i = 0; i < 10; i++)
      await holder.view(
        ask(v, [`N${i}.md`, `N${i + 10}.md`, `N${i + 20}.md`], { path: `Here${i}.md` }),
      );
    const held = holder.held();
    expect(held.contexts).toBeGreaterThanOrEqual(1);
    expect(held.bytes).toBeLessThanOrEqual(8_000 + 8_000);
    expect(held.notes).toBeLessThan(30);
    // Let go, a context is built again from the notes and answers the same.
    const again = await holder.view(ask(v, ["N0.md", "N10.md", "N20.md"], { path: "Here0.md" }));
    expect(nextWords(again, ["dark", "forest"])).toEqual(["theory"]);
  });

  test("two answers at once count a note once and agree", async () => {
    const v = vault({
      "A.md": phrase("theory"),
      "B.md": phrase("theory"),
      "C.md": phrase("theory"),
    });
    const t = tally();
    const holder = new PhraseHolder({ count: t.count });
    const paths = ["A.md", "B.md", "C.md"];
    const [x, y] = await Promise.all([holder.view(ask(v, paths)), holder.view(ask(v, paths))]);
    expect(nextWords(x, ["dark", "forest"])).toEqual(["theory"]);
    expect(nextWords(y, ["dark", "forest"])).toEqual(["theory"]);
    expect(t.counted.sort()).toEqual(paths);
  });
});
