import { expect, test } from "vitest";
import { NOT_CAPTURED_WORDS, REFUSED_WORDS } from "./api.ts";
import { nameOf, noticeWords, waitingWords } from "./ShowLine.tsx";

test("a show's line names the file from the place, never a grant's id", () => {
  expect(nameOf("#/opened/aaaaaaaaaaaa/docs/Read%20me%20%231.md")).toBe("Read me #1.md");
  expect(nameOf("#/note/Notes/Plan%20%232.md")).toBe("Plan #2.md");
  expect(nameOf("#/opened/aaaaaaaaaaaa")).toBeUndefined();
  expect(nameOf("#/opened/aaaaaaaaaaaa/bad%E0%A4%A.md")).toBeUndefined();
});

test("a notice is the page's own fixed words, counting what was left out", () => {
  expect(noticeWords({ kind: "refused" })).toMatch(
    /^A file was not opened: Pompom shows at most three of these windows an hour/,
  );
  // The user's own Spotlight or Dock is counted too, so no program is blamed (12 November 2026).
  expect(noticeWords({ kind: "refused" })).not.toMatch(/another program/);
  expect(noticeWords({ kind: "left out", count: 1 })).toMatch(/^One more file was not opened/);
  expect(noticeWords({ kind: "left out", count: 1234 })).toMatch(
    /^1,234 more files were not opened: Pompom opens up to 50 at once/,
  );
});

test("why Finder's file or folder was not opened: the page's words for every reason Finder can get", async () => {
  const { PLACE_REASONS } = await import("../../../packages/core/src/opened/place-reasons.ts");
  // "path" and "guarded" are the terminal's alone: Finder sends full paths and may open guarded places.
  expect(Object.keys(REFUSED_WORDS).sort()).toEqual(
    PLACE_REASONS.filter((r) => r !== "path" && r !== "guarded").sort(),
  );
  expect(noticeWords({ kind: "why", reason: "broad" })).toBe(
    "Not opened. Choose the folder you want to read, not your whole home folder.",
  );
  expect(noticeWords({ kind: "why", reason: "package" })).toMatch(/apps or packages/);
});

test("files dropped on the Dock app: the line counts what went to Captures, and says why one did not", async () => {
  expect(noticeWords({ kind: "captured", count: 1 })).toBe("Went to Captures");
  expect(noticeWords({ kind: "captured", count: 2 })).toBe("2 files went to Captures");
  // Every reason the server can give has the page's words (docs/dock-steps4-6-plan.md, 4.4).
  const { DOCK_LINE_REASONS } = await import("../../../packages/core/src/capture/dock-words.ts");
  expect(Object.keys(NOT_CAPTURED_WORDS).sort()).toEqual([...DOCK_LINE_REASONS].sort());
  expect(noticeWords({ kind: "not captured", reason: "too-large" })).toBe(
    "Not captured. Captures take files up to 25 MB.",
  );
  expect(noticeWords({ kind: "not captured", reason: "kind" })).toMatch(/PDFs, pictures and text/);
});

test("a drop's Today offered while the user writes says the files went to Captures, never that something opened", () => {
  expect(waitingWords("#/", nameOf("#/"))).toBe("Went to Captures");
  expect(waitingWords("#/note/a.md", "a.md")).toBe("a.md is open");
  expect(waitingWords("#/opened/aaaaaaaaaaaa", undefined)).toBe("What you opened is ready");
});
