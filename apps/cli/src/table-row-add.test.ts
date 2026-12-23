import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { setGrant } from "../../../packages/core/src/privacy/grants.ts";
import { sha256 } from "../../../packages/core/src/write/records.ts";
import { runCli } from "./cli.ts";

const clean: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of clean.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("table row add collects repeated --cell values and keeps --cells JSON available", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-row-add-cli-"));
  clean.push(dir);
  const vault = join(dir, "vault");
  mkdirSync(vault);
  vi.stubEnv("POMPOM_HOME", join(dir, "home"));
  vi.stubEnv("POMPOM_CACHE", join(dir, "cache"));
  vi.stubEnv("POMPOM_VAULT", vault);
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: r0wadd7est23456z\nprivate_tags: []\n");
  setGrant("r0wadd7est23456z", "cli", true);
  const path = join(vault, "Rows.md");
  const before = "| Name | Value |\n| ---- | ----- |\n";
  const run = async (args: string[]) => {
    let out = "";
    let err = "";
    const code = await runCli(
      [
        "table",
        "row",
        "add",
        "Rows",
        "--line",
        "1",
        "--expected",
        sha256(Buffer.from(before)),
        ...args,
        "--json",
      ],
      {
        out: (t) => {
          out += t;
        },
        err: (t) => {
          err += t;
        },
      },
      { cwd: dir },
    );
    return { code, out, err };
  };
  for (const args of [
    ["--cell", "Name=新行", "--cell", "2=a|b=c"],
    ["--cells", '["Name=新行","2=a|b=c"]'],
  ]) {
    writeFileSync(path, before);
    const result = await run(args);
    expect(result.err).toBe("");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ row: 1, placed: "at the foot" });
    expect(readFileSync(path, "utf8")).toContain("a\\|b=c");
    expect(readFileSync(path, "utf8")).toContain("新行");
  }
  writeFileSync(path, before);
  const mixed = await run(["--cell", "1=a", "--cells", '["2=b"]']);
  expect(mixed.code).not.toBe(0);
  expect(mixed.err).toContain("Give either --cell or --cells");
  expect(readFileSync(path, "utf8")).toBe(before);
});
