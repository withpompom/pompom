// The CLI's way in as Windows has it (docs/windows-build.md): a fresh port on 127.0.0.1 each start,
// written with the key for the proofs to an owner-only file. Checked here on any system.

import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  askServer,
  findNotebooks,
  type Keychain,
  notebooksChanged,
  readWayIn,
  startingRecord,
} from "@pompom/core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { type RunningServer, startServer } from "./server.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-loopback-test-"));
const vault = join(work, "vault");
let server: RunningServer;
/** What the server started to open a signed-in browser (a stand-in for the real one). */
const started: string[][] = [];
// A screen to open a browser on, as a desktop session has (a Linux runner may have none).
if (process.platform === "linux") process.env.DISPLAY ??= ":0";

const keychain = { get: async () => null, set: async () => {}, delete: async () => false };

beforeAll(async () => {
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  server = await startServer({
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    cliOverLoopback: true,
    keychain: keychain as unknown as Keychain,
    spawnBrowser: (program, args) => {
      started.push([program, ...args]);
    },
  });
}, 30000);
afterAll(async () => {
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

/** A request as another account would send it: it can reach the port, but has no key. */
function raw(port: number, path: string, headers: Record<string, string> = {}) {
  return new Promise<number>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end("{}");
  });
}

describe("the CLI's way in over loopback", () => {
  test("is an owner-only file naming a fresh port and the key, through which the CLI works", async () => {
    expect(server.socket).toMatch(/[0-9a-f]{16}\.key$/);
    if (process.platform !== "win32") expect(statSync(server.socket).mode & 0o777).toBe(0o600);
    const way = readWayIn(server.socket);
    expect(way?.port).toBeGreaterThan(0);
    expect(way?.port).not.toBe(server.port);
    expect(way?.key.length).toBe(32);
    const status = await askServer(server.socket, "GET", "/api/status");
    expect((status.json as { vault: string }).vault).toBe(realpathSync(vault));
  });

  test("asked to sign in, opens the browser and hands back no link (docs/signin-plan.md)", async () => {
    const r = await askServer(server.socket, "POST", "/control/sign-in", {});
    expect(r.json).toMatchObject({ opened: true });
    expect(JSON.stringify(r.json)).not.toMatch(/code=|\/signin/);
    expect(started).toHaveLength(1);
    expect(started[0]?.join(" ")).not.toContain("code=");
    // Another account at the port is refused before anything opens.
    const port = readWayIn(server.socket)?.port as number;
    expect(await raw(port, "/control/sign-in")).toBe(401);
    expect(started).toHaveLength(1);
  });

  test("refuses another account at the port before any command runs", async () => {
    const port = readWayIn(server.socket)?.port as number;
    expect(await raw(port, "/api/note/new")).toBe(401);
    expect(await raw(port, "/control/stop", { "x-pompom-proof": "0".repeat(64) })).toBe(401);
    // A proof made for the wrong key fails the hello: nothing is sent.
    await expect(
      askServer(server.socket, "POST", "/control/stop", {}, 5000, {
        key: Buffer.alloc(32, 7),
        port,
      }),
    ).rejects.toThrow(/could not prove/);
    expect(existsSync(server.socket)).toBe(true);
  });

  test("refuses a restart to a server started by hand, which would not come back, saying its instance", async () => {
    const r = await askServer(server.socket, "POST", "/control/restart", {});
    const https = await askServer(server.socket, "GET", "/control/https");
    expect(r.status).toBe(409);
    expect(r.json).toEqual({
      byHand: true,
      instance: (https.json as { instance: string }).instance,
    });
    expect((https.json as { instance: unknown }).instance).toMatch(/\S/);
    const port = readWayIn(server.socket)?.port as number;
    expect(await raw(port, "/control/restart")).toBe(401);
  });

  test("ends a server its login service starts again for a restart, after answering", async () => {
    const other = join(work, "vault-service");
    cpSync(SAMPLE, other, { recursive: true, verbatimSymlinks: true });
    const kept = await startServer({
      vault: other,
      cacheDir: join(work, "cache-service"),
      port: 0,
      cliOverLoopback: true,
      byService: true,
      keychain: keychain as unknown as Keychain,
      spawnBrowser: () => {},
    });
    try {
      // A move on Windows finds both notebooks' servers by their ways in (docs/windows-https-plan.md,
      // section 4): each answers with its notebook, its instance and whether its keeper runs it;
      // no start leaves its record behind once its way in is written.
      expect(existsSync(startingRecord(kept.socket))).toBe(false);
      expect(existsSync(startingRecord(server.socket))).toBe(false);
      const run = dirname(kept.socket);
      const both = await findNotebooks({ run, mine: server.socket });
      expect(both).toMatchObject({
        found: expect.arrayContaining([
          expect.objectContaining({ socket: server.socket, vault: realpathSync(vault) }),
          expect.objectContaining({ socket: kept.socket, vault: realpathSync(other) }),
        ]),
      });
      expect(await findNotebooks({ run, mine: kept.socket })).toEqual({
        refused: expect.stringMatching(/^Pompom for 'vault' was started by hand/),
      });
      if ("found" in both)
        expect(await notebooksChanged(both.found, { run, mine: server.socket })).toBeUndefined();
      let asked = false;
      void kept.restartAsked.then(() => {
        asked = true;
      });
      const https = await askServer(kept.socket, "GET", "/control/https");
      const asking = performance.now();
      const r = await askServer(kept.socket, "POST", "/control/restart", {});
      const took = performance.now() - asking;
      expect(r.status).toBe(200);
      expect(r.json).toEqual({
        restarting: true,
        instance: (https.json as { instance: string }).instance,
      });
      // After answering: an answer read within 40 ms came before the end, which follows 50 ms
      // after it. Slower than that, the runner's load decides the order the test sees, so it is
      // not judged (Linux misses on busy runners, Stream D's triage, 2 December 2026; Codex).
      if (took < 40) expect(asked).toBe(false);
      await kept.restartAsked;
      expect(asked).toBe(true);
    } finally {
      await closeAndWait(kept);
    }
  }, 30000);

  test("is removed when the server stops", async () => {
    const file = server.socket;
    expect(readFileSync(file, "utf8")).toMatch(/^[0-9a-f]{64}\n\d+\n$/);
    await closeAndWait(server);
    expect(existsSync(file)).toBe(false);
  });
});
