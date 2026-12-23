import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { setGrant } from "../../../packages/core/src/privacy/grants.ts";
import { runCli } from "./cli.ts";

const clean: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of clean.splice(0)) rmSync(path, { recursive: true, force: true });
});
test("generated CLI accepts --find=-x for find and replace with no server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-find-cli-"));
  clean.push(dir);
  const vault = join(dir, "vault");
  mkdirSync(vault);
  vi.stubEnv("POMPOM_HOME", join(dir, "home"));
  vi.stubEnv("POMPOM_CACHE", join(dir, "cache"));
  vi.stubEnv("POMPOM_VAULT", vault);
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: f1ndc0mmand23456\nprivate_tags: []\n");
  setGrant("f1ndc0mmand23456", "cli", true);
  const path = join(vault, "Words.md");
  writeFileSync(path, "Use -x here.\n");
  for (const action of ["find", "replace"]) {
    let out = "";
    let err = "";
    const code = await runCli(
      [
        "note",
        action,
        "Words",
        "--find=-x",
        ...(action === "replace" ? ["--with=-y", "--all"] : []),
        "--json",
      ],
      {
        out: (s) => {
          out += s;
        },
        err: (s) => {
          err += s;
        },
      },
      { cwd: dir },
    );
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject(
      action === "find" ? { count: 1, matches: [{ words: "-x" }] } : { replaced: 1 },
    );
  }
  expect(readFileSync(path, "utf8")).toBe("Use -y here.\n");
});
