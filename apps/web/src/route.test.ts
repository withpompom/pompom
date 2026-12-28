import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closePreview,
  dayHref,
  firstReturned,
  markShown,
  nameNotOpened,
  noteHref,
  notePageHref,
  noteStillOpening,
  noteWords,
  openedFolderHref,
  openedHref,
  openNotePath,
  parseRoute,
  peekHref,
  previewHref,
  withoutPreview,
} from "./route.ts";

describe("the open note's path, for the bar's Move (12 December 2026)", () => {
  it("is the address's path, and nothing while the address is only a name", () => {
    expect(openNotePath("#/note/Work/Meeting.md?at=L3")).toBe("Work/Meeting.md");
    expect(openNotePath("#/note/Meeting")).toBeUndefined();
    expect(openNotePath("#/search?q=Meeting.md")).toBeUndefined();
  });
  it("is still to come while a note opens by its name, until the page says it could not", () => {
    expect(noteStillOpening("#/note/Meeting?at=L3")).toBe(true);
    for (const there of ["#/note/Work/Meeting.md", "#/", "#/search?q=Meeting", "#/graph"])
      expect(noteStillOpening(there)).toBe(false);
    nameNotOpened("Meeting");
    expect(noteStillOpening("#/note/Meeting")).toBe(false);
    expect(noteStillOpening("#/note/Other")).toBe(true);
    // Another page leaving takes back only its own name.
    nameNotOpened(undefined, "Other");
    expect(noteStillOpening("#/note/Meeting")).toBe(false);
    nameNotOpened(undefined, "Meeting");
    expect(noteStillOpening("#/note/Meeting")).toBe(true);
  });
});

describe("a daily note opens as its day (20 October 2026)", () => {
  it("links to it as its day, today as Today, a place in it or a search's words too", () => {
    expect(noteHref("Daily/2031-07-07.md")).toBe("#/day/2031-07-07");
    const now = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
    expect(noteHref(`Daily/${today}.md`)).toBe("#/");
    expect(dayHref(today)).toBe("#/");
    // 6 November 2026: a search result in a daily note opened the plain note page, titled
    // "2026-11-05"; it opens on its day, at the place, with the words shown.
    expect(noteHref("Daily/2031-07-07.md", "L3")).toBe("#/day/2031-07-07?at=L3");
    expect(noteHref("Daily/2031-07-07.md", undefined, ["vet", "cat food"])).toBe(
      "#/day/2031-07-07?hl=vet&hl=cat+food",
    );
    expect(noteHref(`Daily/${today}.md`, "Plans")).toBe("#/?at=Plans");
    // Not a daily note: the note page, as before.
    expect(noteHref("Daily/2031/notes.md")).toBe("#/note/Daily/2031/notes.md");
    expect(noteHref("Plans.md")).toBe("#/note/Plans.md");
  });
  it("reads the place and the words back on the day and on Today", () => {
    expect(parseRoute("#/day/2031-07-07?at=L3&hl=vet&hl=cat+food")).toEqual({
      screen: "day",
      date: "2031-07-07",
      at: "L3",
      hl: ["vet", "cat food"],
    });
    expect(parseRoute("#/?hl=vet")).toEqual({ screen: "home", hl: ["vet"] });
    expect(parseRoute("#/day/2031-07-07")).toEqual({ screen: "day", date: "2031-07-07" });
    expect(parseRoute("#/")).toEqual({ screen: "home" });
    expect(parseRoute("")).toEqual({ screen: "home" });
    // An unknown address is Today, carrying nothing.
    expect(parseRoute("#/nowhere?hl=vet")).toEqual({ screen: "home" });
  });
  it("carries an Ask citation's words with a peek, and only with one (part B)", () => {
    expect(parseRoute(peekHref("Plans.md", "Tea/Water.md", "about 180 ppm & more"))).toEqual({
      screen: "note",
      path: "Plans.md",
      peek: "Tea/Water.md",
      words: "about 180 ppm & more",
    });
    expect(parseRoute("#/note/Plans.md?words=tea")).toEqual({ screen: "note", path: "Plans.md" });
    const long = parseRoute(`#/note/A.md?peek=B.md&words=${"x".repeat(500)}`);
    expect(long.screen === "note" && long.words?.length).toBe(300);
    // Never cut inside a character.
    const wide = parseRoute(peekHref("A.md", "B.md", `${"x".repeat(299)}𠮷𠮷`));
    expect(wide.screen === "note" && wide.words).toBe(`${"x".repeat(299)}𠮷`);
  });

  it("keeps the note page's own address for a peek over it or a note followed through a move", () => {
    expect(notePageHref("Daily/2031-07-07.md")).toBe("#/note/Daily/2031-07-07.md");
    expect(parseRoute(`${notePageHref("Daily/2031-07-07.md")}?peek=Plans.md`)).toEqual({
      screen: "note",
      path: "Daily/2031-07-07.md",
      peek: "Plans.md",
    });
  });
  it("keeps a daily note's own address on the note page, for what must stay there", () => {
    expect(parseRoute("#/note/Daily/2031-07-07.md")).toEqual({
      screen: "note",
      path: "Daily/2031-07-07.md",
    });
  });
});

describe("an opened file's address (markdown-reader-plan)", () => {
  it("names the grant and the file inside it, never a real path", () => {
    const href = openedHref("aaaaaaaaaaaa", "docs/My Guide.md", "Setup");
    expect(href).toBe("#/opened/aaaaaaaaaaaa/docs/My%20Guide.md?at=Setup");
    expect(parseRoute(href)).toEqual({
      screen: "opened",
      grant: "aaaaaaaaaaaa",
      file: "docs/My Guide.md",
      at: "Setup",
    });
    expect(parseRoute("#/opened/aaaaaaaaaaaa")).toEqual({
      screen: "opened",
      grant: "aaaaaaaaaaaa",
      file: "",
    });
    expect(parseRoute("#/opened/aaaaaaaaaaaa?q=%23tag")).toEqual({
      screen: "opened",
      grant: "aaaaaaaaaaaa",
      file: "",
      q: "#tag",
    });
    expect(parseRoute("#/opened/aaaaaaaaaaaa/%E0%A4%A")).toEqual({ screen: "home" });
  });

  it("a folder below the grant's own has an address of its own, ending in a slash (outside files, step 0)", () => {
    const href = openedFolderHref("aaaaaaaaaaaa", "docs/机器 人");
    expect(href).toBe("#/opened/aaaaaaaaaaaa/docs/%E6%9C%BA%E5%99%A8%20%E4%BA%BA/");
    expect(parseRoute(href)).toEqual({
      screen: "opened",
      grant: "aaaaaaaaaaaa",
      file: "",
      folder: "docs/机器 人",
    });
    // An encoded slash is decoded into the names sent; the server refuses their `..` (reach.ts).
    expect(parseRoute("#/opened/aaaaaaaaaaaa/a%2F..%2Fb/")).toMatchObject({ folder: "a/../b" });
    expect(openedFolderHref("aaaaaaaaaaaa", "")).toBe("#/opened/aaaaaaaaaaaa");
  });
});

describe("New note's address (Dock step 5.3)", () => {
  it("is a screen of its own, never Today", () => {
    expect(parseRoute("#/new")).toEqual({ screen: "new" });
    expect(parseRoute("#/new/x").screen).toBe("home");
  });
});

// Desk's consistency sweep (22 November 2026): Ask, Capture and Copy for another AI named a daily
// note by its file name ("Put in 2026-11-21"); a sentence names it as the day it is.
describe("a note as a sentence names it", () => {
  it("today's note, another day's by its day, any other note by its name", () => {
    const now = new Date(2026, 10, 21, 23, 30);
    expect(noteWords("Daily/2026-11-21.md", now)).toBe("today's note");
    expect(noteWords("Daily/2026-11-20.md", now)).toBe("Fri 20 Nov's note");
    expect(noteWords("Daily/2025-03-14.md", now)).toBe("Fri 14 Mar 2025's note");
    expect(noteWords("Projects/Gripper.md", now)).toBe("Gripper");
    expect(noteWords("Daily/2026-02-31.md", now)).toBe("2026-02-31");
    expect(noteWords("Notes/2026-11-21.md", now)).toBe("2026-11-21");
  });
});

describe("the place first drawn", () => {
  it("is come back to when Back came before the first drawing, as its mark says", () => {
    // Started on the place marked 7; drawn on 6, already marked: Back.
    expect(firstReturned(false, 7, { id: 6, back: true })).toBe(true);
    // Drawn where the page started, marked by the page before a load: as the record says.
    expect(firstReturned(false, 7, { id: 7, back: true })).toBe(false);
    expect(firstReturned(true, 7, { id: 7, back: true })).toBe(true);
  });
  it("is new when a new place was followed to meanwhile, or the page is fresh", () => {
    expect(firstReturned(true, 7, { id: 8, back: false })).toBe(false);
    expect(firstReturned(false, undefined, { id: 1, back: false })).toBe(false);
    // Left by Back to a place that had no mark: as the record says.
    expect(firstReturned(true, undefined, { id: 1, back: false })).toBe(true);
  });
});

describe("a preview beside Today and a day's page (17 December 2026)", () => {
  it("keeps the page, and carries an Ask citation's words and row to light", () => {
    const go = (to: string, hash: string, cite = {}) =>
      parseRoute(previewHref(to, hash, false, cite) as string);
    expect(go("Tea/Water.md", "#/")).toEqual({ screen: "home", peek: "Tea/Water.md" });
    expect(go("Tea.md", "#/day/2031-07-07", { words: "about 180 ppm & more" })).toEqual({
      screen: "day",
      date: "2031-07-07",
      peek: "Tea.md",
      words: "about 180 ppm & more",
    });
    // Words without a preview light nothing; the last preview's do not stay for the next.
    expect(parseRoute("#/?words=tea")).toEqual({ screen: "home" });
    expect(go("Tea.md", "#/?peek=Pear.md&words=old")).toEqual({ screen: "home", peek: "Tea.md" });
    // Nor does its row, which would be read in the next note's tables.
    expect(go("Tea.md", "#/?peek=Pear.md&row=12-15%3B1%3APrice")).toEqual({
      screen: "home",
      peek: "Tea.md",
    });
    const row = "12-15;1:Price";
    expect(go("Tea.md", "#/?peek=Pear.md", { row })).toEqual({
      screen: "home",
      peek: "Tea.md",
      row,
    });
    expect(previewHref("Tea.md", "#/note/A.md?peek=Pear.md&row=x")).toBe("#/note/A.md?peek=Tea.md");
    expect(go("Tea.md", "#/note/A.md?at=L3", { words: "new" })).toEqual({
      screen: "note",
      path: "A.md",
      at: "L3",
      peek: "Tea.md",
      words: "new",
    });
  });

  it("closed, leaves the page at its own place and marks", () => {
    expect(withoutPreview("#/note/A.md?at=L80&hl=tea&peek=B.md&words=x&row=y")).toBe(
      "#/note/A.md?at=L80&hl=tea",
    );
    expect(withoutPreview("#/?peek=B.md")).toBe("#/");
    expect(withoutPreview("")).toBe("#/");
  });

  it("offers none for the day's own note, the note open, or where no preview can show", () => {
    expect(previewHref("Daily/2031-07-07.md", "#/day/2031-07-07")).toBeUndefined();
    expect(previewHref("Daily/2031-07-08.md", "#/day/2031-07-07")).toBeDefined();
    const now = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
    expect(previewHref(`Daily/${today}.md`, "#/")).toBeUndefined();
    expect(previewHref("A.md", "#/note/A.md")).toBeUndefined();
    for (const hash of ["#/graph", "#/settings", "#/search?q=tea", "#/folder"])
      expect(previewHref("A.md", hash), hash).toBeUndefined();
  });
});

describe("a preview's own page (an outside review, 18 December 2026)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("a preview asked for from the old /live/ address of a note shows beside it", () => {
    const href = previewHref("B.md", "#/live/Work/A.md") as string;
    expect(parseRoute(href)).toEqual({ screen: "note", path: "Work/A.md", peek: "B.md" });
  });

  it("closing it leaves the address alone while another page is on its way", () => {
    const replace = vi.fn();
    vi.stubGlobal("location", { hash: "#/note/A.md?peek=P.md", replace });
    markShown("#/note/B.md?peek=Q.md");
    closePreview();
    expect(replace).not.toHaveBeenCalled();
    markShown("#/note/A.md?peek=P.md");
    closePreview();
    expect(replace).toHaveBeenCalledWith("#/note/A.md");
  });
});
