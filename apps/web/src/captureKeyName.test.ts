import { describe, expect, it } from "vitest";
import { parseKey } from "../../../packages/core/src/capture/screen/key.ts";
import { captureKeyName, onlyModifier } from "./captureKeyName.ts";

const press = (code: string, mods: string[] = []) =>
  captureKeyName({
    code,
    metaKey: mods.includes("Cmd"),
    ctrlKey: mods.includes("Ctrl"),
    altKey: mods.includes("Option"),
    shiftKey: mods.includes("Shift"),
  });

describe("the keys pressed in Settings for capturing the screen", () => {
  it("are written as capture key takes them, by the key's place on the keyboard", () => {
    expect(press("Digit8", ["Shift", "Cmd"])).toBe("Cmd-Shift-8");
    expect(press("KeyS", ["Option", "Ctrl"])).toBe("Ctrl-Option-S");
    expect(press("F13", ["Cmd", "Ctrl", "Option", "Shift"])).toBe("Cmd-Ctrl-Option-Shift-F13");
    for (const name of ["Cmd-Shift-8", "Ctrl-Option-S", "Cmd-Ctrl-Option-Shift-F13"])
      expect(parseKey(name)).toMatchObject({ name });
  });

  it("are nothing yet while only modifiers are down, or for a key Pompom cannot hold", () => {
    expect(press("ShiftLeft", ["Shift"])).toBeUndefined();
    expect(press("ArrowUp", ["Cmd", "Shift"])).toBeUndefined();
    expect(press("F21", ["Cmd", "Shift"])).toBeUndefined();
    const down = (code: string) =>
      onlyModifier({ code, metaKey: true, ctrlKey: false, altKey: false, shiftKey: true });
    expect(["ShiftLeft", "MetaRight", "AltLeft", "ControlLeft"].every(down)).toBe(true);
    expect(["ArrowUp", "F21", "KeyS", "Backslash"].some(down)).toBe(false);
  });
});
