// Search for an audience that may not see private notes: nothing about a hidden note may change what
// is shown. Two vaults that differ only in hidden notes must give exactly the same results.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SAMPLE_VAULT } from "../../test/sample.ts";
import { Vault } from "../vault/vault.ts";
import { search } from "./search.ts";
import { SearchIndex } from "./store.ts";

const dir = mkdtempSync(join(tmpdir(), "pompom-public-only-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function vault(name: string, hidden: boolean): SearchIndex {
  const root = join(dir, name);
  cpSync(SAMPLE_VAULT, root, { recursive: true, verbatimSymlinks: true });
  // The sample vault has notes in Private/ already; both vaults keep them, and the second adds more.
  writeFileSync(join(root, "pompom.yaml"), "version: 1\nprivate_tags: [health]\n");
  const put = (p: string, text: string) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  // A public note holding emoji, in both: emoji names must rank it the same whatever is hidden.
  put("Launch.md", "# Launch\n\nLift-off 🚀 and a 🤖 waving.\n");
  if (hidden) {
    // Hidden notes full of the words searched for, with names like public ones, linking to them.
    for (let i = 0; i < 30; i++)
      put(
        `Private/World models secret ${i}.md`,
        `# World models secret ${i}\n\nWorld models and planning, planning, planning. 世界模型 规划 机器人. Robotics robotics zyxquantum 🚀🚀 🤖 🦄.\n\n[[World models]] [[Diffusion policies]] [[Transformer]]\n`,
      );
    for (let i = 0; i < 10; i++)
      put(
        `Health log ${i}.md`,
        `Sleep and world models. #health 🚀\n\n世界模型 planning lighthouse marmalade zyxquantum 🦄\n\n[[World models]]\n`,
      );
    // Unknown: properties that cannot be read.
    put(
      "Broken.md",
      "---\ntags: [health\n---\nworld models planning zyxquantum\n\n[[World models]]\n",
    );
  }
  const index = new SearchIndex(new Vault(root), join(dir, `${name}-cache`));
  index.sync();
  return index;
}

const plain = vault("plain", false);
const withHidden = vault("hidden", true);

const QUERIES = [
  "world models",
  "World",
  "plan",
  "planning",
  "robot",
  "世界模型",
  "机器人",
  '"world models"',
  "lighthouse marmalade",
  "zyxquantun", // a misspelling of a word only hidden notes hold
  "transformer",
  "sim to real",
  // Emoji by name and pasted (docs/emoji-plan.md, section 7): hidden notes are full of them.
  "rocket",
  "🚀",
  "火箭",
  "🤖",
  "unicorn",
  "🦄",
];

describe("public-only search", () => {
  it("gives exactly the same results whether or not hidden notes exist", () => {
    const now = Date.UTC(2026, 9, 8);
    for (const q of QUERIES) {
      const a = search(plain, q, { publicOnly: true, now, limit: 50 });
      const b = search(withHidden, q, { publicOnly: true, now, limit: 50 });
      expect(JSON.stringify(b), q).toBe(JSON.stringify(a));
    }
  });

  it("never returns a hidden note, and still finds public ones", () => {
    const now = Date.UTC(2026, 9, 8);
    const found = search(withHidden, "world models", { publicOnly: true, now, limit: 100 });
    expect(found.length).toBeGreaterThan(0);
    for (const r of found) {
      expect(r.path.startsWith("Private/")).toBe(false);
      expect(r.path).not.toMatch(/^(Health log|Broken)/);
    }
    // The full search, for the browser, does see them.
    const all = search(withHidden, "world models", { now, limit: 100 });
    expect(all.some((r) => r.path.startsWith("Private/World models secret"))).toBe(true);
  });

  it("flags private and unknown notes for a full search, and never for a public-only one", () => {
    const now = Date.UTC(2026, 9, 8);
    const all = search(withHidden, "world models", { now, limit: 100 });
    const flag = (re: RegExp) => all.filter((r) => re.test(r.path)).map((r) => r.private);
    expect(flag(/^Private\/World models secret/)).not.toHaveLength(0);
    expect(flag(/^Private\/World models secret/).every(Boolean)).toBe(true);
    expect(flag(/^Health log/).every(Boolean)).toBe(true);
    expect(flag(/^Broken/).every(Boolean)).toBe(true);
    expect(all.find((r) => r.path === "World models.md")?.private).toBe(false);
    const open = search(withHidden, "world models", { publicOnly: true, now, limit: 100 });
    expect(open.every((r) => r.private === false && Array.isArray(r.aliases))).toBe(true);
  });
});
