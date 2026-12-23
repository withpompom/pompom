// Print in the Dock app's window (docs/dock-step3-plan.md, 3.6): the page tells the window, which
// prints with macOS's Print panel; in a browser, `window.print()` as before. The Graph's printout
// is handed to the window once, only on the user's Print.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { installWindowHook } from "./windowHook.ts";
import { printCommand, printInWindow, printPage, takePrintout } from "./windowPrint.ts";

const IN_WINDOW =
  "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) PompomApp/0.1.0";
const SAFARI =
  "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";

class Key extends Event {
  constructor(type: string, init: KeyboardEventInit & EventInit) {
    super(type, init);
    const { bubbles: _b, cancelable: _c, composed: _d, ...keys } = init;
    Object.assign(this, keys);
  }
}

/** A window as far as printing looks: its handler if given, its prints, a document with a focus. */
function page(o: { handler?: boolean; inner?: boolean } = {}) {
  const posted: unknown[] = [];
  let printed = 0;
  const el = Object.assign(new EventTarget(), { tagName: "DIV" });
  const doc = { activeElement: el, body: el } as unknown as Document;
  const w = {
    document: doc,
    navigator: { platform: "MacIntel" },
    print: () => {
      printed++;
    },
    ...(o.handler === false
      ? {}
      : {
          webkit: { messageHandlers: { pompom: { postMessage: (m: unknown) => posted.push(m) } } },
        }),
  } as Record<string, unknown>;
  w.top = o.inner ? {} : w;
  return { w: w as unknown as Window, doc, el, posted, printed: () => printed };
}

afterEach(() => {
  takePrintout();
  vi.unstubAllGlobals();
});

test("in the window, Print tells the window and never calls window.print", () => {
  const p = page();
  printPage(p.w, IN_WINDOW);
  expect(p.posted).toEqual([{ kind: "print" }]);
  expect(p.printed()).toBe(0);
});

test("in a browser, or in a frame inside the window's page, Print is the browser's own", () => {
  for (const [o, ua] of [
    [{}, SAFARI],
    [{ handler: false }, IN_WINDOW],
    [{ inner: true }, IN_WINDOW],
  ] as const) {
    const p = page(o);
    printPage(p.w, ua);
    expect(p.posted).toEqual([]);
    expect(p.printed()).toBe(1);
  }
});

test("the Graph's printout is held for the window to take once; in a browser it is never held", () => {
  const p = page();
  expect(printInWindow("<!doctype html><html><p>map", p.w, IN_WINDOW)).toBe(true);
  expect(p.posted).toEqual([{ kind: "print", what: "graph" }]);
  expect(takePrintout()).toBe("<!doctype html><html><p>map");
  expect(takePrintout()).toBeNull();
  const b = page();
  expect(printInWindow("<!doctype html><html><p>map", b.w, SAFARI)).toBe(false);
  expect(b.posted).toEqual([]);
  expect(takePrintout()).toBeNull();
});

test("File, Print runs the page's own Print where the page takes Cmd-P, else prints the page", () => {
  vi.stubGlobal("KeyboardEvent", Key);
  const taken = page();
  let keys = 0;
  taken.el.addEventListener("keydown", (e) => {
    keys++;
    expect((e as KeyboardEvent).metaKey).toBe(true);
    e.preventDefault();
  });
  printCommand(taken.doc, true, taken.w, IN_WINDOW);
  expect(keys).toBe(1);
  expect(taken.posted).toEqual([]);
  const left = page();
  printCommand(left.doc, true, left.w, IN_WINDOW);
  expect(left.posted).toEqual([{ kind: "print" }]);
});

test("the window's hooks for Print are put on the main frame only, fixed", () => {
  const p = page();
  const w = p.w as Window & { pompomPrint?: () => boolean; pompomPrintout?: () => string | null };
  installWindowHook(
    w,
    () => 0,
    () => true,
  );
  expect(typeof w.pompomPrint).toBe("function");
  printInWindow("<!doctype html><html>", p.w, IN_WINDOW);
  expect(w.pompomPrintout?.()).toBe("<!doctype html><html>");
  expect(w.pompomPrintout?.()).toBeNull();
  expect(() => {
    (w as unknown as Record<string, unknown>).pompomPrintout = () => "<html>other";
  }).toThrow();
  const inner = page({ inner: true }).w as Window & { pompomPrintout?: unknown };
  installWindowHook(
    inner,
    () => 0,
    () => true,
  );
  expect(inner.pompomPrintout).toBeUndefined();
});

test("every Print in the web app goes through printPage; the Graph's frame prints only after the window's way", () => {
  const src = import.meta.dirname;
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f),
  );
  // Code lines only (comments may name it); windowPrint.ts is the one place that calls it.
  const raw = files.filter(
    (f) =>
      f !== "windowPrint.ts" &&
      readFileSync(join(src, f), "utf8")
        .split("\n")
        .some((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && /\bwindow\.print\(\)/.test(l)),
  );
  expect(raw).toEqual([]);
  const graph = readFileSync(join(src, "GraphPrint.tsx"), "utf8");
  expect(graph.indexOf("if (printInWindow(current.html)) return;")).toBeGreaterThan(0);
  expect(graph.indexOf("if (printInWindow(current.html)) return;")).toBeLessThan(
    graph.indexOf("frame.current?.contentWindow?.print();"),
  );
});
