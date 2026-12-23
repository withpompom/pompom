// Escape and the margin's hint (E's review of a-click-hint, N1 and N2): the hint takes Escape only
// when it is the one thing the key would close. With the focus in the note's own text, a find bar,
// a menu or a dialog, the key goes on to them (the note's own Escape asks `tookEscape`, so a hint
// that was showing keeps the note as it is instead of putting it at rest); with the focus on a mark,
// or nowhere, the hint takes it; and a key from an input method is never Escape. The unit tests run
// without a browser, so the page is a stand-in: only what the hint's constructor and its key touch.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MarginHint } from "./marginHint.ts";

type Listener = (e: unknown) => void;

function element(name: string) {
  const listeners = new Map<string, Listener>();
  return {
    name,
    className: "",
    hidden: true,
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    listeners,
    setAttribute() {},
    addEventListener(type: string, f: Listener) {
      listeners.set(type, f);
    },
    removeEventListener() {},
    remove() {},
    append() {},
    /** The note's text is inside its editor; nothing else here is. */
    closest(selector: string) {
      return name === "cm-content" && selector === ".cm-editor" ? this : null;
    },
    contains(n: unknown) {
      return n === this || (this as { inside?: unknown[] }).inside?.includes(n) === true;
    },
  };
}

let docKeys: Listener | undefined;
let active: unknown;
const body = element("body");

beforeEach(() => {
  docKeys = undefined;
  active = body;
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("document", {
    body,
    createElement: () => element("hint"),
    addEventListener(type: string, f: Listener) {
      if (type === "keydown") docKeys = f;
    },
    removeEventListener() {},
    get activeElement() {
      return active;
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function pressEscape(over: Partial<KeyboardEvent> = {}) {
  const e = {
    key: "Escape",
    keyCode: 27,
    isComposing: false,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    ...over,
  };
  docKeys?.(e);
  return e;
}

/** A hint showing for a mark in the layer; the note's text is outside the layer. */
function showing() {
  const mark = element("mark");
  const layer = Object.assign(element("layer"), { inside: [mark] });
  const hint = new MarginHint(layer as unknown as HTMLElement, () => true);
  // As show() leaves it, without measuring a page there is none of.
  Object.assign(hint as unknown as { shownFor: unknown }, { shownFor: mark });
  hint.el.hidden = false;
  return { hint, mark };
}

describe("Escape with the margin's hint showing", () => {
  test("in the note's text, a find bar or a menu: the key goes on, the hint closes", () => {
    const { hint } = showing();
    active = element("cm-content");
    const e = pressEscape();
    expect(e.prevented).toBe(false);
    expect(e.stopped).toBe(false);
    expect(hint.el.hidden).toBe(true);
    // The note's own Escape, which would put the note at rest, is told the hint took it, once.
    expect(hint.tookEscape()).toBe(true);
    expect(hint.tookEscape()).toBe(false);
  });

  test("with the focus on a mark, or nowhere: the hint takes it", () => {
    const { hint, mark } = showing();
    active = mark;
    const e = pressEscape();
    expect(e.prevented && e.stopped).toBe(true);
    expect(hint.el.hidden).toBe(true);
    const again = showing();
    active = body;
    const e2 = pressEscape();
    expect(e2.prevented && e2.stopped).toBe(true);
    expect(again.hint.el.hidden).toBe(true);
  });

  test("a key from an input method is left alone", () => {
    const { hint } = showing();
    active = element("cm-content");
    const e = pressEscape({ isComposing: true });
    expect(e.prevented || e.stopped).toBe(false);
    expect(hint.el.hidden).toBe(false);
    expect(hint.tookEscape()).toBe(false);
    pressEscape({ keyCode: 229 });
    expect(hint.el.hidden).toBe(false);
  });

  test("no hint showing: Escape is nobody's business here", () => {
    const hint = new MarginHint(element("layer") as unknown as HTMLElement, () => true);
    active = element("cm-content");
    const e = pressEscape();
    expect(e.prevented || e.stopped).toBe(false);
    expect(hint.tookEscape()).toBe(false);
  });
});
