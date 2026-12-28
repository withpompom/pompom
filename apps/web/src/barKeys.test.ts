import { describe, expect, it } from "vitest";
import { enterIsControls } from "./barKeys.ts";

const enter = { key: "Enter", metaKey: false, ctrlKey: false };
const button = { tagName: "BUTTON" };
const link = { tagName: "A" };
const box = { tagName: "INPUT" };

describe("whose Enter it is in the command bar", () => {
  it("is the button's or the link's, reached by Tab", () => {
    expect(enterIsControls(enter, button, undefined)).toBe(true);
    expect(enterIsControls(enter, link, undefined)).toBe(true);
    // The arrows were used in the box, before Tab or on another control.
    expect(enterIsControls(enter, button, box)).toBe(true);
    expect(enterIsControls(enter, button, link)).toBe(true);
  });

  it("is the bar's in a box, and for a row the arrows chose from that control", () => {
    expect(enterIsControls(enter, box, undefined)).toBe(false);
    expect(enterIsControls(enter, box, box)).toBe(false);
    expect(enterIsControls(enter, button, button)).toBe(false);
  });

  it("is always the x's on the quoted words, whatever the arrows did there", () => {
    const x = { tagName: "BUTTON", className: "bar-about-x" };
    expect(enterIsControls(enter, x, undefined)).toBe(true);
    expect(enterIsControls(enter, x, x)).toBe(true);
    // Another control's class changes nothing.
    const close = { tagName: "BUTTON", className: "bar-esc" };
    expect(enterIsControls(enter, close, close)).toBe(false);
  });

  it("is the bar's with Cmd or Ctrl, and no other key is the control's here", () => {
    expect(enterIsControls({ ...enter, metaKey: true }, button, undefined)).toBe(false);
    expect(enterIsControls({ ...enter, ctrlKey: true }, link, undefined)).toBe(false);
    expect(enterIsControls({ ...enter, key: "ArrowDown" }, button, undefined)).toBe(false);
    expect(enterIsControls({ ...enter, key: "Tab" }, button, undefined)).toBe(false);
  });
});
