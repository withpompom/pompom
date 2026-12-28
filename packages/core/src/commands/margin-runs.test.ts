import { describe, expect, it } from "vitest";
import type { Checkpoint } from "../history/history.ts";
import { openSaves, runsIn, twice } from "./margin-runs.ts";

/** A note's log, the newest first, from its checkpoints' authors and times. */
const log = (...rows: [author: string, at: number][]) =>
  rows.map(([author, at], i) => ({ author, at, commit: `c${rows.length - i}` }) as Checkpoint);
const told = (runs: ReturnType<typeof runsIn>) =>
  runs.map((r) => `${r.author} ${r.prev.commit}..${r.until} (${r.commits.join(" ")})`);

describe("an agent's saves in a row, in a note's log", () => {
  it("stops at the time asked, though the same agent's saves go on before it", () => {
    const calendar = log(["You", 100], ["Folio", 90], ["Folio", 80], ["Folio", 10], ["You", 5]);
    expect(told(runsIn(calendar, null, 50, -1, 20))).toEqual(["Folio c2..c4 (c4 c3)"]);
    // Asked about all of it, the run is whole.
    expect(told(runsIn(calendar, null, 0, -1, 20))).toEqual(["Folio c1..c4 (c4 c3 c2)"]);
  });
  it("looks no further once a run reached the time asked", () => {
    const notes = log(["Folio", 90], ["You", 40], ["Folio", 30], ["You", 20]);
    expect(told(runsIn(notes, null, 50, -1, 20))).toEqual(["Folio c3..c4 (c4)"]);
  });
  it("an agent's saves from before the time asked are none, whatever came after", () => {
    const notes = log(["You", 90], ["Folio", 40], ["You", 20]);
    expect(told(runsIn(notes, null, 50, -1, 20))).toEqual([]);
  });
  it("saves not yet in a checkpoint join only the same agent's", () => {
    const notes = log(["Folio", 90], ["You", 80], ["Desk", 70], ["You", 60]);
    expect(told(runsIn(notes, { author: "Folio", until: openSaves(7) }, 0, -1, 20))).toEqual([
      `Folio c3..open:7 (c4)`,
      "Desk c1..c2 (c2)",
    ]);
    expect(told(runsIn(notes, { author: "Desk", until: openSaves(7) }, 0, -1, 1))).toEqual([
      `Desk c4..open:7 ()`,
    ]);
  });
});

it("the same words twice: whole lines, whatever blank lines or line ending stand about them", () => {
  expect(
    twice("Bob\n\nRefund approved.\n\nAlice\n\nRefund approved.", "\nRefund approved.\n"),
  ).toBe(true);
  expect(twice("- [ ] Milk\n- [ ] Milk and eggs\n", "- [ ] Milk\n")).toBe(false);
  expect(twice("Milk\r\n\r\nMilk\r\n", "Milk\r\n")).toBe(true);
  expect(twice("One\n\nTwo\n", "One\n")).toBe(false);
});
