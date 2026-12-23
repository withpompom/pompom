// A day taken from the @ menu is linked by its note's place (15 December 2026): the bare date gave a
// task no reminder until that day's note was made, or ever with another note of that name.
import { CompletionContext } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { expect, it, vi } from "vitest";
import { atSource } from "./insert.ts";

vi.mock("../api.ts", async (real) => ({
  ...(await real<typeof import("../api.ts")>()),
  call: async (_name: string, o: { text: string }) => ({
    found: true,
    choices: [{ date: "2026-12-23", matched: o.text }],
  }),
}));

/** The text after the option `label` is taken, the caret at the end of `doc`. */
async function taken(doc: string, label: string) {
  const state = EditorState.create({ doc, extensions: [markdown()] });
  const source = atSource({ findNotes: async () => [{ target: "Notes/2026-12-23" }] });
  const menu = await source(new CompletionContext(state, doc.length, false));
  const row = menu?.options.find((o) => o.label === label);
  if (!menu || typeof row?.apply !== "function") throw new Error(`no row ${label}`);
  let text = "";
  const view = {
    dispatch: (spec: Parameters<EditorState["update"]>[0]) => {
      text = state.update(spec).state.sliceDoc();
    },
  } as unknown as EditorView;
  row.apply(view, row, menu.from, doc.length);
  return text;
}

it("a date typed after @ links the day's note by its place", async () => {
  expect(await taken("- [ ] 09:00 Renew @2026-12-23", "2026-12-23")).toBe(
    "- [ ] 09:00 Renew [[Daily/2026-12-23]]",
  );
});

it("so does a named day", async () => {
  expect(await taken("- [ ] Renew @", "Today")).toMatch(
    /^- \[ \] Renew \[\[Daily\/\d{4}-\d{2}-\d{2}\]\]$/,
  );
});

it("a note taken from the menu keeps the link it had, one named as a date too", async () => {
  expect(await taken("See @2026-12-23", "Notes/2026-12-23")).toBe("See [[Notes/2026-12-23]]");
});
