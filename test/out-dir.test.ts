import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { outRoot } from "../scripts/out-dir.ts";

const home = vi.hoisted(() => ({ path: "" }));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: () => home.path,
}));
let work: string;
afterEach(() => {
  vi.unstubAllEnvs();
  if (work) rmSync(work, { recursive: true, force: true });
});
function setup() {
  work = mkdtempSync(join(tmpdir(), "pompom-out-"));
  home.path = join(work, "home");
  vi.stubEnv("POMPOM_RUNS", undefined);
  return join(home.path, "dev/Pompom", "runs");
}
test("the environment wins without creating its folder", () => {
  const privateRoot = setup();
  mkdirSync(privateRoot, { recursive: true });
  const chosen = join(work, "chosen");
  vi.stubEnv("POMPOM_RUNS", chosen);
  expect(outRoot()).toBe(chosen);
  expect(existsSync(chosen)).toBe(false);
});
test("an existing private folder is kept", () => {
  const privateRoot = setup();
  mkdirSync(privateRoot, { recursive: true });
  expect(outRoot()).toBe(privateRoot);
});
test("a missing private folder selects the repository output without creating private inputs", () => {
  const privateRoot = setup();
  expect(outRoot()).toBe(join(import.meta.dirname, "..", ".out"));
  expect(existsSync(privateRoot)).toBe(false);
  expect(existsSync(home.path)).toBe(false);
});

test.each(["friends/bundle.ts", "release/export.ts"])(
  "%s refuses missing inputs in one line without creating them",
  (script) => {
    setup();
    const root = join(work, "absent");
    const bundle = join(work, "bundle");
    mkdirSync(bundle);
    writeFileSync(join(bundle, "VERSION"), "0.1.0\n");
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--conditions=source",
        join(import.meta.dirname, "../scripts", script),
        bundle,
      ],
      {
        env: { ...process.env, HOME: home.path, POMPOM_RUNS: root },
        encoding: "utf8",
      },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim().split("\n")).toEqual([
      "Private strings are missing; set POMPOM_RUNS to their root folder or use --strings.",
    ]);
    expect(existsSync(root)).toBe(false);
    expect(existsSync(home.path)).toBe(false);
  },
);
