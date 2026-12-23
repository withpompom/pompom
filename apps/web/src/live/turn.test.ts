import { describe, expect, it } from "vitest";
import { readBlocks } from "../blocks.ts";
import { noteBullet, type TurnKind, type TurnUnit, turnInto, turnList } from "./turn.ts";

/** Apply a turn to some text, for a unit that is the given lines. */
function turn(
  text: string,
  unit: Omit<TurnUnit, "from" | "to"> & { at: string; whole?: boolean },
  to: TurnKind,
) {
  const from = text.indexOf(unit.at);
  // A list item ends at its own last line, a section after its body; the rest, at a blank line.
  const nl = text.indexOf("\n", from);
  const end = unit.kind === "item" && !unit.whole ? nl : text.indexOf("\n\n", from);
  const t = turnInto(
    text,
    { kind: unit.kind, label: unit.label, from, to: end < 0 ? text.length : end },
    to,
  );
  if ("off" in t) return t.off;
  return text.slice(0, t.from) + t.insert + text.slice(t.to);
}

describe("Turn into", () => {
  it("changes a paragraph's marks, never its words", () => {
    const p = { kind: "block", label: "Paragraph", at: "Some" } as const;
    expect(turn("Some words\nand more\n\nnext", p, "h2")).toBe("## Some words and more\n\nnext");
    expect(turn("Some words\nand more\n\nnext", p, "bullet")).toBe(
      "- Some words\n- and more\n\nnext",
    );
    expect(turn("Some words\nand more\n\nnext", p, "number")).toBe(
      "1. Some words\n2. and more\n\nnext",
    );
    expect(turn("Some words\n\nnext", p, "task")).toBe("- [ ] Some words\n\nnext");
    expect(turn("Some words\nand more\n\nnext", p, "quote")).toBe(
      "> Some words\n> and more\n\nnext",
    );
    expect(turn("Some words\n\nnext", p, "callout")).toBe("> [!note]\n> Some words\n\nnext");
    expect(turn("Some words\n\nnext", p, "code")).toBe("```\nSome words\n```\n\nnext");
  });

  it("keeps a paragraph's later lines whole, even when they look like list marks", () => {
    const p = { kind: "block", label: "Paragraph", at: "It was" } as const;
    const text = "It was long ago, in\n1984. was the year\n2) maybe\n\nnext";
    expect(turn(text, p, "bullet")).toBe(
      "- It was long ago, in\n- 1984. was the year\n- 2) maybe\n\nnext",
    );
    expect(turn(text, p, "quote")).toBe(
      "> It was long ago, in\n> 1984. was the year\n> 2) maybe\n\nnext",
    );
    expect(turn(text, p, "callout")).toBe(
      "> [!note]\n> It was long ago, in\n> 1984. was the year\n> 2) maybe\n\nnext",
    );
  });

  it("takes the old marks off first", () => {
    const q = { kind: "block", label: "Quote", at: ">" } as const;
    expect(turn("> a quote\n\nnext", q, "text")).toBe("a quote\n\nnext");
    expect(turn("> a quote\n\nnext", q, "h1")).toBe("# a quote\n\nnext");
  });

  it("changes a list item's own line and keeps its children; an item with children only becomes another list kind", () => {
    const i = { kind: "item", label: "List item", at: "- parent", whole: true } as const;
    const text = "- parent\n  - child\n\nnext";
    expect(turn(text, i, "task")).toBe("- [ ] parent\n  - child\n\nnext");
    expect(turn(text, i, "number")).toBe("1. parent\n  - child\n\nnext");
    expect(turn(text, i, "text")).toBe("It has more under it");
    expect(turn("- a\n- b\n\nnext", { kind: "item", label: "List item", at: "- a" }, "task")).toBe(
      "- [ ] a\n- b\n\nnext",
    );
  });

  it("keeps an item's indent, and a blank line where text would join the list", () => {
    const text = "- a\n- b\n- c\n\nnext";
    const t = turn(text, { kind: "item", label: "List item", at: "- b" }, "text");
    // The unit ends at the item's own end: the following list item stays a list item.
    expect(t).toBe("- a\n\nb\n\n- c\n\nnext");
  });

  it("changes a heading's line only", () => {
    const h = { kind: "section", label: "Section", at: "## Title" } as const;
    expect(turn("## Title\nbody\n\nnext", h, "h3")).toBe("### Title\nbody\n\nnext");
    // Made into text it would run into its body: a blank line keeps them apart.
    expect(turn("## Title\nbody\n\nnext", h, "text")).toBe("Title\n\nbody\n\nnext");
    expect(turn("## Title\nbody", h, "code")).toBe("Not for a section");
  });

  it("leaves code, tables, callouts and pictures alone", () => {
    for (const label of ["Code", "Table", "Callout", "Picture"])
      expect(turn("x\n\ny", { kind: "block", label, at: "x" }, "text")).toBe(
        "Not for this kind of block",
      );
  });
});

/** The note's first list (or the list nested `path` items down) turned, as the block menu does. */
function turnWhole(text: string, to: "bullet" | "number" | "task", path: number[] = []) {
  const lists = readBlocks(text).flatMap((b) => (b.list ? [b.list] : []));
  let list = lists[0];
  for (const i of path) list = list?.items[i]?.lists[0];
  if (!list) throw new Error("no list");
  let out = text;
  for (const c of turnList(text, list.items, to, noteBullet(lists)).reverse())
    out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

describe("Turn into the whole list (plan 3.10, step 6)", () => {
  it("turns every item at the level, nested items keeping their kinds (fails today: one item alone)", () => {
    expect(turnWhole("- a\n- b\n  - [ ] t\n- c", "task")).toBe(
      "- [ ] a\n- [ ] b\n  - [ ] t\n- [ ] c",
    );
    expect(turnWhole("1. a\n   - x\n2. b", "task", [0])).toBe("1. a\n   - [ ] x\n2. b");
  });
  it("keeps the markers as written: `*` turned to tasks is `* [ ] ` (fails today: `- [ ] `)", () => {
    expect(turnWhole("* a\n* b", "task")).toBe("* [ ] a\n* [ ] b");
    expect(turnWhole("+ [x] a\n+ [ ] b", "bullet")).toBe("+ a\n+ b");
    expect(turnWhole("- [x] done\n- [ ] open", "task")).toBe("- [x] done\n- [ ] open");
  });
  it("numbers turned to bullets take the note's bullet, else `-`; bullets turned to numbers count from 1", () => {
    expect(turnWhole("1. a\n2. b\n\ntext\n\n* other", "bullet")).toBe(
      "* a\n* b\n\ntext\n\n* other",
    );
    expect(turnWhole("1. a\n2. b", "bullet")).toBe("- a\n- b");
    expect(turnWhole("- a\n- b\n- c", "number")).toBe("1. a\n2. b\n3. c");
    expect(turnWhole("3. a\n4. b", "number")).toBe("3. a\n4. b");
    expect(turnWhole("1. [ ] a\n2. [x] b", "number")).toBe("1. a\n2. b");
  });
  it("moves an item's later lines and children with a wider or narrower marker (fails today: they come loose)", () => {
    expect(turnWhole("- a\n  - child\n  more\n- b", "number")).toBe(
      "1. a\n   - child\n   more\n2. b",
    );
    const ten = Array.from({ length: 10 }, (_, i) => `${i + 1}. w`).join("\n");
    expect(turnWhole(`${ten}\n    - under ten`, "bullet")).toBe(
      `${Array.from({ length: 10 }, () => "- w").join("\n")}\n  - under ten`,
    );
  });
  it("tabs stay tabs where the child still reads as the item's (review round 1)", () => {
    expect(turnWhole("- a\n\t- c\n- b", "number")).toBe("1. a\n\t- c\n2. b");
  });
  it("a tab that would no longer hold is written in spaces, so a child stays a child (Codex review)", () => {
    // Under `100. ` the child sits one column into the words; under `- ` the tab would make code.
    const hundred = "100. parent\n\t  - child";
    const out = turnWhole(hundred, "bullet");
    expect(out).toBe("- parent\n   - child");
    expect(readBlocks(out)[0]?.list?.items[0]?.lists[0]?.items.length).toBe(1);
  });
  it("a grandchild under a child whose tab holds stays its child (Codex recheck)", () => {
    expect(turnWhole("10. parent\n\t- child\n      - grandchild", "bullet")).toBe(
      "- parent\n\t- child\n      - grandchild",
    );
  });
  it("some of a list's items turned count from 1 among themselves", () => {
    const text = "- a\n- b\n- c";
    const items = readBlocks(text)[0]?.list?.items ?? [];
    const all = items.flatMap((it, k) => turnList(text, [it], "number", "-", k));
    let out = text;
    for (const c of all.reverse()) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
    expect(out).toBe("1. a\n2. b\n3. c");
  });
  it("keeps a loose list's blank lines and every item's indent", () => {
    expect(turnWhole("- a\n\n- b", "number")).toBe("1. a\n\n2. b");
    expect(turnWhole("- top\n  - a\n  - b", "number", [0])).toBe("- top\n  1. a\n  2. b");
  });
});
