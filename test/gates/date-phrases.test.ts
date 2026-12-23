// The fixed date phrases for gate 1b, check 4, read offline: the list keeps its shape, so the gate
// is always run against 100 phrases in each language with answers it can compare. Whether readWhen
// reads them correctly is the gate itself, run once the draft is settled.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type Phrase = {
  id: string;
  phrase: string;
  lang: "en" | "zh";
  expected: { date: string; time: string | null } | "ask" | "disputed";
};
const file = JSON.parse(readFileSync(join(__dirname, "date-phrases.json"), "utf8")) as {
  reference: { now: string; timeZone: string };
  phrases: Phrase[];
  disputed: Array<{ id: string }>;
};

describe("Date phrase gate list", () => {
  it("has 100 unique phrases in each language", () => {
    for (const lang of ["en", "zh"] as const) {
      const list = file.phrases.filter((p) => p.lang === lang);
      expect(list).toHaveLength(100);
      expect(new Set(list.map((p) => p.phrase.toLowerCase())).size).toBe(100);
    }
  });

  it("asks about some phrases in each language", () => {
    for (const lang of ["en", "zh"] as const) {
      const asks = file.phrases.filter((p) => p.lang === lang && p.expected === "ask");
      expect(asks.length).toBeGreaterThanOrEqual(5);
    }
  });

  it("gives every answer as a real date on or after the reference day, and a valid time", () => {
    const today = file.reference.now.slice(0, 10);
    for (const p of file.phrases) {
      if (typeof p.expected === "string") continue;
      const { date, time } = p.expected;
      expect(date, p.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10), p.id).toBe(date);
      expect(date >= today, p.id).toBe(true);
      if (time !== null) expect(time, p.id).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
    }
  });

  it("lists every disputed phrase under disputed", () => {
    const marked = file.phrases.filter((p) => p.expected === "disputed").map((p) => p.id);
    expect(file.disputed.map((d) => d.id).sort()).toEqual(marked.sort());
  });
});
