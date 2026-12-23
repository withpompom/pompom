import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { generateMessyVault, MESSY_NAMES } from "./messy.ts";

const made: string[] = [];
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), "pompom-messy-test-"));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

describe("the messy vault", () => {
  it("has the shapes real exports have", () => {
    const v = generateMessyVault({ out: fresh(), scale: 0.05 });
    const ls = (p: string) => readdirSync(join(v.out, p));
    // A folder of folders, with no note of its own.
    expect(ls("Obsidian_Export").filter((n) => n.endsWith(".md"))).toEqual([]);
    expect(ls("Obsidian_Export/attachments").every((n) => /\.(png|jpg|pdf)$/.test(n))).toBe(true);
    expect(existsSync(join(v.out, "Obsidian_Export/.obsidian/app.json"))).toBe(true);
    expect(existsSync(join(v.out, "Empty Folder"))).toBe(true);
    expect(existsSync(join(v.out, "Deep/One/Two/Three/Four/Five/Six/Leaf.md"))).toBe(true);
    // Both Unicode forms of é, as two different files.
    const names = ls("Names");
    expect(names.length).toBe(MESSY_NAMES.length);
    expect(names.some((n) => n.includes("́"))).toBe(true);
    expect(readFileSync(join(v.out, "Untidy/Byte order mark.md"), "utf8").charCodeAt(0)).toBe(
      0xfeff,
    );
    expect(readFileSync(join(v.out, "Untidy/Windows endings.md"), "utf8")).toContain("\r\n");
  });

  it("is the same vault for the same seed", () => {
    const a = generateMessyVault({ out: fresh(), scale: 0.05, seed: 3 });
    const b = generateMessyVault({ out: fresh(), scale: 0.05, seed: 3 });
    expect(a.notes).toBe(b.notes);
    expect(ls(a.out, "Big Folder")).toEqual(ls(b.out, "Big Folder"));
  });

  it("refuses to write outside the temp folder", () => {
    expect(() => generateMessyVault({ out: "/Users/person/Pompom-should-not-exist" })).toThrow(
      /outside/,
    );
  });
});

function ls(root: string, p: string) {
  return readdirSync(join(root, p)).sort();
}
