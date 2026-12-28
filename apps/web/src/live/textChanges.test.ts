// A note changed on disk comes in as changes at the lines that differ only (17 December 2026).
import { ChangeSet, EditorState, Text } from "@codemirror/state";
import { describe, expect, test } from "vitest";
import { lineChanges } from "./textChanges.ts";

const put = (from: string, to: string) => lineChanges(from, to).apply(Text.of(from.split("\n")));

describe("a text changed into another", () => {
  test("lines added above and below leave what is between untouched", () => {
    const was = "\nni\n![[pic.png]]\n";
    const now = `---\nid: abc123\n---\n\n${was}\nMore.\n`;
    const set = lineChanges(was, now);
    expect(set.apply(Text.of(was.split("\n"))).toString()).toBe(now);
    const words = was.indexOf("ni");
    // A line may come in just before them, at the break above.
    expect(set.touchesRange(words + 1, words + "ni\n![[pic.png]]".length - 1)).toBe(false);
    expect(set.mapPos(words + 2, -1)).toBe(now.indexOf("ni\n") + 2);
  });
  test("the properties added and a picture's link rewritten: the word between stays", () => {
    const was = "\nni\n![[pic.png]]\n";
    const now = "---\nid: abc123\n---\n\n\nni\n![[Attachments/pic.png]]\n";
    const set = lineChanges(was, now);
    expect(set.apply(Text.of(was.split("\n"))).toString()).toBe(now);
    expect(set.touchesRange(2, 3)).toBe(false);
  });
  /** Where the letters typed at `at` land once the change from disk is laid under them. */
  const typed = (from: string, to: string, at: number) => {
    const set = lineChanges(from, to);
    const key = ChangeSet.of({ from: at, insert: "X" }, from.length);
    return key
      .map(set)
      .apply(set.apply(Text.of(from.split("\n"))))
      .toString();
  };
  test("a line put in the middle of another: letters typed after it stay with their words", () => {
    expect(typed("abcd", "ab\nabcd\ncd", 3)).toBe("ab\nabcd\ncXd");
  });
  test("a line moved to the end leaves the others untouched", () => {
    const was = "aa\nwriting\ncc";
    expect(typed(was, "writing\ncc\naa", was.indexOf("iting"))).toBe("wrXiting\ncc\naa");
  });
  test("a line moved past others much like it leaves them untouched", () => {
    const was = "Item A.\nItem B.\nItem C.";
    expect(typed(was, "Item B.\nItem C.\nItem A.", was.indexOf("m B."))).toBe(
      "IteXm B.\nItem C.\nItem A.",
    );
  });
  test("lines that repeat, 600 of them, keep what is typed between a first and a last added", () => {
    const was = Array.from({ length: 600 }, (_, i) => (i % 2 ? "- one" : "- two")).join("\n");
    const at = was.split("\n").slice(0, 299).join("\n").length + 3;
    const lines = typed(was, `header\n${was}\nfooter`, at).split("\n");
    expect(lines[300]).toContain("X");
    expect(lines.filter((l) => l.includes("X"))).toHaveLength(1);
  });
  test("a heading moved past 510 lines alike leaves them untouched", () => {
    const tasks = Array.from({ length: 510 }, () => "task pending").join("\n");
    const was = `Heading\n${tasks}`;
    const at = was.split("\n").slice(0, 194).join("\n").length + 6;
    const lines = typed(was, `${tasks}\nHeading`, at).split("\n");
    expect(lines[193]).toBe("task Xpending");
    expect(lines[510]).toBe("Heading");
  });
  test("a long note with a line added at each end keeps what is typed in the middle", () => {
    for (const blank of ["\n", "\n\n"]) {
      const was = Array.from({ length: 1500 }, (_, i) => `line ${i}.`).join(blank);
      const at = was.indexOf("line 700.") + 5;
      const now = `header${blank}${was}${blank}footer`;
      expect(typed(was, now, at)).toBe(now.replace("line 700.", "line X700."));
    }
  });
  test("a lone carriage return stays in its line when no separator is named", () => {
    const set = lineChanges("a", "a\rb");
    expect(set.apply(Text.of(["a"])).lines).toBe(1);
  });
  test("any two texts: the result is the second, exactly", () => {
    let seed = 7;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const words = ["", "", "a", "b", "ab", "你好", "![[p.png]]", "a b"];
    const text = () =>
      Array.from({ length: next(8) }, () => words[next(words.length)] as string).join("\n");
    for (let k = 0; k < 5000; k++) {
      const [was, now] = [text(), text()];
      expect(put(was, now).toString(), JSON.stringify([was, now])).toBe(now);
    }
  });
  test("a note with Windows line breaks keeps its lines", () => {
    const state = EditorState.create({
      doc: "one\r\ntwo\r\n",
      extensions: EditorState.lineSeparator.of("\r\n"),
    });
    const set = lineChanges("one\ntwo\n", "new\nline\none\ntwo\nend\n", "\r\n");
    const after = state.update({ changes: set }).state;
    expect(after.doc.lines).toBe(6);
    expect(after.sliceDoc()).toBe("new\r\nline\r\none\r\ntwo\r\nend\r\n");
  });
  test("any two long texts: exact past the line by line limit too", () => {
    let seed = 11;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    for (let k = 0; k < 40; k++) {
      const was = Array.from({ length: 700 }, (_, i) => (next(3) ? `line ${i}` : ""));
      const now = was.flatMap((l) => {
        const r = next(12);
        return r === 0 ? [] : r === 1 ? [l, `new ${next(99)}`] : r === 2 ? [`${l}!`] : [l];
      });
      now.push(...now.splice(next(300), next(200)));
      expect(put(was.join("\n"), now.join("\n")).toString()).toBe(now.join("\n"));
    }
  });
  test("a very long text is still one right change", () => {
    const was = Array.from({ length: 900 }, (_, i) => `was ${i}`).join("\n");
    const now = Array.from({ length: 901 }, (_, i) => `now ${i}`).join("\n");
    expect(put(was, now).toString()).toBe(now);
  });
});
