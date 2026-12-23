// Pompom's own page sends no body past the largest it ever needs (a 50 MB file attached, as
// base64), counted before the body is parsed, whether the request says its length or not
// (Desk, 29 November 2026: the signed-in /api/* had no limit; guests had theirs).
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer, MAX_ATTACHMENT } from "@pompom/core";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { OWN_BODY_MAX, type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-own-body-"));
const vault = join(work, "vault");
const cache = join(work, "cache");
let server: RunningServer;

type Reply = { status: number; headers: Record<string, unknown>; body: string };

/** One request to the running server; a body given as chunks is sent with no length, chunked. */
function raw(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: Buffer; chunks?: number },
) {
  return new Promise<Reply>((resolve, reject) => {
    let answered = false;
    const req = request(
      {
        host: "127.0.0.1",
        port: server.port,
        path,
        method: init.method ?? "GET",
        headers: { host: `127.0.0.1:${server.port}`, ...init.headers },
      },
      (res) => {
        answered = true;
        let body = "";
        const done = () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        res.on("data", (d) => (body += d));
        res.on("end", done);
        // On Windows a server that answers and closes with the rest of a chunked body unread resets
        // the socket, and the answer's end may never be said (Windows lane, 30 November 2026). The
        // answer read so far is the answer.
        res.on("close", done);
        res.on("error", () => {});
      },
    );
    // A server that answers before the whole body is read may close the socket under the rest.
    req.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code !== "EPIPE" && e.code !== "ECONNRESET") reject(e);
    });
    // Closed with no answer at all: said at once, not left to the test's timeout.
    req.on("close", () => {
      if (!answered) resolve({ status: -1, headers: {}, body: "closed with no answer" });
    });
    const body = init.body;
    if (body && init.chunks) {
      const size = Math.ceil(body.length / init.chunks);
      for (let at = 0; at < body.length; at += size) req.write(body.subarray(at, at + size));
    } else if (body) req.write(body);
    req.end();
  });
}

let signedIn: Record<string, string>;

beforeAll(async () => {
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: 0wnb0dyl1m1tzzzz\nprivate_tags: []\n");
  server = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: cache,
    port: 0,
    spawnBrowser: () => {},
    log: () => {},
  });
  await server.historyReady;
  const link = new URL(server.signInUrl());
  const r = await raw(link.pathname + link.search, {});
  signedIn = {
    "content-type": "application/json",
    cookie: String(r.headers["set-cookie"] ?? "").split(";")[0] as string,
    "x-pompom-session": /<meta name="pompom-header" content="([^"]+)">/.exec(r.body)?.[1] ?? "",
  };
}, 60_000);
afterAll(async () => {
  // Through the shared wait (test/server-close-guard.test.ts): a failed close must stop the removal.
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true });
});

/** A valid `note new` whose whole body is exactly `size` bytes, its words in Chinese and English. */
function noteOf(name: string, size: number): Buffer {
  const head = JSON.stringify({ name, text: "中文 and " }).slice(0, -2);
  const fill = size - Buffer.byteLength(head) - 2;
  return Buffer.concat([Buffer.from(head), Buffer.alloc(fill, "a"), Buffer.from('"}')]);
}

describe("the signed-in page's bodies", () => {
  test("the limit holds the largest file Pompom takes, as base64 in JSON", () => {
    expect(OWN_BODY_MAX).toBeGreaterThanOrEqual(Math.ceil(MAX_ATTACHMENT / 3) * 4 + 1024);
  });

  test.each([
    ["with its length said", undefined],
    ["chunked, with no length", 97],
  ] as const)(
    "one byte past the limit, %s, is refused before it is read",
    async (_, chunks) => {
      const name = `Too big ${chunks ?? "said"}`;
      const body = noteOf(name, OWN_BODY_MAX + 1);
      expect(body.length).toBe(OWN_BODY_MAX + 1);
      const r = await raw("/api/note/new", {
        method: "POST",
        headers: chunks ? signedIn : { ...signedIn, "content-length": String(body.length) },
        body,
        ...(chunks ? { chunks } : {}),
      });
      // On Windows the refusal of a chunked body can be lost to the reset that follows it: the
      // server closes with the rest of the body unread, and Windows drops an answer not yet read
      // when a reset arrives (Windows lanes, 30 November 2026: once the answer with no end, once no
      // answer at all). There the refusal is the note not made and the server still answering.
      if (r.status === -1 && chunks && process.platform === "win32") {
        const after = await raw("/api/note/new", {
          method: "POST",
          headers: { ...signedIn, "content-length": "2" },
          body: Buffer.from("{}"),
        });
        expect(after.status).not.toBe(-1);
      } else {
        expect(r.status).toBe(413);
        expect(JSON.parse(r.body).error.code).toBe("usage");
      }
      expect(existsSync(join(vault, `${name}.md`))).toBe(false);
    },
    60_000,
  );

  test("signed out, a body past the limit is turned away as signed out, unread", async () => {
    const body = noteOf("Signed out", OWN_BODY_MAX + 1);
    const r = await raw("/api/note/new", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(body.length) },
      body,
    });
    expect(r.status).toBe(401);
    expect(existsSync(join(vault, "Signed out.md"))).toBe(false);
  }, 60_000);

  test.each(["/api/note/new", "/control/run/note/new"])(
    "the terminal's socket limits %s the same way",
    async (path) => {
      const name = `Socket ${path.length}`;
      const text = "a".repeat(OWN_BODY_MAX);
      const r = await askServer(server.socket, "POST", path, { name, text });
      // The control client is offered only some commands: past the limit, it is never asked.
      expect(r.status).toBe(413);
      expect(existsSync(join(vault, `${name}.md`))).toBe(false);
    },
    60_000,
  );

  test("a body that goes on past the limit is refused before it ends", async () => {
    // Sends a byte past the limit, chunked, and never ends: the answer must come anyway.
    const name = "Never ends";
    const body = noteOf(name, OWN_BODY_MAX + 1);
    const r = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/api/note/new",
          method: "POST",
          headers: { host: `127.0.0.1:${server.port}`, ...signedIn },
        },
        (res) => {
          resolve(res.statusCode ?? 0);
          res.resume();
          req.destroy();
        },
      );
      req.on("error", (e: NodeJS.ErrnoException) => {
        if (e.code !== "EPIPE" && e.code !== "ECONNRESET") reject(e);
      });
      req.write(body);
    });
    expect(r).toBe(413);
    expect(existsSync(join(vault, `${name}.md`))).toBe(false);
  }, 60_000);

  test("the HTTPS restart's hold takes a token, not a large body", async () => {
    const r = await askServer(server.socket, "POST", "/control/https/hold", {
      token: "a".repeat(4096),
    });
    expect(r.status).toBe(413);
  });

  test("a 50 MB file attached from the page is taken", async () => {
    const data = Buffer.alloc(MAX_ATTACHMENT, 7).toString("base64");
    const body = Buffer.from(JSON.stringify({ name: "large.bin", data }));
    const r = await raw("/api/attach", {
      method: "POST",
      headers: { ...signedIn, "content-length": String(body.length) },
      body,
    });
    expect(r.status, r.body.slice(0, 300)).toBe(200);
    const { path } = JSON.parse(r.body) as { path: string };
    expect(statSync(join(vault, path)).size).toBe(MAX_ATTACHMENT);
  }, 60_000);
});
