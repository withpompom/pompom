// Opening while the login service's server still starts on a busy computer (17 November 2026):
// said as starting, never as "not running", which `pompom` alone would answer with a start.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Context } from "./context.ts";
import { NOT_STARTED, notRunning, STILL_STARTING_OPEN } from "./open-command.ts";

const mac = process.platform === "darwin";
const ENV = ["HOME", "POMPOM_HOME", "POMPOM_CACHE"];
const saved: Record<string, string | undefined> = {};
let dir: string;
let vault: string;
let launchctl: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-open-starting-"));
  for (const k of ENV) saved[k] = process.env[k];
  process.env.HOME = join(dir, "home");
  mkdirSync(process.env.HOME);
  process.env.POMPOM_HOME = join(dir, "machine");
  process.env.POMPOM_CACHE = join(dir, "caches");
  vault = join(dir, "vault");
  mkdirSync(vault);
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\n");
  // A stand-in launchctl: the agent is loaded; it has a process while `pid-now` exists.
  launchctl = join(dir, "launchctl.sh");
  writeFileSync(
    launchctl,
    `#!/bin/sh
case "$1" in
  print) [ -f "${join(dir, "pid-now")}" ] && echo "	pid = 4242"; exit 0 ;;
esac
`,
  );
  chmodSync(launchctl, 0o755);
});
afterEach(() => {
  for (const k of ENV)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  rmSync(dir, { recursive: true, force: true });
});

async function said(): Promise<string> {
  const ctx = new Context({
    vault,
    cacheDir: join(dir, "cache"),
    service: { launchctl, agentsDir: join(dir, "LaunchAgents"), uid: 501 },
    ports: { probe: async () => "free" },
  });
  try {
    return await notRunning(ctx);
  } finally {
    ctx.close();
  }
}

describe.skipIf(!mac)("opening while Pompom starts", () => {
  it("says still starting while the service's server runs without answering yet", async () => {
    writeFileSync(join(dir, "pid-now"), "");
    const words = await said();
    expect(words).toBe(STILL_STARTING_OPEN);
    expect(words).not.toContain(NOT_STARTED);
  });

  it("says not running when the service has no server process", async () => {
    expect(await said()).toContain(NOT_STARTED);
  });
});
