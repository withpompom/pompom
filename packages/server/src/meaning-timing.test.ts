import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { MeaningStore, WorkerExitScope } from "@pompom/core";
import { expect, it, vi } from "vitest";
import { meaningRead } from "../../../test/meaning-waits.ts";
import { MeaningHost } from "./meaning-host.ts";

for (const held of ["finder", "model"] as const) {
  it(`waits for ${held} messages independently of reading completion`, async () => {
    const work = mkdtempSync(join(tmpdir(), "pompom-meaning-timing-"));
    const vault = join(work, "vault");
    mkdirSync(vault);
    writeFileSync(join(vault, "Tea.md"), "# Tea\n\nOolong leaves steep in the teapot.\n");
    // The test orders messages, not two workers creating a fresh schema at once.
    new MeaningStore(join(work, "cache")).close();
    const emit = Worker.prototype.emit;
    const queued: (() => void)[] = [];
    const startup: (() => void)[] = [];
    const ready = new Set<string>();
    let starting = true;
    let holding = true;
    const spy = vi.spyOn(Worker.prototype, "emit").mockImplementation(function (
      this: Worker,
      event,
      ...args
    ) {
      const m = args[0] as { type?: string; pieces?: number } | undefined;
      if (starting && event === "message" && m?.type === "ready") {
        ready.add(m.pieces === undefined ? "model" : "finder");
        startup.push(() => this.emit(event, ...args));
        return true;
      }
      if (
        holding &&
        event === "message" &&
        (held === "finder"
          ? m?.pieces !== undefined
          : m?.type === "ready" && m.pieces === undefined)
      ) {
        queued.push(() => emit.call(this, event, ...args));
        return true;
      }
      return emit.call(this, event, ...args);
    });
    const logs: string[] = [];
    const host = new MeaningHost({
      vaultRoot: vault,
      cacheDir: join(work, "cache"),
      modelDir: join(work, "model"),
      machineRoot: work,
      testModel: true,
      log: (line) => logs.push(line),
    });
    const release = () => {
      starting = false;
      holding = false;
      for (const deliver of startup.splice(0)) deliver();
      for (const deliver of queued.splice(0)) deliver();
    };
    try {
      host.changed("all");
      // Native startup is not the ordering under test. Hold both ready messages until both
      // workers have loaded, before starting the deliberately short reading allowance.
      await vi.waitFor(
        () =>
          expect([...ready].sort(), JSON.stringify({ status: host.status(), logs })).toEqual([
            "finder",
            "model",
          ]),
        { timeout: 60_000 },
      );
      let settled = false;
      const result = meaningRead(async () => host.status(), 60_000, held === "model" ? 500 : 30_000)
        .then(
          (s) => ({ s }),
          (error: unknown) => ({ error }),
        )
        .finally(() => {
          settled = true;
        });
      starting = false;
      for (const deliver of startup.splice(0)) deliver();
      expect(queued.length).toBeGreaterThan(0);
      if (held === "finder") {
        await vi.waitFor(
          () =>
            expect(host.status().complete, JSON.stringify({ status: host.status(), logs })).toBe(
              true,
            ),
          { timeout: 30_000 },
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
      } else {
        // Readiness held past the reading allowance, but within its own bounded allowance.
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(host.status().reading).toBe(false);
      }
      expect(settled).toBe(false);
      release();
      const answer = await result;
      expect(answer).toHaveProperty("s.complete", true);
      expect("s" in answer && answer.s.pieces).toBeGreaterThan(0);
    } finally {
      release();
      spy.mockRestore();
      const exits = new WorkerExitScope();
      await exits.run(() => host.close());
      await exits.exited();
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);
}
