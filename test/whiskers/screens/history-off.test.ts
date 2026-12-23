// The History panel says when older history is off on this computer (by hand, 23 November 2026,
// on the 2019 Air, macOS 14 with Apple's git 2.39: the panel showed recent saves and Put this
// version back, so "it seems History works", while no checkpoint was ever kept). The server under
// test has a recent git, so history is put out of reach another way Pompom also leaves off: a vault
// whose repository uses SHA-256 objects. The words per macOS are checked in
// packages/core/src/history/git-advice.test.ts.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Harness, openNote, startHarness, watchedPage } from "../shared/harness.ts";

let h: Harness;
beforeAll(async () => {
  h = await startHarness({
    // Written by hand rather than by `git init --object-format=sha256`, which failed in the full
    // suite on the cloud Linux and Mac runners (23 November 2026) though it passed alone: what git
    // reads to name the object format is just these files.
    prepare: (vault) => {
      mkdirSync(join(vault, ".git/objects"), { recursive: true });
      mkdirSync(join(vault, ".git/refs/heads"), { recursive: true });
      writeFileSync(join(vault, ".git/HEAD"), "ref: refs/heads/main\n");
      writeFileSync(
        join(vault, ".git/config"),
        "[core]\n\trepositoryformatversion = 1\n\tbare = false\n[extensions]\n\tobjectformat = sha256\n",
      );
    },
  });
}, 180_000);
afterAll(async () => {
  await h?.close();
});

describe("the History panel's quiet line (23 November 2026)", () => {
  test("history off: the panel says what still shows and why the rest does not", async () => {
    const w = await watchedPage(h);
    try {
      await openNote(h, w.page, "History off.md", "One line.\n");
      const line = w.page.locator(".history .history-off");
      await expect
        .poll(() => line.textContent(), { timeout: 15_000 })
        .toMatch(/^Saves from the last 7 days show here\. Older history is off: .*sha256/);
      expect(w.problems).toEqual([]);
    } finally {
      await w.page.close();
    }
  });
});
