// The page's answer to the Dock app's window about unsaved words (docs/dock-step2-plan.md, 2.6).
import { afterEach, expect, test, vi } from "vitest";
import { draftsKept, typingCopy } from "./live/drafts.ts";
import { installWindowHook, menuEdit, unsavedAnswer } from "./windowHook.ts";

/** A window as far as the hook looks: itself as its own top, or a frame under another. */
const frame = (top?: object) => {
  const w = {} as Record<string, unknown>;
  w.top = top ?? w;
  return w as unknown as Window & { pompomUnsaved?: () => unknown };
};

const kept = () => true;

test("the main frame answers yes or no, a count and whether all are kept, nothing else", () => {
  const w = frame();
  let n = 0;
  let all = true;
  expect(
    installWindowHook(
      w,
      () => n,
      () => all,
    ),
  ).toBe(true);
  expect(w.pompomUnsaved?.()).toEqual({ unsaved: false, count: 0, kept: true });
  n = 2;
  expect(w.pompomUnsaved?.()).toEqual({ unsaved: true, count: 2, kept: true });
  all = false;
  expect(w.pompomUnsaved?.()).toEqual({ unsaved: true, count: 2, kept: false });
  expect(Object.keys(w.pompomUnsaved?.() as object).sort()).toEqual(["count", "kept", "unsaved"]);
});

test("a frame inside the page never gets the hook", () => {
  const inner = frame({});
  expect(installWindowHook(inner, () => 1, kept)).toBe(false);
  expect(inner.pompomUnsaved).toBeUndefined();
});

test("once put there, the hook cannot be replaced", () => {
  const w = frame();
  installWindowHook(w, () => 1, kept);
  expect(installWindowHook(w, () => 0, kept)).toBe(false);
  expect(() => {
    (w as { pompomUnsaved: unknown }).pompomUnsaved = () => ({ unsaved: false, count: 0 });
  }).toThrow();
  expect(w.pompomUnsaved?.()).toEqual({ unsaved: true, count: 1, kept: true });
});

test("a count is a whole number, never below nothing", () => {
  expect(unsavedAnswer(-1, true)).toEqual({ unsaved: false, count: 0, kept: true });
  expect(unsavedAnswer(1.5, true)).toEqual({ unsaved: true, count: 1, kept: true });
});

afterEach(() => vi.unstubAllGlobals());

/** Browser storage that keeps what it is given, or refuses every write as a full one does. */
function storage(full: { now: boolean }) {
  const items = new Map<string, string>();
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full.now) throw new DOMException("full", "QuotaExceededError");
      items.set(k, v);
    },
    removeItem: (k: string) => items.delete(k),
    key: (i: number) => [...items.keys()][i] ?? null,
    get length() {
      return items.size;
    },
  };
}

test("words that could not be kept in the browser are never said to be kept, until saved or kept after all (Codex, 2.8)", () => {
  const full = { now: false };
  vi.stubGlobal("localStorage", storage(full));
  const copy = typingCopy("editor-a");
  copy.keep("A.md", "one");
  expect(draftsKept()).toBe(true);
  // Storage full: this copy is not kept.
  full.now = true;
  copy.keep("A.md", "one two");
  expect(draftsKept()).toBe(false);
  // Saving older text leaves the newer words unkept.
  copy.clearIfSaved("A.md", "one");
  expect(draftsKept()).toBe(false);
  // Saved: safe.
  copy.clearIfSaved("A.md", "one two");
  expect(draftsKept()).toBe(true);
  // Unkept again, then kept once storage has room.
  copy.keep("A.md", "one two three");
  expect(draftsKept()).toBe(false);
  full.now = false;
  copy.keep("A.md", "one two three four");
  expect(draftsKept()).toBe(true);
  // Cleared (set aside, the editor closed on saved words): nothing left unkept.
  full.now = true;
  copy.keep("B.md", "b");
  expect(draftsKept()).toBe(false);
  copy.clear("B.md");
  expect(draftsKept()).toBe(true);
});

test("the main frame names its feed's tab for the window, and a frame inside never does (Dock step 3.1)", () => {
  const w = frame() as Window & { pompomTab?: () => string };
  expect(
    installWindowHook(
      w,
      () => 0,
      kept,
      () => "tab-123",
    ),
  ).toBe(true);
  expect(w.pompomTab?.()).toBe("tab-123");
  expect(() => {
    (w as unknown as Record<string, unknown>).pompomTab = () => "other";
  }).toThrow();
  const inner = frame({}) as Window & { pompomTab?: () => string };
  expect(
    installWindowHook(
      inner,
      () => 0,
      kept,
      () => "tab-123",
    ),
  ).toBe(false);
  expect(inner.pompomTab).toBeUndefined();
});

/** Node has no KeyboardEvent: one that keeps its fields, as a browser's does. */
class Key extends Event {
  constructor(type: string, init: KeyboardEventInit & EventInit) {
    super(type, init);
    const { bubbles: _b, cancelable: _c, composed: _d, ...keys } = init;
    Object.assign(this, keys);
  }
}

/** A document as far as the menu's undo looks: what holds the focus, and the field's own undo. */
function page(tagName: string, type?: string) {
  const el = Object.assign(new EventTarget(), { tagName, type });
  const commands: string[] = [];
  const doc = {
    activeElement: el,
    body: el,
    execCommand: (c: string) => {
      commands.push(c);
      return true;
    },
  } as unknown as Document;
  return { el, doc, commands };
}

test("the Edit menu's Undo and Redo send the page's own chord to what holds the focus (Dock step 3.5)", () => {
  vi.stubGlobal("KeyboardEvent", Key);
  const { el, doc, commands } = page("DIV");
  const heard: KeyboardEvent[] = [];
  el.addEventListener("keydown", (e) => {
    heard.push(e as KeyboardEvent);
    e.preventDefault();
  });
  expect(menuEdit(doc, "undo")).toBe(true);
  expect(menuEdit(doc, "redo")).toBe(true);
  expect(
    heard.map((e) => [
      e.key,
      e.code,
      e.keyCode,
      e.metaKey,
      e.ctrlKey,
      e.shiftKey,
      e.bubbles,
      e.cancelable,
    ]),
  ).toEqual([
    ["z", "KeyZ", 90, true, false, false, true, true],
    ["Z", "KeyZ", 90, true, false, true, true, true],
  ]);
  // Taken by the page's own undo: WebKit's stack is never asked.
  expect(commands).toEqual([]);
  // Off a Mac the chord is Ctrl's.
  menuEdit(doc, "undo", false);
  expect([heard[2]?.metaKey, heard[2]?.ctrlKey]).toEqual([false, true]);
});

test("a plain field the page leaves the chord to undoes by its own stack, anything else is left alone", () => {
  vi.stubGlobal("KeyboardEvent", Key);
  const input = page("INPUT", "text");
  expect(menuEdit(input.doc, "undo")).toBe(true);
  expect(menuEdit(input.doc, "redo")).toBe(true);
  expect(input.commands).toEqual(["undo", "redo"]);
  const area = page("TEXTAREA");
  menuEdit(area.doc, "undo");
  expect(area.commands).toEqual(["undo"]);
  // Not a field, and nothing took the chord: nothing is undone behind the page's back.
  const div = page("DIV");
  expect(menuEdit(div.doc, "undo")).toBe(false);
  expect(div.commands).toEqual([]);
  const box = page("INPUT", "checkbox");
  expect(menuEdit(box.doc, "undo")).toBe(false);
  expect(box.commands).toEqual([]);
});

test("the main frame gets the menu's undo and redo, fixed; a frame inside never does", () => {
  vi.stubGlobal("KeyboardEvent", Key);
  const { el, doc } = page("DIV");
  let n = 0;
  el.addEventListener("keydown", (e) => {
    n++;
    e.preventDefault();
  });
  const w = Object.assign(frame(), { document: doc }) as Window & {
    pompomUndo?: () => boolean;
    pompomRedo?: () => boolean;
  };
  installWindowHook(w, () => 0, kept);
  expect(w.pompomUndo?.()).toBe(true);
  expect(w.pompomRedo?.()).toBe(true);
  expect(n).toBe(2);
  expect(() => {
    (w as unknown as Record<string, unknown>).pompomUndo = () => false;
  }).toThrow();
  const inner = frame({}) as Window & { pompomUndo?: () => boolean };
  installWindowHook(inner, () => 0, kept);
  expect(inner.pompomUndo).toBeUndefined();
});
