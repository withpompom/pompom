// Filing by meaning's verdict (docs/filing-meaning-plan.md, section 2, points 3 to 6).
import { describe, expect, it } from "vitest";
import type { Found } from "../meaning/finder.ts";
import { quantise } from "../meaning/store.ts";
import { candidates, cutFrom, judge, langOn, noteLang, passageLang, unitOf } from "./meaning.ts";

const cut = { version: "t1", cutoff: 0.5, margin: 0.05 };
const at = (...xs: [string, number][]) => xs.map(([path, score]) => ({ path, score }));

describe("filing by meaning's verdict", () => {
  it("offers the best only past the cut-off and ahead of the second by the margin", () => {
    expect(judge(at(["A.md", 0.7], ["B.md", 0.6]), cut, true)).toEqual({
      kind: "home",
      path: "A.md",
      score: 0.7,
      second: 0.6,
      cut: "t1",
    });
    expect(judge(at(["A.md", 0.49], ["B.md", 0.1]), cut, true)).toEqual({
      kind: "none",
      why: "below",
    });
    // Two close candidates: the passage stays in the day, never a tie question.
    expect(judge(at(["A.md", 0.7], ["B.md", 0.66]), cut, true)).toEqual({
      kind: "none",
      why: "close",
    });
  });

  it("offers nothing when the margin cannot be trusted or the language is off", () => {
    expect(judge(at(["A.md", 0.9]), cut, true)).toEqual({ kind: "none", why: "few" });
    expect(judge(at(["A.md", 0.9], ["B.md", 0.1]), cut, false)).toEqual({
      kind: "none",
      why: "unsure",
    });
    expect(judge(at(["A.md", 0.9], ["B.md", 0.1]), undefined, true)).toEqual({
      kind: "none",
      why: "off",
    });
  });

  it("scores a note by its best piece or by the pieces' average, the skip passed to every find", () => {
    const seen: string[][] = [];
    const finds: Record<number, Found[]> = {
      0: [
        { path: "A.md", score: 0.8, idx: 0 },
        { path: "B.md", score: 0.5, idx: 0 },
      ],
      1: [{ path: "B.md", score: 0.7, idx: 1 }],
    };
    const find = (v: Float32Array, _limit: number, skip: Iterable<string>) => {
      seen.push([...skip]);
      return finds[v[0] as number] ?? [];
    };
    const pieces = [Float32Array.of(0), Float32Array.of(1)];
    expect(candidates(pieces, find, ["Daily/x.md"])).toEqual(at(["A.md", 0.8], ["B.md", 0.7]));
    expect(seen).toEqual([["Daily/x.md"], ["Daily/x.md"]]);
    expect(candidates(pieces, find, [], { scoring: "average" })).toEqual(
      at(["B.md", 0.6], ["A.md", 0.4]),
    );
  });

  it("tells a passage's language: English, Chinese, or both", () => {
    expect(passageLang("Spent the morning fixing the pump again.")).toBe("en");
    expect(passageLang("今天早上又修了一次气泵，声音还是很大。")).toBe("zh");
    expect(passageLang("今天的 pump 还是很吵，maybe the valve is loose again, 明天换一个。")).toBe(
      "mixed",
    );
  });

  it("an 8-bit vector comes back at unit length, pointing the same way", () => {
    const v = Float32Array.of(0.3, -0.4, 0, 0);
    const u = unitOf(quantise(v));
    expect(Math.hypot(...u)).toBeCloseTo(1, 5);
    expect(u[0]).toBeCloseTo(0.6, 1);
    expect(u[1]).toBeCloseTo(-0.8, 1);
  });
});

describe("meaning's cut-offs", () => {
  it("each direction, the passage's language into the note's, has its own cut-off; one not in the record stays off", () => {
    const filing = { version: "2", directions: { "en>en": { cutoff: 0.3, margin: 0.05 } } };
    expect(cutFrom(filing, "en", "en")).toEqual({ version: "2", cutoff: 0.3, margin: 0.05 });
    expect(cutFrom(filing, "en", "zh")).toBeUndefined();
    expect(cutFrom(filing, "zh", "zh")).toBeUndefined();
    expect(cutFrom(undefined, "en", "en")).toBeUndefined();
    expect(langOn(filing, "en")).toBe(true);
    expect(langOn(filing, "mixed")).toBe(false);
    expect(noteLang("今天又试了一次新的手指，玻璃罐还是滑下去了")).toBe("zh");
    expect(noteLang("The soft gripper project.")).toBe("en");
  });
});

describe("bge-m3's filing record (plan section 8, fourth run; every direction on, 24 November 2026)", () => {
  it("turns every direction on at the fourth run's own cut-offs, as version 2", async () => {
    const { BGE_M3 } = await import("../related/model.ts");
    const want = {
      "en>en": [0.7, 0.03],
      "en>zh": [0.69, 0.01],
      "zh>en": [0.69, 0.02],
      "zh>zh": [0.7, 0.055],
      "mixed>en": [0.7, 0.02],
      "mixed>zh": [0.72, 0.025],
    } as const;
    for (const [dir, [cutoff, margin]] of Object.entries(want)) {
      const [lang, into] = dir.split(">") as ["en" | "zh" | "mixed", "en" | "zh"];
      expect(cutFrom(BGE_M3.filing, lang, into)).toEqual({ version: "2", cutoff, margin });
    }
    expect(langOn(BGE_M3.filing, "zh")).toBe(true);
    expect(langOn(BGE_M3.filing, "mixed")).toBe(true);
  });
});
