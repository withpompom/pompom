// Changing the date in a task's reminder bracket (found on 15 December 2026): the @ menu opened
// on it, Enter took its row, and the file had "([[2026-12-23]] 09:00)", no reminder and nothing said.
import { CompletionContext } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { describe, expect, it, vi } from "vitest";
import { atSource, pastReminder } from "./insert.ts";

// The server's date reader answers every question with a day, as it does for these dates.
vi.mock("../api.ts", async (real) => ({
  ...(await real<typeof import("../api.ts")>()),
  call: async (_name: string, o: { text: string }) => ({
    found: true,
    choices: [{ date: "2026-12-23", matched: o.text }],
  }),
}));

/** The text with the caret at `¦`. */
const at = (marked: string) => {
  const pos = marked.indexOf("¦");
  return EditorState.create({
    doc: marked.replace("¦", ""),
    selection: { anchor: pos },
    extensions: [markdown()],
  });
};
const menu = async (marked: string) => {
  const state = at(marked);
  const source = atSource({ findNotes: async () => [] });
  return source(new CompletionContext(state, state.selection.main.head, false));
};

describe("the @ menu and a reminder bracket", () => {
  it.each([
    "- [ ] Renew [[Daily/2026-12-27|Sun 27 Dec]] (@2026-12-23¦ 09:00)",
    "- [ ] Renew (@2026-12-2¦",
    "- [ ] Renew (@2026¦",
    "- [ ] Renew (@2026-12-23 09:00¦)",
    "- [ ] Renew (@2026-12-23 09:00)¦",
  ])("%s: no menu", async (marked) => {
    expect(await menu(marked)).toBeNull();
  });

  it.each(["(@¦", "see (@to¦", "@to¦", "on @2026-12-23¦"])(
    "%s: the menu, as before",
    async (marked) => {
      expect((await menu(marked))?.options.map((o) => o.label)).toContain(
        marked.includes("2026") ? "2026-12-23" : "Today",
      );
    },
  );
});

describe("Enter inside a reminder bracket", () => {
  it("goes to the line's end, so the bracket is never cut in two", () => {
    for (const line of [
      "- [ ] Renew (@2026-12-23¦ 09:00)",
      "- [ ] Renew (@2026-12-23 09:00¦)",
      "> 1. [ ] Renew (¦@2026-12-23) ^renew",
    ])
      expect(pastReminder(at(`${line}\nMore`)), line).toBe(line.length - 1);
  });

  it("is a new line everywhere else", () => {
    for (const marked of [
      "- [ ] Renew¦ (@2026-12-23 09:00)",
      "- [ ] Renew (@2026-12-23 09:00)¦",
      "- [ ] Renew (@2026-12¦-23 09:00) and more",
      "Not a task (@2026-12-23¦ 09:00)",
      "- [a] Not a checkbox (@2026-12-23¦)",
      "```\n- [ ] Renew (@2026-12-23¦ 09:00)\n```",
    ])
      expect(pastReminder(at(marked)), marked).toBeNull();
  });
});
