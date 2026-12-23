// The links outside readers see around hidden notes are kept between calls, and worked out anew
// whenever the index changes, by this connection or another (the 100,000-note probe, 1 November 2026).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { shadowedLinks } from "./shadow.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-shadow-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("shadowed links", () => {
  it("are kept while nothing changes, and made again after any change to the index", () => {
    const root = join(dir, "vault");
    mkdirSync(join(root, "Private"), { recursive: true });
    writeFileSync(join(root, "A.md"), "See [[B]].\n");
    writeFileSync(join(root, "Private/B.md"), "Hidden.\n");
    const v = new Vault(root);
    const index = new SearchIndex(v, join(dir, "cache"));
    index.sync();
    const first = shadowedLinks(index);
    expect(first.map((l) => [l.src, l.dest])).toEqual([["A.md", null]]);
    expect(shadowedLinks(index)).toBe(first);
    // A public B by this connection: the link now reaches it among visible notes.
    writeFileSync(join(root, "B.md"), "Shown.\n");
    index.syncPaths(["B.md"]);
    const second = shadowedLinks(index);
    expect(second).not.toBe(first);
    // By another connection (the server's writer): the link is to the public B, no longer shadowed,
    // or shadowed again once B is gone.
    const other = new SearchIndex(v, join(dir, "cache"));
    rmSync(join(root, "B.md"));
    other.syncPaths(["B.md"]);
    other.close();
    expect(shadowedLinks(index).map((l) => [l.src, l.dest])).toEqual([["A.md", null]]);
    // The resolver's names taken in from another connection's change, with no write here: made
    // again (Codex review, 1 November 2026).
    const kept = shadowedLinks(index);
    index.refreshNames(["A.md"]);
    expect(shadowedLinks(index)).not.toBe(kept);
    index.close();
  });
});
