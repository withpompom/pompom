import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { pinSide } from "./pins.ts";

// A `#` word Pompom reads as no tag (#3d, tag-word.ts) still marks its note private when marked
// private, so a folder or file only such a note holds or uses keeps a private pin (Codex recheck,
// 20 November 2026).
let dir: string;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(dir, "vault", path)), { recursive: true });
  writeFileSync(join(dir, "vault", path), text);
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-pins-held-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a folder and a file only a note marked private by #3d holds or uses stay private pins", () => {
  put("pompom.yaml", "version: 1\nprivate_tags: [3d]\n");
  put("Prints/Plan.md", "Printer plans. #3d\n\n![[secret.pdf]]\n");
  put("secret.pdf", "%PDF-1.4\n");
  const vault = new Vault(join(dir, "vault"));
  const index = new SearchIndex(vault, join(dir, ".cache"));
  index.sync();
  // The private tags as they will be after a change that adds one: the stored words decide.
  const policy = { tags: ["3d", "work"], revision: "next" };
  const view = { index, vault, policy };
  expect(pinSide(view, "Prints")).toBe("private");
  expect(pinSide(view, "secret.pdf")).toBe("private");
  index.close();
});

test("a private note about to draw a folder's file by raw HTML or a reference makes its pin private", () => {
  put("pompom.yaml", "version: 1\nprivate_tags: [health]\n");
  put("Sums/Plan.csv", "1,2");
  put("Kept.md", "Nothing yet. #health\n");
  const vault = new Vault(join(dir, "vault"));
  const index = new SearchIndex(vault, join(dir, ".cache"));
  index.sync();
  expect(pinSide({ index, vault }, "Sums")).toBe("public");
  for (const drawn of [
    '<a href="Sums/Plan.csv">it</a>',
    '<img src="Sums/Plan.csv">',
    "[it][r]\n\n[r]: Sums/Plan.csv",
    "![it][r]\n\n[r]: Sums/Plan.csv",
  ]) {
    const texts = new Map([["Kept.md", `${drawn}\n\nKept. #health\n`]]);
    expect([drawn, pinSide({ index, vault, texts }, "Sums")]).toEqual([drawn, "private"]);
  }
  index.close();
});
