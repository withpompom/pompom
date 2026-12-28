// Remove the examples' words on Today and in Settings (docs/examples-day0-plan.md, step 4).
import { describe, expect, it } from "vitest";
import {
  anyLeft,
  beforeWords,
  exampleName,
  keptLine,
  keptLines,
  leftWords,
  noneLeftWords,
  type Removal,
  touchesExamples,
  undoneWords,
} from "./examplesWords.ts";

const removal = (removed: number, kept: Removal["kept"] = []): Removal => ({
  removed: Array.from({ length: removed }, (_, i) => `Examples/Note ${i}.md`),
  kept,
  change: null,
  deletion: null,
  folderRemoved: false,
  preview: true,
  said: "",
});

describe("Remove the examples' words", () => {
  it("names an example as the person knows it, a note without its folder or .md", () => {
    expect(exampleName("Examples/Lisbon budget.md")).toBe("Lisbon budget");
    expect(exampleName("Examples/Pictures/trip-1.png")).toBe("Pictures/trip-1.png");
  });

  it("says why each was kept, in plain words, and only the first five with how many more", () => {
    expect(keptLine({ path: "Examples/Lisbon budget.md", why: "changed" })).toBe(
      "Lisbon budget: you changed it",
    );
    expect(keptLine({ path: "Examples/Start here.md", why: "linked" })).toBe(
      "Start here: your notes link to it",
    );
    expect(keptLine({ path: "Examples/Kitchen notebook.md", why: "pinned" })).toBe(
      "Kitchen notebook: you pinned it",
    );
    const seven = Array.from({ length: 7 }, (_, i) => ({
      path: `Examples/N${i}.md`,
      why: "pinned" as const,
    }));
    const { lines, more } = keptLines(seven);
    expect(lines).toHaveLength(5);
    expect(more).toBe("and 2 more");
    expect(keptLines(seven.slice(0, 2)).more).toBeUndefined();
  });

  it("says before it acts what goes and what stays, with singulars right", () => {
    expect(beforeWords(removal(27))).toBe("27 examples go to the trash. You can undo it.");
    expect(beforeWords(removal(1))).toBe("1 example goes to the trash. You can undo it.");
    expect(
      beforeWords(
        removal(27, [
          { path: "Examples/A.md", why: "changed" },
          { path: "Examples/B.md", why: "linked" },
          { path: "Examples/C.md", why: "embedded" },
        ]),
      ),
    ).toBe("27 examples go to the trash. 3 stay, as they are yours now:");
    expect(beforeWords(removal(2, [{ path: "Examples/A.md", why: "changed" }]))).toBe(
      "2 examples go to the trash. 1 stays, as it is yours now:",
    );
  });

  it("knows when some are left, and says plainly when none is", () => {
    expect(anyLeft(undefined)).toBe(false);
    expect(anyLeft(removal(0))).toBe(false);
    expect(anyLeft(removal(0, [{ path: "Examples/A.md", why: "changed" }]))).toBe(false);
    expect(anyLeft(removal(3))).toBe(true);
    expect(leftWords(removal(36))).toBe("36 examples are still as Pompom wrote them.");
    expect(leftWords(removal(1))).toBe("1 example is still as Pompom wrote it.");
    expect(noneLeftWords(removal(0))).toBe("There are no examples to remove.");
    expect(noneLeftWords(removal(0, [{ path: "Examples/A.md", why: "changed" }]))).toBe(
      "No examples left to remove. The one you changed or linked is yours.",
    );
    expect(
      noneLeftWords(
        removal(0, [
          { path: "Examples/A.md", why: "changed" },
          { path: "Examples/B.md", why: "linked" },
        ]),
      ),
    ).toBe("No examples left to remove. The 2 you changed or linked are yours.");
    expect(undoneWords(27)).toBe("Put back 27 examples.");
    expect(undoneWords(1)).toBe("Put back 1 example.");
  });

  it("looks again only after a change to the examples or the whole vault, not each save of a note", () => {
    expect(touchesExamples(undefined)).toBe(false);
    expect(touchesExamples({ paths: ["Daily/2026-12-07.md"] })).toBe(false);
    expect(touchesExamples({ paths: ["Daily/2026-12-07.md", "Examples/Start here.md"] })).toBe(
      true,
    );
    expect(touchesExamples({ paths: ["Examples"] })).toBe(true);
    // A folder that only begins the same way is not the examples'.
    expect(touchesExamples({ paths: ["Examples of mine/Note.md"] })).toBe(false);
    expect(touchesExamples({ all: true })).toBe(true);
  });
});
