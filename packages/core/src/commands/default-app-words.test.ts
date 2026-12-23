// `default-app` in each system's words (docs/markdown-reader-step4-plan.md, part 5): on Linux the
// terminal says Open With in the file manager, never Finder or macOS.
import { expect, test, vi } from "vitest";
import { defaultAppRestore, defaultAppSet } from "./default-app-commands.ts";

const system = vi.hoisted(() => ({ name: "linux" as "linux" | "darwin" }));
vi.mock("../platform/platform.ts", async (original) => {
  const m = await original<typeof import("../platform/platform.ts")>();
  return { ...m, platform: () => m.platformFor(system.name) };
});

const restored = {
  types: [
    { type: "text/markdown", result: "none recorded" as const },
    { type: "text/x-markdown", result: "not installed" as const, app: "Kate" },
  ],
};

test("on Linux, Put back and Use Pompom say what to do there", () => {
  system.name = "linux";
  const words = [
    defaultAppRestore.format(restored),
    defaultAppSet.format({ set: [], failed: ["text/markdown"] }),
  ].join("\n");
  expect(words).toMatch(/Open With on a Markdown file in your file manager/);
  expect(words).toMatch(/the desktop's list of default apps/);
  expect(words).not.toMatch(/Finder|macOS|Get Info/);
});

test("on a Mac, as before: Finder's Get Info and macOS", () => {
  system.name = "darwin";
  expect(defaultAppRestore.format(restored)).toMatch(/Get Info on a Markdown file in Finder/);
  expect(defaultAppSet.format({ set: [], failed: ["t.md"] })).toMatch(/macOS did not change/);
});
