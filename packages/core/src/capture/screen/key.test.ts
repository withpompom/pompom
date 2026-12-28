import { describe, expect, it } from "vitest";
import { DEFAULT_KEY, KEY_WORDS, parseKey } from "./key.ts";

describe("Pompom's key for capturing the screen (capture-step5-plan, C.2)", () => {
  it("reads the default as Carbon's numbers: Cmd-Shift-7", () => {
    expect(parseKey(DEFAULT_KEY)).toEqual({ name: "Cmd-Shift-7", code: 26, mods: 256 | 512 });
  });

  it("takes a key however it is typed, and writes it one way", () => {
    for (const typed of [
      "cmd-shift-7",
      "⌘⇧7",
      "Command Shift 7",
      "shift+cmd+7",
      " Cmd - Shift - 7 ",
    ])
      expect(parseKey(typed)).toMatchObject({ name: "Cmd-Shift-7" });
    expect(parseKey("ctrl option f19")).toEqual({
      name: "Ctrl-Option-F19",
      code: 80,
      mods: 4096 | 2048,
    });
    expect(parseKey("cmd-ctrl-s")).toMatchObject({ name: "Cmd-Ctrl-S", code: 1 });
  });

  it("refuses a key people type: one modifier, or none of Cmd and Ctrl", () => {
    for (const typed of ["7", "cmd-7", "shift-7", "option-shift-7"])
      expect(parseKey(typed)).toHaveProperty("refused");
  });

  it("refuses macOS's own screenshot keys, with Ctrl too", () => {
    for (const k of ["3", "4", "5"]) {
      expect(parseKey(`cmd-shift-${k}`)).toEqual({
        refused: `Cmd-Shift-${k} is macOS's own screenshot key.`,
      });
      expect(parseKey(`cmd-ctrl-shift-${k}`)).toHaveProperty("refused");
    }
    // Shottr's Cmd-Shift-2 is not macOS's: it may be chosen, Settings says a clash cannot be seen.
    expect(parseKey("cmd-shift-2")).toMatchObject({ name: "Cmd-Shift-2" });
  });

  it("refuses what is not a key or a modifier, saying which", () => {
    expect(parseKey("cmd-shift-é")).toHaveProperty("refused");
    expect(parseKey("hyper-shift-7")).toEqual({
      refused: "hyper is not a modifier: use Cmd, Ctrl, Option and Shift.",
    });
    expect(parseKey("")).toHaveProperty("refused");
  });
});

describe("Settings' words for the key", () => {
  it("names only ways to capture that 0.1 has: no Dock menu while the Dock app is off (first-hour review, 4 Dec 2026)", () => {
    expect(KEY_WORDS.off).not.toMatch(/Dock/);
    expect(KEY_WORDS.off).toContain("Settings, Captures");
    expect(KEY_WORDS.off).toContain("pompom capture screen");
  });
});
