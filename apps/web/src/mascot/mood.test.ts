import { describe, expect, it } from "vitest";
import { moodFor, nextChange, type Signals } from "./mood.ts";

const note = (text: string, more = {}) => moodFor({ screen: "note", text, ...more }, 10_000, 12);

describe("the mascot's mood", () => {
  it("puts what needs you first", () => {
    expect(note("Tea.", { conflict: true })).toBe("worried");
    expect(note("Tea.", { changedAt: 9_000 })).toBe("surprised");
    expect(note("Tea.", { typedAt: 9_000 })).toBe("writing");
    expect(note("Tea, then cake.", { typedAt: 1_000 })).toBe("tea");
  });

  it("keeps a private note to itself, whatever it says", () => {
    expect(note("- [x] done", { private: true })).toBe("secret");
  });

  it("reads the note's content", () => {
    expect(note("- [x] one\n- [X] two\n")).toBe("celebrating");
    expect(note("- [x] one\n- [ ] two\n")).toBe("content");
    expect(note("A model $p(x)$ of the world.")).toBe("studying");
    expect(note("```ts\nconst a = 1;\n```")).toBe("studying");
    expect(note("Costs $5 and $10.")).toBe("content");
    expect(note("Why does it drift?\nWhat would fix it？\n")).toBe("curious");
    expect(note("Green tea with Ana, and a slice of cake.")).toBe("tea");
    expect(note("今天喝了一杯茶，吃了点心。")).toBe("tea");
    expect(note("Steady.")).toBe("content");
    expect(note("A great day, so happy.")).toBe("happy");
    expect(note("Great.")).toBe("content");
    expect(note("今天很开心，太好了")).toBe("happy");
    expect(note("Tired and anxious today.")).toBe("gentle");
    expect(note("今天很累，压力好大，有点焦虑。")).toBe("gentle");
    expect(note("A tired but happy day.")).toBe("content");
  });

  it("shows a topic only when it is a real part of the note, or its title", () => {
    const long = `${"We worked through the gripper design and the control loop today. ".repeat(40)}`;
    expect(note(`${long}Then lunch.`)).toBe("content");
    expect(note(`${long}Lunch, then more lunch.`)).toBe("content");
    expect(note("Lunch at the café, then a slow coffee.")).toBe("tea");
    expect(moodFor({ screen: "note", text: long, title: "Tea tasting" }, 10_000, 12)).toBe("tea");
  });

  it("reads a negation the other way", () => {
    expect(note("Not happy, not great today.")).toBe("gentle");
    expect(note("I wasn't tired and I'm not anxious.")).toBe("content");
    expect(note("今天不开心，一点也不高兴。")).toBe("gentle");
    expect(note("Happy and glad, but not happy about the rain.")).toBe("content");
  });

  it("needs one kind to clearly lead", () => {
    expect(note("Happy and glad, though tired.")).toBe("content");
    expect(note("Happy, glad and proud, though tired.")).toBe("happy");
  });

  it("is not moved by other people's words: quotes and clipped notes", () => {
    expect(note("> So happy, so glad, so proud.\n\nMy notes on it.")).toBe("content");
    expect(note("---\nsource: https://example.com/a\n---\n\nHappy happy joy, tea and cake.")).toBe(
      "content",
    );
  });

  it("does not take words inside other words", () => {
    expect(note("知识的积累和数据的累计。")).toBe("content");
  });

  it("matches whole words only, outside code and link targets", () => {
    expect(note("Steady instead of tense.")).toBe("content");
    expect(note("See [[Tea notes|the list]].")).toBe("content");
  });

  it("dozes on an empty note, or late at night", () => {
    expect(note("---\nid: a\n---\n\n## Morning\n")).toBe("sleepy");
    expect(moodFor({ screen: "note", text: "Steady." }, 0, 23)).toBe("sleepy");
  });

  it("reads along when you read: at rest for eight seconds, or scrolled by you; a clipping at once (one-page plan, section 5)", () => {
    const at = (s: Partial<Signals>, now: number) =>
      moodFor({ screen: "note", text: "Steady words here.", ...s }, now, 12);
    expect(at({ restingSince: 1000 }, 8_900)).toBe("content");
    expect(at({ restingSince: 1000 }, 9_000)).toBe("reading");
    expect(at({ restingSince: 1000, scrolledAt: 1500 }, 1_600)).toBe("reading");
    // A scroll before this rest (Pompom's own are never told) does not count.
    expect(at({ restingSince: 1000, scrolledAt: 500 }, 1_600)).toBe("content");
    // Writing ends it: no rest, no reading.
    expect(at({ scrolledAt: 1500 }, 20_000)).toBe("content");
    expect(
      moodFor(
        { screen: "note", text: "---\nsource: https://x\n---\nClipped words.", restingSince: 1000 },
        1_001,
        12,
      ),
    ).toBe("reading");
    // An empty note at rest still dozes.
    expect(
      moodFor({ screen: "note", text: "---\nid: a\n---\n", restingSince: 1000 }, 20_000, 12),
    ).toBe("sleepy");
    expect(nextChange({ screen: "note", restingSince: 1000 }, 2_000)).toBe(9_000);
  });

  it("follows the screen", () => {
    expect(moodFor({ screen: "graph" }, 0, 12)).toBe("exploring");
    expect(moodFor({ screen: "settings" }, 0, 12)).toBe("tinkering");
    // Even late at night: the settings page is not a note to doze over.
    expect(moodFor({ screen: "settings" }, 0, 2)).toBe("tinkering");
    expect(moodFor({ screen: "note", text: "Tea.", searching: true }, 0, 12)).toBe("searching");
    expect(moodFor({ screen: "other" }, 0, 12)).toBe("content");
  });

  it("knows when a passing moment ends", () => {
    expect(nextChange({ screen: "note", typedAt: 9_000, changedAt: 8_000 }, 10_000)).toBe(11_000);
    expect(nextChange({ screen: "note" }, 10_000)).toBeUndefined();
  });
});
