import { describe, expect, test } from "vitest";
import { CATALOGUE } from "../../../packages/core/src/settings/catalogue.ts";
import { changeWords, keptSentence } from "./keptWords.ts";

describe("what a setting's i says (9 December 2026)", () => {
  test("where a value is kept, as a sentence for each kind of place", () => {
    const says = (keptIn: string) => keptSentence({ keptIn });
    expect(says("pompom.yaml · theme")).toBe("Kept in your vault, in pompom.yaml, as theme.");
    expect(says("Private/dictionary.txt")).toBe("Kept in your vault, in Private/dictionary.txt.");
    expect(says("the system's secret store")).toBe("Kept in the system's secret store.");
    expect(says("Claude Desktop's own settings")).toBe("Kept in Claude Desktop's own settings.");
    expect(says("your browser, which installs it and can remove it")).toBe(
      "Kept by your browser, which installs it and can remove it.",
    );
    expect(says("this computer's own settings, outside the vault")).toBe(
      "Kept in this computer's own settings, outside the vault.",
    );
    expect(keptSentence({})).toBeUndefined();
  });

  test("how the terminal changes it: a value, an action, or not at all", () => {
    expect(changeWords({ change: "pompom settings set theme dark" })).toBe(
      "Change it here, or in the terminal:",
    );
    expect(changeWords({ change: "pompom meaning get" })).toBe("In the terminal:");
    expect(changeWords({ change: "here" })).toBe("Change it here: the terminal can't.");
    expect(changeWords({})).toBeUndefined();
  });

  test("every row of the catalogue reads as one sentence, with no bare key or middle dot", () => {
    for (const e of CATALOGUE) {
      const s = keptSentence(e);
      if (s === undefined) continue;
      expect(s, e.id).toMatch(/^Kept (in|by) [^·]+[^.]\.$/);
      expect(s, e.id).not.toMatch(/Kept in (This|The|Your)\b/);
    }
  });
});
