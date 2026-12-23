import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { notPrivateAfter } from "./not-private.ts";
import type { PinSnapshot } from "./pins.ts";

let dir: string;
let vault: Vault;
const put = (path: string, text: string) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const snap = (paths: string[]): PinSnapshot => ({
  pins: { public: [], private: [] },
  settings: {
    text: `version: 1\nprivate_tags: [secret]\nnot_private: ${JSON.stringify(paths)}\n`,
    hash: "h",
    unreadable: false,
  },
  privateHash: null,
});
/** An index that knows nothing yet, as after the cache was deleted and before it is read again. */
const unread = { privacyOf: () => "unknown" } as unknown as SearchIndex;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-not-private-"));
  put("Papers.md", "# Papers\n");
  put("Other.md", "# Other\n");
  put("Secret.md", "#secret\n");
  vault = new Vault(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("an answer is kept while the index does not know its note yet (the cache deleted), and follows a move", () => {
  const view = { index: unread, vault };
  expect(notPrivateAfter(view, snap(["Papers.md", "Other.md"]), [])).toEqual([
    "Papers.md",
    "Other.md",
  ]);
  expect(
    notPrivateAfter(view, snap(["Papers.md"]), [{ from: "Papers.md", to: "Home/Papers.md" }]),
  ).toEqual(["Home/Papers.md"]);
});

test("an answer goes when its note is gone, trashed, moved into Private or private by its words", () => {
  const view = { index: unread, vault };
  expect(notPrivateAfter(view, snap(["Gone.md", "Secret.md", "Other.md"]), [])).toEqual([
    "Other.md",
  ]);
  expect(notPrivateAfter(view, snap(["Papers.md"]), [{ from: "Papers.md", to: null }])).toEqual([]);
  expect(
    notPrivateAfter(view, snap(["Papers.md"]), [{ from: "Papers.md", to: "Private/Papers.md" }]),
  ).toEqual([]);
});
