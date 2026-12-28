// The words typed while Today's note is on its way (typed-ahead.ts): none is lost between two visits,
// and none that came without a key is taken for a command (an outside review, 18 December 2026).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => {
  /** An answer that says no: only then are the words not in the day. */
  class CommandFailed extends Error {
    code = "invalid";
    data = {};
  }
  return { call: vi.fn(), holdUnsaved: vi.fn(), CommandFailed };
});
vi.mock("./api.ts", () => api);
vi.mock("./live/drafts.ts", () => ({ markUnkept: vi.fn() }));
vi.mock("./Rail.tsx", () => ({ foldFor: () => "", TEXT_MEASURE: 700 }));

/** As much of a text field as the module uses. */
class Field extends EventTarget {
  value = "";
  isConnected = true;
  style = {};
  className = "";
  dataset: Record<string, string> = {};
  /** The cursor, always at the end here. */
  get selectionStart() {
    return this.value.length;
  }
  setAttribute() {}
  setSelectionRange() {}
  closest() {
    return null;
  }
  matches() {
    return false;
  }
  focus() {
    page.activeElement = this;
  }
  blur() {
    page.activeElement = page.body;
  }
  remove() {
    this.isConnected = false;
    page.activeElement = page.body;
  }
}
let fields: Field[];
let commands: string[];
let page: {
  activeElement: unknown;
  body: EventTarget & { append(f: Field): void; closest(): null };
  createElement(): Field;
  querySelector(): null;
};
const field = () => fields.at(-1) as Field;
const down = (key: string) =>
  field().dispatchEvent(
    Object.assign(new Event("keydown"), { key, code: `Key${key.toUpperCase()}`, shiftKey: false }),
  );
/** A key pressed, and its letter. */
const press = (key: string) => {
  down(key);
  field().value += key;
  field().dispatchEvent(new Event("input"));
};
/** Words that come with no key: dropped, dictated, picked. */
const put = (text: string, inputType = "insertText") => {
  field().value += text;
  field().dispatchEvent(Object.assign(new Event("input"), { inputType }));
};

const DAY = "2026-12-18";
let typedAhead: typeof import("./typed-ahead.ts").typedAhead;
beforeEach(async () => {
  fields = [];
  commands = [];
  const body = Object.assign(new EventTarget(), { append: () => {}, closest: () => null });
  body.addEventListener("keydown", (e) => commands.push((e as unknown as { key: string }).key));
  page = {
    activeElement: body,
    body,
    createElement: () => {
      const f = new Field();
      fields.push(f);
      return f;
    },
    querySelector: () => null,
  };
  vi.stubGlobal("document", page);
  vi.stubGlobal(
    "KeyboardEvent",
    class extends Event {
      key: string;
      constructor(type: string, init: { key: string }) {
        super(type);
        this.key = init.key;
      }
    },
  );
  vi.resetModules();
  ({ typedAhead } = await import("./typed-ahead.ts"));
});
afterEach(() => vi.unstubAllGlobals());

describe("words typed while Today opens", () => {
  it("words that could not be added to the day are kept beside those of the next visit", async () => {
    let refuse = (_: Error) => {};
    api.call.mockReturnValue(new Promise((_, no) => (refuse = no)));
    typedAhead.start(DAY);
    press("a");
    const left = typedAhead.leave(DAY);
    typedAhead.start(DAY);
    press("b");
    refuse(new api.CommandFailed("The day cannot be written"));
    await left;
    expect(typedAhead.words(DAY)).toBe("a\n\nb");
    expect(typedAhead.take(DAY)).toBe("a\n\nb");
    expect(typedAhead.words(DAY)).toBe("");
  });

  it("words left while the first are still going in go in after them (24 December 2026)", async () => {
    const answers: (() => void)[] = [];
    api.call.mockReset();
    api.call.mockImplementation(() => new Promise<void>((yes) => answers.push(yes)));
    typedAhead.start(DAY);
    press("a");
    const left = typedAhead.leave(DAY);
    typedAhead.start(DAY);
    press("b");
    void typedAhead.leave(DAY);
    expect(api.call).toHaveBeenCalledTimes(1);
    answers[0]?.();
    await vi.waitFor(() => expect(api.call).toHaveBeenCalledTimes(2));
    expect(api.call.mock.calls[1]?.[1]).toMatchObject({ date: DAY, text: "b" });
    answers[1]?.();
    await left;
    expect(typedAhead.words(DAY)).toBe("");
  });

  it("words back in the open field are not sent beside it", async () => {
    let done = () => {};
    api.call.mockReset();
    api.call.mockImplementation(() => new Promise<void>((yes) => (done = yes)));
    typedAhead.start(DAY);
    press("a");
    const left = typedAhead.leave(DAY);
    typedAhead.start(DAY);
    press("b");
    done();
    await left;
    expect(api.call).toHaveBeenCalledTimes(1);
    expect(typedAhead.take(DAY)).toBe("b");
  });

  it("they are kept when nothing is typed on the next visit", async () => {
    let refuse = (_: Error) => {};
    api.call.mockReturnValue(new Promise((_, no) => (refuse = no)));
    typedAhead.start(DAY);
    press("a");
    const left = typedAhead.leave(DAY);
    typedAhead.start(DAY);
    refuse(new api.CommandFailed("The day cannot be written"));
    await left;
    expect(typedAhead.take(DAY)).toBe("a");
    expect(typedAhead.words(DAY)).toBe("");
  });

  it("words dropped while the day opens stay for its note; plain keys are the page's", () => {
    typedAhead.start(DAY);
    put("buy milk");
    typedAhead.giveUp(DAY);
    expect(typedAhead.take(DAY)).toBe("buy milk");
    expect(commands).toEqual([]);

    // After a key that writes nothing, or one let go.
    for (const key of ["Shift", "ArrowLeft", "Escape"]) {
      typedAhead.start(DAY);
      down(key);
      put("buy milk");
      typedAhead.giveUp(DAY);
      expect(typedAhead.take(DAY), key).toBe("buy milk");
    }
    typedAhead.start(DAY);
    down("Backspace");
    field().dispatchEvent(new Event("keyup"));
    put("buy milk");
    typedAhead.giveUp(DAY);
    expect(typedAhead.take(DAY)).toBe("buy milk");
    // Pasted with the key that writes still down.
    typedAhead.start(DAY);
    down("Backspace");
    put("buy milk", "insertFromPaste");
    typedAhead.giveUp(DAY);
    expect(typedAhead.take(DAY)).toBe("buy milk");
    expect(commands).toEqual([]);

    typedAhead.start(DAY);
    press("c");
    typedAhead.giveUp(DAY);
    expect(typedAhead.take(DAY)).toBe("");
    expect(commands).toEqual(["c"]);
  });
});
