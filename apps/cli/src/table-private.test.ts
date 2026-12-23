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

test("table not-private and private-hint --json use the registry and keep an undoable answer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-private-cli-"));
  clean.push(dir);
  const vault = join(dir, "vault");
  mkdirSync(vault);
  for (const [name, value] of Object.entries({
    POMPOM_HOME: join(dir, "home"),
    POMPOM_GRANTS_DIR: join(dir, "grants"),
    POMPOM_CACHE: join(dir, "cache"),
    POMPOM_VAULT: vault,
  }))
    vi.stubEnv(name, value);
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: t4b13r34dc0mmd51\nprivate_tags: []\n");
  setGrant("t4b13r34dc0mmd51", "cli", true);
  const note =
    "| Document | Number |\n| --- | --- |\n| Passport | EX1234 |\n| Visa | AB2345 |\n| Licence | CD3456 |\n";
  writeFileSync(join(vault, "Renewals.md"), note);
  const run = async (name: string, ...args: string[]) => {
    let out = "";
    let err = "";
    const code = await runCli(
      ["table", name, "--note", "Renewals.md", ...args, "--json"],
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
    expect(err).toBe("");
    expect(code).toBe(0);
    return JSON.parse(out);
  };
  expect(await run("private-hint")).toEqual({
    path: "Renewals.md",
    asked: false,
    private: false,
    tables: [{ line: 1, holdsDocumentNumbers: true }],
  });
  expect(await run("not-private")).toEqual({ path: "Renewals.md", added: true });
  expect(await run("private-hint")).toMatchObject({ asked: true });
  expect(await run("not-private")).toEqual({ path: "Renewals.md", unchanged: true });
  expect(await run("not-private", "--undo")).toEqual({ path: "Renewals.md", removed: true });
  expect(await run("private-hint")).toMatchObject({ asked: false });
  expect(readFileSync(join(vault, "Renewals.md"), "utf8")).toBe(note);
});
