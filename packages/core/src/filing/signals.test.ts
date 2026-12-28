import { describe, expect, it } from "vitest";
import type { Passage } from "./passages.ts";
import {
  because,
  becauseAll,
  destinationsOf,
  sharedWords,
  shortTitle,
  type Topics,
  topicWords,
} from "./signals.ts";

describe("topical support for a link (links round, 23 November 2026)", () => {
  it("reads uncommon words in an alphabet and Chinese pairs, leaving out grammar, links, addresses and code", () => {
    expect([...topicWords("The café's naïve roasted Oolong")].sort()).toEqual([
      "café's",
      "naïve",
      "oolong",
      "roasted",
    ]);
    expect(
      topicWords("[[Gripper|soft fingers]] [x](https://a.com/y) https://www.b.org/z `code here`")
        .size,
    ).toBe(0);
    expect([...topicWords("我们一直没有喝岩茶")].sort()).toEqual(["喝岩", "岩茶"]);
    expect(
      [
        ...topicWords("https://a.com/c，喝岩茶 <https://a.com/c，机器人> www.b.com/roasted，好"),
      ].sort(),
    ).toEqual(["喝岩", "岩茶"]);
    expect(topicWords("---\ntitle: Teapot\n---\nkettle").has("teapot")).toBe(false);
    // Reference links, their definitions, longer code spans and e-mail addresses too (Codex review).
    expect(
      topicWords(
        "[roasted clay teapot][ref] ``roasted `clay` teapot`` <roasted.clay@teapot.com> roasted.clay@teapot.com\n[ref]: https://x.org/roasted",
      ).size,
    ).toBe(0);
    // A shortcut reference is a link only when defined; plain brackets keep their words.
    expect(topicWords("[roasted clay teapot]\n\n[Roasted clay teapot]: https://x.org").size).toBe(
      0,
    );
    expect(topicWords("[roasted clay teapot]").size).toBe(3);
  });

  it("counts words shared with a note, never the note's title or aliases", () => {
    const note = topicWords("Roasted oolong from Wuyi in the clay teapot");
    expect(sharedWords("roasted oolong wuyi clay", note, ["Oolong", "Wuyi tea"])).toBe(2);
    // A compatibility ideograph is the same character once composed.
    expect(sharedWords("岩茶隆", topicWords("岩茶隆"), [])).toBeGreaterThanOrEqual(1);
  });
});

describe("short titles and headings alone, as one-answer suggestions (24 November 2026: a + c)", () => {
  const notes: Record<string, string[]> = {
    "Tech/MacBook Air.md": ["MacBook Air", "Air"],
    "Pompom Dev.md": ["Pompom Dev"],
    "People/Seeds.md": ["Seeds"],
    "Garden/Tomato seedlings indoors.md": ["Tomato seedlings indoors"],
    "Tea/茶席.md": ["茶席"],
    "Robot arm.md": ["Robot arm"],
    "Running/Race day checklist.md": ["Race day checklist"],
    "Running/Hackney Half.md": ["Hackney Half"],
    "Tech/Studio Display.md": ["Studio Display", "Apple 27 inch monitor"],
    "Tech/iPad Pro.md": ["iPad Pro"],
    "Claude.md": ["Claude"],
    "Tools.md": ["Tools"],
    "Claude Code.md": ["Claude Code"],
    "Work.md": ["Work"],
    "Battery.md": ["Battery"],
    "Robot arm calibration.md": ["Robot arm calibration"],
    "工作.md": ["工作"],
    "Tea/茶道具.md": ["茶道具"],
  };
  const key = (s: string) => s.normalize("NFC").toLowerCase().trim();
  const topics: Topics = {
    resolve: (t) => Object.keys(notes).find((p) => key(notes[p]?.[0] ?? "") === key(t)),
    byName: (k) => Object.keys(notes).filter((p) => notes[p]?.some((n) => key(n) === k)),
    namesOf: (p) => notes[p] ?? [],
    wordsOf: () => new Set(),
  };
  const passage = (text: string, headingPath: string[] = [], links: string[] = []): Passage =>
    ({
      kind: "paragraph",
      pos: 0,
      text,
      source: text,
      hash: "h",
      line: 1,
      endLine: 1,
      start: 0,
      end: text.length,
      anchorAt: text.length,
      headingPath,
      task: false,
      links: links.map((target) => ({ target, markdown: false })),
      tags: [],
    }) as Passage;
  const all = () => true;
  const day = "Daily/2026-11-24.md";

  it("knows a short title: the whole title, two words or more, no Chinese, not distinctive", () => {
    expect(shortTitle("MacBook Air", "MacBook Air")).toBe(true);
    expect(shortTitle("macbook air", "MacBook Air")).toBe(true);
    expect(shortTitle("Air", "MacBook Air")).toBe(false); // an alias, and one word
    expect(shortTitle("Seeds", "Seeds")).toBe(false);
    expect(shortTitle("Tomato seedlings indoors", "Tomato seedlings indoors")).toBe(false); // distinctive
    expect(shortTitle("茶席", "茶席")).toBe(false);
  });

  it("a short title early in a paragraph names its note, but never in the one-press set", () => {
    const d = destinationsOf(
      passage("MacBook Air battery is down to 80 percent after two years of daily use."),
      day,
      topics,
      all,
    );
    expect(d.to?.path).toBe("Tech/MacBook Air.md");
    expect(d.to?.sure).toBe(false);
    expect(d.to?.evidence).toEqual([
      { kind: "mention", name: "MacBook Air", times: 1, early: true, short: true },
    ]);
  });

  it("a short title late, a one-word title, or an alias alone names nothing", () => {
    const late =
      "Spent the morning sorting cables and boxes, then finally looked at the MacBook Air.";
    expect(destinationsOf(passage(late), day, topics, all).to).toBeUndefined();
    expect(
      destinationsOf(passage("Seeds came by for tea today and we talked."), day, topics, all).to,
    ).toBeUndefined();
    expect(
      destinationsOf(passage("Air is fine again after the update."), day, topics, all).to,
    ).toBeUndefined();
  });

  it("a link that places a home leaves short titles as support only", () => {
    const d = destinationsOf(
      passage("MacBook Air notes go with the [[Robot arm]] build log today.", [], ["Robot arm"]),
      day,
      topics,
      all,
    );
    expect(d.to?.path).toBe("Robot arm.md");
    expect(d.also).toEqual([]);
  });

  it("a heading holding a note's title names it alone, as a one-answer suggestion", () => {
    const d = destinationsOf(passage("Moved the joints again, still loose."), day, topics, all);
    expect(d.to).toBeUndefined();
    const h = destinationsOf(
      passage("Moved the joints again, still loose.", ["Robot arm progress"]),
      day,
      topics,
      all,
    );
    expect(h.to?.path).toBe("Robot arm.md");
    expect(h.to?.sure).toBe(false);
    // Chinese too: the heading holds the title, of three characters or more (two are often one
    // everyday word, so 茶席 alone in a heading is left to meaning: Claude's recheck, 28 November 2026).
    const zh = destinationsOf(
      passage("今天换了新的桌布和茶杯。", ["新的茶道具"]),
      day,
      topics,
      all,
    );
    expect(zh.to?.path).toBe("Tea/茶道具.md");
    expect(zh.to?.sure).toBe(false);
    expect(
      destinationsOf(passage("今天换了新的桌布和茶杯。", ["茶席布置"]), day, topics, all).to,
    ).toBeUndefined();
    // A title inside a link in the heading is the link's, and a note that may not take it is left.
    expect(
      destinationsOf(passage("Moved the joints again.", ["[[Robot arm]] notes"]), day, topics, all)
        .to,
    ).toBeUndefined();
    expect(
      destinationsOf(passage("Moved the joints again.", ["Robot arm"]), day, topics, () => false)
        .to,
    ).toBeUndefined();
  });

  it("a heading that only supports a short title keeps it a one-answer suggestion", () => {
    const d = destinationsOf(
      passage("Pompom Dev build is slow on the cloud Mac again tonight.", ["Pompom Dev"]),
      day,
      topics,
      all,
    );
    expect(d.to?.path).toBe("Pompom Dev.md");
    expect(d.to?.sure).toBe(false);
    expect(d.to?.evidence.map((e) => e.kind)).toEqual(["mention", "heading"]);
  });

  it("a short title alone never ties with a clearer home (sure bench, 27 November 2026)", () => {
    const p = passage(
      "Race day checklist for the Hackney Half: gels, bib safety pins, throwaway jumper.",
    );
    const found = destinationsOf(p, day, topics, all, all);
    expect(found.tied).toEqual([]);
    expect(found.to?.path).toBe("Running/Race day checklist.md");
    expect(found.to?.sure).toBe(true);
    expect(found.also).toEqual([]);
  });

  // Claude review r1, 27 November 2026.
  it("a distinctive alias after the short title still finds the note as before, sure", () => {
    const p = passage("Studio Display arrived today; the Apple 27 inch monitor is lovely.");
    const d = destinationsOf(p, day, topics, all, all);
    expect(d.to?.path).toBe("Tech/Studio Display.md");
    expect(d.to?.sure).toBe(true);
  });
  it("a short title that goes never takes a mention from the home that stays", () => {
    const p = {
      ...passage("Claude Code setup went well #claude #tools"),
      tags: ["claude", "tools"],
    };
    const d = destinationsOf(p, day, topics, all, all);
    expect(d.tied).toEqual([]);
    expect(d.to?.path).toBe("Claude.md");
    expect(d.to?.sure).toBe(true);
  });
  it("headings alone: two words or more, the narrower title goes, a tie says why", () => {
    const tie = destinationsOf(
      passage("Sold one of them.", ["MacBook Air and iPad Pro"]),
      day,
      topics,
      all,
      all,
    );
    expect(tie.tied.map((c) => c.path).sort()).toEqual(["Tech/MacBook Air.md", "Tech/iPad Pro.md"]);
    expect(becauseAll(tie.tied, (p) => notes[p]?.[0] ?? p)).toBe(
      "It is under the heading MacBook Air and iPad Pro",
    );
    expect(
      destinationsOf(passage("A long day.", ["Work"]), day, topics, all, all).to,
    ).toBeUndefined();
    const one = destinationsOf(passage("It died.", ["MacBook Air battery"]), day, topics, all, all);
    expect(one.to?.path).toBe("Tech/MacBook Air.md");
    expect(one.tied).toEqual([]);
    const wide = destinationsOf(
      passage("Went well.", ["Robot arm calibration notes"]),
      day,
      topics,
      all,
      all,
    );
    expect(wide.to?.path).toBe("Robot arm calibration.md");
    expect(wide.tied).toEqual([]);
    // Code and tags in a heading are not its words; the card reads the heading as words.
    expect(
      destinationsOf(passage("Fine.", ["Packing `MacBook Air`"]), day, topics, all, all).to,
    ).toBeUndefined();
    const bold = destinationsOf(passage("Fine.", ["**MacBook Air**"]), day, topics, all, all);
    expect(bold.to && because(bold.to, (p) => notes[p]?.[0] ?? p)).toBe(
      "It is under the heading MacBook Air",
    );
    // A two-character Chinese title is often one everyday word: three or more stand alone.
    expect(
      destinationsOf(passage("开了三个会。", ["今天的工作"]), day, topics, all, all).to,
    ).toBeUndefined();
    expect(
      destinationsOf(passage("买了一个。", ["新的茶道具"]), day, topics, all, all).to?.path,
    ).toBe("Tea/茶道具.md");
    // An underscore inside a word is the word's own, not emphasis.
    const snake = destinationsOf(
      passage("Done.", ["MacBook Air _setup_ and my_notes"]),
      day,
      topics,
      all,
      all,
    );
    expect(snake.to && because(snake.to, (p) => notes[p]?.[0] ?? p)).toBe(
      "It is under the heading MacBook Air setup and my_notes",
    );
  });
});
