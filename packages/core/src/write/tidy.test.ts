import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { expectKilled } from "../../../../test/killed-child.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "./writer.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readdirSync: vi.fn(fs.readdirSync) };
});
const work = realpathSync(mkdtempSync(join(tmpdir(), "pompom-tidy-")));
afterEach(() => rmSync(work, { recursive: true, force: true }));

it("recovery never walks or removes a staging tree replaced by a link outside the vault", () => {
  const vault = join(work, "vault");
  const cache = join(work, "cache");
  mkdirSync(join(vault, "Projects"), { recursive: true });
  writeFileSync(join(vault, "Projects", "a.md"), "a");
  writeFileSync(join(vault, "Projects", "b.md"), "b");
  const crash = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--conditions=source",
      join(import.meta.dirname, "write-child.ts"),
      "foldercase",
      vault,
      cache,
      "renamed:Projects.pompom-case-1/b.md",
    ],
    { encoding: "utf8", env: process.env },
  );
  expectKilled(crash);
  expect(readFileSync(join(vault, "projects", "a.md"), "utf8")).toBe("a");
  expect(readFileSync(join(vault, "projects", "b.md"), "utf8")).toBe("b");
  const outside = join(work, "outside");
  mkdirSync(join(outside, "Empty", "Deeper"), { recursive: true });
  writeFileSync(join(outside, "Empty", ".DS_Store"), "outside bytes");
  const stage = join(vault, "Projects.pompom-case-1");
  rmSync(stage, { recursive: true, force: true });
  symlinkSync(outside, stage, "dir");
  vi.mocked(readdirSync).mockClear();
  const writer = new VaultWriter(new Vault(vault), cache, { hold: true });
  try {
    expect(writer.needsYou()).toEqual([]);
    const visited = vi.mocked(readdirSync).mock.calls.map(([path]) => String(path));
    expect(visited.filter((path) => path === stage || path.startsWith(`${stage}/`))).toEqual([]);
    expect(readFileSync(join(outside, "Empty", ".DS_Store"), "utf8")).toBe("outside bytes");
    expect(existsSync(join(outside, "Empty", "Deeper"))).toBe(true);
    expect(readFileSync(join(vault, "projects", "a.md"), "utf8")).toBe("a");
    expect(readFileSync(join(vault, "projects", "b.md"), "utf8")).toBe("b");
  } finally {
    writer.close();
  }
});
