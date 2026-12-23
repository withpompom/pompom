import { describe, expect, it } from "vitest";
import { asksLine, asksToPutBack, asksToUse, type KindState } from "./macAsks.ts";

// What Settings' status gives: one row per extension, several extensions sharing a kind.
const before: KindState[] = [
  { type: "net.daringfireball.markdown", pompom: false, app: "TextEdit" },
  { type: "net.daringfireball.markdown", pompom: false, app: "TextEdit" },
  { type: "public.markdown", pompom: false, app: "Xcode" },
  { type: "dyn.ah62d4rv4ge8043a", pompom: false, app: "TextEdit" },
];

describe("how many times macOS asks, said before Use Pompom and Put back", () => {
  it("Use Pompom counts each kind another app opens once, however many extensions share it", () => {
    expect(asksToUse(before)).toEqual({ times: 3, apps: ["TextEdit", "Xcode"] });
    expect(asksLine(asksToUse(before), undefined)).toBe(
      "With Use Pompom, macOS asks you to confirm 3 times, once for each kind of Markdown file that opens in TextEdit or Xcode.",
    );
  });

  it("kinds Pompom already opens, and kinds no app opens, are not asked about", () => {
    const some: KindState[] = [
      { type: "a", pompom: true, before: "TextEdit" },
      { type: "b", pompom: false },
      { type: "c", pompom: false, app: "Typora" },
    ];
    expect(asksToUse(some)).toEqual({ times: 1, apps: ["Typora"] });
    expect(asksLine(asksToUse(some), undefined)).toBe(
      "With Use Pompom, macOS asks you once to confirm the change from Typora.",
    );
  });

  it("Put back counts each kind Pompom opens with an app to give back", () => {
    const after: KindState[] = [
      { type: "a", pompom: true, before: "TextEdit" },
      { type: "a", pompom: true, before: "TextEdit" },
      { type: "b", pompom: true, before: "TextEdit" },
      { type: "c", pompom: true },
      { type: "d", pompom: false, app: "Xcode", before: "ignored" },
    ];
    expect(asksToPutBack(after)).toEqual({ times: 2, apps: ["TextEdit"] });
    expect(asksLine(undefined, asksToPutBack(after))).toBe(
      "To use TextEdit again, macOS asks you to confirm twice, once for each kind of Markdown file.",
    );
  });

  it("with both buttons each count has its own sentence, and nothing is said when macOS will not ask", () => {
    const mixed: KindState[] = [
      { type: "a", pompom: true, before: "TextEdit" },
      { type: "b", pompom: false, app: "Xcode" },
    ];
    expect(asksLine(asksToUse(mixed), asksToPutBack(mixed))).toBe(
      "With Use Pompom, macOS asks you once to confirm the change from Xcode. To use TextEdit again, macOS asks you once to confirm the change.",
    );
    expect(asksLine(asksToUse([]), asksToPutBack([]))).toBeUndefined();
    expect(asksLine(undefined, undefined)).toBeUndefined();
  });
});
