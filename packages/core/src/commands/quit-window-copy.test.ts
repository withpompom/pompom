// The stop's question to the Dock app's window copy (docs/dock-step2-plan.md, 2.7): asked of the
// server recorded for the vault, never holding the stop past its wait, never failing it.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { QUIT_COPY_WAIT_MS, quitWindowCopy } from "./service-commands.ts";

let cache: string;
beforeEach(() => {
  cache = mkdtempSync(join(tmpdir(), "pompom-quit-copy-"));
});
afterEach(() => rmSync(cache, { recursive: true, force: true }));

const record = () =>
  writeFileSync(
    join(cache, "server.json"),
    JSON.stringify({ pid: process.pid, port: 4747, instance: "i", vault: "v", socket: "s.sock" }),
  );

test("the wait is at most 10 seconds", () => {
  expect(QUIT_COPY_WAIT_MS).toBeLessThanOrEqual(10_000);
});

test("asks the recorded server to quit the copy, on its control socket", async () => {
  record();
  const asked: unknown[][] = [];
  await quitWindowCopy(cache, {
    ask: async (...a) => {
      asked.push(a);
      return { status: 200, json: { copy: "quit" } };
    },
  });
  expect(asked).toEqual([["s.sock", "POST", "/control/window/quit", {}, QUIT_COPY_WAIT_MS]]);
});

test("a server that never answers holds the stop only for the wait", async () => {
  record();
  const start = Date.now();
  await quitWindowCopy(cache, { ask: () => new Promise(() => {}), waitMs: 200 });
  expect(Date.now() - start).toBeLessThan(2_000);
});

test("a refusal or an older server never fails the stop", async () => {
  record();
  await expect(
    quitWindowCopy(cache, { ask: async () => Promise.reject(new Error("gone")) }),
  ).resolves.toBeUndefined();
});

test("with no server recorded nothing is asked", async () => {
  let asked = false;
  await quitWindowCopy(cache, {
    ask: async () => {
      asked = true;
      return { status: 200, json: {} };
    },
  });
  expect(asked).toBe(false);
});
