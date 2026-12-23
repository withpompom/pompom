import { describe, expect, test } from "vitest";
import { isOpenKey, type KeyParts, openKeyName } from "./openKey.ts";

const k = (o: Partial<KeyParts>): KeyParts => ({
  key: "o",
  code: "KeyO",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...o,
});

describe("the keys for Open a file or folder", () => {
  test("Cmd-O and Cmd-Option-O on a Mac, Option's ø read by its letter, else by the key's place", () => {
    expect(isOpenKey(k({ metaKey: true }), true)).toBe(true);
    expect(isOpenKey(k({ metaKey: true, altKey: true, key: "ø" }), true)).toBe(true);
    // A keyboard whose O is another letter: the place decides only when the letter is not a-z.
    expect(isOpenKey(k({ metaKey: true, key: "о" }), true)).toBe(true);
    expect(isOpenKey(k({ metaKey: true, key: "r" }), true)).toBe(false);
    // Dvorak: O is at the S key, and the key at O's place is R (® with Option): never taken.
    expect(isOpenKey(k({ metaKey: true, altKey: true, key: "ø", code: "KeyS" }), true)).toBe(true);
    expect(isOpenKey(k({ metaKey: true, altKey: true, key: "®", code: "KeyO" }), true)).toBe(false);
    // A layout of another script: the place decides.
    expect(isOpenKey(k({ metaKey: true, altKey: true, key: "щ", code: "KeyO" }), true)).toBe(true);
  });

  test("Cmd-Shift-O stays the heading jump, and Ctrl-O is not Cmd-O on a Mac", () => {
    expect(isOpenKey(k({ metaKey: true, shiftKey: true, key: "O" }), true)).toBe(false);
    expect(isOpenKey(k({ ctrlKey: true }), true)).toBe(false);
    expect(isOpenKey(k({ metaKey: true, ctrlKey: true }), true)).toBe(false);
  });

  test("never while an input method composes", () => {
    expect(isOpenKey(k({ metaKey: true, isComposing: true }), true)).toBe(false);
    expect(isOpenKey(k({ metaKey: true, altKey: true, key: "Process" }), true)).toBe(false);
    expect(isOpenKey(k({ metaKey: true, altKey: true, key: "Dead" }), true)).toBe(false);
    expect(isOpenKey(k({ metaKey: true, altKey: true, key: "ø", isComposing: true }), true)).toBe(
      false,
    );
  });

  test("off a Mac Ctrl-O only: Ctrl-Alt is AltGr there, which types letters", () => {
    expect(isOpenKey(k({ ctrlKey: true }), false)).toBe(true);
    expect(isOpenKey(k({ ctrlKey: true, altKey: true, key: "ó" }), false)).toBe(false);
    expect(isOpenKey(k({ ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(isOpenKey(k({ metaKey: true }), false)).toBe(false);
  });

  test("the key named is the one every browser leaves to the page", () => {
    expect(openKeyName(true)).toBe("Cmd-Option-O");
    expect(openKeyName(false)).toBe("Ctrl-O");
  });
});
