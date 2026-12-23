// `note find --pattern` in the headless terminal ends once it has answered: the shared runner's
// worker is unref'd after its listeners are added (adding a "message" listener refs its port
// again). Fails without: the process waited until the timeout.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { setGrant } from "../../../packages/core/src/privacy/grants.ts";

test("headless pattern CLI exits after returning its answer", () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-pattern-exit-"));
  const vault = join(dir, "vault");
  mkdirSync(vault);
  vi.stubEnv("POMPOM_HOME", join(dir, "home"));
  try {
    writeFileSync(
      join(vault, "pompom.yaml"),
      "version: 1\nid: patternex1t23456\nprivate_tags: []\n",
    );
    writeFileSync(join(vault, "Words.md"), "cat dog\n");
    setGrant("patternex1t23456", "cli", true);
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--conditions=source",
        join(import.meta.dirname, "main.ts"),
        "note",
        "find",
        "Words",
        "--find",
        "cat",
        "--pattern",
        "--json",
      ],
      {
        cwd: join(import.meta.dirname, "../../.."),
        env: { ...process.env, POMPOM_VAULT: vault, POMPOM_CACHE: join(dir, "cache") },
        encoding: "utf8",
        // Windows opens the vault and starts tsx slowly; without the fix the process never ends.
        timeout: 30_000,
      },
    );
    expect(JSON.parse(result.stdout)).toMatchObject({ count: 1 });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}, 40_000);
