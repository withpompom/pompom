// The served web app's build in the browser's status (11 November 2026): an install from a branch
// keeps the version, so an open page tells a new build by this, and reloads at rest (api.ts).

import { cpSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-build-"));
const started: RunningServer[] = [];
afterAll(async () => {
  for (const s of started) await closeAndWait(s);
  rmSync(work, { recursive: true, force: true });
});

function get(s: RunningServer, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
    (resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: s.port,
          path,
          headers: { host: `127.0.0.1:${s.port}`, ...headers },
        },
        (res) => {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        },
      );
      req.on("error", reject);
      req.end();
    },
  );
}

/** The browser's status, signed in as a browser is. */
async function status(s: RunningServer): Promise<{ build?: string; version?: string }> {
  const link = new URL(s.signInUrl());
  const r = await get(s, link.pathname + link.search);
  const cookie = String(r.headers["set-cookie"] ?? "").split(";")[0] as string;
  const header = /<meta name="pompom-header" content="([^"]+)">/.exec(r.body)?.[1] ?? "";
  const got = await get(s, "/api/status", { cookie, "x-pompom-session": header });
  expect(got.status).toBe(200);
  return JSON.parse(got.body);
}

async function serverWith(label: string, webInMemory: boolean) {
  const vault = join(work, `vault-${label}`);
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  const web = join(work, `web-${label}`);
  mkdirSync(web, { recursive: true });
  writeFileSync(
    join(web, "index.html"),
    '<!doctype html><script src="/assets/index-A.js"></script>',
  );
  const s = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, `cache-${label}`),
    port: 0,
    webRoot: web,
    webInMemory,
  });
  started.push(s);
  return { s, web };
}

test("the status names the served build, and a new build of the page changes it, the version as it was", async () => {
  const { s, web } = await serverWith("disk", false);
  const first = await status(s);
  expect(first.build).toMatch(/^[0-9a-f]{16}$/);
  expect((await status(s)).build).toBe(first.build);
  writeFileSync(
    join(web, "index.html"),
    '<!doctype html><script src="/assets/index-B.js"></script>',
  );
  // A later time, as a rebuild has, however coarse the file system's clock.
  const later = new Date(Date.now() + 5000);
  utimesSync(join(web, "index.html"), later, later);
  const second = await status(s);
  expect(second.build).toMatch(/^[0-9a-f]{16}$/);
  expect(second.build).not.toBe(first.build);
  expect(second.version).toBe(first.version);
}, 60000);

test("a page served from memory has its build too", async () => {
  const { s } = await serverWith("memory", true);
  expect((await status(s)).build).toMatch(/^[0-9a-f]{16}$/);
}, 60000);
