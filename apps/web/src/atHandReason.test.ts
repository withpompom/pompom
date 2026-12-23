// Desk's Recent rows say why they are there, not when (8 November 2026).
import { describe, expect, test } from "vitest";
import { shortReason } from "./atHand.ts";

describe("a Recent row's short reason", () => {
  test("is a word or two, with no time", () => {
    expect(shortReason({ kind: "opened", at: 1 })).toBe("Opened");
    expect(shortReason({ kind: "edited", at: 1 })).toBe("Edited");
    expect(shortReason({ kind: "asked", at: 1 })).toBe("Asked");
    expect(shortReason({ kind: "writing", at: 1 })).toBe("Writing");
    expect(shortReason({ kind: "waiting", words: "A change waits" })).toBe("Waiting");
    expect(shortReason({ kind: "opened-today", count: 3 })).toBe("3 times today");
    expect(shortReason({ kind: "most-days" })).toBe("Most days");
    // A missed reminder keeps its time: that is the reason.
    expect(shortReason({ kind: "missed", time: "09:00" })).toBe("Missed 09:00");
  });
});
