// Two notes whose paths differ only in case or Unicode form can exist on a disk that tells them
// apart (made outside Pompom). The Mac's own disk cannot hold them, so a stand-in vault presents a
// second real file under the clashing name.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { Vault, type VaultFile, type VaultScan } from "../vault/vault.ts";
import { search } from "./search.ts";
import { SearchIndex } from "./store.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-clash-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Shows the real file `Notes/target-2.md` as `Notes/target.md`, beside `Notes/Target.md`. */
class ClashVault extends Vault {
  static readonly FAKE = "Notes/target.md";
  static readonly REAL = "Notes/target-2.md";
  #real = (p: string) => (p === ClashVault.FAKE ? ClashVault.REAL : p);
  #fake = (f: VaultFile): VaultFile =>
    f.path === ClashVault.REAL ? { ...f, path: ClashVault.FAKE } : f;
  override scan(): VaultScan {
    const s = super.scan();
    return { ...s, files: s.files.map(this.#fake) };
  }
  override stat(path: string): VaultFile | undefined {
    const f = super.stat(this.#real(path));
    return f && this.#fake(f);
  }
  // The clashing name is its own spelling, as on a disk that tells case apart (a slice of a whole
  // check looks at each file again by its spelling, Part D).
  override statAsSpelt(path: string): VaultFile | undefined {
    return path === ClashVault.FAKE ? this.stat(path) : super.statAsSpelt(path);
  }
  override read(path: string): string {
    return super.read(this.#real(path));
  }
  override readExact(path: string): Buffer {
    return super.readExact(this.#real(path));
  }
  override readBytes(path: string): Buffer {
    return super.readBytes(this.#real(path));
  }
}

describe("two notes whose names differ only in case", () => {
  test("are both unknown until one is renamed, then the other is public again", () => {
    const root = join(dir, "v");
    mkdirSync(join(root, "Notes"), { recursive: true });
    writeFileSync(join(root, "pompom.yaml"), "version: 1\nprivate_tags: []\n");
    writeFileSync(join(root, "Notes/Target.md"), "# Target\n\nThe gripper, in capitals.\n");
    writeFileSync(join(root, ClashVault.REAL), "# target\n\nThe gripper, in lower case.\n");
    writeFileSync(join(root, "Other.md"), "# Other\n\nThe gripper elsewhere.\n");
    const vault = new ClashVault(root);
    // The stand-in must read the second file, even when the disk ignores case.
    expect(vault.readExact(ClashVault.FAKE).toString("utf8")).toContain("in lower case");
    const index = new SearchIndex(vault, join(dir, "cache"));
    index.sync();
    expect(index.privacyOf("Notes/Target.md")).toBe("unknown");
    expect(index.privacyOf(ClashVault.FAKE)).toBe("unknown");
    expect(index.privacyOf("Other.md")).toBe("public");
    // Neither reaches a restricted reader.
    const shown = search(index, "gripper", { publicOnly: true }).map((r) => r.path);
    expect(shown).toEqual(["Other.md"]);
    // One goes: the other is classified again at once.
    rmSync(join(root, ClashVault.REAL));
    index.syncPaths([ClashVault.FAKE]);
    expect(index.privacyOf("Notes/Target.md")).toBe("public");
    index.close();
  });
});
