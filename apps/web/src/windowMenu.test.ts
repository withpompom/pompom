// The Dock app's window menu (apps/open/main.swift, between "MAIN MENU BEGIN" and "END") against
// the page's own keys (pageKeys.ts): keys reach the page first in the window, so where both take a
// chord the page's wins, and each such chord is named here with what happens (docs/dock-step3-plan.md,
// 3.5). A new menu key the page also takes fails until it is named.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { PAGE_KEYS } from "./pageKeys.ts";

const swift = readFileSync(join(import.meta.dirname, "../../open/main.swift"), "utf8");
const table = swift.slice(swift.indexOf("// MAIN MENU BEGIN"), swift.indexOf("// MAIN MENU END"));
const rows = [
  ...table.matchAll(/MenuRow\("([^"]*)", "([^"]*)", "([^"]*)", "([^"]*)", "([^"]*)"\)/g),
].map(([, menu = "", title = "", key = "", mods = "", action = ""]) => ({
  menu,
  title,
  key,
  mods,
  action,
}));

/** A row's key as pageKeys writes chords: Mod for Cmd, then Ctrl, Alt, Shift, then the key. */
const chord = (key: string, mods: string) => {
  const m = new Set(mods.split("-"));
  const parts = ["Mod"];
  if (m.has("ctrl")) parts.push("Ctrl");
  if (m.has("alt")) parts.push("Alt");
  if (m.has("shift")) parts.push("Shift");
  return [...parts, key.length === 1 ? key.toUpperCase() : key].join("-");
};

/** pageKeys' chords, one each: "Mod-Alt-[ / ]" is Mod-Alt-[ and Mod-Alt-]. */
const pageChords = new Set(
  PAGE_KEYS.flatMap((k) => {
    const [first = "", ...more] = k.chord.split(" / ");
    const prefix = first.slice(0, first.lastIndexOf("-") + 1);
    return [first, ...more.map((m) => (m.includes("-") ? m : prefix + m))];
  }).filter((c) => c.startsWith("Mod-")),
);

test("the menu table is read whole, in macOS's order, with no Help menu", () => {
  expect(rows.length).toBeGreaterThan(20);
  expect([...new Set(rows.map((r) => r.menu))]).toEqual([
    "Pompom",
    "File",
    "Edit",
    "View",
    "Window",
  ]);
  const items = (menu: string) =>
    rows.filter((r) => r.menu === menu && r.title !== "-").map((r) => r.title);
  expect(items("Pompom")).toEqual(["About Pompom", "Hide Pompom", "Hide Others", "Quit Pompom"]);
  expect(items("File")).toEqual(["New Window", "Close Window", "Print…"]);
  expect(items("Edit")).toEqual([
    "Undo",
    "Redo",
    "Cut",
    "Copy",
    "Paste",
    "Paste and Match Style",
    "Select All",
  ]);
  expect(items("View")).toEqual([
    "Back",
    "Forward",
    "Actual Size",
    "Zoom In",
    "Zoom Out",
    "Enter Full Screen",
  ]);
  expect(items("Window")).toEqual(["Minimise", "Zoom", "Bring All to Front"]);
  // Every action has its selector in menuAction, so no row is dropped when the menu is built.
  for (const r of rows.filter((x) => x.title !== "-"))
    expect(swift, r.action).toContain(`case "${r.action}": return (`);
});

test("Undo and Redo run the page's own undo, never WebKit's undo: (rule 15)", () => {
  expect(swift).toMatch(
    /case "undo": return \(#selector\(PompomWindows\.pageUndo\(_:\)\), target\)/,
  );
  expect(swift).toMatch(
    /case "redo": return \(#selector\(PompomWindows\.pageRedo\(_:\)\), target\)/,
  );
  expect(swift).toContain("window.pompomUndo()");
  expect(swift).toContain("window.pompomRedo()");
  expect(swift).not.toMatch(/#selector\(\w+\.(undo|redo)\(_:\)\)/);
});

test("each chord both the menu and the page take is named, with what happens", () => {
  const both: Record<string, string> = {
    // The page's chords win: they reach the page first and it takes them.
    "Mod-Z":
      "the page's undo (the editor's, or at rest); the menu's Undo by the mouse runs the same",
    "Mod-Shift-Z": "the page's redo; the menu's Redo by the mouse runs the same",
    "Mod-P": "the command bar; Print is the menu's by the mouse, and the note's … menu",
    // The page leaves it to the browser's Back, which in the window is the menu's.
    "Mod-[": "Back: the page does not take it, so the menu's Back performs it",
  };
  const menuChords = rows.filter((r) => r.key !== "").map((r) => chord(r.key, r.mods));
  expect(menuChords.filter((c) => pageChords.has(c)).sort()).toEqual(Object.keys(both).sort());
});
