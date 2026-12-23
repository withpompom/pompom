import { describe, expect, it } from "vitest";
import { nameFromText, titleFromText, typedName } from "./CommandBar.tsx";

describe("a new note's name from pasted words (2 November 2026)", () => {
  it("is the first line with words, without Markdown's marks or what a name cannot hold", () => {
    expect(nameFromText("## Keys for editing: a list\n- Ctrl+A start")).toBe(
      "Keys for editing a list",
    );
    expect(nameFromText("\n---\n> - [ ] Buy milk / bread\n")).toBe("Buy milk bread");
    expect(nameFromText("1. 注意力机制：公式\n第二行")).toBe("注意力机制：公式");
    expect(nameFromText("!!! ???")).toBe("Pasted");
    expect(nameFromText("")).toBe("Pasted");
  });

  it("is cut near 60 characters at a word, never mid-emoji, and never ends in a dot", () => {
    const long = `${"word ".repeat(11)}end. more words after the cut`;
    const name = nameFromText(long);
    expect(Array.from(name).length).toBeLessThanOrEqual(60);
    expect(name).not.toMatch(/[.\s]$/);
    const emoji = `${"a".repeat(59)}😀😀`;
    const cut = nameFromText(emoji);
    expect(cut).toBe(`${"a".repeat(59)}😀`);
    expect(nameFromText("Ends with dots...")).toBe("Ends with dots");
    expect(nameFromText(`${"a".repeat(40)} b. ${"c".repeat(30)}`)).toBe(`${"a".repeat(40)} b`);
  });

  it("is never one of Windows's device names", () => {
    expect(nameFromText("CON")).toBe("CON note");
    expect(nameFromText("nul\nmore")).toBe("nul note");
    expect(nameFromText("Console")).toBe("Console");
  });
});

describe("a pasted new note's title by the local rule (3 November 2026)", () => {
  it("is a heading that comes first, never one further down or a line of code", () => {
    expect(titleFromText("\n## Keys for editing\n- Ctrl+A")).toBe("Keys for editing");
    // A plain title line first: the sections' headings below do not take its place.
    expect(titleFromText("Meeting with Anna 3 Nov\nWe talked.\n\n## Action items")).toBe(
      "Meeting with Anna 3 Nov",
    );
    expect(titleFromText("## 2. Results and discussion\nText")).toBe("2. Results and discussion");
    expect(titleFromText("# **Bold** and [[Plan|the plan]] ##")).toBe("Bold and the plan");
  });

  it("is a short first line that reads as a title", () => {
    expect(titleFromText("Meeting with the supplier\nThey said Tuesday.")).toBe(
      "Meeting with the supplier",
    );
    expect(titleFromText("Things to buy:\n- milk\n- bread")).toBe("Things to buy");
    expect(titleFromText("Why do robots drop things?\nBecause.")).toBe("Why do robots drop things");
    expect(titleFromText("注意力机制\n第二行")).toBe("注意力机制");
    expect(titleFromText("Notes from the long planning meeting with the whole team\nx")).toBe(
      "Notes from the long planning meeting with the whole team",
    );
  });

  it("else the first sentence cut at its first natural break, about eight words at most", () => {
    expect(
      titleFromText("The pads arrived today, and the grip is much better than before.\nMore."),
    ).toBe("The pads arrived today");
    expect(titleFromText("Short sentence. Then a much longer one follows here with words.")).toBe(
      "Short sentence",
    );
    // No break within eight words: eight at most, cut back from a small word at the end.
    expect(
      titleFromText("Yesterday I spoke with the supplier about the pads and they agreed"),
    ).toBe("Yesterday I spoke with the supplier");
    expect(titleFromText("抓取失败的原因是桌面太滑，换了垫子以后好多了。")).toBe(
      "抓取失败的原因是桌面太滑",
    );
    expect(titleFromText("Version 2.4 is out — with fixes for everything we found.")).toBe(
      "Version 2.4 is out",
    );
    expect(
      titleFromText("The gripper slipped on the wet table which surprised everyone in the lab."),
    ).toBe("The gripper slipped on the wet table");
  });

  it("is a name a file can have, and never empty", () => {
    expect(titleFromText("A/B tests: what we learned")).toBe("A B tests what we learned");
    expect(titleFromText("!!!\n???")).toBe("Pasted");
    expect(titleFromText("")).toBe("Pasted");
  });
});

describe("the pasted title's harder cases (Claude review, 7 November 2026)", () => {
  it("never stops at a break that leaves one word", () => {
    const long = (start: string) =>
      titleFromText(`${start}, and more words follow it here for length.`);
    expect(long("Re: Meeting about the budget for next year")).toBe(
      "Re Meeting about the budget for next year",
    );
    expect(long("However, the committee decided against it")).toBe(
      "However, the committee decided against it",
    );
    expect(long("Dr. Smith said the trial went well")).toBe("Dr. Smith said the trial went well");
    expect(long("Apple (AAPL) shares rose sharply")).toBe("Apple (AAPL) shares rose sharply");
  });

  it("passes over an address alone, and takes the title in properties", () => {
    expect(titleFromText("https://example.com/a/very/long/path?q=1\nA page about grippers")).toBe(
      "A page about grippers",
    );
    expect(titleFromText("https://www.example.com/a/b")).toBe("example.com");
    expect(titleFromText('---\ntitle: "My Clipped Page"\ntags: x\n---\nBody')).toBe(
      "My Clipped Page",
    );
    expect(titleFromText("---\ntags: x\nsource: https://x.com\n---\nThe body's first line")).toBe(
      "The body's first line",
    );
  });

  it("keeps snake_case, and ends Chinese on a whole word", () => {
    expect(titleFromText("my_var_name = compute_total(a_b)")).toBe(
      "my_var_name = compute_total(a_b)",
    );
    const zh = titleFromText(
      "我们今天讨论了明年的预算和人员安排以及办公室搬迁的具体时间表和负责人",
    );
    expect(Array.from(zh).length).toBeLessThanOrEqual(16);
    expect("我们今天讨论了明年的预算和人员安排以及".startsWith(zh)).toBe(true);
    expect(zh.endsWith("人")).toBe(false);
  });

  it("a typed title keeps its start and its length; only what a name cannot hold changes", () => {
    expect(typedName("2026. A year in review")).toBe("2026. A year in review");
    expect(typedName("- draft")).toBe("- draft");
    expect(typedName("A/B test: notes.")).toBe("A B test notes");
    expect(typedName("nul")).toBe("nul note");
    expect(typedName("   ")).toBe("");
  });
});
