import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseAst } from "vite";
import { describe, expect, test } from "vitest";
import { parseRoute } from "./route.ts";
import {
  DOUBLE_PRESS_MS,
  giveBackOf,
  heardServed,
  mayLoadFor,
  moveCounts,
  startTargets,
} from "./staleMove.ts";
import { MOVE_SITES } from "./staleMoveSites.ts";

const TODAY = "2026-12-01";
const counts = (from: string, to: string) => moveCounts(parseRoute(from), parseRoute(to), TODAY);

describe("which moves load afresh (docs/stale-page-plan.md, 2)", () => {
  test("another kind of screen, another note, day, folder, grant or file count", () => {
    expect(counts("#/note/A.md", "#/note/B.md")).toBe(true);
    expect(counts("#/note/A.md", "#/graph")).toBe(true);
    expect(counts("#/note/A.md", "#/settings")).toBe(true);
    expect(counts("#/note/A.md", "#/new")).toBe(true);
    expect(counts("#/note/A.md", "#/")).toBe(true);
    expect(counts("#/", "#/day/2026-11-30")).toBe(true);
    expect(counts("#/folder/a", "#/folder/b")).toBe(true);
    expect(counts("#/opened/g1/a.md", "#/opened/g1/b.md")).toBe(true);
    expect(counts("#/opened/g1/a.md", "#/opened/g2/a.md")).toBe(true);
    expect(counts("#/graph", "#/search?q=x")).toBe(true);
  });

  test("what changes in place never counts: a place, highlights, a picture, a row, words, a peek, q, the Graph's note, Settings' row", () => {
    expect(counts("#/note/A.md", "#/note/A.md?at=h-intro")).toBe(false);
    expect(counts("#/note/A.md", "#/note/A.md?hl=word&hl=other")).toBe(false);
    expect(counts("#/note/A.md", "#/note/A.md?pic=x.png")).toBe(false);
    expect(counts("#/note/A.md", "#/note/A.md?peek=B.md&words=some")).toBe(false);
    expect(counts("#/", "#/?peek=B.md")).toBe(false);
    expect(counts("#/search?q=a", "#/search?q=ab")).toBe(false);
    expect(counts("#/opened/g1?q=a", "#/opened/g1?q=b")).toBe(false);
    expect(counts("#/graph", "#/graph?note=A.md")).toBe(false);
    expect(counts("#/graph?note=A.md", "#/graph?note=B.md")).toBe(false);
    expect(counts("#/settings", "#/settings/api-key")).toBe(false);
  });

  test("Today and the page of today's date are the same screen", () => {
    expect(counts("#/", `#/day/${TODAY}`)).toBe(false);
    expect(counts(`#/day/${TODAY}`, "#/")).toBe(false);
    expect(counts("#/", "#/day/2026-11-30")).toBe(true);
  });

  test("two spellings of the same note (case, Unicode form) are the same screen, as takeReloaded compares them", () => {
    expect(counts("#/note/Caf%C3%A9.md", "#/note/cafe%CC%81.md")).toBe(false);
    expect(counts("#/note/Notes/A.md", "#/note/notes/a.md")).toBe(false);
  });
});

describe("one load per version (docs/stale-page-plan.md, 8)", () => {
  test("a page started fresh loads for a known target, or an unknown one", () => {
    expect(mayLoadFor({})).toBe(true);
    expect(mayLoadFor({ target: "/assets/index-b.js" })).toBe(true);
  });

  test("a page started from a reload and still behind the entry it loaded for marks it tried, and never loads on a move for it again", () => {
    let t = startTargets({ target: "/assets/index-b.js" });
    // Until the first check reads where it started from, no move loads.
    expect(mayLoadFor(t)).toBe(false);
    t = heardServed(t, "/assets/index-b.js", "/assets/index-a.js");
    expect(t.tried).toBe("/assets/index-b.js");
    expect(mayLoadFor(t)).toBe(false);
    // A newer entry starts the rule again.
    t = heardServed(t, "/assets/index-c.js", "/assets/index-a.js");
    expect(mayLoadFor(t)).toBe(true);
  });

  test("an unknown target is resolved by the first check", () => {
    let t = startTargets({ target: "unknown" });
    t = heardServed(t, "/assets/index-b.js", "/assets/index-a.js");
    expect(t.tried).toBe("/assets/index-b.js");
    expect(mayLoadFor(t)).toBe(false);
  });

  test("a page that loaded onto the served build is not behind; its entry is tried, so a reason that stands (a protocol) never loads every move, and a newer build still does", () => {
    let t = startTargets({ target: "/assets/index-b.js" });
    t = heardServed(t, "/assets/index-b.js", "/assets/index-b.js");
    expect(t.target).toBeUndefined();
    expect(t.tried).toBe("/assets/index-b.js");
    expect(mayLoadFor(t)).toBe(false);
    t = heardServed(t, "/assets/index-c.js", "/assets/index-b.js");
    expect(mayLoadFor(t)).toBe(true);
  });

  test("a protocol change with the same build: the load for an unknown target marks the page's own entry tried, never a load on every move (Codex review)", () => {
    // Loaded for a protocol heard before any check: the served entry is the page's own after.
    let t = startTargets({ target: "unknown" });
    t = heardServed(t, "/assets/index-a.js", "/assets/index-a.js");
    expect(t.target).toBeUndefined();
    expect(mayLoadFor(t)).toBe(false);
    // Later checks change nothing while the same entry is served.
    t = heardServed(t, "/assets/index-a.js", "/assets/index-a.js");
    expect(mayLoadFor(t)).toBe(false);
    // A newer build served later: a new target, loaded for.
    t = heardServed(t, "/assets/index-b.js", "/assets/index-a.js");
    expect(mayLoadFor(t)).toBe(true);
  });

  test("the tried entry survives a reload at rest: carried in every record of the tab", () => {
    let t = startTargets({ target: "/assets/index-b.js", tried: "/assets/index-b.js" });
    t = heardServed(t, "/assets/index-b.js", "/assets/index-a.js");
    expect(t.tried).toBe("/assets/index-b.js");
    expect(mayLoadFor(t)).toBe(false);
    // With something tried and the target not known yet (a restart heard first), no move loads.
    expect(mayLoadFor({ tried: "/assets/index-b.js" })).toBe(false);
  });
});

describe("the user's next act after a move-load started (docs/stale-page-plan.md, 7)", () => {
  test("writing on drops the move: a key, a paste, any input, a composition, a press in the note left", () => {
    expect(giveBackOf({ type: "keydown", key: "a", code: "KeyA" })).toBe("drop");
    expect(giveBackOf({ type: "paste" })).toBe("drop");
    expect(giveBackOf({ type: "beforeinput" })).toBe("drop");
    expect(giveBackOf({ type: "compositionstart" })).toBe("drop");
    expect(giveBackOf({ type: "pointerdown", inNote: true })).toBe("drop");
  });

  test("a press elsewhere, or the tab shown again, draws the new screen in place", () => {
    expect(giveBackOf({ type: "pointerdown", inNote: false })).toBe("in place");
    expect(giveBackOf({ type: "visibilitychange", shown: true })).toBe("in place");
    expect(giveBackOf({ type: "visibilitychange", shown: false })).toBe("ignore");
  });

  test("a repeat, the starting key still held, a modifier alone and a double-click's second press give nothing back", () => {
    expect(giveBackOf({ type: "keydown", key: "Enter", code: "Enter", repeat: true })).toBe(
      "ignore",
    );
    expect(giveBackOf({ type: "keydown", key: "Enter", code: "Enter", heldSinceStart: true })).toBe(
      "ignore",
    );
    for (const key of ["Shift", "Meta", "Control", "Alt", "CapsLock"])
      expect(giveBackOf({ type: "keydown", key, code: `${key}Left` })).toBe("ignore");
    expect(
      giveBackOf({ type: "pointerdown", sameLink: true, sinceLastPress: DOUBLE_PRESS_MS - 50 }),
    ).toBe("ignore");
    // Only the same link, and only within the double-click's time.
    expect(
      giveBackOf({ type: "pointerdown", sameLink: true, sinceLastPress: DOUBLE_PRESS_MS + 50 }),
    ).toBe("in place");
    expect(
      giveBackOf({ type: "pointerdown", sameLink: false, sinceLastPress: 50, inNote: false }),
    ).toBe("in place");
  });
});

// The call-site audit (docs/stale-page-plan.md, 3): every place in the page's code that changes the
// address is either a move the user makes (listed in staleMoveSites.ts, by file and function) or
// marked in place in its own function (moveInPlace, leaveTo's `inPlace`, or a handover that marks it: writeIn, notePut,
// noteCaptureAdd). Read with a real parser (oxc, through Vite; TypeScript 7 has no JavaScript API),
// never a text search, so a new way of moving has to be decided.

type Node = { type: string; start: number; end: number; [k: string]: unknown };
/** The calls that mark the change that follows as made in place. */
const IN_PLACE_CALLS = new Set([
  "moveInPlace",
  "nextMoveInPlace",
  "writeIn",
  "notePut",
  "noteCaptureAdd",
]);
/** Route helpers: an address made with one, outside a link the user clicks, is a site too. */
const ROUTE_HELPERS = new Set([
  "noteHref",
  "notePageHref",
  "dayHref",
  "folderHref",
  "graphHref",
  "openedHref",
  "peekHref",
  "previewHref",
]);

const isMember = (n: unknown, obj: string | null, prop: string): boolean => {
  const m = n as Node | undefined;
  if (m?.type !== "MemberExpression") return false;
  const p = m.property as Node & { name?: string };
  if (p.type !== "Identifier" || p.name !== prop) return false;
  if (obj === null) return true;
  const o = m.object as Node & { name?: string };
  if (o.type === "Identifier") return o.name === obj;
  // window.location.hash, window.history.back
  return isMember(o, "window", obj);
};

/** The sites in one file, as "function kind" with a count, and how many were marked in place. */
export function auditSource(
  file: string,
  text: string,
): { sites: Record<string, number>; inPlace: number } {
  const ast = parseAst(
    text,
    { lang: file.endsWith(".tsx") ? "tsx" : "ts" },
    file,
  ) as unknown as Node;
  const sites: Record<string, number> = {};
  let inPlace = 0;
  // Each enclosing function: its name, and the start of each in-place call in it.
  const stack: { name: string; marks: number[] }[] = [{ name: "<top>", marks: [] }];
  const fnName = (n: Node, parent: Node | undefined): string | undefined => {
    const id = n.id as (Node & { name?: string }) | null | undefined;
    if (id?.name) return id.name;
    if (!parent) return undefined;
    const pid = (parent.id ?? parent.key) as (Node & { name?: string }) | undefined;
    if (
      (parent.type === "VariableDeclarator" ||
        parent.type === "Property" ||
        parent.type === "MethodDefinition" ||
        parent.type === "PropertyDefinition") &&
      pid?.name
    )
      return pid.name;
    return undefined;
  };
  const named = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]?.name !== "") return stack[i]?.name;
    return "<top>";
  };
  const add = (kind: string, at: number) => {
    // Marked in place: an in-place call earlier in the same function, or an enclosing one.
    if (stack.some((f) => f.marks.some((m) => m < at))) {
      inPlace++;
      return;
    }
    const key = `${named()} ${kind}`;
    sites[key] = (sites[key] ?? 0) + 1;
  };
  /** `leaveTo(…, { inPlace: true })`: marked by leaveTo itself, once the guard lets the page go. */
  const asksInPlace = (n: Node): boolean => {
    const how = (n.arguments as Node[])[1];
    return (
      how?.type === "ObjectExpression" &&
      (how.properties as Node[]).some(
        (p) =>
          (p.key as Node & { name?: string })?.name === "inPlace" &&
          (p.value as Node & { value?: unknown })?.value === true,
      )
    );
  };
  /** Whether a helper's call is already a counted site's own address. */
  const counted = (n: Node, parent?: Node, grand?: Node): boolean => {
    if (!parent) return false;
    if (parent.type === "AssignmentExpression" && parent.right === n)
      return isMember(parent.left, "location", "hash") || isMember(parent.left, null, "href");
    if (parent.type === "CallExpression") {
      const c = parent.callee as Node & { name?: string };
      if (c.type === "Identifier" && (c.name === "leaveTo" || c.name === "moveInPlace"))
        return true;
      return isMember(c, "location", "replace");
    }
    if (parent.type === "JSXExpressionContainer" && grand?.type === "JSXAttribute")
      return (grand.name as Node & { name?: string }).name === "href";
    return false;
  };
  const visit = (n: Node, parent?: Node, grand?: Node) => {
    const fn =
      n.type === "FunctionDeclaration" ||
      n.type === "FunctionExpression" ||
      n.type === "ArrowFunctionExpression";
    if (fn) stack.push({ name: fnName(n, parent) ?? "", marks: [] });
    // Marks first, by position, so a call before a site in the same function counts.
    if (n.type === "CallExpression") {
      const c = n.callee as Node & { name?: string };
      if (c.type === "Identifier" && c.name && IN_PLACE_CALLS.has(c.name))
        stack[stack.length - 1]?.marks.push(n.start);
      if (c.type === "Identifier" && c.name === "leaveTo") {
        if (asksInPlace(n)) inPlace++;
        else add("leaveTo", n.start);
      }
      for (const [obj, prop] of [
        ["location", "replace"],
        ["location", "assign"],
        ["history", "go"],
        ["history", "back"],
        ["history", "forward"],
        ["history", "pushState"],
        ["history", "replaceState"],
      ] as const)
        if (isMember(c, obj, prop)) add(`${obj}.${prop}`, n.start);
      // DOM href set by a call.
      const args = n.arguments as (Node & { value?: unknown })[];
      if (
        isMember(c, null, "setAttribute") &&
        args[0]?.type === "Literal" &&
        args[0].value === "href"
      )
        add("setAttribute href", n.start);
    }
    if (n.type === "AssignmentExpression") {
      const left = n.left as Node;
      if (isMember(left, "location", "hash")) add("location.hash =", n.start);
      else if (isMember(left, "location", "href")) add("location.href =", n.start);
      else if (isMember(left, null, "href")) add("href =", n.start);
    }
    if (n.type === "JSXAttribute") {
      const name = n.name as Node & { name?: string };
      const value = n.value as (Node & { value?: unknown }) | null;
      if (name.name === "href" && value) {
        if (
          value.type === "Literal" &&
          typeof value.value === "string" &&
          value.value.startsWith("#")
        )
          add('href="#', n.start);
        else if (value.type === "JSXExpressionContainer") add("href={…}", n.start);
      }
    }
    // A route helper's address that goes anywhere but a site counted above (kept, passed on to
    // another function that moves): a site of its own, so a new way of moving is seen.
    if (n.type === "CallExpression") {
      const c = n.callee as Node & { name?: string };
      if (
        c.type === "Identifier" &&
        c.name &&
        ROUTE_HELPERS.has(c.name) &&
        !counted(n, parent, grand)
      )
        add(`${c.name}()`, n.start);
    }
    for (const [k, v] of Object.entries(n)) {
      if (k === "start" || k === "end" || k === "type") continue;
      if (Array.isArray(v)) {
        for (const c of v)
          if (c && typeof c === "object" && typeof (c as Node).type === "string")
            visit(c as Node, n, parent);
      } else if (v && typeof v === "object" && typeof (v as Node).type === "string")
        visit(v as Node, n, parent);
    }
    if (fn) stack.pop();
  };
  visit(ast);
  return { sites, inPlace };
}

// A file path on every system: a URL's pathname is "/C:/…" on Windows.
const SRC = import.meta.dirname;
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts"))
      out.push(p);
  }
  return out;
}

describe("every way the page changes its address is decided: a move or in place (docs/stale-page-plan.md, 3)", () => {
  test("the audit fails on an unclassed change of address, and passes one marked in place", () => {
    const unclassed = auditSource(
      "fixture.tsx",
      `export function jump() { location.hash = "#/graph"; }
       export const Link = () => <a href={"#/x"}>x</a>;
       export function back() { history.back(); }
       export function go(el: HTMLAnchorElement) { el.href = "#/y"; el.setAttribute("href", "#/z"); }
       export function later(p: string) { keep(noteHref(p)); }`,
    );
    expect(unclassed.sites).toEqual({
      "jump location.hash =": 1,
      "Link href={…}": 1,
      "back history.back": 1,
      "go href =": 1,
      "go setAttribute href": 1,
      "later noteHref()": 1,
    });
    const marked = auditSource(
      "fixture.ts",
      `export function home() { moveInPlace("#/"); location.hash = "#/"; }
       export function made(p: string) { writeIn(p); location.hash = noteHref(p); }
       export function shown(p: string) { leaveTo(noteHref(p), { inPlace: true }); }`,
    );
    expect(marked.sites).toEqual({});
    expect(marked.inPlace).toBe(3);
    // Asked for with no mark, or with it off, it is the user's move.
    expect(
      auditSource(
        "fixture.ts",
        `export function go(p: string) { leaveTo(p); leaveTo(p, { inPlace: false }); }`,
      ).sites,
    ).toEqual({ "go leaveTo": 2 });
  });

  test("the page's code matches the decided list", () => {
    const found: Record<string, Record<string, number>> = {};
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).split("\\").join("/");
      const { sites } = auditSource(rel, readFileSync(file, "utf8"));
      if (Object.keys(sites).length) found[rel] = sites;
    }
    // Written out to decide from (POMPOM_MOVE_SITES=<file>), never by the suite itself.
    if (process.env.POMPOM_MOVE_SITES)
      writeFileSync(process.env.POMPOM_MOVE_SITES, `${JSON.stringify(found, null, 2)}\n`);
    // A new change of address, or one gone: decide it in staleMoveSites.ts (a move the user
    // makes), or mark it in place where it is (moveInPlace).
    expect(found).toEqual(MOVE_SITES);
  });
});
