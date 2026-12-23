import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState } from "@codemirror/state";
import katex from "katex";
import { describe, expect, it } from "vitest";
import { KATEX_COMMANDS, KATEX_VERSION } from "./katexCommands.ts";
import { formulaAt, nearestCommand, plainError, type Words } from "./mathsPreview.ts";

/** The error KaTeX gives for `tex`, in the preview's words, as one line with code in backticks. */
function said(tex: string): string {
  let raw = "";
  try {
    katex.renderToString(tex, { throwOnError: true, trust: false, strict: "ignore" });
  } catch (e) {
    raw = (e as katex.ParseError).rawMessage ?? "";
  }
  return plainError(raw, tex)
    .map((w: Words[number]) => (typeof w === "string" ? w : `\`${w.code}\``))
    .join("");
}

/** A note with the cursor where `|` is. */
function at(text: string): EditorState {
  const head = text.indexOf("|");
  return EditorState.create({
    doc: text.replace("|", ""),
    selection: EditorSelection.cursor(head),
    extensions: [markdown({ base: markdownLanguage })],
  });
}

describe("the maths preview", () => {
  it("says KaTeX's errors in plain words, never as raw text", () => {
    expect(said("\\frac{a")).toBe("A `{` is not closed.");
    expect(said("x^{")).toBe("A `{` is not closed.");
    expect(said("\\fracc{a}{b}")).toBe("`\\fracc` is not a command KaTeX knows; `\\frac` is.");
    expect(said("\\alpah")).toBe("`\\alpah` is not a command KaTeX knows; `\\alpha` is.");
    expect(said("\\qqqqzz")).toBe("`\\qqqqzz` is not a command KaTeX knows.");
    expect(said("a}")).toBe("A `}` has no `{` before it.");
    expect(said("x^")).toBe("`^` needs something after it.");
    expect(said("\\sqrt")).toBe("`\\sqrt` needs something after it.");
    expect(said("\\left( x")).toBe("A `\\left` needs a `\\right` to close it.");
    expect(said("\\begin{matrix}a")).toBe("A `\\begin` needs an `\\end` to close it.");
    expect(said("\\begin{matrix}x\\end{array}")).toBe(
      "`\\begin{matrix}` is closed by `\\end{array}`; the two names must match.",
    );
    expect(said("\\begin{foo}x\\end{foo}")).toBe("`foo` is not an environment KaTeX knows.");
    expect(said("a & b")).toBe("`&` works only inside an environment, such as `\\begin{aligned}`.");
    expect(said("a^b^c")).toBe("Two `^` in a row; group one in braces, as in `{a^b}^c`.");
    expect(said("\\mathbb")).toBe("`\\mathbb` needs more after it.");
    // Whatever KaTeX says that has no plain wording yet is said gently, never raw.
    expect(plainError("Something new went wrong at position 3", "x")).toEqual([
      "KaTeX cannot draw this formula yet.",
    ]);
  });

  it("offers the command meant, nearest first", () => {
    expect(nearestCommand("fracc")).toBe("frac");
    expect(nearestCommand("sqr")).toBe("sqrt");
    expect(nearestCommand("ALPHA")).toBe("alpha");
    expect(nearestCommand("zzzzzzzz")).toBeNull();
  });

  it("knows every command of the KaTeX installed, and only those", () => {
    expect(KATEX_VERSION).toBe(katex.version);
    const parse = (katex as unknown as { __parse(t: string, s: object): unknown }).__parse;
    const unknown = KATEX_COMMANDS.filter((c) => {
      try {
        parse(`\\${c}{a}{b}{c}`, { strict: "ignore" });
        return false;
      } catch (e) {
        return /Undefined control sequence/.test((e as Error).message);
      }
    });
    expect(unknown).toEqual([]);
    for (const c of ["frac", "sqrt", "alpha", "sum", "int", "mathbb", "begin", "left", "text"])
      expect(KATEX_COMMANDS).toContain(c);
  });

  it("is in a formula only where Reading's rule finds maths, and never in code", () => {
    expect(formulaAt(at("Area $\\pi r^|2$ here"))).toEqual({
      from: 5,
      to: 14,
      tex: "\\pi r^2",
      display: false,
    });
    expect(formulaAt(at("It costs $5 and $1|0 today"))).toBeNull();
    expect(formulaAt(at("It costs $5 and| $10 today"))).toBeNull();
    expect(formulaAt(at("Code `$x^|2$` here"))).toBeNull();
    expect(formulaAt(at("Beside |$x$"))).toBeNull();
    expect(formulaAt(at("After $x$| it"))).toBeNull();
    // A selection is for the selection bar.
    const sel = at("Area $\\pi r^2$").update({ selection: EditorSelection.range(6, 9) }).state;
    expect(formulaAt(sel)).toBeNull();
  });
});
