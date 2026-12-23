// The margin's change words name the version compared against, never when the words were written
// (7 December 2026: "Added by you since 7 Dec, 09:05" read as the time the paragraph was written).
import { describe, expect, it } from "vitest";
import { changeWords, dayWords, type MarginData, sentence } from "./margin";

type Change = MarginData["changes"][number];
const change = (over: Partial<Change>): Change =>
  ({
    line: 1,
    lines: { from: 0, to: 1 },
    kind: "added",
    by: "you",
    before: null,
    after: "x",
    ...over,
  }) as Change;
const at = (y: number, m: number, d: number, h: number, min: number) =>
  new Date(y, m - 1, d, h, min).getTime();
const now = at(2026, 12, 7, 15, 30);
const data = (ms: number) => ({ checkpoint: { commit: "c", at: ms } }) as MarginData;

describe("the margin's change words", () => {
  it("say the version saved, the day in words, and who did it", () => {
    expect(changeWords(change({}), data(at(2026, 12, 7, 9, 5)), now)).toBe(
      "New since the version saved at 09:05 today. You added it",
    );
    expect(changeWords(change({ kind: "moved" }), data(at(2026, 12, 6, 18, 0)), now)).toBe(
      "Moved since the version saved at 18:00 yesterday. You moved it",
    );
    expect(
      changeWords(
        change({ kind: "changed", by: "agent", name: "Scout" }),
        data(at(2026, 12, 2, 8, 0)),
        now,
      ),
    ).toBe("Changed since the version saved at 08:00 on 2 Dec. Scout changed it");
  });
  it("say plainly when who changed it is not known, and keep it short with no version", () => {
    expect(
      changeWords(change({ kind: "changed", by: "unknown" }), data(at(2026, 12, 7, 9, 5)), now),
    ).toBe("Changed since the version saved at 09:05 today; who changed it is not known");
    expect(changeWords(change({}), null, now)).toBe("New. You added it");
    expect(changeWords(change({ kind: "changed", by: "agent" }), null, now)).toBe(
      "Changed. An agent changed it",
    );
  });
  it("name the year only when it is not this one", () => {
    expect(dayWords(at(2025, 12, 30, 9, 0), now)).toBe("on 30 Dec 2025");
    expect(dayWords(at(2026, 1, 4, 9, 0), now)).toBe("on 4 Jan");
    expect(dayWords(at(2026, 12, 7, 0, 0), now)).toBe("today");
  });
});

it("a card's words end with one full stop", () => {
  expect(sentence("New. You added it")).toBe("New. You added it.");
  expect(sentence("say “every Monday” or “每周一”.")).toBe("say “every Monday” or “每周一”.");
});
