import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drafts, typingCopy } from "./drafts.ts";

/** The browser's storage, with room for so many copies. */
function storage(room = Number.POSITIVE_INFINITY) {
  const kept = new Map<string, string>();
  return {
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    removeItem: (k: string) => void kept.delete(k),
    setItem: (k: string, v: string) => {
      if (!kept.has(k) && kept.size >= room) throw new Error("full");
      kept.set(k, v);
    },
  };
}

describe("words kept for a note that has moved (12 December 2026)", () => {
  beforeEach(() => vi.stubGlobal("localStorage", storage()));
  afterEach(() => vi.unstubAllGlobals());
  const texts = (path: string) => drafts.typedIn(path, "").map((d) => d.text);

  it("go with it to its new path, the offered copy too, and none stays behind", async () => {
    typingCopy("one").keep("Meeting.md", "typed and never saved");
    drafts.offer("Meeting.md", "offered before", 5);
    typingCopy("one").keep("Other.md", "another note's");
    await drafts.carry("Meeting.md", "Work/Meeting.md");
    expect(texts("Work/Meeting.md").sort()).toEqual(["offered before", "typed and never saved"]);
    expect(texts("Meeting.md")).toEqual([]);
    expect(drafts.offered("Meeting.md")).toBeUndefined();
    expect(texts("Other.md")).toEqual(["another note's"]);
  });

  it("stay where they are when the browser has no room for them at the new path", async () => {
    vi.stubGlobal("localStorage", storage(1));
    typingCopy("one").keep("Meeting.md", "typed and never saved");
    await drafts.carry("Meeting.md", "Work/Meeting.md");
    expect(texts("Meeting.md")).toEqual(["typed and never saved"]);
  });
});
