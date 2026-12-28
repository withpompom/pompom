// The server's part in a version going back by itself (docs/update-resilience-plan.md, 2.1): a
// server the login service started proves the version on trial after serving a while; the earlier
// version's server finishes a going back its keeper began, before it looks for new versions.

import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Keychain } from "@pompom/core";
import { afterAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { closeAndWait } from "../../../test/close-server.ts";

const fake = vi.hoisted(() => ({
  data: "",
  version: "1.1.0",
  // Set by the test of a move's wait: noted in place of a real move, which would end the server.
  moves: undefined as number[] | undefined,
}));

vi.mock("@pompom/core", async (actual) => {
  const real = await actual<typeof import("@pompom/core")>();
  return {
    ...real,
    installHere: () => ({ data: fake.data, running: join(fake.data, "versions", fake.version) }),
    pompomVersion: () => fake.version,
    activateStaged: async (install: Parameters<typeof real.activateStaged>[0]) => {
      if (!fake.moves) return real.activateStaged(install);
      fake.moves.push(Date.now());
      return { state: "current" as const, said: "Noted." };
    },
  };
});

const { startServer } = await import("./server.ts");
const { readTrial, writeTrial } = await import("../../core/src/update/trial.ts");
const { currentName, moveCurrent } = await import("../../core/src/update/stage.ts");
const { readState } = await import("../../core/src/update/updater.ts");

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const keychain = { get: async () => null, set: async () => {}, delete: async () => false };
const started: Parameters<typeof closeAndWait>[0][] = [];
const work = mkdtempSync(join(tmpdir(), "pompom-update-trial-"));
afterAll(async () => {
  for (const server of started) await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

function installFolder(name: string) {
  const data = join(work, name);
  for (const v of ["1.0.0", "1.1.0"]) {
    const folder = join(data, "versions", v);
    for (const sub of ["bin", "libexec", "lib"]) mkdirSync(join(folder, sub), { recursive: true });
    writeFileSync(join(folder, "bin", "pompom"), "");
    writeFileSync(join(folder, "libexec", process.platform === "win32" ? "node.exe" : "node"), "");
    writeFileSync(join(folder, "lib", "main.js"), "");
  }
  const install = { data, running: join(data, "versions", "1.1.0") };
  moveCurrent(install, "1.1.0");
  return install;
}

async function serve(name: string, byService: boolean, more: object = {}) {
  const vault = join(work, `vault-${name}`);
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  return startServer({
    vault,
    cacheDir: join(work, `cache-${name}`),
    port: 0,
    cliOverLoopback: true,
    byService,
    keeperAfterMs: 1,
    updateEveryMs: 60_000,
    update: { program: join(fake.data, "current", "bin", "pompom"), restart: byService },
    keychain: keychain as unknown as Keychain,
    spawnBrowser: () => {},
    ...more,
  });
}

describe("a version on trial", () => {
  it.each([
    ["started by its login service", true],
    ["started by hand", false],
  ])(
    "a server %s proves it only if the service started it",
    async (name, byService) => {
      const install = installFolder(`prove-${byService}`);
      fake.data = install.data;
      fake.version = "1.1.0";
      const trial = writeTrial(install, "1.0.0", "1.1.0");
      const server = await serve(`prove-${byService}`, byService);
      try {
        await new Promise((r) => setTimeout(r, 200));
        expect(existsSync(join(install.data, `update-proven-${trial.id}`)), name).toBe(byService);
      } finally {
        started.push(server);
        await closeAndWait(server);
      }
    },
    30_000,
  );

  it("the earlier version's server finishes the going back its keeper began, at once", async () => {
    const install = installFolder("back");
    fake.data = install.data;
    fake.version = "1.0.0";
    const trial = writeTrial(install, "1.0.0", "1.1.0");
    writeFileSync(join(install.data, `update-back-${trial.id}`), "");
    const server = await serve("back", true);
    try {
      expect(currentName(install)).toBe("1.0.0");
      expect(readState(install).rejected).toEqual(["1.1.0"]);
      expect(readState(install).said).toBe("1.1.0 did not start, so Pompom went back to 1.0.0.");
      expect(existsSync(join(install.data, `update-back-${trial.id}`))).toBe(false);
      // The earlier version proves nothing: the trial was the newer one's.
      await new Promise((r) => setTimeout(r, 200));
      expect(existsSync(join(install.data, `update-proven-${readTrial(install)?.id}`))).toBe(false);
    } finally {
      started.push(server);
      await closeAndWait(server);
    }
  }, 90_000);
});

/** A signed-in page of Pompom: its tab on the feed, and its calls. */
async function page(server: Awaited<ReturnType<typeof startServer>>) {
  const origin = `http://127.0.0.1:${server.port}`;
  const res = await fetch(server.signInUrl().replace(/^http:\/\/[^/]+/, origin));
  const cookie = String(res.headers.get("set-cookie")).split(";")[0] as string;
  const header = /<meta name="pompom-header" content="([^"]+)">/.exec(await res.text())?.[1] ?? "";
  return {
    tab: () =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, ["pompom", header], {
          headers: { origin, cookie },
        });
        ws.once("open", () => resolve(ws));
        ws.once("error", reject);
      }),
    call: async (path: string, input: unknown) =>
      (
        await fetch(`${origin}/api/${path}`, {
          method: "POST",
          headers: { cookie, "x-pompom-session": header, "content-type": "application/json" },
          body: JSON.stringify(input),
        })
      ).status,
  };
}

describe("a version fetched and waiting", () => {
  it("moves only once every tab has saved its words and nobody has written for a while", async () => {
    const install = installFolder("wait");
    moveCurrent(install, "1.0.0");
    fake.data = install.data;
    fake.version = "1.0.0";
    const moves: number[] = [];
    fake.moves = moves;
    const quiet = 2000;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const server = await serve("wait", false, {
      updateEveryMs: 50,
      updateQuietMs: quiet,
      updateOnline: () => false,
    });
    try {
      const { tab, call } = await page(server);
      const ws = await tab();
      ws.send(JSON.stringify({ unsaved: true, tab: "t1" }));
      await wait(200);
      const state = readState(install);
      state.staged = "1.1.0";
      writeFileSync(join(install.data, "update-state.json"), JSON.stringify(state));
      // Longer than the quiet spell and the second the server waits after its copy.
      await wait(quiet + 1500);
      expect(moves, "moved while a tab held unsaved words").toEqual([]);
      // Saved now, with a write just made: the quiet spell starts at the write.
      const wrote = Date.now();
      expect(await call("note/new", { name: "Written just now" })).toBe(200);
      ws.send(JSON.stringify({ unsaved: false, tab: "t1" }));
      await vi.waitFor(() => expect(moves.length).toBeGreaterThan(0), {
        timeout: 15_000,
        interval: 50,
      });
      expect((moves[0] as number) - wrote).toBeGreaterThanOrEqual(quiet);
      ws.close();
    } finally {
      fake.moves = undefined;
      started.push(server);
      await closeAndWait(server);
    }
  }, 60_000);
});
