// How your own abbreviations read (docs/completion-plan.md, 15.5): one meaning or none, a Chinese
// long form only from two notes, the common-word test on the short form as written, nearness
// weighing, the rest of a long form begun, and the definition after a short form typed.
import { describe, expect, it } from "vitest";
import {
  type AbbrevRow,
  commonInCapitals,
  definitionAfter,
  longFormRest,
  longStarts,
  readAbbrevs,
  shortOfPlural,
  shortTyped,
} from "./abbrevs.ts";

const row = (path: string, short: string, long: string, uses = 1, zh = false): AbbrevRow => ({
  path,
  short,
  long,
  uses,
  zh,
});
const meanings = (rows: AbbrevRow[], near = {}) =>
  readAbbrevs(rows, near).map((a) => `${a.short}=${a.long}${a.zh ? " zh" : ""}`);

describe("reading the definitions", () => {
  it("gives a short form its long form, as written most, in lower case where any note writes it so", () => {
    expect(
      meanings([
        row("A.md", "WM", "World model"),
        row("B.md", "WM", "world model"),
        row("C.md", "WM", "World Model", 3),
      ]),
    ).toEqual(["WM=world model"]);
    expect(meanings([row("A.md", "DOE", "Department of Energy")])).toEqual([
      "DOE=Department of Energy",
    ]);
  });

  it("counts a plural long form as the singular's, and shows the singular", () => {
    const [a] = readAbbrevs([
      row("A.md", "LLM", "Large language models"),
      row("B.md", "LLM", "large language model"),
    ]);
    expect(a?.long).toBe("large language model");
    expect(a?.notes).toEqual(["A.md", "B.md"]);
  });

  it("keeps one meaning only when it is defined at least twice as often as the next", () => {
    const rows = [row("A.md", "PM", "project manager", 2), row("B.md", "PM", "product manager", 1)];
    expect(meanings(rows)).toEqual(["PM=project manager"]);
    expect(meanings([...rows, row("C.md", "PM", "product manager", 1)])).toEqual([]);
  });

  it("weighs the note being written four times more and the notes around it twice", () => {
    const rows = [row("A.md", "PM", "project manager", 3), row("B.md", "PM", "product manager", 1)];
    expect(meanings(rows)).toEqual(["PM=project manager"]);
    // B as the note: 1 × 5 = 5 against 3, under twice: neither.
    expect(meanings(rows, { note: "B.md" })).toEqual([]);
    // B in the context and C, also product manager, the note: 3 + 5 against 3.
    expect(
      meanings([...rows, row("C.md", "PM", "product manager", 1)], {
        note: "C.md",
        context: ["B.md"],
      }),
    ).toEqual(["PM=product manager"]);
  });

  it("refuses short forms that are common words in capitals, keeps AI, ML and LLM", () => {
    for (const w of ["IT", "US", "AM", "OK", "NO", "SO"]) expect(commonInCapitals(w)).toBe(true);
    for (const w of ["AI", "ML", "LLM", "WM", "PM"]) expect(commonInCapitals(w)).toBe(false);
    expect(
      meanings([
        row("A.md", "IT", "information technology"),
        row("A.md", "AI", "artificial intelligence"),
      ]),
    ).toEqual(["AI=artificial intelligence"]);
  });

  it("counts a Chinese long form only when two notes define it, met on the term jieba keeps whole", () => {
    expect(meanings([row("A.md", "LLM", "大语言模型", 3, true)])).toEqual([]);
    expect(
      meanings([
        row("A.md", "LLM", "大语言模型", 1, true),
        row("B.md", "LLM", "大语言模型", 1, true),
      ]),
    ).toEqual(["LLM=大语言模型 zh"]);
    // Written after other words in one note: the two still meet on the term.
    const met = readAbbrevs([
      row("A.md", "LLM", "我们用大语言模型", 1, true),
      row("B.md", "LLM", "大语言模型", 1, true),
    ]);
    expect(met.map((a) => a.long)).toEqual(["大语言模型"]);
    // jieba cuts that note as 我们 用大 语言 模型: the term written whole elsewhere still meets it.
    // A one-word term meets only where the cut says so: 系统 is not a meaning of 操作系统.
    expect(
      readAbbrevs([row("A.md", "OS", "系统", 1, true), row("B.md", "OS", "操作系统", 1, true)]).map(
        (a) => a.long,
      ),
    ).toEqual([]);
  });

  it("chooses among Chinese long forms by weight, a longer term over its own end, and a two-character word", () => {
    // Three notes once each against two notes five times each: the heavier, whatever jieba makes
    // of their shared end (Codex review).
    const rows = [
      row("A.md", "OS", "操作系统", 1, true),
      row("B.md", "OS", "操作系统", 1, true),
      row("C.md", "OS", "操作系统", 1, true),
      row("D.md", "OS", "推荐系统", 5, true),
      row("E.md", "OS", "推荐系统", 5, true),
    ];
    expect(meanings(rows)).toEqual(["OS=推荐系统 zh"]);
    // Close weights: neither.
    expect(
      meanings([
        ...rows.slice(0, 3),
        row("D.md", "OS", "推荐系统", 2, true),
        row("E.md", "OS", "推荐系统", 1, true),
      ]),
    ).toEqual([]);
    // A two-character term, written alone in one note and after other words in the other.
    expect(
      meanings([row("A.md", "MT", "数学", 1, true), row("B.md", "MT", "他研究数学", 1, true)]),
    ).toEqual(["MT=数学 zh"]);
    // Written alone in neither, and two long forms that only end alike: no meaning, not 系统.
    expect(
      meanings([
        row("A.md", "MT", "我们学数学", 1, true),
        row("B.md", "MT", "他研究数学", 1, true),
      ]),
    ).toEqual([]);
    expect(
      meanings([row("A.md", "OS", "操作系统", 1, true), row("B.md", "OS", "推荐系统", 1, true)]),
    ).toEqual([]);
  });

  it("keeps an English and a Chinese meaning side by side", () => {
    expect(
      meanings([
        row("A.md", "LLM", "large language model"),
        row("B.md", "LLM", "大语言模型", 1, true),
        row("C.md", "LLM", "大语言模型", 1, true),
      ]).sort(),
    ).toEqual(["LLM=large language model", "LLM=大语言模型 zh"]);
  });
});

describe("completing a long form", () => {
  const list = readAbbrevs([
    row("A.md", "WM", "world model"),
    row("A.md", "DOE", "Department of Energy"),
    row("B.md", "WP", "world peace"),
    row("C.md", "LLM", "大语言模型", 1, true),
    row("D.md", "LLM", "大语言模型", 1, true),
  ]);
  const rest = (start: string) => {
    for (const t of longStarts(start)) {
      const got = longFormRest(t, list);
      if (got) return got.rest;
    }
    return undefined;
  };

  it("goes on from two of its words begun, with its own letters", () => {
    expect(rest("We train a world m")).toBe("odel");
    expect(rest("the department of e")).toBe("nergy");
    expect(rest("Department o")).toBe("f Energy");
  });

  it("offers nothing for one word, two long forms that share the start, or function words alone", () => {
    expect(rest("model")).toBeUndefined();
    expect(rest("a world")).toBeUndefined();
    expect(rest("world ")).toBeUndefined();
    expect(rest("the m")).toBeUndefined();
    expect(longStarts("of the")).toEqual([]);
  });

  it("offers nothing once the last word is whole, or with fewer than three letters left", () => {
    expect(rest("world model")).toBeUndefined();
    expect(rest("world mode")).toBeUndefined();
  });
});

describe("the definition after a short form", () => {
  const list = readAbbrevs([
    row("A.md", "WM", "world model"),
    row("A.md", "LLM", "large language model"),
    row("B.md", "LLM", "大语言模型", 1, true),
    row("C.md", "LLM", "大语言模型", 1, true),
    row("C.md", "RAG", "检索增强生成", 1, true),
    row("D.md", "RAG", "检索增强生成", 1, true),
  ]);
  const after = (start: string) => definitionAfter(start, list)?.rest;

  it("offers the long form in brackets after the short form and a space", () => {
    expect(after("We use WM ")).toBe("(world model) ");
    expect(after("Several LLMs ")).toBe("(large language models) ");
  });

  it("offers the Chinese long form after Chinese words, and the only one known either way", () => {
    expect(after("我们用 LLM ")).toBe("(大语言模型) ");
    expect(after("We tried RAG ")).toBe("(检索增强生成) ");
  });

  it("needs the short form whole, then one space", () => {
    expect(after("We use WM")).toBeUndefined();
    expect(after("We use xWM ")).toBeUndefined();
    expect(after("path/WM ")).toBeUndefined();
    expect(shortTyped("A WMX ")?.short).toBe("WMX");
  });

  it("finds a short form's plural for spell check", () => {
    expect(shortOfPlural("LLMs")).toBe("LLM");
    expect(shortOfPlural("LLM")).toBeUndefined();
    expect(shortOfPlural("Ls")).toBeUndefined();
  });
});
