import { describe, expect, test } from "vitest";
import { windowTitle } from "./windowTitle.ts";

describe("the window's title", () => {
  test("names a public note, with its icon", () => {
    expect(windowTitle("Rocket notes")).toBe("Rocket notes · Pompom");
    expect(windowTitle("Rocket notes", "🚀")).toBe("🚀 Rocket notes · Pompom");
  });
  test("is Pompom alone for a Private one or one not known, its icon never said either", () => {
    expect(windowTitle(undefined)).toBe("Pompom");
    expect(windowTitle(undefined, "🚀")).toBe("Pompom");
  });
});
