// The next item of a sequence (docs/completion-plan.md, 15.6).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nextInSequence, sequenceItem } from "./sequence.ts";

/** The note with the caret's line marked by `|` at its end; the answer's rest, or null. */
function restAt(note: string): string | null {
  const lines = note.split("\n");
  const at = lines.findIndex((l) => l.endsWith("|"));
  lines[at] = (lines[at] as string).slice(0, -1);
  return nextInSequence(lines.join("\n"), at + 1)?.rest ?? null;
}

describe("sequenceItem", () => {
  it("knows days and months, in full and short, round the week and the year", () => {
    expect(sequenceItem("Monday")?.next).toBe("Tuesday");
    expect(sequenceItem("Sunday")?.next).toBe("Monday");
    expect(sequenceItem("Fri")?.next).toBe("Sat");
    expect(sequenceItem("Sun: rest")?.next).toBe("Mon");
    expect(sequenceItem("December")?.next).toBe("January");
    expect(sequenceItem("May")?.next).toBe("June");
    expect(sequenceItem("Dec")?.next).toBe("Jan");
    expect(sequenceItem("Mar 2026")?.next).toBe("Apr");
  });

  it("keeps the sibling's capitals", () => {
    expect(sequenceItem("MONDAY")?.next).toBe("TUESDAY");
    expect(sequenceItem("monday")?.next).toBe("tuesday");
    expect(sequenceItem("week 3")?.next).toBe("week 4");
    expect(sequenceItem("WEEK 3")?.next).toBe("WEEK 4");
  });

  it("counts on after a counting word, with what follows it left out", () => {
    expect(sequenceItem("Week 3: reading")).toEqual({ item: "Week 3", next: "Week 4" });
    expect(sequenceItem("Day 12")?.next).toBe("Day 13");
    expect(sequenceItem("Chapter 2 - draft")?.next).toBe("Chapter 3");
    expect(sequenceItem("Part 1")?.next).toBe("Part 2");
    expect(sequenceItem("Step 4.")?.next).toBe("Step 5");
    expect(sequenceItem("Day 09")?.next).toBe("Day 10");
    expect(sequenceItem("Day 99")?.next).toBe("Day 100");
    expect(sequenceItem("Team meeting 3")?.next).toBe("Team meeting 4");
  });

  it("counts quarters to the fourth and no further", () => {
    expect(sequenceItem("Q1")?.next).toBe("Q2");
    expect(sequenceItem("Q3: plans")?.next).toBe("Q4");
    expect(sequenceItem("Q4")).toEqual({ item: "Q4", next: null });
    expect(sequenceItem("Q5")).toBeNull();
  });

  it("reads prose as prose, not as an item", () => {
    expect(sequenceItem("Sat down with Bob")).toBeNull();
    expect(sequenceItem("March on")).toBeNull();
    expect(sequenceItem("Monkey business")).toBeNull();
    expect(sequenceItem("Buy 2 apples")).toBeNull();
    expect(sequenceItem("Week 3 went well")).toBeNull();
    expect(sequenceItem("Part 1.2")).toBeNull();
    expect(sequenceItem("Week 3a")).toBeNull();
    expect(sequenceItem("星期一")).toBeNull();
    expect(sequenceItem("第三章")).toBeNull();
  });

  it("reads a span or a choice as no item (Claude review)", () => {
    expect(sequenceItem("Mon-Fri")).toBeNull();
    expect(sequenceItem("Mar – May")).toBeNull();
    expect(sequenceItem("Mon/Tue")).toBeNull();
    expect(sequenceItem("Week 3-4")).toBeNull();
    expect(sequenceItem("Q1–Q2")).toBeNull();
    expect(sequenceItem("Week 3 - reading")?.next).toBe("Week 4");
    expect(sequenceItem("Step 4)")?.next).toBe("Step 5");
  });
});

describe("nextInSequence", () => {
  it("offers the next day after a heading's marker", () => {
    expect(restAt("## Monday\nWork.\n\n## |")).toBe("Tuesday");
    expect(restAt("## Monday\nWork.\n\n## Tu|")).toBe("esday");
    expect(restAt("## Monday ##\n\n## |")).toBe("Tuesday");
  });

  it("takes the nearest heading of the same level under the same parent", () => {
    expect(restAt("## Monday\n### Morning\n### Evening\n## |")).toBe("Tuesday");
    expect(restAt("# Week 1\n## Sunday\n# Week 2\n## |")).toBeNull();
    expect(restAt("# Week 1\n## Sunday\n# |")).toBe("Week 2");
    expect(restAt("## Monday\n\n### |")).toBeNull();
  });

  it("offers in a list item once a letter is typed", () => {
    expect(restAt("- Week 3: reading\n- W|")).toBe("eek 4");
    expect(restAt("- Week 3: reading\n- |")).toBeNull();
    expect(restAt("1. Day 1\n2. D|")).toBe("ay 2");
    expect(restAt("- [ ] Mon: call\n- [ ] T|")).toBe("ue");
  });

  it("takes the item just above at the same depth in the same list", () => {
    expect(restAt("- Week 1\n  - Monday\n  - Tuesday\n- W|")).toBe("eek 2");
    expect(restAt("- Week 1\n  - Monday\n  - T|")).toBe("uesday");
    expect(restAt("- Week 1\n  wrapped words\n- W|")).toBe("eek 2");
    expect(restAt("- Week 1\n\n- W|")).toBe("eek 2");
    expect(restAt("- Week 1\nA paragraph.\n- W|")).toBeNull();
    expect(restAt("* Week 1\n- W|")).toBeNull();
    expect(restAt("- Week 1\n## Notes\n- W|")).toBeNull();
  });

  it("offers nothing when the next item is already just below", () => {
    expect(restAt("## Monday\n\n## |\n\n## Tuesday")).toBeNull();
    expect(restAt("## Monday\n\n## |\n\n## Wednesday")).toBe("Tuesday");
    expect(restAt("- Week 3\n- W|\n- Week 4: later")).toBeNull();
  });

  it("offers nothing when what is typed is not the next item's start", () => {
    expect(restAt("## Monday\n\n## We|")).toBeNull();
    expect(restAt("## Monday\n\n## Tuesday|")).toBeNull();
    expect(restAt("## Monday\n\n## tu|")).toBeNull();
    expect(restAt("## Q4\n\n## |")).toBeNull();
  });

  it("leaves code and the properties alone", () => {
    expect(restAt("```\n## Monday\n## |\n```")).toBeNull();
    expect(restAt("```\n## Monday\n```\n## |")).toBeNull();
    expect(restAt("## Monday\n```\n## Sunday\n```\n## |")).toBe("Tuesday");
    expect(restAt("---\ntags: [x]\n---\n- Week 1\n- W|")).toBe("eek 2");
    expect(restAt("Week 1\nW|")).toBeNull();
    // A comment's heading is hidden (Codex review).
    expect(restAt("<!--\n## Monday\n-->\n\n## |")).toBeNull();
    expect(restAt("## Monday\n<!-- note -->\n\n## |")).toBe("Tuesday");
    expect(restAt("    <!--\n\n## Monday\n\n## |")).toBe("Tuesday");
  });

  it("reads Windows line ends", () => {
    expect(restAt("## Monday\r\n\r\n## |")).toBe("Tuesday");
  });
});

describe("the editor's copy", () => {
  it("is this file, byte for byte", () => {
    const here = readFileSync(new URL("./sequence.ts", import.meta.url), "utf8");
    const web = readFileSync(
      new URL("../../../../apps/web/src/live/sequence.ts", import.meta.url),
      "utf8",
    );
    expect(web).toBe(here);
  });
});
