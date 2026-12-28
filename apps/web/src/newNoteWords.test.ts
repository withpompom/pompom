// New note's page (`#/new`) over a pretend Pompom that makes and writes notes as core does and loses
// one answer, as a restart does: one note, never another's, and no words lost. And the letters typed
// while the note made opens (typed-into.ts). The fields are driven by React's own handlers.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const coreRequire = createRequire(new URL("../../../packages/core/package.json", import.meta.url));
// biome-ignore lint/suspicious/noExplicitAny: a stand-in page, and React's own keys on its elements
type Any = any;
const { parseHTML } = coreRequire("linkedom") as { parseHTML(html: string): Any };

const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
const g = globalThis as Any;
const set = (k: string, v: unknown) => {
  Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
  try {
    dom.window[k] = v;
  } catch {
    // One the stand-in window keeps for itself.
  }
};
const store = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: () => null,
    length: 0,
    clear: () => m.clear(),
  };
};
Object.defineProperty(dom.document, "scripts", { value: [] });
set("window", dom.window);
set("document", dom.document);
for (const k of ["HTMLElement", "Element", "Node", "CustomEvent", "MutationObserver"])
  set(k, dom[k] ?? dom.window[k]);
// What the stand-in leaves out: the focus, a field's cursor, an element's box.
let focused: Any;
Object.defineProperty(dom.document, "activeElement", {
  configurable: true,
  get: () => (focused?.isConnected ? focused : dom.document.body),
});
const proto = dom.window.HTMLElement.prototype;
proto.focus = function (this: Any) {
  focused = this;
};
proto.blur = function (this: Any) {
  if (focused === this) focused = undefined;
};
proto.setSelectionRange = () => {};
proto.getBoundingClientRect = () => ({ left: 40, top: 300, width: 700 });
set("location", {
  hash: "#/new",
  href: "http://pompom.localhost/#/new",
  replace(h: string) {
    location.hash = h;
  },
});
set("history", { state: null, replaceState() {}, back() {}, go() {} });
set("localStorage", store());
set("sessionStorage", store());
set("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

const files = new Map<string, string>();
const asked: string[] = [];
/** What happens to the next call of a command: its answer lost after it is done, or it fails. */
let next: { cmd: string; does: "lost" | "fails"; times: number } | undefined;
/** Another app's change, landing just after the note is made. */
let justAfter: (() => void) | undefined;
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
set("fetch", async (url: string, o: { body: string }) => {
  const cmd = String(url).replace(/^\/api\//, "");
  const q = JSON.parse(o.body);
  asked.push(cmd);
  const hit = next?.cmd === cmd && next.times-- > 0 ? next.does : undefined;
  if (hit === "fails") throw new TypeError("Failed to fetch");
  let out: unknown = {};
  let status = 200;
  const no = (code: string, message: string, data = {}) => {
    out = { error: { code, message, data } };
    status = 409;
  };
  if (cmd === "note/new") {
    const path = `${q.name}.md`;
    if (q.name.startsWith(".")) no("usage", "A note's name cannot start with a dot.");
    else if (files.has(path))
      no("conflict", `There is already a note called "${q.name}".`, { path });
    else {
      // As core's withNoteId: an id there already is kept.
      const id = /^---\nid: (\S+)\n/.exec(q.text)?.[1];
      const text = id ? q.text : `---\nid: core\n---\n\n${q.text}`;
      files.set(path, text);
      out = { path, hash: hash(text), id: id ?? "core", changedAfter: false, durable: true };
      justAfter?.();
    }
  } else if (cmd === "render") {
    const text = files.get(q.note);
    if (text === undefined) no("not_found", "No note");
    else out = { path: q.note, source: { text, hash: hash(text) } };
  } else if (cmd === "note/write") {
    const was = files.get(q.note);
    if (was === undefined) no("not_found", "No note");
    else if (hash(was) !== q.expected) no("conflict", "It changed since it was read.");
    else {
      files.set(q.note, q.text);
      out = { path: q.note, hash: hash(q.text) };
    }
  }
  if (hit === "lost") throw new TypeError("Failed to fetch");
  return {
    status,
    ok: status < 400,
    headers: new Headers(),
    text: async () => JSON.stringify(out),
  };
});
const lose = (cmd: string, times = 1) => {
  next = { cmd, does: "lost", times };
};
const fail = (cmd: string, times = 1) => {
  next = { cmd, does: "fails", times };
};

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { NewNotePage } = await import("./NewNotePage.tsx");
const { typeInto, typedInto } = await import("./typed-into.ts");
const { typedAhead } = await import("./typed-ahead.ts");
const { findCursor, readCursor } = await import("./resume.ts");
g.IS_REACT_ACT_ENVIRONMENT = true;

let root: Any;
const TITLE = ".note-title-field";
const BODY = ".new-note-body";
const el = (s: string) => dom.document.querySelector(s);
const props = (s: string) => {
  const e = el(s);
  return e[Object.keys(e).find((k) => k.startsWith("__reactProps$")) as string];
};
const rest = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const type = async (s: string, value: string) => {
  await act(async () => {
    el(s).selectionEnd = value.length;
    props(s).onChange({ target: { value } });
  });
  await rest(20);
};
const words = (path: string) => files.get(path)?.replace(/^---\n[\s\S]*?\n---\n\n/, "");
const said = () => el(".new-note-problem")?.textContent;
const opened = async (path: string) => {
  await act(async () => {
    await vi.waitFor(() => expect(location.hash).toBe(`#/note/${encodeURIComponent(path)}`), {
      timeout: 8000,
    });
  });
};
/** The address changed, as the browser then says. */
const goTo = async (to: string) => {
  location.hash = to;
  dom.window.dispatchEvent(new dom.window.Event("hashchange"));
  await new Promise((r) => setTimeout(r, 30));
};

beforeEach(async () => {
  files.clear();
  asked.length = 0;
  next = undefined;
  justAfter = undefined;
  focused = undefined;
  localStorage.clear();
  location.hash = "#/new";
  root = createRoot(dom.document.getElementById("root"));
  await act(async () => root.render(createElement(NewNotePage)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  await goTo("#/");
  for (const p of ["Garden.md", "Other.md"]) typedAhead.take(p);
});

describe("an answer lost as New note makes or saves the note", () => {
  it("the note made, its answer lost: the next key goes on in it, never in a second one", async () => {
    await type(TITLE, "Garden");
    lose("note/new");
    await type(BODY, "H");
    expect(said()).toMatch(/not answering just now/);
    await type(BODY, "Hello");
    await opened("Garden.md");
    expect([...files.keys()]).toEqual(["Garden.md"]);
    expect(words("Garden.md")).toBe("Hello");
    expect(said()).toBeUndefined();
  });

  it("with no key after it, and the name changed since: tried again by itself, under the name asked for", async () => {
    await type(TITLE, "Garden");
    lose("note/new");
    await type(BODY, "Hello");
    expect(props(TITLE).readOnly).toBe(true);
    await type(TITLE, "Gardens");
    await opened("Garden.md");
    expect([...files.keys()]).toEqual(["Garden.md"]);
    expect(words("Garden.md")).toBe("Hello");
  });

  it("a note made takes no second question, whose answer could be lost too", async () => {
    await type(TITLE, "Garden");
    fail("render", 99);
    await type(BODY, "H");
    await type(BODY, "Hello");
    await opened("Garden.md");
    expect([...files.keys()]).toEqual(["Garden.md"]);
  });

  it("another's note of that name, even with the same words, is never taken over", async () => {
    await type(TITLE, "Garden");
    fail("note/new");
    await type(BODY, "H");
    const theirs = "---\nid: theirs\n---\n\nH";
    files.set("Garden.md", theirs);
    await type(BODY, "Hello");
    await opened("Garden 2.md");
    expect(files.get("Garden.md")).toBe(theirs);
    expect(words("Garden 2.md")).toBe("Hello");
  });

  it("this page's note, changed by another app before it was found: their words stay", async () => {
    await type(TITLE, "Garden");
    lose("note/new");
    await type(BODY, "H");
    const changed = `${files.get("Garden.md")} and theirs`;
    files.set("Garden.md", changed);
    await type(BODY, "Hello");
    await opened("Garden 2.md");
    expect(files.get("Garden.md")).toBe(changed);
    expect(words("Garden 2.md")).toBe("Hello");
  });

  it("another app's change just after the note is made is never written over", async () => {
    await type(TITLE, "Garden");
    justAfter = () => files.set("Garden.md", "Theirs.");
    await type(BODY, "H");
    await type(BODY, "Hello");
    await vi.waitFor(() => expect(said()).toMatch(/changed since/), { timeout: 5000 });
    expect(files.get("Garden.md")).toBe("Theirs.");
    expect(location.hash).toBe("#/new");
  });

  it("a name refused may be changed", async () => {
    await type(TITLE, "Garden");
    for (let n = 1; n <= 50; n++) files.set(n === 1 ? "Garden.md" : `Garden ${n}.md`, "x");
    await type(BODY, "Hello");
    await vi.waitFor(() => expect(said()).toMatch(/already 50 notes/));
    expect(props(TITLE).readOnly).toBe(false);
    await type(TITLE, "Plot");
    await type(BODY, "Hello!");
    expect(words("Plot.md")).toBe("Hello!");
  });

  it("a name refused after an answer was lost may be changed, and the page left", async () => {
    await type(TITLE, ".plan");
    fail("note/new");
    await type(BODY, "H");
    expect(said()).toMatch(/not answering just now/);
    await type(BODY, "Hello");
    await vi.waitFor(() => expect(said()).toMatch(/cannot start with a dot/), { timeout: 5000 });
    expect(props(TITLE).readOnly).toBe(false);
    await type(TITLE, "Plan");
    await type(BODY, "Hello!");
    expect([...files.keys()]).toEqual(["Plan.md"]);
    expect(words("Plan.md")).toBe("Hello!");
  });

  it("every name taken, after an answer was lost: the name may be changed", async () => {
    await type(TITLE, "Garden");
    fail("note/new");
    await type(BODY, "H");
    for (let n = 1; n <= 50; n++) files.set(n === 1 ? "Garden.md" : `Garden ${n}.md`, "x");
    await type(BODY, "Hello");
    await vi.waitFor(() => expect(said()).toMatch(/already 50 notes/), { timeout: 5000 });
    expect(props(TITLE).readOnly).toBe(false);
  });

  it("many keys while one request hangs ask once more after it, not once each", async () => {
    await type(TITLE, "Garden");
    const real = globalThis.fetch;
    let drop = () => {};
    let held = 0;
    set("fetch", () => {
      held++;
      return new Promise((_, no) => {
        drop = () => no(new TypeError("Failed to fetch"));
      });
    });
    try {
      for (const t of ["H", "He", "Hel", "Hell", "Hello"]) await type(BODY, t);
      expect(held).toBe(1);
      drop();
      await rest(50);
      expect(held).toBe(2);
      // The second fails too, and no other is waiting behind it.
      drop();
      await rest(50);
      expect(held).toBe(2);
    } finally {
      set("fetch", real);
    }
    await opened("Garden.md");
    expect(words("Garden.md")).toBe("Hello");
  });

  it("a save made, its answer lost: the words after it are saved", async () => {
    await type(TITLE, "Garden");
    await type(BODY, "H");
    lose("note/write");
    await type(BODY, "Hello");
    await vi.waitFor(() => expect(said()).toMatch(/not answering just now/), { timeout: 5000 });
    await type(BODY, "Hello and much more");
    await opened("Garden.md");
    expect(words("Garden.md")).toBe("Hello and much more");
  });

  it("a save made, its answer lost, and the words put back as they were: the note has them so", async () => {
    await type(TITLE, "Garden");
    await type(BODY, "H");
    lose("note/write");
    await type(BODY, "Hello");
    await vi.waitFor(() => expect(said()).toMatch(/not answering just now/), { timeout: 5000 });
    await type(BODY, "H");
    await opened("Garden.md");
    expect(words("Garden.md")).toBe("H");
  });

  it("another app's change after a lost answer is still never written over", async () => {
    await type(TITLE, "Garden");
    await type(BODY, "H");
    lose("note/write");
    await type(BODY, "Hello");
    await vi.waitFor(() => expect(said()).toMatch(/not answering just now/), { timeout: 5000 });
    files.set("Garden.md", "Theirs.");
    await type(BODY, "Hello again");
    await vi.waitFor(() => expect(said()).toMatch(/changed since/), { timeout: 5000 });
    expect(files.get("Garden.md")).toBe("Theirs.");
    expect(location.hash).toBe("#/new");
  });
});

describe("letters typed while the note made opens", () => {
  const field = () => el("textarea.typed-ahead");
  const typeThere = (text: string) => {
    expect(dom.document.activeElement).toBe(field());
    field().value += text;
    field().dispatchEvent(new dom.window.Event("input"));
  };
  /** A move answered, as Move.tsx tells it before the page follows. */
  const movedTo = (from: string, to: string) => {
    files.set(to, files.get(from) as string);
    files.delete(from);
    dom.window.dispatchEvent(
      new dom.window.CustomEvent("pompom-move-answered", { detail: { from, to } }),
    );
  };
  const made = async (text: string) => {
    await type(TITLE, "Garden");
    el(BODY).focus();
    await type(BODY, text);
    await opened("Garden.md");
  };

  it("have a field at once, and go where the cursor was, a new line at the end kept", async () => {
    await made("Hello\n");
    typeThere("more");
    expect(field().getAttribute("aria-label")).toBe("Note");
    const file = files.get("Garden.md") as string;
    const kept = readCursor("Garden.md");
    expect(kept && findCursor(kept, file)?.head).toBe(file.length);
    expect(typedInto("Other.md").take()).toBe("");
    expect(typedInto("Garden.md").take()).toBe("more");
    expect(field()).toBeNull();
    expect(typedInto("Garden.md").take()).toBe("");
  });

  it("go on at the cursor, with what is selected in them; Escape opens the note at rest, once", async () => {
    await made("Hello ");
    typeThere("cn and");
    // This DOM keeps no selection in a field.
    Object.assign(field(), { selectionStart: 1, selectionEnd: 3 });
    const on = typedInto("Garden.md");
    expect(on.typing()).toEqual({ anchor: 1, head: 3 });
    field().dispatchEvent(Object.assign(new dom.window.Event("keydown"), { key: "Escape" }));
    expect(on.typing()).toBeUndefined();
    expect(on.take()).toBe("cn and");
    expect(on.atCursor?.()).toBe(true);
    expect(on.left()).toBe(true);
    expect(on.take()).toBe("");
    expect(on.left()).toBe(false);
  });

  it("a word an input method is composing is waited for", async () => {
    await made("Hello");
    field().dispatchEvent(new dom.window.Event("compositionstart"));
    typeThere("ni");
    let done = false;
    const wait = typedInto("Garden.md")
      .settled()
      ?.then(() => {
        done = true;
      });
    await new Promise((r) => setTimeout(r, 80));
    expect([wait !== undefined, done]).toEqual([true, false]);
    field().value = "你";
    field().dispatchEvent(new dom.window.Event("compositionend"));
    await wait;
    expect(typedInto("Garden.md").take()).toBe("你");
  });

  it("the note left before it opened: added at its end, once, and offered to no editor meanwhile", async () => {
    await made("Hello");
    typeThere(" more");
    const going = goTo("#/");
    expect(typedInto("Garden.md").take()).toBe("");
    await typedInto("Garden.md").settled();
    await going;
    expect(words("Garden.md")).toBe("Hello more");
    expect(typedInto("Garden.md").take()).toBe("");
    expect(field()).toBeNull();
  });

  it("left, and they cannot be added: kept for when the note next opens", async () => {
    await made("Hello");
    typeThere(" more");
    fail("note/write");
    await goTo("#/");
    expect(words("Garden.md")).toBe("Hello");
    expect(typedAhead.words("Garden.md")).toBe(" more");
    const on = typedInto("Garden.md");
    expect(on.take()).toBe(" more");
    // An earlier visit's: in a paragraph of their own, not wherever the cursor is this time.
    expect(on.atCursor?.()).toBe(false);
  });

  it("the note moved before it opened: the field and its words go with it, and the next letters", async () => {
    await made("Hello");
    typeThere(" more");
    // Made for the note where it was, as the page's editor is when it follows a move.
    const on = typedInto("Garden.md");
    movedTo("Garden.md", "Work/Garden.md");
    await goTo("#/note/Work/Garden.md");
    typeThere(" words");
    expect(words("Work/Garden.md")).toBe("Hello");
    expect(on.typing()).toBeDefined();
    expect(on.take()).toBe(" more words");
    expect(on.atCursor?.()).toBe(true);
    expect(field()).toBeNull();
    expect([typedAhead.words("Garden.md"), typedAhead.words("Work/Garden.md")]).toEqual(["", ""]);
  });

  it("moved, then left before it opened: added where the note is now", async () => {
    await made("Hello");
    typeThere(" more");
    movedTo("Garden.md", "Work/Garden.md");
    await goTo("#/note/Work/Garden.md");
    await goTo("#/");
    await typedInto("Work/Garden.md").settled();
    expect(words("Work/Garden.md")).toBe("Hello more");
    expect(files.has("Garden.md")).toBe(false);
  });

  it("moved while the words of a note just left are on their way: its editor waits, and has them", async () => {
    await made("Hello");
    typeThere(" more");
    fail("note/write");
    const going = goTo("#/");
    movedTo("Garden.md", "Work/Garden.md");
    const on = typedInto("Work/Garden.md");
    expect(on.take()).toBe("");
    await on.settled();
    await going;
    expect(on.take()).toBe(" more");
    expect(typedAhead.words("Garden.md")).toBe("");
  });

  it("Escape, then the note left: it does not open at rest the next time", async () => {
    await made("Hello");
    typeThere(" more");
    field().dispatchEvent(Object.assign(new dom.window.Event("keydown"), { key: "Escape" }));
    await goTo("#/");
    const on = typedInto("Garden.md");
    on.take();
    expect(on.left()).toBe(false);
  });

  it("left, added, and the answer lost: never added twice when the note next opens", async () => {
    await made("Hello");
    typeThere(" more");
    lose("note/write");
    await goTo("#/");
    expect(words("Garden.md")).toBe("Hello more");
    // Another app changes the note before it is next opened: known by then to hold them.
    files.set("Garden.md", `${files.get("Garden.md")} and theirs`);
    await typedInto("Garden.md").settled();
    expect(typedInto("Garden.md").take()).toBe("");
    expect(typedAhead.words("Garden.md")).toBe("");
  });

  it("left with no answer, and the words not in the note: the editor has them", async () => {
    await made("Hello");
    typeThere(" more");
    next = { cmd: "note/write", does: "fails", times: 1 };
    await goTo("#/");
    await typedInto("Garden.md").settled();
    expect(typedInto("Garden.md").take()).toBe(" more");
  });

  it("left twice, the first answer lost: only what was typed since is added", async () => {
    await made("Hello");
    typeThere(" more");
    lose("note/write");
    await goTo("#/");
    typeInto("Garden.md", undefined);
    location.hash = "#/note/Garden.md";
    typeThere(" again");
    await goTo("#/");
    await typedInto("Garden.md").settled();
    expect(words("Garden.md")).toBe("Hello more again");
    expect(typedInto("Garden.md").take()).toBe("");
  });

  it("takes the focus from what was typed in only, and a daily note has Today's own field", () => {
    const bar = dom.document.createElement("div");
    bar.innerHTML = "<input>";
    dom.document.body.append(bar);
    const input = bar.querySelector("input");
    input.focus();
    typeInto("Garden.md", undefined);
    expect([dom.document.activeElement === input, field()]).toEqual([true, null]);
    typeInto("Daily/2026-12-01.md", bar);
    expect([dom.document.activeElement === input, field()]).toEqual([true, null]);
    typeInto("Garden.md", bar);
    expect(dom.document.activeElement).toBe(field());
    bar.remove();
  });
});
