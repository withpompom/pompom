// macOS's recents kept clear (docs/dock-steps4-6-plan.md, 4.7): Open and the Dock app's copy empty
// their recent documents after every open, so macOS's Recent Items never lists a Private note opened
// from Finder. Read from the source: a test that opened a file through the real app would write to
// this account's own recent items, which tests never touch. The list staying clear after an open is
// checked by hand on the test account (the spike's row 8).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const MAIN = readFileSync(join(import.meta.dirname, "../../../../apps/open/main.swift"), "utf8");

test("every open clears macOS's recent documents, now and once AppKit has finished with it", () => {
  const handler = "func application(_ app: NSApplication, open urls: [URL]) {";
  expect(MAIN.split(handler)).toHaveLength(2);
  const body = MAIN.slice(MAIN.indexOf(handler) + handler.length);
  // Deferred at the top, so no return inside the handler skips it.
  const firstLines = body.split("\n").slice(0, 8).join("\n");
  expect(firstLines).toContain("defer { keepRecentsClear() }");
  const clear = MAIN.slice(MAIN.indexOf("func keepRecentsClear() {"));
  const clearBody = clear.slice(0, clear.indexOf("\n}\n"));
  expect(
    clearBody.match(/NSDocumentController\.shared\.clearRecentDocuments\(nil\)/g),
  ).toHaveLength(2);
  expect(clearBody).toContain("DispatchQueue.main.async");
});
