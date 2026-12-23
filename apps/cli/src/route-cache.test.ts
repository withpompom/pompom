import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, Context } from "@pompom/core";
import { expect, test } from "vitest";
import { throughServer } from "./route.ts";

// A cache now refused (in or around the vault) is never routed to: the command runs here, so
// doctor can say why instead of stopping at the refusal (Codex, cache check recheck, 4 December).
test("a refused cache is never routed to: doctor runs here", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-route-cache-"));
  const vault = join(dir, "vault");
  mkdirSync(vault);
  const doctor = COMMANDS.find((c) => c.name === "doctor");
  expect(doctor).toBeDefined();
  const ctx = new Context({ vault, cacheDir: join(vault, "cache") });
  try {
    await expect(throughServer(ctx, doctor as never, {})).resolves.toBeUndefined();
  } finally {
    ctx.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
