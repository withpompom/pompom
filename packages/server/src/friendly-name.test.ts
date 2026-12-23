// The friendly name (14 October 2026): `pompom.localhost` is accepted as this server's host and
// used for the address Pompom opens, only when the server is given it; any name that is not a
// `.localhost` one is never accepted; the app's manifest is served for Add to Dock and Install.

import { lookup } from "node:dns/promises";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-name-"));
const started: RunningServer[] = [];

// Every server closes at once, with time to spare: one by one inside the default 10 s, the hook ran
// out under a busy Mac's load (commit hooks, 21 November 2026), though every test had passed.
afterAll(async () => {
  await Promise.all(started.map((s) => closeAndWait(s)));
  rmSync(work, { recursive: true, force: true });
}, 60_000);

// Whether this computer resolves the name to its own loopbacks alone, as macOS does for any
// `.localhost` name. Some machines do not (GitHub's macOS runners); there Pompom must fall back to
// the plain address, and the tests say which they saw.
const answersItself = lookup("pompom.localhost", { all: true }).then(
  (found) =>
    found.length > 0 && found.every((f) => f.address === "::1" || f.address === "127.0.0.1"),
  () => false,
);

async function serverWith(name: string | undefined, label: string, webInMemory = false) {
  const vault = join(work, `vault-${label}`);
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  const web = join(work, `web-${label}`);
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "index.html"), "<!doctype html><title>Pompom</title>");
  writeFileSync(join(web, "manifest.webmanifest"), '{"name":"Pompom"}');
  const s = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, `cache-${label}`),
    port: 0,
    webRoot: web,
    webInMemory,
    ...(name ? { name } : {}),
  });
  started.push(s);
  return s;
}

function get(port: number, path: string, host: string) {
  return new Promise<{ status: number; type: string | undefined }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      res.resume();
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, type: res.headers["content-type"] }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

test("pompom.localhost is this server's host only when it is given the name", async () => {
  const named = await serverWith("pompom.localhost", "named");
  expect((await get(named.port, "/", `pompom.localhost:${named.port}`)).status).toBe(200);
  expect((await get(named.port, "/", `127.0.0.1:${named.port}`)).status).toBe(200);
  // Another port's name is still someone else.
  expect((await get(named.port, "/", "pompom.localhost:1")).status).toBe(421);
  const plain = await serverWith(undefined, "plain");
  expect((await get(plain.port, "/", `pompom.localhost:${plain.port}`)).status).toBe(421);
}, 60000);

test("the sign-in link uses the name where this computer answers it with itself", async () => {
  const named = started[0] as RunningServer;
  const link = named.signInUrl();
  expect(link).toMatch(
    new RegExp(`^http://(pompom\\.localhost|127\\.0\\.0\\.1):${named.port}/signin\\?code=`),
  );
  // Where this computer answers the name with itself (macOS does), the name; else the plain address.
  const prefix = (await answersItself) ? "http://pompom.localhost:" : "http://127.0.0.1:";
  expect(link.startsWith(prefix)).toBe(true);
});

test("a name that is not a .localhost one is never accepted", async () => {
  const odd = await serverWith("pompom.example.com", "odd");
  expect((await get(odd.port, "/", `pompom.example.com:${odd.port}`)).status).toBe(421);
  expect(odd.signInUrl().startsWith(`http://127.0.0.1:${odd.port}/`)).toBe(true);
}, 60000);

test("the app's manifest is served as one, for Add to Dock and Install", async () => {
  const named = started[0] as RunningServer;
  const r = await get(named.port, "/manifest.webmanifest", `127.0.0.1:${named.port}`);
  expect(r.status).toBe(200);
  expect(r.type).toBe("application/manifest+json");
});

test("the name is used only when Pompom also holds the port on ::1", async () => {
  const named = started[0] as RunningServer;
  // Pompom answers on the IPv6 loopback too, at the same port.
  const six = await new Promise<number>((resolve, reject) => {
    const req = request(
      {
        host: "::1",
        port: named.port,
        path: "/",
        headers: { host: `pompom.localhost:${named.port}` },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      },
    );
    req.on("error", reject);
    req.end();
  });
  expect(six).toBe(200);
  const host = (await answersItself) ? "pompom.localhost" : "127.0.0.1";
  expect(named.shown).toBe(`http://${host}:${named.port}`);
});

test("someone else on ::1 at Pompom's port: the plain address, and the name refused", async () => {
  // Another program takes a port on ::1 first; Pompom then gets that port on 127.0.0.1 only.
  const squatter = createServer((_q, s) => s.end("not Pompom"));
  const port = await new Promise<number>((resolve) =>
    squatter.listen(0, "::1", () => resolve((squatter.address() as { port: number }).port)),
  );
  try {
    const vault = join(work, "vault-squat");
    cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
    const s = await startServer({
      keychain: memoryKeychain(),
      vault,
      cacheDir: join(work, "cache-squat"),
      port,
      name: "pompom.localhost",
    });
    started.push(s);
    expect(s.shown).toBe(`http://127.0.0.1:${port}`);
    expect(s.signInUrl().startsWith(`http://127.0.0.1:${port}/`)).toBe(true);
    expect((await get(port, "/", `pompom.localhost:${port}`)).status).toBe(421);
  } finally {
    await new Promise<void>((r) => squatter.close(() => r()));
  }
}, 60000);

test("installed, the web app is served from memory after an update deletes its files", async () => {
  const s = await serverWith(undefined, "memory", true);
  rmSync(join(work, "web-memory"), { recursive: true });
  const page = await get(s.port, "/", `127.0.0.1:${s.port}`);
  expect(page).toMatchObject({ status: 200, type: expect.stringMatching(/^text\/html/) });
  expect((await get(s.port, "/manifest.webmanifest", `127.0.0.1:${s.port}`)).status).toBe(200);
}, 60000);
