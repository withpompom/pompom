import { describe, expect, it } from "vitest";
import { by, inDay, pointSaid } from "./historyWords.ts";

describe("the History panel's row words (docs/history-props-plan.md, section 4)", () => {
  it("a save point says what it changed, not Pompom's plain message; a named one keeps its words", () => {
    expect(pointSaid({ message: "Edited TCD", said: "added 2 lines" }, "TCD.md")).toBe(
      "Added 2 lines",
    );
    expect(
      pointSaid(
        { message: "Put back 3 paragraphs and a list", said: "added 3 paragraphs" },
        "a.md",
      ),
    ).toBe("Put back 3 paragraphs and a list");
    expect(pointSaid({ message: "Started history" }, "a.md")).toBe("Started history");
  });

  it("the author only when it was not you", () => {
    expect(by("You")).toBe("");
    expect(by("you")).toBe("");
    expect(by("Claude")).toBe(" · Claude");
  });

  it("an echo in the day's own History says the day was marked; the topic note keeps Echoed", () => {
    const echoed =
      "Echoed 1 passage from your days into 1 note, suggested by Pompom, accepted by you";
    expect(inDay("Daily/2026-11-22.md", echoed)).toBe("Marked a passage to echo");
    expect(
      inDay("Daily/2026-11-22.md", "Echoed 3 passages from your days into the note you chose"),
    ).toBe("Marked 3 passages to echo");
    expect(inDay("TCD.md", echoed)).toBe(echoed);
    expect(pointSaid({ message: echoed, said: "added a line" }, "Daily/2026-11-22.md")).toBe(
      "Marked a passage to echo",
    );
  });
});
