import { describe, expect, it } from "vitest";
import { bodyWords, changeWords } from "./change-words.ts";

const P1 = "The gripper closes on the cup.";
const P2 = "It took a week to tune the springs.";
const body = `# TCD\n\n${P1}\n\n${P2}\n`;
const note = (props: string, text = body) => (props ? `---\n${props}\n---\n\n${text}` : text);

describe("what one change did, body and properties (docs/history-props-plan.md, section 1)", () => {
  it("A reported case: a removed alias is said, never 'some text'", () => {
    const before = note("aliases:\n  - Trinity College Dublin\n  - TCD");
    const after = note("aliases:\n  - TCD");
    expect(changeWords(before, after)).toBe("removed the alias Trinity College Dublin");
    expect(bodyWords(before, after)).toBe("");
  });

  it("A reported case: a change that took only a space is never quoted as empty words", () => {
    const list = "- [ ] one\n- [ ] two\n- [ ] three\n";
    const more = `\n\n${list}`;
    const added = "added part of a paragraph and a list";
    expect(
      bodyWords("# D\n\nCall at 15: 25 today\n", `# D\n\nCall at 15:25 today, please${more}`),
    ).toBe(added);
    expect(bodyWords("# D\n\nWords here \n", `# D\n\nWords here, and on${more}`)).toBe(added);
    // Words cut from inside a paragraph are still quoted.
    expect(bodyWords(`# D\n\n${P1}\n`, "# D\n\nThe gripper closes.\n")).toBe(
      "deleted “on the cup”",
    );
  });

  it("says the body first, then the properties", () => {
    const before = note("tags: [travel, work]");
    const after = note("tags: [work]", `# TCD\n\n${P1}\n`);
    expect(changeWords(before, after)).toBe("deleted a paragraph and removed the tag #travel");
  });

  it("a body changed only in white space says 'changed spacing'", () => {
    expect(changeWords(note(""), note("", `# TCD\n\n\n${P1}\n\n${P2}  \n`))).toBe(
      "changed spacing",
    );
  });

  it("says what was added and rewritten in the body", () => {
    expect(changeWords(note(""), note("", `${body}\nA new paragraph here.\n`))).toBe(
      "added a paragraph",
    );
    expect(bodyWords(body, body.replace("closes on", "lets go of"))).toMatch(/^rewrote /);
  });

  it("never says 'some text', whatever changed", () => {
    const cases: Array<[string, string]> = [
      [body, body.replace(P1, `**${P1}**`)],
      [body, `${body}\n---\n`],
      [note("status: draft"), note("status: done")],
      [body, body.replace("cup.", "cup")],
    ];
    for (const [a, b] of cases) expect(changeWords(a, b)).not.toContain("some text");
  });

  it("says nothing when nothing changed", () => {
    expect(changeWords(note("tags: [a]"), note("tags: [a]"))).toBe("");
  });
});
