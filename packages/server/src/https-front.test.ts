import { offeredKey, typingKey } from "@pompom/core/draft-keys";
import { expect, test } from "vitest";
import { keptPath, MOVED_SCRIPT, movedPage } from "./https-front.ts";

test("the moved page's script offers unsaved words as a file, then forgets them here only once saved", () => {
  const store = new Map<string, string>([
    ["pompom.draft:Notes/a.md", JSON.stringify({ text: "words not saved" })],
    ["pompom.theme", "dark"],
  ]);
  const localStorage = {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    removeItem: (k: string) => store.delete(k),
  };
  const els = new Map<string, { hidden: boolean; click?: () => void }>();
  const document = {
    getElementById: (id: string) => {
      if (!els.has(id))
        els.set(id, {
          hidden: true,
          addEventListener(_e: string, f: () => void) {
            this.click = f;
          },
        } as { hidden: boolean; click?: () => void });
      return els.get(id);
    },
    createElement: () => ({ click() {} }),
  };
  let downloaded = "";
  const URL = { createObjectURL: () => "blob:x" };
  new Function(
    "localStorage",
    "document",
    "URL",
    "Blob",
    "addEventListener",
    "setInterval",
    MOVED_SCRIPT,
  )(
    localStorage,
    document,
    URL,
    class {
      constructor(parts: string[]) {
        downloaded = parts.join("");
      }
    },
    () => {},
    () => 0,
  );
  expect(els.get("kept")?.hidden).toBe(false);
  expect(els.get("after")?.hidden ?? true).toBe(true);
  // An old editor writes after this page loaded. Save must read its latest words and new keys.
  store.set("pompom.draft:Notes/a.md", JSON.stringify({ text: "newer words" }));
  store.set("pompom.draft-offered:笔记.md", JSON.stringify({ text: "未保存的文字" }));
  els.get("save")?.click?.();
  expect(downloaded).toBe("# Notes/a.md\n\nnewer words\n\n# 笔记.md\n\n未保存的文字\n");
  expect(els.get("after")?.hidden).toBe(false);
  // Even equal text with different raw metadata is newer and must remain recoverable.
  const newer = JSON.stringify({ text: "newer words", changed: 2 });
  store.set("pompom.draft:Notes/a.md", newer);
  store.set("pompom.draft:Notes/new.md", "written after export");
  els.get("forget")?.click?.();
  expect(store.get("pompom.draft:Notes/a.md")).toBe(newer);
  expect(store.get("pompom.draft:Notes/new.md")).toBe("written after export");
  expect(store.has("pompom.draft-offered:笔记.md")).toBe(false);
  expect(els.get("kept")?.hidden).toBe(false);
  els.get("save")?.click?.();
  expect(downloaded).toContain("written after export");
  els.get("forget")?.click?.();
  expect([...store.keys()]).toEqual(["pompom.theme"]);
  expect(els.get("kept")?.hidden).toBe(true);
  expect(els.get("forgot")?.hidden).toBe(false);
});

test("the moved page offers every editor's copy, two of one note included (7 December 2026)", () => {
  // Since 14 November each editor keeps its own copy, \`pompom.draft~<owner>:<path>\`: the page read
  // only the older names, so these words had no way back.
  const store = new Map<string, string>([
    [
      // The name as browsers keep it today, spelled out (Codex: helpers alone could drift together).
      "pompom.draft~editor-a:Notes/a.md",
      JSON.stringify({ text: "typed in the first tab", owner: "editor-a" }),
    ],
    [
      typingKey("9b0d4e", "Notes/a.md"),
      JSON.stringify({ text: "typed in the second tab", owner: "9b0d4e" }),
    ],
    [offeredKey("日记.md"), JSON.stringify({ text: "offered back, not settled" })],
    [typingKey("e1", "two\nlines.md"), JSON.stringify({ text: "a name with a line break" })],
    ["pompom.theme", "dark"],
  ]);
  const localStorage = {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    removeItem: (k: string) => store.delete(k),
  };
  const els = new Map<string, { hidden: boolean; click?: () => void }>();
  const document = {
    getElementById: (id: string) => {
      if (!els.has(id))
        els.set(id, {
          hidden: true,
          addEventListener(_e: string, f: () => void) {
            this.click = f;
          },
        } as { hidden: boolean; click?: () => void });
      return els.get(id);
    },
    createElement: () => ({ click() {} }),
  };
  let downloaded = "";
  new Function(
    "localStorage",
    "document",
    "URL",
    "Blob",
    "addEventListener",
    "setInterval",
    MOVED_SCRIPT,
  )(
    localStorage,
    document,
    { createObjectURL: () => "blob:x" },
    class {
      constructor(parts: string[]) {
        downloaded = parts.join("");
      }
    },
    () => {},
    () => 0,
  );
  expect(els.get("kept")?.hidden).toBe(false);
  els.get("save")?.click?.();
  expect(downloaded).toBe(
    "# Notes/a.md\n\ntyped in the first tab\n\n" +
      "# Notes/a.md (copy 2)\n\ntyped in the second tab\n\n" +
      "# 日记.md\n\noffered back, not settled\n\n" +
      "# two\nlines.md\n\na name with a line break\n",
  );
  els.get("forget")?.click?.();
  expect([...store.keys()]).toEqual(["pompom.theme"]);
});

test("the moved page opened with nothing kept offers words another tab keeps later (7 December 2026)", () => {
  // It used to stop at once when it found nothing, so words kept afterwards had no button.
  for (const key of ["pompom.draft:Notes/a.md", typingKey("6f1c2a", "Notes/a.md")]) {
    const store = new Map<string, string>([["pompom.theme", "dark"]]);
    const localStorage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => store.delete(k),
    };
    const els = new Map<string, { hidden: boolean; click?: () => void }>();
    const document = {
      getElementById: (id: string) => {
        if (!els.has(id))
          els.set(id, {
            hidden: true,
            addEventListener(_e: string, f: () => void) {
              this.click = f;
            },
          } as { hidden: boolean; click?: () => void });
        return els.get(id);
      },
      createElement: () => ({ click() {} }),
    };
    let downloaded = "";
    const heard: Record<string, () => void> = {};
    let every: (() => void) | undefined;
    new Function(
      "localStorage",
      "document",
      "URL",
      "Blob",
      "addEventListener",
      "setInterval",
      MOVED_SCRIPT,
    )(
      localStorage,
      document,
      { createObjectURL: () => "blob:x" },
      class {
        constructor(parts: string[]) {
          downloaded = parts.join("");
        }
      },
      (event: string, f: () => void) => {
        heard[event] = f;
      },
      (f: () => void) => {
        every = f;
        return 0;
      },
    );
    expect(els.get("kept")?.hidden ?? true).toBe(true);
    // Another tab at the old address keeps words: the storage event shows the button.
    store.set(key, JSON.stringify({ text: "kept after the page opened" }));
    heard.storage?.();
    expect(els.get("kept")?.hidden, key).toBe(false);
    els.get("save")?.click?.();
    expect(downloaded).toBe("# Notes/a.md\n\nkept after the page opened\n");
    // With no event at all, the re-read finds them too.
    const kept = els.get("kept");
    if (kept) kept.hidden = true;
    every?.();
    expect(els.get("kept")?.hidden).toBe(false);
    // Saved and forgotten; then words come again: the old Forget step and its message go, so
    // nothing claims these are forgotten until they too are saved (Codex).
    els.get("forget")?.click?.();
    expect(els.get("forgot")?.hidden).toBe(false);
    store.set(key, JSON.stringify({ text: "kept after that" }));
    heard.storage?.();
    expect(els.get("kept")?.hidden).toBe(false);
    expect(els.get("after")?.hidden).toBe(true);
    expect(els.get("forgot")?.hidden).toBe(true);
    els.get("save")?.click?.();
    expect(downloaded).toBe("# Notes/a.md\n\nkept after that\n");
    expect(els.get("after")?.hidden).toBe(false);
    // The very same words kept again after they were forgotten are offered afresh too (Codex).
    const same = store.get(key) ?? "";
    els.get("forget")?.click?.();
    expect(els.get("forgot")?.hidden).toBe(false);
    store.set(key, same);
    heard.storage?.();
    expect(els.get("kept")?.hidden).toBe(false);
    expect(els.get("after")?.hidden).toBe(true);
    expect(els.get("forgot")?.hidden).toBe(true);
  }
});

test("the moved page keeps a bookmark's path on Pompom's own address, and only a plain path", () => {
  expect(keptPath("/note/Notes%2Fa.md")).toBe("/note/Notes%2Fa.md");
  expect(keptPath("/today")).toBe("/today");
  for (const bad of [
    "//evil.example/x",
    "/%2F%2Fevil.example",
    "/note/../x",
    "/note/%2e%2e/x",
    "/a\\b",
    '/a"b',
    "/<x>",
    "/%zz",
    "x",
    "",
  ])
    expect(keptPath(bad), bad).toBe("/");
  const html = movedPage("https://pompom.localhost:4747", "/note/x");
  expect(html).toContain('<a href="https://pompom.localhost:4747/note/x">');
  expect(html).toContain("replace your bookmarks");
  expect(movedPage("https://pompom.localhost:4747", "//evil.example")).toContain(
    'href="https://pompom.localhost:4747/"',
  );
});
