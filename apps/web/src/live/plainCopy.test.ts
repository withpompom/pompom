import { describe, expect, test } from "vitest";
import { plainText } from "./plainCopy.ts";

describe("Copy as plain text (the selection bar's Copy menu)", () => {
  test("marks go, words stay", () => {
    expect(plainText("Some **bold**, *italic*, _also_, ~~gone~~, ==lit== and `code`.")).toBe(
      "Some bold, italic, also, gone, lit and code.",
    );
    // Underscores inside a word, and a lone star, are words.
    expect(plainText("snake_case_name and 2 * 3 = 6")).toBe("snake_case_name and 2 * 3 = 6");
    expect(plainText("A \\*literal\\* star")).toBe("A *literal* star");
  });

  test("links become the words they show", () => {
    expect(plainText("See [[Dr Okafor meeting]] and [[Plan#Goals|the goals]].")).toBe(
      "See Dr Okafor meeting and the goals.",
    );
    expect(plainText("Read [the post](https://x.org/a) or <https://x.org>.")).toBe(
      "Read the post or https://x.org.",
    );
    expect(plainText("![a cat](cat.png) ![[Pictures/dog.png]]")).toBe("a cat Pictures/dog.png");
    expect(plainText("见 [[世界模型|模型]] 一节")).toBe("见 模型 一节");
  });

  test("lists marked • and 1., headings and quotes without their marks", () => {
    expect(
      plainText("# Plan\n\n- one\n  - two\n- [ ] a task\n- [x] done\n1. first\n2) second"),
    ).toBe("Plan\n\n• one\n  • two\n• a task\n• done\n1. first\n2. second");
    expect(plainText("> a quote\n> on two lines")).toBe("a quote\non two lines");
    expect(plainText("> [!note] Remember\n> the milk")).toBe("Remember\nthe milk");
    expect(plainText("> [!tip]\n> alone")).toBe("alone");
    expect(plainText("## Closed ##")).toBe("Closed");
  });

  test("code keeps its words, as written, without its fences", () => {
    expect(plainText("Before\n```ts\nconst a = **b**;\n```\nAfter")).toBe(
      "Before\nconst a = **b**;\nAfter",
    );
    expect(plainText("text\n\n---\n\nmore")).toBe("text\n\n\nmore");
  });

  test("a note written with CRLF keeps it", () => {
    expect(plainText("- one\r\n- **two**")).toBe("• one\r\n• two");
  });

  test("inline code keeps every mark and backslash inside it (Claude review, 7 November 2026)", () => {
    expect(plainText("Call `__init__` and `**kwargs**` and `a\\*b`, not \\`x\\`.")).toBe(
      "Call __init__ and **kwargs** and a\\*b, not `x`.",
    );
    expect(plainText("> ```js\n> const x = __y__;\n> ```\n> after")).toBe(
      "const x = __y__;\nafter",
    );
  });

  test("a link to a heading in this note shows the heading's name; a block's link nothing", () => {
    expect(plainText("See [[#Goals]] and [[Plan#Goals]] and [[^abc]] here.")).toBe(
      "See Goals and Plan and here.",
    );
  });

  test("tables as cells with tabs, comments and HTML left out, footnotes as [1]", () => {
    expect(plainText("| Name | Age |\n| --- | :-: |\n| **Ann** | 3 |")).toBe("Name\tAge\nAnn\t3");
    expect(plainText("Seen %%not this%% here\n%%\nhidden\n%%\nshown")).toBe("Seen here\nshown");
    expect(plainText("One<br>two &amp; <span class=x>three</span>")).toBe("One two & three");
    expect(plainText("A claim[^1].\n\n[^1]: The source.")).toBe("A claim[1].\n\n[1] The source.");
    // Underscores between Chinese characters are words, as CommonMark reads them.
    expect(plainText("中_文_字 and _this_")).toBe("中_文_字 and this");
  });
});
