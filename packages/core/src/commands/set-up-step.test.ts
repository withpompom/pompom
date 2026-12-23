import { describe, expect, test } from "vitest";
import { setUpStep } from "./set-up-step.ts";

describe("the step that sets up what opens Markdown files (23 November 2026)", () => {
  // On Pompom's own page on a Mac, never the terminal (bug 3, 25 November 2026): Desk's open
  // button sets the app up; the terminal keeps its doctor.
  test("a Mac with Apple's tools: Desk's button on the page, the doctor in Terminal", () => {
    expect(setUpStep("darwin", () => true)).toBe(
      "To set it up, choose Open a file or folder on this Mac… under Opened before on Desk.",
    );
    expect(setUpStep("darwin", () => true, "terminal")).toBe(
      "To set it up, run pompom doctor --fix in Terminal.",
    );
  });
  test("a Mac without them: Desk's button asks for Apple's installer; the terminal, the tools first", () => {
    expect(setUpStep("darwin", () => false)).toBe(
      "It needs Apple's free command-line tools: choose Open a file or folder on this Mac… under Opened before on Desk, and Pompom asks macOS to show their installer.",
    );
    expect(setUpStep("darwin", () => false, "terminal")).toBe(
      "To set it up, install Apple's command-line tools (run xcode-select --install in Terminal), then run pompom doctor --fix.",
    );
  });
  test("while a set-up is under way, says so", async () => {
    const { setUpAppForFinder, resetSetUp } = await import("../macapp/set-up.ts");
    let done = () => {};
    await setUpAppForFinder({
      tools: () => true,
      build: () => new Promise<void>((r) => (done = r)),
      askForTools: () => {},
      failure: () => undefined,
      now: () => 0,
    });
    try {
      expect(setUpStep("darwin", () => true)).toBe(
        "Pompom is setting it up now; try again in a minute or two.",
      );
    } finally {
      done();
      resetSetUp();
    }
  });
  test("Linux and Windows: the doctor, in a terminal, never asking about Apple's tools", () => {
    const never = () => {
      throw new Error("asked about Apple's tools");
    };
    for (const system of ["linux", "win32"])
      expect(setUpStep(system, never)).toBe("To set it up, run pompom doctor --fix in a terminal.");
  });
});
