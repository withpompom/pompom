// A note's words as shown away from the note: never a repeat's id and date, a notice's bracket or a
// daily note's place (17 December 2026).
import { describe, expect, it } from "vitest";
import { dayPlaces, inCode, shownPassage, shownWords, withoutCodes } from "./shown-words.ts";

const NOW = new Date(2026, 11, 17);
const words = (s: string) => shownWords(s, NOW);

describe("words as shown", () => {
  it.each([
    [
      "20:00 Black bin goes out Daily/2026-12-17 🔁 every 2 weeks on Thursday · r84md5 · 2026-12-17",
      "20:00 Black bin goes out Thu 17 Dec ↻ every 2 weeks on Thursday",
    ],
    [
      "Renew insurance Daily/2026-12-18 🔁 every year on 18 Dec · k7q2xd · 2026-12-18 (@2026-12-18 09:00)",
      "Renew insurance Fri 18 Dec ↻ every year on 18 Dec",
    ],
    [
      "倒垃圾 Daily/2026-12-17 🔁 每两周周四 · b3c4d5 · 2026-12-17",
      "倒垃圾 Thu 17 Dec ↻ 每两周周四",
    ],
    ["Call the clinic (@2026-12-17 23:30)", "Call the clinic"],
    ["Plan Daily/2027-01-04, then rest", "Plan Mon 4 Jan 2027, then rest"],
    ["Ask (@sam) about rent (@2026-12-18 09:00)", "Ask (@sam) about rent"],
    // Chinese is written against a link, with no space.
    ["见Daily/2026-12-18再决定", "见Fri 18 Dec再决定"],
    // The notice before the repeat, as a line may have them too.
    ["Bins (@2026-12-17 20:00) 🔁 every Monday · m5n6p7 · 2026-12-14", "Bins ↻ every Monday"],
  ])("%s", (written, shown) => expect(words(written)).toBe(shown));

  it("cleans each line of a paragraph, and keeps its lines", () => {
    expect(words("Rent 🔁 every Monday · m5n6p7 · 2026-12-14\nMilk\nBin (@2026-12-17)")).toBe(
      "Rent ↻ every Monday\nMilk\nBin",
    );
  });

  it.each([
    "Ordinary words, 2026-12-17 among them.",
    "🔁 every Monday",
    "🔁 whenever it rains · m5n6p7 · 2026-12-14",
    "The code · m5n6p7 · 2026-12-14 in a sentence",
    "Read (@2026-12-17 09:00) before lunch",
    "Work/Daily/2026-12-17",
    "Daily/2026-02-31",
    "Daily/2026-12-17-old",
    "Open Daily/2026-12-18.md in the editor",
    // No day, no hour, or two of them: no notice, so ordinary words.
    "Check the rejected value (@2026-02-31 25:99)",
    "Check (@2026-12-17 25:00)",
    "Both (@2026-12-17 09:00) (@2026-12-18 09:00)",
  ])("leaves %s as written", (s) => expect(words(s)).toBe(s));

  it("moves each mark with its words, and drops one on what is not shown", () => {
    const text = "Renew Daily/2026-12-18 now 🔁 every Monday · m5n6p7 · 2026-12-14";
    const at = (s: string): [number, number] => [text.indexOf(s), text.indexOf(s) + s.length];
    const { text: out, highlights } = shownPassage(
      text,
      [at("Renew"), at("2026"), at("12-18"), at("now"), at("Monday"), at("m5n6p7")],
      0,
      NOW,
    );
    expect(highlights.map(([s, e]) => out.slice(s, e))).toEqual([
      "Renew",
      "Fri 18 Dec",
      "now",
      "Monday",
    ]);
    // Found only by the id: the passage is cut around its end, inside the words.
    expect(shownPassage(text, [at("m5n6p7")], at("m5n6p7")[0], NOW).first).toBe(out.length);
  });

  it("reads a line of very many spaces at once", () => {
    const began = performance.now();
    words(`(@ ${" ".repeat(200_000)}x`);
    expect(performance.now() - began).toBeLessThan(500);
  });

  it("knows a place inside a code, where nothing is linked", () => {
    const line = "- [ ] Talk of 2026-12-14 🔁 every Monday · m5n6p7 · 2026-12-14 ^a1b2c3";
    const at = (from: number, words: string) => inCode(line, from, from + words.length);
    expect(at(line.indexOf("2026-12-14"), "2026-12-14")).toBe(false);
    expect(at(line.lastIndexOf("2026-12-14"), "2026-12-14")).toBe(true);
    // A name that starts in the rule and runs into the id.
    expect(at(line.indexOf("Monday"), "Monday")).toBe(false);
    expect(at(line.indexOf("Monday"), "Monday · m5n6p7")).toBe(true);
  });

  it("takes the codes and the places apart for Backlinks", () => {
    const s = "Bin Daily/2026-12-17 🔁 every Monday · m5n6p7 · 2026-12-14";
    expect(withoutCodes(s)).toBe("Bin Daily/2026-12-17 ↻ every Monday");
    expect(dayPlaces(withoutCodes(s), NOW)).toBe("Bin Thu 17 Dec ↻ every Monday");
  });
});

it("leaves a longer name with a plus in it as it is (an outside review, 18 December 2026)", () => {
  expect(shownWords("See Daily/2026-12-18+budget.md", new Date(2026, 11, 18))).toBe(
    "See Daily/2026-12-18+budget.md",
  );
});
