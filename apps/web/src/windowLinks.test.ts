// Outside links in the Dock app's window go to the browser by an `open-link` message, never by
// `window.open`; in a browser they open a new tab as before (docs/dock-step3-plan.md, 3.2, 3.4).
import { expect, test } from "vitest";
import {
  openInNewWindow,
  openWeb,
  outsideAddress,
  reportSignedOut,
  routeOutsideLinks,
  tellWindow,
  tellWindowTitle,
} from "./windowLinks.ts";

const IN_WINDOW =
  "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) PompomApp/0.1.0";
const SAFARI =
  "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const HERE = "https://pompom.localhost:4747/#/note/A.md";

/** A window as far as the links look: its own top, a document, the handler if given, its opens. */
function page(o: { handler?: boolean; inner?: boolean } = {}) {
  const posted: unknown[] = [];
  const opened: unknown[][] = [];
  const doc = new EventTarget();
  const w = {
    document: doc,
    location: { href: HERE },
    open: (...a: unknown[]) => opened.push(a),
    ...(o.handler === false
      ? {}
      : {
          webkit: { messageHandlers: { pompom: { postMessage: (m: unknown) => posted.push(m) } } },
        }),
  } as Record<string, unknown>;
  w.top = o.inner ? {} : w;
  return { w: w as unknown as Window, doc, posted, opened };
}

test("in the window, a web link's address is posted as open-link and window.open is never called", () => {
  const { w, posted, opened } = page();
  openWeb("https://example.com/a?b=1", w, IN_WINDOW);
  expect(posted).toEqual([{ kind: "open-link", url: "https://example.com/a?b=1" }]);
  expect(opened).toEqual([]);
});

test("in a browser, the same link opens a new tab, with or without a handler of that name", () => {
  for (const handler of [false, true]) {
    const { w, posted, opened } = page({ handler });
    openWeb("https://example.com/", w, SAFARI);
    expect(posted).toEqual([]);
    expect(opened).toEqual([["https://example.com/", "_blank", "noopener"]]);
  }
});

test("a frame inside the page, or the window's name with no handler, never posts", () => {
  const inner = page({ inner: true });
  expect(tellWindow({ kind: "print" }, inner.w, IN_WINDOW)).toBe(false);
  expect(inner.posted).toEqual([]);
  const bare = page({ handler: false });
  openWeb("https://example.com/", bare.w, IN_WINDOW);
  expect(bare.opened).toHaveLength(1);
});

test("only another origin's http, https or mailto address is handed to the browser", () => {
  expect(outsideAddress("https://example.com/x", HERE)).toBe("https://example.com/x");
  expect(outsideAddress("http://example.com", HERE)).toBe("http://example.com/");
  expect(outsideAddress("mailto:a@example.com", HERE)).toBe("mailto:a@example.com");
  expect(outsideAddress("/file/a.pdf?k=1", HERE)).toBeNull();
  expect(outsideAddress("#/note/B.md", HERE)).toBeNull();
  expect(outsideAddress("https://pompom.localhost:4747/x", HERE)).toBeNull();
  expect(outsideAddress("https://pompom.localhost:4748/x", HERE)).toBe(
    "https://pompom.localhost:4748/x",
  );
  expect(outsideAddress("javascript:alert(1)", HERE)).toBeNull();
  expect(outsideAddress("file:///etc/passwd", HERE)).toBeNull();
  expect(outsideAddress("zotero://select/1", HERE)).toBeNull();
  expect(outsideAddress("http://[", HERE)).toBeNull();
});

/** A click on a link with `href`, its default prevented first if the page's handler took it. */
function click(
  doc: EventTarget,
  href: string,
  o: { taken?: boolean; button?: number; script?: boolean } = {},
) {
  const a = { getAttribute: (n: string) => (n === "href" ? href : null) };
  const e = new Event("click", { cancelable: true });
  // The user's click, unless a script's (Node's own events are never trusted).
  Object.defineProperty(e, "isTrusted", { value: !o.script });
  Object.defineProperty(e, "button", { value: o.button ?? 0 });
  Object.defineProperty(e, "target", { value: { closest: () => a } });
  if (o.taken) e.preventDefault();
  doc.dispatchEvent(e);
  return e;
}

test("in the window, a plain outside link's click goes as open-link; the page's own links are left", () => {
  const { w, doc, posted } = page();
  expect(routeOutsideLinks(w, IN_WINDOW)).toBe(true);
  expect(click(doc, "https://example.com/form").defaultPrevented).toBe(true);
  expect(click(doc, "/file/a.pdf").defaultPrevented).toBe(false);
  // Taken by the page's own handler (a note's link, or a drag): nothing more.
  click(doc, "https://example.com/taken", { taken: true });
  // Not the main button.
  expect(click(doc, "https://example.com/middle", { button: 1 }).defaultPrevented).toBe(false);
  // A script's click is not the user's (Codex xhigh, finding 3).
  expect(click(doc, "https://example.com/script", { script: true }).defaultPrevented).toBe(false);
  expect(posted).toEqual([{ kind: "open-link", url: "https://example.com/form" }]);
});

test("in a browser, links are left to the browser", () => {
  const { w, doc, posted } = page();
  expect(routeOutsideLinks(w, SAFARI)).toBe(false);
  expect(click(doc, "https://example.com/").defaultPrevented).toBe(false);
  expect(posted).toEqual([]);
});

test("the web app asks for no alert, confirm, prompt, file input or media capture, which the window never answers (baseline, Dock step 3.2)", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const root = import.meta.dirname;
  const files = (readdirSync(root, { recursive: true }) as string[]).filter(
    (f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f),
  );
  const found: string[] = [];
  for (const f of files) {
    // Comments say what the code does not do; only code counts.
    const text = readFileSync(join(root, f), "utf8").replace(/\/\/.*$/gm, "");
    for (const [what, re] of [
      [
        "alert, confirm or prompt",
        /(?<![\w.])(alert|confirm|prompt)\((?!\):)|window\.(alert|confirm|prompt)\(/,
      ],
      ["file input", /type=["']file["']|\.type\s*=\s*["']file["']/],
      ["media capture", /getUserMedia|getDisplayMedia|geolocation\./],
    ] as const)
      if (re.test(text)) found.push(`${f}: ${what}`);
  }
  expect(found).toEqual([]);
});

test("in the window, a note opened in a new window is Pompom's own address, opened with window.open; in a browser nothing opens and the caller follows it in place (3.3)", () => {
  const { w, opened, posted } = page();
  expect(openInNewWindow("#/note/Plans/Garden.md?at=Beans", w, IN_WINDOW)).toBe(true);
  expect(opened).toEqual([
    ["https://pompom.localhost:4747/#/note/Plans/Garden.md?at=Beans", "_blank", "noopener"],
  ]);
  expect(posted).toEqual([]);
  // Never another origin, whatever the caller gives.
  expect(openInNewWindow("https://example.com/#/note/A.md", w, IN_WINDOW)).toBe(false);
  expect(opened).toHaveLength(1);
  for (const o of [
    { ua: SAFARI },
    { ua: IN_WINDOW, inner: true },
    { ua: IN_WINDOW, handler: false },
  ]) {
    const p = page({
      ...(o.inner ? { inner: true } : {}),
      ...(o.handler === false ? { handler: false } : {}),
    });
    expect(openInNewWindow("#/note/A.md", p.w, o.ua)).toBe(false);
    expect(p.opened).toEqual([]);
  }
});

test("the page names its note to the window for its title, the path only, and only in the window (3.3)", () => {
  const { w, posted } = page();
  expect(tellWindowTitle("Plans/Garden.md", w, IN_WINDOW)).toBe(true);
  expect(tellWindowTitle("", w, IN_WINDOW)).toBe(true);
  expect(posted).toEqual([
    { kind: "title", path: "Plans/Garden.md" },
    { kind: "title", path: "" },
  ]);
  const b = page();
  expect(tellWindowTitle("Plans/Garden.md", b.w, SAFARI)).toBe(false);
  expect(b.posted).toEqual([]);
});

test("in the window, a page signed out tells the window once; in a browser it listens to nothing (3.9)", () => {
  const listeners: (() => void)[] = [];
  const on = (l: () => void) => {
    listeners.push(l);
    return () => {};
  };
  const { w, posted } = page();
  expect(reportSignedOut(on, w, IN_WINDOW)).toBe(true);
  expect(posted).toEqual([]);
  for (const l of listeners) l();
  for (const l of listeners) l();
  expect(posted).toEqual([{ kind: "signed-out" }]);
  const tab = page();
  const before = listeners.length;
  expect(reportSignedOut(on, tab.w, SAFARI)).toBe(false);
  expect(listeners).toHaveLength(before);
  const inner = page({ inner: true });
  expect(reportSignedOut(on, inner.w, IN_WINDOW)).toBe(false);
});
