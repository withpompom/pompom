import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import type { RenderLink } from "../api.ts";
import { renderLinks } from "./linkMap.ts";
import { linkedDay } from "./offer.ts";

/** A one-line note, with the links core resolved in it, if any. */
const at = (text: string, links: RenderLink[] = []) =>
  EditorState.create({
    doc: text,
    extensions: [renderLinks.init(() => links.map((l) => ({ ...l, fresh: true })))],
  });
const day = (text: string, own?: string, links: RenderLink[] = []) =>
  linkedDay(at(text, links), 0, text, own);

describe("the day a line's link gives it (part D)", () => {
  it("takes a plain day link, with or without its folder and an alias", () => {
    expect(day("- [ ] call the vet [[2026-10-21]]")).toBe("2026-10-21");
    expect(day("- [ ] call the vet [[Daily/2026-10-21|Wed]]")).toBe("2026-10-21");
  });

  it("leaves out an embed and a link back to where the task came from", () => {
    expect(day("- [ ] call the vet ![[2026-10-21]]")).toBeUndefined();
    expect(day("- [ ] call the vet ([[2026-10-21]])")).toBeUndefined();
    expect(day("- [ ] call the vet ![[2026-10-20]] [[2026-10-21]]")).toBe("2026-10-21");
  });

  it("in a daily note, counts only a later day", () => {
    expect(day("- [ ] call the vet [[2026-10-19]]", "2026-10-19")).toBeUndefined();
    expect(day("- [ ] call the vet [[2026-10-18]]", "2026-10-19")).toBeUndefined();
    expect(day("- [ ] call the vet [[2026-10-20]]", "2026-10-19")).toBe("2026-10-20");
  });

  it("takes a link core resolved to a daily note, embeds left out, first in the line's order", () => {
    const text = "- [ ] call the vet ![[Wed]] [[Thu]] [[2026-10-23]]";
    const links: RenderLink[] = [
      {
        from: text.indexOf("[[Wed"),
        to: text.indexOf("]]") + 2,
        kind: "note",
        path: "Daily/2026-10-21.md",
      },
      {
        from: text.indexOf("[[Thu"),
        to: text.indexOf("[[Thu") + 7,
        kind: "note",
        path: "Daily/2026-10-22.md",
      },
    ];
    expect(day(text, undefined, links)).toBe("2026-10-22");
  });
});
