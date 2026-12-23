// The Graph's column: no Contents tab (29 November 2026), so its narrowest width is the
// Note's; a Contents remembered there reads as the Graph's own tab, and its key does nothing.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("innerWidth", 390);
});
afterEach(() => vi.unstubAllGlobals());

test("on the Graph at 390 px the column keeps the narrowest width, as on the Note", async () => {
  const m = await import("./leftColumn.ts");
  m.setWidth(m.MIN_WIDTH);
  m.setPlace("graph");
  expect(m.leftNow().width).toBe(m.MIN_WIDTH);
  m.setWidth(100);
  expect(m.leftNow().width).toBe(m.MIN_WIDTH);
  m.setPlace("page");
  expect(m.leftNow().width).toBe(m.MIN_WIDTH);
});

test("the Graph has no Contents: a stored one reads as its own tab, and neither a click nor Cmd-' shows it", async () => {
  const store = new Map<string, string>([
    ["pompom.left.graph.tab", "contents"],
    ["pompom.left.desk-first", "1"],
  ]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal("location", { hash: "#/graph" });
  const m = await import("./leftColumn.ts");
  m.setAtHandPiece(true);
  expect(m.tabOf()).toBe("map");
  m.setTab("files");
  m.setTab("contents");
  expect(m.tabOf()).toBe("files");
  expect(store.get("pompom.left.graph.tab")).toBe("files");
  expect(m.pressTabKey("contents", null)).toBe("none");
  expect(m.tabOf()).toBe("files");
  // The Note keeps its Contents.
  m.setPlace("page");
  m.setTab("contents");
  expect(m.tabOf()).toBe("contents");
});

// Desk first in the left column (17 November 2026: "a"): someone who never chose a tab opens on
// Desk, and Cmd-\ lands on Desk, then Files, then Desk again; with Desk's piece off, Files alone.
test("Desk first: the tab never chosen is Desk, and Cmd-\\ goes Desk, Files, Desk", async () => {
  const m = await import("./leftColumn.ts");
  m.setAtHandPiece(true);
  expect(m.tabOf()).toBe("at-hand");
  // The column closed: the key shows Desk.
  m.setOpen(false);
  m.pressTabKey("files", null);
  expect(m.isOpen()).toBe(true);
  expect(m.tabOf()).toBe("at-hand");
  // With the focus in the column on Desk (even an empty Desk holding the column's own focus): Files.
  m.pressTabKey("files", "column");
  expect(m.tabOf()).toBe("files");
  // From Files' tree: back to Desk.
  m.pressTabKey("files", "files");
  expect(m.tabOf()).toBe("at-hand");
  // From the editor with Files showing: Files, the focus going into its tree.
  m.setTab("files");
  m.pressTabKey("files", null);
  expect(m.tabOf()).toBe("files");
  // From Contents: Desk.
  m.setTab("contents");
  m.pressTabKey("files", "column");
  expect(m.tabOf()).toBe("at-hand");
  // Desk's piece off: Files first and the key is Files' alone.
  m.setAtHandPiece(false);
  expect(m.tabOf()).toBe("files");
  m.setTab("contents");
  m.pressTabKey("files", "column");
  expect(m.tabOf()).toBe("files");
});

// Desk first, once (17 November 2026: "b"): someone with Files remembered opens on Desk on the
// first load after the update; from the next load their remembered tab stays.
test("Desk first, once: a remembered Files gives way to Desk on the first load only", async () => {
  const store = new Map<string, string>([["pompom.left.tab", "files"]]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  let m = await import("./leftColumn.ts");
  m.setAtHandPiece(true);
  expect(m.tabOf()).toBe("at-hand");
  // Nothing chosen: the next load is still on Desk.
  vi.resetModules();
  m = await import("./leftColumn.ts");
  m.setAtHandPiece(true);
  expect(m.tabOf()).toBe("at-hand");
  // Files chosen again, then the next load: Files stays.
  m.showTab("files");
  vi.resetModules();
  m = await import("./leftColumn.ts");
  m.setAtHandPiece(true);
  expect(m.tabOf()).toBe("files");
});
