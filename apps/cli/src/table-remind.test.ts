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

test("table remind --json accepts a column number or name and returns reminders and existing lines", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-remind-cli-"));
  clean.push(dir);
  const vault = join(dir, "vault");
  mkdirSync(vault);
  vi.stubEnv("POMPOM_HOME", join(dir, "home"));
  vi.stubEnv("POMPOM_CACHE", join(dir, "cache"));
  vi.stubEnv("POMPOM_VAULT", vault);
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: rem1nd7est23456z\nprivate_tags: []\n");
  setGrant("rem1nd7est23456z", "cli", true);
  const path = join(vault, "Renewals.md");
  const text = "| Name | Date |\n| --- | --- |\n| A | 2027.04.28 |\n";
  const run = async (column: string, before: string) => {
    let out = "";
    let err = "";
    const code = await runCli(
      [
        "table",
        "remind",
        "Renewals",
        "--line",
        "1",
        "--column",
        column,
        "--row",
        "1",
        "--before",
        "2w",
        "--expected",
        sha256(Buffer.from(before)),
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
      { cwd: dir, now: new Date("2026-11-15T12:00:00Z").getTime() },
    );
    expect(err).toBe("");
    expect(code).toBe(0);
    return JSON.parse(out);
  };
  for (const column of ["2", "Date"]) {
    writeFileSync(path, text);
    expect(await run(column, text)).toMatchObject({
      added: [{ row: 1, line: 5, day: "2027-04-14" }],
      skipped: [],
      message: "Added 1 reminder, two weeks before",
    });
    const after = readFileSync(path, "utf8");
    expect(await run(column, after)).toMatchObject({
      added: [],
      skipped: [{ row: 1, line: 5 }],
      existing: 5,
      message: "This date already has a reminder",
    });
    expect(readFileSync(path, "utf8")).toBe(after);
  }
});
