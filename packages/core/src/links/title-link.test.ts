import remarkParse from "remark-parse";
import { unified } from "unified";
import { describe, expect, test } from "vitest";
import { parseNoteAlone } from "../markdown/parse.ts";
import { readTasks } from "../tasks/tasks.ts";
import { linkAddress, linkWords, titleLink, writableAddress } from "./title-link.ts";

interface Node {
  type: string;
  url?: string;
  value?: string;
  children?: Node[];
}
const parsed = (md: string) => unified().use(remarkParse).parse(md) as unknown as Node;
const links = (n: Node): Node[] =>
  (n.type === "link" ? [n] : []).concat((n.children ?? []).flatMap(links));
const text = (n: Node): string => n.value ?? (n.children ?? []).map(text).join("");

describe("a link written from a fetched title", () => {
  test("an ordinary title needs no backslashes", () => {
    for (const t of [
      "A plain title",
      "仓鼠的一生",
      "AT&T: the story of snake_case",
      "C# in depth",
      "2 * 3 = 6",
      "Meet Me (@me)",
      "Q&A, what's new?",
    ])
      expect(linkWords(t), t).toBe(t);
  });

  test("square brackets are written as round ones", () => {
    expect(linkWords("[Video] Foo [[bar]]")).toBe("(Video) Foo ((bar))");
  });

  test.each([
    ["back`tick", "back`tick"],
    ["a <b> c", "a <b> c"],
    ["$x$", "$x$"],
    ["&copy; 2026", "© 2026"],
    ["*starred*", "*starred*"],
    ["_under_", "_under_"],
    // Runs of underscores keep every one (ultrareview).
    ["Python __init__ explained", "Python __init__ explained"],
    ["snake__case", "snake__case"],
    // Beside a symbol, not only punctuation (Fable review).
    ["Thanks ^_^ see you ^_^", "Thanks ^_^ see you ^_^"],
    ["a=_b_=c", "a=_b_=c"],
    ["🔥_hot_🔥", "🔥_hot_🔥"],
    ["==marked==", "==marked=="],
    ["~~gone~~", "~~gone~~"],
    ["back\\slash", "back\\slash"],
    ["see https://x.example now", "see https://x.example now"],
  ])("%s reads back as itself in one link", (title, shown) => {
    const tree = parsed(titleLink(title, "https://a.example/p"));
    const [l, more] = links(tree);
    expect(more).toBeUndefined();
    expect(l?.url).toBe("https://a.example/p");
    if (title.startsWith("&copy;")) expect(text(l as Node)).toBe("&copy; 2026");
    else expect(text(l as Node)).toBe(shown);
  });

  test.each([
    "https://en.wikipedia.org/wiki/Hamster_(disambiguation)",
    "https://a.example/?a=1&copy;=2",
    "https://a.example/<x>",
    "https://a.example/a b",
    "https://a.example/?q=仓鼠",
  ])("%s is parsed back as the same address", (url) => {
    const [l] = links(parsed(titleLink("T", url)));
    expect(decodeURI(l?.url ?? "")).toBe(decodeURI(url.replaceAll(" ", "%20")));
    expect(linkAddress(url)).not.toMatch(/[()<> ]/);
  });

  test("an address with a backslash is not one Pompom writes", () => {
    expect(writableAddress("https://a.example/a\\b")).toBe(false);
    expect(writableAddress("https://a.example/ab")).toBe(true);
  });

  test("no fetched title can make a task, tag, property, embed or second link", () => {
    for (const t of [
      "- [ ] a task @2026-11-11 every day",
      "#tag #another",
      "key:: value",
      "![[embed]] [[link]]",
      "a](https://evil.example) [b",
      "[remind me](x)",
    ]) {
      const md = `Before ${titleLink(t, "https://a.example/p")} after`;
      const note = parseNoteAlone("x.md", md);
      expect(note.tags, t).toEqual([]);
      expect(note.links, t).toEqual([]);
      expect(links(parsed(md)), t).toHaveLength(1);
      expect(md).not.toMatch(/\[ \]/);
    }
  });

  test("read by Pompom's own parser: no footnote, strikethrough or tag from a title", () => {
    const kinds = (n: Node): string[] => [n.type, ...(n.children ?? []).flatMap(kinds)];
    for (const t of ["^n", "~(#secret)~", "~~#secret~~", "a ~b~ c"]) {
      const md = `See ${titleLink(t, "https://a.example/p")} here.\n\n[^n]: A footnote.\n`;
      const note = parseNoteAlone("x.md", md);
      const found = kinds(note.tree as unknown as Node);
      expect(found, t).not.toContain("footnoteReference");
      expect(found, t).not.toContain("delete");
      expect(
        found.filter((k) => k === "link"),
        t,
      ).toHaveLength(1);
      expect(note.tags, t).toEqual([]);
    }
  });

  test("a title in a task sets no reminder", () => {
    for (const t of ["Report (@2026-11-11 09:00)", "Report [@2026-11-11]"]) {
      const md = `- [ ] ${titleLink(t, "https://a.example/p")}\n`;
      const [task] = readTasks("x.md", md, () => undefined);
      expect(task, t).toBeDefined();
      expect(task?.remind, t).toBeUndefined();
    }
  });
});
