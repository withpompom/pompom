import { describe, expect, it } from "vitest";
import { parseNote } from "../markdown/parse.ts";
import { newBlockId, placeAnchor, removeAnchor } from "./anchors.ts";
import { longEnough, passagesOf } from "./passages.ts";

const day = (text: string) => passagesOf(parseNote("Daily/2026-10-10.md", text), text);

describe("passages of a day", () => {
  it("takes paragraphs and list items, never overlapping", () => {
    const text = [
      "# Morning",
      "",
      "The gripper slipped again on the second test run today.",
      "",
      "- Call the supplier about the new fingers for the arm",
      "  - ask about the price of the softer rubber",
      "- ok",
      "  - this sub-item is long enough to stand on its own",
      "- [ ] Order more cable ties for the robot bench",
      "",
      "> A quote is never a passage, however long it happens to be.",
      "",
      "```",
      "code is never a passage either, whatever it says",
      "```",
    ].join("\n");
    const { passages } = day(text);
    expect(passages.map((p) => [p.kind, p.text.split("\n")[0], p.task])).toEqual([
      ["paragraph", "The gripper slipped again on the second test run today.", false],
      ["item", "Call the supplier about the new fingers for the arm", false],
      ["item", "this sub-item is long enough to stand on its own", false],
      ["item", "Order more cable ties for the robot bench", true],
    ]);
    // The sub-item travels inside its item.
    expect(passages[1]?.text).toContain("softer rubber");
    expect(passages[0]?.headingPath).toEqual(["Morning"]);
  });

  it("measures Chinese and mixed text, and lets a short passage with a link in", () => {
    expect(longEnough("机器人手臂今天又出问题了", false)).toBe(true);
    expect(longEnough("机器人手臂", false)).toBe(false);
    expect(longEnough("Gripper 又坏了 again this morning", false)).toBe(true);
    expect(longEnough("See it", true)).toBe(true);
    const { passages } = day("[[Gripper]] again\n\nToo short here\n\n![[picture.png]]\n");
    expect(passages.map((p) => p.text)).toEqual(["Gripper again"]);
    expect(passages[0]?.links).toEqual([{ target: "Gripper", markdown: false }]);
  });

  it("leaves out an item holding a code block, but not its sub-items", () => {
    const text =
      "- run this on the bench computer\n\n  ```\n  make flash\n  ```\n  - and then write down what the arm did after\n";
    expect(day(text).passages.map((p) => p.text)).toEqual([
      "and then write down what the arm did after",
    ]);
  });

  it("knows ids already there, and ids written twice", () => {
    const { passages, duplicateIds } = day(
      "One paragraph that already has its own id here ^abc\n\nAnother paragraph with the very same id on it ^abc\n",
    );
    expect(passages[0]?.blockId).toBe("abc");
    expect(duplicateIds).toEqual(["abc"]);
  });

  it("reads tags written in the passage", () => {
    const { passages } = day("Tried the new fingers on the arm #gripper #robot/arm today\n");
    expect(passages[0]?.tags).toEqual(["gripper", "robot/arm"]);
  });
});

describe("what a passage's answer is bound to", () => {
  const hashOf = (text: string) =>
    day(text).passages.find((p) => p.text.includes("cup"))?.hash as string;

  it("the definition drawn, the first of its name, not a later one", () => {
    const before =
      "Gripper worked well with [the cup][ref] today.\n\n[ref]: https://example.com/old\n\n[ref]: https://example.com/unchanged\n";
    expect(hashOf(before.replace("/old", "/new"))).not.toBe(hashOf(before));
    // A later definition of the same name is never drawn: changing it changes nothing.
    expect(hashOf(before.replace("/unchanged", "/other"))).toBe(hashOf(before));
  });

  it("what a footnote it leans on leans on in turn", () => {
    const before =
      "Gripper worked well with the cup today.[^1]\n\n[^1]: As [the maker][m] said.\n\n[m]: https://example.com/old\n";
    expect(hashOf(before.replace("/old", "/new"))).not.toBe(hashOf(before));
  });
});

describe("anchors", () => {
  const path = "Daily/2026-10-10.md";
  const anchored = (text: string, pos = 0) => {
    const p = day(text).passages[pos];
    if (!p) throw new Error("no passage");
    return placeAnchor(path, text, p, newBlockId(p.text, []));
  };

  it("puts a paragraph's id at the end of its last line", () => {
    const text = "First line of a thought\nthat runs onto a second line.\n\nNext.\n";
    const r = anchored(text);
    if (!r.ok) throw new Error(r.why);
    expect(r.text).toBe(
      `First line of a thought\nthat runs onto a second line. ^${r.id}\n\nNext.\n`,
    );
    expect(r.id).toMatch(/^f-[a-z0-9]{4}$/);
    expect(removeAnchor(path, r.text, r.id)).toBe(text);
  });

  it("puts a list item's id at the end of its first paragraph, before its sub-items", () => {
    const text =
      "- Call the supplier about the fingers\n  for the arm, before Friday\n  - a sub-item that comes along\n";
    const r = anchored(text);
    if (!r.ok) throw new Error(r.why);
    expect(r.text).toBe(
      `- Call the supplier about the fingers\n  for the arm, before Friday ^${r.id}\n  - a sub-item that comes along\n`,
    );
    const again = day(r.text).passages[0];
    expect(again?.blockId).toBe(r.id);
  });

  it("keeps Windows line endings, and maps past them", () => {
    const text =
      "Earlier paragraph with enough words in it.\r\n\r\nThe one to file, with words enough too.\r\n";
    const r = anchored(text, 1);
    if (!r.ok) throw new Error(r.why);
    expect(r.text).toBe(
      `Earlier paragraph with enough words in it.\r\n\r\nThe one to file, with words enough too. ^${r.id}\r\n`,
    );
    expect(removeAnchor(path, r.text, r.id)).toBe(text);
  });

  it("uses an id already there, and refuses one written twice", () => {
    const text = "A paragraph long enough with its id ^mine\n";
    const r = anchored(text);
    expect(r).toEqual({ ok: true, text, id: "mine", added: false });
    const dup = "Words enough in this paragraph here ^x\n\nAnd words enough in this one too ^x\n";
    expect(anchored(dup)).toEqual({ ok: false, why: "duplicate id" });
  });

  it("never repeats an id in the note, and refuses text not in composed form", () => {
    expect(newBlockId("same", [])).not.toBe(newBlockId("same", [newBlockId("same", [])]));
    const decomposed = "Café notes with words enough to file today.\n";
    expect(anchored(decomposed)).toEqual({ ok: false, why: "not composed" });
  });

  it("keeps an ordered item's number and a task's box", () => {
    const text =
      "3. Third step of the plan, long enough to file\n- [ ] Order the softer rubber fingers today\n";
    const a = anchored(text, 0);
    const b = anchored(text, 1);
    if (!a.ok || !b.ok) throw new Error("not placed");
    expect(a.text.split("\n")[0]).toBe(`3. Third step of the plan, long enough to file ^${a.id}`);
    expect(b.text.split("\n")[1]).toBe(`- [ ] Order the softer rubber fingers today ^${b.id}`);
  });
});
