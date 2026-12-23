// Needs you on the page (docs/needs-you-plan.md): which things Today's card tells, and the bar's line.
import { describe, expect, it, vi } from "vitest";

vi.mock("./api.ts", () => ({ call: async () => ({ things: [] }), atRestForSigns: () => true }));

const { newThings } = await import("./NeedsCard.tsx");
const { needsLine } = await import("./BarSettings.tsx");

const thing = (key: string, waits = true, kind = "program") =>
  ({ key, kind, waits, words: `${key} words`, data: {} }) as never;

describe("Today's card", () => {
  it("tells what this browser has not told, never the safe address, and forgets keys that left", () => {
    const things = [
      thing("program:a"),
      thing("agents:missing", false, "agents:missing"),
      thing("safe-address", false, "safe-address"),
    ];
    const [fresh, kept] = newThings(things, ["program:a", "settings-file:theme"]);
    expect(fresh.map((t: { key: string }) => t.key)).toEqual(["agents:missing"]);
    // A fixed problem's key is forgotten, so if it comes back it is new again.
    expect(kept).toEqual(["program:a"]);
  });
});

describe("the bar's line for Needs you", () => {
  it("counts what waits and what is worth knowing, or says nothing does", () => {
    expect(needsLine([])).toBe("Nothing needs you now.");
    expect(needsLine(undefined)).toBe("Nothing needs you now.");
    expect(needsLine([thing("a")])).toBe("1 thing needs you");
    expect(needsLine([thing("a"), thing("b"), thing("c", false)])).toBe(
      "2 things need you, 1 to know",
    );
    expect(needsLine([thing("c", false)])).toBe("1 to know");
  });
});
