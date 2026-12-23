import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { generateVault } from "./generate.ts";

const made: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "pompom-gen-test-"));
  made.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function digest(dir: string): string {
  const hash = createHash("sha256");
  for (const file of (readdirSync(dir, { recursive: true }) as string[]).sort()) {
    if (!file.endsWith(".md")) continue;
    hash.update(file).update(readFileSync(join(dir, file)));
  }
  return hash.digest("hex");
}

test("the same seed gives the same vault", () => {
  const a = temp();
  const b = temp();
  generateVault({ out: a, notes: 200, seed: 7 });
  generateVault({ out: b, notes: 200, seed: 7 });
  expect(digest(a)).toBe(digest(b));
});

test("writes the requested number of notes, with links and Chinese text", () => {
  const out = temp();
  const result = generateVault({ out, notes: 300, seed: 3 });
  const files = (readdirSync(out, { recursive: true }) as string[]).filter((f) =>
    f.endsWith(".md"),
  );
  expect(files).toHaveLength(300);
  expect(result.links).toBeGreaterThan(300);
  const text = files.map((f) => readFileSync(join(out, f), "utf8")).join("\n");
  expect(text).toMatch(/[一-鿿]/);
  expect(text).toMatch(/\[\[[^\]]+\]\]/);
});

test("refuses to write outside the temp folder, and creates nothing there", () => {
  const outside = join(homedir(), "pompom-should-not-exist");
  expect(() => generateVault({ out: outside, notes: 1 })).toThrow(/outside the temp folder/);
  expect(existsSync(outside)).toBe(false);
});

test("refuses a folder that is not empty", () => {
  const out = temp();
  generateVault({ out, notes: 5 });
  expect(() => generateVault({ out, notes: 5 })).toThrow(/not empty/);
});
