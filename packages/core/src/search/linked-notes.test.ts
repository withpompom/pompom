// The index's one hop of links for Ask (docs/ask-signature-plan.md, part D2): only names of public
// notes a note links to, in the note's own order, never itself, a private note, an attachment or a
// link to nothing.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { SearchIndex } from "./store.ts";

let dir: string;
let index: SearchIndex;
const put = (p: string, text: string | Buffer) => {
  mkdirSync(dirname(join(dir, p)), { recursive: true });
  writeFileSync(join(dir, p), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-linked-"));
  put("pompom.yaml", "version: 1\nid: a5kv4c1t0k2zzzzz\nprivate_tags: [health]\n");
  put(
    "Hub.md",
    "# Hub\n\nSee [[Second]], [[first]], [[Hub]], [[Private/Diary]], [[Sleep]], [[picture.png]], [[Nowhere]] and [[Second]] again.\n",
  );
  put("First.md", "# First\n\nOne.\n");
  put("Second.md", "# Second\n\nTwo.\n");
  put("Private/Diary.md", "# Diary\n\nSecret.\n");
  put("Sleep.md", "# Sleep\n\nDreams. #health\n");
  put("picture.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  index = new SearchIndex(new Vault(dir), join(dir, ".cache"));
  index.sync();
});
afterEach(() => {
  index.close();
  rmSync(dir, { recursive: true, force: true });
});

test("public notes linked, in the note's order, once each; never itself, private notes, attachments or nothing", () => {
  expect(index.linkedNotes("Hub.md", 10)).toEqual(["Second.md", "First.md"]);
  expect(index.linkedNotes("Hub.md", 1)).toEqual(["Second.md"]);
  expect(index.linkedNotes("Nowhere.md", 10)).toEqual([]);
});
