// Which tasks stay quiet after a move in: the arriving ones, and no other.
import { describe, expect, it } from "vitest";
import { isQuiet, quietIn, taskHashes } from "./quiet.ts";
import { readTasks } from "./tasks.ts";

const DAY = "Daily/2026-12-19.md";
const tasks = (text: string) =>
  readTasks(DAY, text, (l) => (l.target === "Client" ? "Daily/2026-12-23.md" : undefined));
const quietAfter = (arrived: string, now: string) => {
  const quiet = new Set(taskHashes(DAY, arrived));
  return tasks(now).map((t) => isQuiet(quiet, t));
};

describe("tasks quiet one by one", () => {
  it("as they came, also unticked again, moved in the list or linked to", () => {
    const came = "- [ ] 09:00 Call [[Client]]\n";
    expect(quietAfter(came, "- [ ] New\n  * [ ] 09:00 Call [[Client]] ^ab12\n")).toEqual([
      false,
      true,
    ]);
  });

  it("no more once the words, the day linked to, the time or the reminder are changed", () => {
    const came = "- [ ] 09:00 Call [[Daily/2026-12-22|client]]\n";
    for (const now of [
      "- [ ] 09:00 Call [[Daily/2026-12-23|client]]\n",
      "- [ ] 10:00 Call [[Daily/2026-12-22|client]]\n",
      "- [ ] 09:00 Ring [[Daily/2026-12-22|client]]\n",
      "- [ ] 09:00 Call [[Daily/2026-12-22|client]] (@2026-12-21 09:00)\n",
    ])
      expect(quietAfter(came, now), now).toEqual([false]);
    expect(quietAfter(came, came)).toEqual([true]);
  });

  it("whatever line endings they came with", () => {
    const now = "# Day\n- [ ] 09:00 Call\n";
    for (const end of ["\r", "\r\n", "\n"])
      expect(quietAfter(now.replaceAll("\n", end), now), JSON.stringify(end)).toEqual([true]);
  });

  it("with line endings of two kinds, both as they came and once written as one", () => {
    const came = "# Day\rIntro\n- [ ] 09:00 Call\n- [ ] 10:00 Walk\n- [ ] 11:00 Read\n";
    const asIs = quietAfter(came, came);
    expect(asIs.length).toBeGreaterThan(0);
    expect(asIs.every(Boolean)).toBe(true);
    expect(quietAfter(came, came.replace("\r", "\n"))).toEqual([true, true, true]);
  });

  it("in another note, not quiet", () => {
    const quiet = new Set(taskHashes("Daily/2026-12-18.md", "- [ ] Call\n"));
    expect(tasks("- [ ] Call\n").map((t) => isQuiet(quiet, t))).toEqual([false]);
  });

  it("after an undo, only what it kept", () => {
    const run = { id: "a", label: "", source: "", at: 0, files: 0, quiet: ["a", "b"] };
    expect([
      ...quietIn([run, { ...run, quiet: ["c", "d"], undone: true, keptQuiet: ["d"] }]),
    ]).toEqual(["a", "b", "d"]);
  });
});
