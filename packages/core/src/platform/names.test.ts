import { describe, expect, it } from "vitest";
import { hereFromBrowser, hereOf, namesFor } from "./names.ts";

describe("one set of names per system (step 4, part 5)", () => {
  it("tells the systems apart by Node's name and by the browser's", () => {
    expect([hereOf("darwin"), hereOf("linux"), hereOf("win32")]).toEqual([
      "mac",
      "linux",
      "windows",
    ]);
    expect(hereFromBrowser("MacIntel")).toBe("mac");
    expect(hereFromBrowser("Win32")).toBe("windows");
    expect(hereFromBrowser("Linux x86_64")).toBe("linux");
    expect(hereFromBrowser("Linux aarch64")).toBe("linux");
  });

  it("names the file manager, Show in, the key and the open row on each", () => {
    expect(namesFor("mac")).toMatchObject({
      fileManager: "Finder",
      showIn: "Show in Finder",
      mod: "Cmd",
      openRow: "Open a file or folder…",
      terminal: "Terminal",
    });
    // Linux: "folder", true of Files, Dolphin and Thunar alike.
    expect(namesFor("linux")).toMatchObject({
      fileManager: "your file manager",
      showIn: "Show in folder",
      mod: "Ctrl",
      openRow: "Open a file…",
    });
    expect(namesFor("windows")).toMatchObject({
      fileManager: "File Explorer",
      showIn: "Show in File Explorer",
      mod: "Ctrl",
    });
  });

  it("says Finder and macOS only on a Mac", () => {
    for (const here of ["linux", "windows"] as const)
      for (const words of Object.values(namesFor(here)))
        expect(words, `${here}: ${words}`).not.toMatch(/Finder|macOS|Get Info|Cmd/);
    expect(namesFor("linux").chooseApp).toMatch(/Open With/);
  });
});
