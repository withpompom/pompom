// Gate 1b, check 4: Pompom's date reader against every phrase checked by hand, read on Thursday
// 8 October 2026 at 09:00, London time. A date and time must match exactly; "ask" must ask.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readWhen } from "../../packages/core/src/tasks/dates.ts";

interface Phrase {
  id: string;
  phrase: string;
  expected: { date: string; time: string | null } | "ask" | "disputed";
}
const file = JSON.parse(readFileSync(join(import.meta.dirname, "date-phrases.json"), "utf8")) as {
  phrases: Phrase[];
};
const o = { now: new Date("2026-10-08T09:00:00+01:00"), timeZone: "Europe/London" };

describe("the date reader reads every gate phrase as decided", () => {
  for (const p of file.phrases) {
    it(`${p.id}: ${p.phrase}`, () => {
      const r = readWhen(p.phrase, o);
      if (p.expected === "ask") {
        expect(r && "ambiguous" in r, JSON.stringify(r)).toBe(true);
      } else if (p.expected !== "disputed") {
        expect(r && !("ambiguous" in r), JSON.stringify(r)).toBe(true);
        const w = r as { date: string; time?: string | null };
        expect({ date: w.date, time: w.time ?? null }).toEqual(p.expected);
      }
    });
  }
});
