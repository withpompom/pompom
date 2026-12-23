// An update opens the picture reader's wall to the version it staged (docs/picture-reader-plan.md,
// step 6): the updater never runs install.ps1.
import { win32 } from "node:path";
import { expect, it } from "vitest";
import { readerWallGrant } from "./stage.ts";

it("grants on Windows where the version holds a reader, and nowhere else", () => {
  const dir = "C:\\Pompom\\versions\\1.0.0";
  expect(readerWallGrant(dir, "darwin", () => true)).toBeNull();
  expect(readerWallGrant(dir, "win32", () => false)).toBeNull();
  const got = readerWallGrant(dir, "win32", () => true);
  expect(got?.file).toBe(win32.join(dir, "reader", "pompom-wall.exe"));
  expect(got?.args[0]).toBe("--grant");
  expect(got?.args).toContain("--rx");
  expect(got?.args).toContain("--ro");
});
