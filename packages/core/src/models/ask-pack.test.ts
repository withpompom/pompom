// Packing a follow-up (docs/ask-followups-plan.md, 4.4 and 4.9(9)): one test per branch of the
// order, on plain data with a fake reader of carried passages.
import { describe, expect, test } from "vitest";
import {
  type CarryAt,
  CUT,
  contextFor,
  HISTORY_FRAME,
  MAX_PASSAGES,
  type PackTurn,
  SHORT_CHARS,
  shortForm,
  sizeOf,
} from "./ask-pack.ts";

/** An earlier turn's item as packing counts it. */
const item = (text: string) => sizeOf(text) + HISTORY_FRAME;

const at = (n: number): CarryAt => ({ path: `N${n}.md`, hash: `h${n}`, para: `p${n}` });

const turn = (n: number, o: { answer?: string; cited?: CarryAt[] } = {}): PackTurn => ({
  n,
  question: `Question ${n}?`,
  answer: (numberOf) => {
    const k = o.cited?.[0] ? numberOf(o.cited[0]) : undefined;
    return `${o.answer ?? `Answer ${n}.`}${k !== undefined ? ` [${k}]` : ""}`;
  },
  short: `Q: Question ${n}?\nA: Answer ${n}.`,
  cited: o.cited ?? [],
});

/** Reads every passage asked for at a fixed size, within the characters given. */
const reader =
  (size = 100) =>
  (list: CarryAt[], maxChars: number) => {
    const out: { at: CarryAt; size: number }[] = [];
    let used = 0;
    for (const a of list) {
      if (used + size > maxChars) continue;
      used += size;
      out.push({ at: a, size });
    }
    return out;
  };

describe("packing a follow-up", () => {
  test("the last two turns in full, older ones as short forms, in order", () => {
    const p = contextFor([turn(1), turn(2), turn(3), turn(4)], 50_000, 30, reader(), 1);
    expect(p.history.map((h) => [h.turn, h.part])).toEqual([
      [1, "short"],
      [2, "short"],
      [3, "question"],
      [3, "answer"],
      [4, "question"],
      [4, "answer"],
    ]);
    expect(p.dropped).toEqual([]);
  });

  test("carried passages are numbered after the fresh ones, and the answer cites that number", () => {
    const p = contextFor([turn(1, { cited: [at(1)] })], 50_000, 30, reader(), 6);
    expect(p.carried.map((c) => c.at)).toEqual([at(1)]);
    expect(p.history.find((h) => h.part === "answer")?.text).toBe("Answer 1. [6]");
  });

  test("a passage not carried leaves the old citation out, never a stale number", () => {
    const p = contextFor([turn(1, { cited: [at(1)] })], 50_000, 0, reader(), 3);
    expect(p.carried).toEqual([]);
    expect(p.history.find((h) => h.part === "answer")?.text).toBe("Answer 1.");
  });

  test("over the limit, short forms go first, oldest first", () => {
    const turns = [turn(1), turn(2), turn(3), turn(4)];
    const full = contextFor(turns, 50_000, 30, reader(), 1);
    const used = full.history.reduce((s, h) => s + item(h.text), 0);
    // Room for everything but one short form: the oldest is dropped.
    const p = contextFor(turns, used - 1, 30, reader(), 1);
    expect(p.dropped).toEqual([1]);
    expect(p.history.some((h) => h.turn === 2 && h.part === "short")).toBe(true);
  });

  test("then the older full turn, never the latest question", () => {
    const turns = [turn(1, { answer: "x".repeat(50) }), turn(2, { answer: "y".repeat(50) })];
    const room = item("Question 2?") + 5;
    const p = contextFor(turns, room, 30, reader(), 1);
    expect(p.history.map((h) => [h.turn, h.part])).toEqual([[2, "question"]]);
    expect(p.dropped).toEqual([1]);
  });

  test("a full answer too long is cut and says so", () => {
    const long = "word ".repeat(2_000);
    const room = item("Question 1?") + HISTORY_FRAME + 400;
    const p = contextFor([turn(1, { answer: long })], room, 30, reader(), 1);
    const a = p.history.find((h) => h.part === "answer")?.text ?? "";
    expect(a.endsWith(CUT)).toBe(true);
    expect(item("Question 1?") + item(a)).toBeLessThanOrEqual(room);
  });

  test("never more passages than the slots left, each passage once", () => {
    const many = Array.from({ length: 40 }, (_, i) => at(i));
    const p = contextFor(
      [turn(1, { cited: [...many, at(0)] }), turn(2, { cited: many })],
      1_000_000,
      MAX_PASSAGES - 12,
      reader(10),
      13,
    );
    expect(p.carried.length).toBe(MAX_PASSAGES - 12);
    expect(new Set(p.carried.map((c) => c.at.path)).size).toBe(p.carried.length);
  });

  test("passages keep room for their turns' answers first", () => {
    const p = contextFor(
      [turn(1, { cited: [at(1), at(2)], answer: "a".repeat(300) })],
      item("Question 1?") + item(`${"a".repeat(300)} [1]`) + 150,
      30,
      reader(100),
      1,
    );
    expect(p.carried.length).toBe(1);
    expect(p.history.find((h) => h.part === "answer")).toBeDefined();
  });

  test("a short form keeps the question, 400 characters of the answer and the titles", () => {
    const s = shortForm("Why?", "b".repeat(1_000), ["One", "Two", "One"]);
    expect(s.startsWith("Q: Why?\nA: ")).toBe(true);
    expect(s).toContain(`${"b".repeat(SHORT_CHARS)}…`);
    expect(s).not.toContain("b".repeat(SHORT_CHARS + 1));
    expect(s.endsWith("Sources: One; Two")).toBe(true);
  });
});

describe("carried passages already among the fresh ones (Codex, Ask part B0)", () => {
  test("a passage already fresh takes no slot, so the next earlier one still comes", () => {
    // Six slots after 24 fresh passages; the first six earlier citations are among the fresh.
    const cited = Array.from({ length: 8 }, (_, i) => at(i));
    const dupes = new Set(cited.slice(0, 6).map((a) => a.path));
    const read = (list: CarryAt[], maxChars: number) =>
      reader()(list, maxChars).map((r, i) =>
        dupes.has(r.at.path) ? { ...r, size: 0, n: i + 1 } : r,
      );
    const p = contextFor([turn(1, { cited })], 1_000_000, MAX_PASSAGES - 24, read, 25);
    const fresh = p.carried.filter((c) => c.n === undefined).map((c) => c.at.path);
    expect(fresh).toEqual(["N6.md", "N7.md"]);
  });
});
