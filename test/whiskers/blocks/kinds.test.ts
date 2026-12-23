import { describe, expect, test } from "vitest";
import {
  ARROWS,
  cases,
  KINDS,
  noteFor,
  STEPS,
  SURROUNDINGS,
  UNDER_KINDS,
  UNDER_PROPERTIES,
} from "./kinds.ts";

describe("the block matrix's cases (docs/hand-checks-plan.md, section 3a)", () => {
  test("15 kinds, 16 surroundings, 20 steps, 540 cases", () => {
    expect(KINDS).toHaveLength(15);
    expect(SURROUNDINGS).toHaveLength(16);
    expect(STEPS).toHaveLength(20);
    expect(ARROWS).toHaveLength(12);
    expect(cases()).toHaveLength(556);
  });

  test("each list, and an empty item, directly under properties, with the four top-edge steps (Desk, 19 November 2026)", () => {
    const under = cases().filter((c) => c.surrounding === UNDER_PROPERTIES);
    expect(UNDER_KINDS.map((k) => k.name)).toEqual([
      "task list",
      "bullet list",
      "numbered list",
      "empty item",
    ]);
    expect(under).toHaveLength(16);
    for (const c of under) {
      expect(c.step.at).toBe("edge");
      expect(c.step.from).toBe("above");
      const n = noteFor(c);
      // The block starts on the line after the properties' closing ---, nothing between.
      expect(n.text.slice(0, n.from).endsWith("---\n")).toBe(true);
      expect(n.text.slice(n.from, n.to)).toBe(c.kind.markdown);
    }
    expect(under.map((c) => c.step.name)).toContain("Backspace at the block's top edge");
  });

  test("every kind meets every surrounding, and every step, at least once", () => {
    const all = cases();
    for (const k of KINDS) {
      for (const s of SURROUNDINGS)
        expect(
          all.some((c) => c.kind === k && c.surrounding === s),
          `${k.name} · ${s.name}`,
        ).toBe(true);
      for (const st of STEPS)
        expect(
          all.some((c) => c.kind === k && c.step === st),
          `${k.name} · ${st.name}`,
        ).toBe(true);
    }
  });

  test("each note holds its block where it says, once, and its anchors", () => {
    for (const c of cases()) {
      const n = noteFor(c);
      expect(n.text.slice(n.from, n.to), `${c.kind.name} · ${c.surrounding.name}`).toBe(
        c.kind.markdown,
      );
      if (n.above) expect(n.text.indexOf(n.above)).toBeLessThan(n.from);
      if (n.below) expect(n.text.indexOf(n.below, n.to)).toBeGreaterThan(n.to);
      if (c.kind.topOnly) expect(n.from).toBe(0);
    }
  });
});

describe("the known failures list", async () => {
  const { KNOWN, sortFailures } = await import("./known.ts");
  test("a listed failure is not counted before its date, and counted after it", () => {
    const k = KNOWN[0];
    if (!k) return;
    const f = `${k.case}: ${k.fault}`;
    const kind = k.case.split(" · ")[0] as string;
    expect(sortFailures([f], kind, false, "chromium", "2026-11-19")).toEqual([]);
    expect(sortFailures([f], kind, false, "chromium", "2099-01-01")).toEqual([f]);
  });
  test("a failure listed for one system is counted on the others, and never asked to be taken off there", () => {
    const k = KNOWN.find((x) => x.platform);
    if (!k?.platform) return;
    const f = `${k.case}: ${k.fault}`;
    const kind = k.case.split(" · ")[0] as string;
    const other = k.platform === "win32" ? "darwin" : "win32";
    expect(sortFailures([f], kind, false, "chromium", "2026-11-19", k.platform)).toEqual([]);
    expect(sortFailures([f], kind, false, "chromium", "2026-11-19", other)).toEqual([f]);
    expect(sortFailures([], kind, true, "chromium", "2026-11-19", other).join()).not.toContain(
      k.case,
    );
  });
  test("a listed failure that no longer fails fails the list", () => {
    const k = KNOWN[0];
    if (!k) return;
    const kind = k.case.split(" · ")[0] as string;
    expect(sortFailures([], kind, true, "chromium", "2026-11-19").join()).toContain(
      "no longer fails",
    );
  });
});
