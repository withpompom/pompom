// A sync that finds nothing changed writes nothing: the index's revision stays, so what was worked
// out from it (the graph's facts, the boundary's cached judgements) stays good after a CLI run or
// the watcher's fallback sync.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { Vault } from "../vault/vault.ts";
import { SearchIndex } from "./store.ts";

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a sync with nothing changed keeps the revision; a change, a removal and a new note raise it", () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-sync-rev-"));
  const root = join(dir, "vault");
  mkdirSync(join(root, "Private"), { recursive: true });
  writeFileSync(join(root, "pompom.yaml"), "");
  writeFileSync(join(root, "A.md"), "# A\n\nOne.\n");
  writeFileSync(join(root, "Private", "B.md"), "# B\n\nTwo.\n");
  const index = new SearchIndex(new Vault(root), join(dir, "cache"));
  try {
    index.sync();
    const at = index.changeCounter();
    index.sync();
    index.sync();
    expect(index.changeCounter()).toBe(at);
    writeFileSync(join(root, "C.md"), "# C\n\nThree.\n");
    index.sync();
    const added = index.changeCounter();
    expect(added).toBeGreaterThan(at);
    writeFileSync(join(root, "A.md"), "# A\n\nOne, changed at more length.\n");
    index.sync();
    const changed = index.changeCounter();
    expect(changed).toBeGreaterThan(added);
    rmSync(join(root, "C.md"));
    index.sync();
    expect(index.changeCounter()).toBeGreaterThan(changed);
  } finally {
    index.close();
  }
});
