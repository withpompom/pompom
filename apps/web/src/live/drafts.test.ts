import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drafts, markUnkept, typingCopy, unkeptWords } from "./drafts.ts";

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

describe("a version set aside in this browser (19 December 2026)", () => {
  beforeEach(() => vi.stubGlobal("localStorage", storage()));
  afterEach(() => vi.unstubAllGlobals());

  it("is offered back, the last text of it only", () => {
    const keep = drafts.aside("/docs/Guide.md");
    expect(keep("first")).toBe(true);
    expect(keep("and more")).toBe(true);
    expect(drafts.offered("/docs/Guide.md")?.text).toBe("and more");
    expect(drafts.typedIn("/docs/Guide.md", "")).toEqual([]);
  });

  it("never takes the place of other words already waiting", () => {
    drafts.offer("/docs/Guide.md", "waiting from before");
    const keep = drafts.aside("/docs/Guide.md");
    expect(keep("first")).toBe(true);
    expect(keep("and more")).toBe(true);
    expect(drafts.offered("/docs/Guide.md")?.text).toBe("waiting from before");
    expect(drafts.typedIn("/docs/Guide.md", "").map((d) => d.text)).toEqual(["and more"]);
  });

  it("stays when an older offer, answered in another tab already, is answered here", () => {
    const shown = { text: "waiting from before", at: 1 };
    drafts.offer("/docs/Guide.md", shown.text, shown.at);
    drafts.settle("/docs/Guide.md", shown);
    expect(drafts.aside("/docs/Guide.md")("mine")).toBe(true);
    drafts.settle("/docs/Guide.md", shown);
    expect(drafts.offered("/docs/Guide.md")?.text).toBe("mine");
  });

  it("says so when the browser has no room for it", () => {
    vi.stubGlobal("localStorage", storage(0));
    expect(drafts.aside("/docs/Guide.md")("mine")).toBe(false);
  });

  it("says so with other words already waiting too, and leaves them as they are", () => {
    drafts.offer("/docs/Guide.md", "waiting from before");
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(drafts.aside("/docs/Guide.md")("mine")).toBe(false);
    full.mockRestore();
    expect(drafts.offered("/docs/Guide.md")?.text).toBe("waiting from before");
    expect(drafts.typedIn("/docs/Guide.md", "")).toEqual([]);
  });
});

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

  it("offered and not answered yet, stay offered where the note is now, beside any already there", () => {
    drafts.offer("Meeting.md", "offered before", 5);
    drafts.moveOffered("Meeting.md", "Work/Meeting.md");
    expect(drafts.offered("Work/Meeting.md")).toEqual({ text: "offered before", at: 5 });
    expect(drafts.offered("Meeting.md")).toBeUndefined();
    // Nothing waiting at the old path: what is offered at the new one is left as it is.
    drafts.moveOffered("Meeting.md", "Work/Meeting.md");
    expect(drafts.offered("Work/Meeting.md")?.text).toBe("offered before");
    vi.stubGlobal("localStorage", storage(1));
    drafts.offer("Meeting.md", "no room for two");
    drafts.moveOffered("Meeting.md", "Work/Meeting.md");
    expect(drafts.offered("Meeting.md")?.text).toBe("no room for two");
  });

  it("moved while it was not open: carried by where Pompom says each went, no other note's", async () => {
    drafts.offer("Meeting.md", "offered before", 5);
    typingCopy("one").keep("Other.md", "another note's");
    typingCopy("one").keep("Lost.md", "asking failed");
    typingCopy("one").keep("//opened/grant/Plan.md", "an opened file's");
    const asked: string[] = [];
    const whereNow = async (from: string) => {
      asked.push(from);
      if (from === "Lost.md") throw new Error("no answer");
      return from === "Meeting.md" ? "Work/Meeting.md" : undefined;
    };
    expect(await drafts.carryMoved("Work/Meeting.md", whereNow)).toBe(true);
    expect(asked.sort()).toEqual(["Lost.md", "Meeting.md", "Other.md"]);
    expect(texts("Work/Meeting.md")).toEqual(["offered before"]);
    expect(drafts.offered("Meeting.md")).toBeUndefined();
    expect(texts("Other.md")).toEqual(["another note's"]);
    expect(texts("Lost.md")).toEqual(["asking failed"]);
    // Nothing left that went there: nothing carried.
    expect(await drafts.carryMoved("Work/Meeting.md", whereNow)).toBe(false);
  });

  // Codex, 22 December 2026: fifty that went elsewhere were asked each time, and the rest never.
  it("of many notes moved elsewhere, every one is asked about in its turn, and found where it went", async () => {
    drafts.askWhereAgain();
    for (let i = 0; i < 60; i++) typingCopy("one").keep(`Old ${i}.md`, `words ${i}`);
    const asked: string[] = [];
    const whereNow = async (from: string) => {
      asked.push(from);
      return from.replace("Old", "New");
    };
    await drafts.carryMoved("Elsewhere.md", whereNow);
    await drafts.carryMoved("Elsewhere.md", whereNow);
    expect(new Set(asked).size).toBe(60);
    expect(asked.length).toBe(60);
    // Known to be there a moment ago: asked again and carried, no wait of a minute.
    for (const i of [3, 57]) {
      expect(await drafts.carryMoved(`New ${i}.md`, whereNow)).toBe(true);
      expect(texts(`New ${i}.md`)).toEqual([`words ${i}`]);
    }
  });

  it("stay where they are when the browser has no room for them at the new path", async () => {
    vi.stubGlobal("localStorage", storage(1));
    typingCopy("one").keep("Meeting.md", "typed and never saved");
    await drafts.carry("Meeting.md", "Work/Meeting.md");
    expect(texts("Meeting.md")).toEqual(["typed and never saved"]);
  });
});

describe("words this browser keeps no copy of (outside check R05, 17 December 2026)", () => {
  beforeEach(() => vi.stubGlobal("localStorage", storage(0)));
  afterEach(() => {
    for (const key of ["new-note", "empty"]) markUnkept(key, undefined);
    typingCopy("one").clear("Work/Plan: a.md");
    vi.unstubAllGlobals();
  });

  it("are given with the note they were typed in, and no more once saved or kept", () => {
    const one = typingCopy("one");
    one.keep("Work/Plan: a.md", "only here 只在这里");
    markUnkept("new-note", "\nand words");
    markUnkept("empty", "\n");
    expect(unkeptWords()).toEqual([
      { path: "Work/Plan: a.md", text: "only here 只在这里" },
      { path: "", text: "and words" },
    ]);
    one.clearIfSaved("Work/Plan: a.md", "only here 只在这里");
    markUnkept("new-note", undefined);
    markUnkept("empty", undefined);
    expect(unkeptWords()).toEqual([]);
  });
});
