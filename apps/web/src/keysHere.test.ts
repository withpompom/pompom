import { describe, expect, test } from "vitest";
import { addTaskKeyShown, keysHere, macKeys } from "./keysHere.ts";

describe("keysHere: key names as this computer prints them", () => {
  test("a Mac keeps Cmd and Option; Windows and Linux say Ctrl and Alt", () => {
    expect(keysHere("Cmd K", true)).toBe("Cmd K");
    expect(keysHere("Cmd K", false)).toBe("Ctrl K");
    expect(keysHere("Show replace (Cmd-Option-F)", false)).toBe("Show replace (Ctrl-Alt-F)");
    expect(keysHere("Shift-Cmd-Enter", false)).toBe("Shift-Ctrl-Enter");
    // Only whole key names: words that hold the letters stay.
    expect(keysHere("Options and Cmdlets, Cmd-Z", false)).toBe("Options and Cmdlets, Ctrl-Z");
  });
  test("Add task names Ctrl-T on a Mac only: elsewhere the browser opens a tab with it", () => {
    expect(addTaskKeyShown(macKeys("MacIntel"))).toBe(true);
    for (const p of ["Win32", "Linux x86_64"]) expect(addTaskKeyShown(macKeys(p))).toBe(false);
  });
  test("which systems name keys the Mac way", () => {
    for (const p of ["MacIntel", "iPhone", "iPad"]) expect(macKeys(p)).toBe(true);
    for (const p of ["Win32", "Linux x86_64", ""]) expect(macKeys(p)).toBe(false);
  });
});
