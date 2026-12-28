// HTTPS per user at the server (docs/https-plan.md, section 2), under a test name of its own and a
// stand-in secrets store: the first-byte split and its limits, the plain side that only says where
// Pompom went, the `__Host-` cookie, the feed over wss, sessions and tokens from before the move
// cancelled before any request, renewal without a restart, a missing key waited for, and the
// outside clients' route on the terminal's socket.

import { X509Certificate } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import {
  createServer as createNetServer,
  type Server as NetServer,
  connect as netConnect,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { connect as tlsConnect } from "node:tls";
import {
  askServer,
  COMMANDS,
  Context,
  grantsFile,
  keyNames,
  machineDir,
  makeKeys,
  NoSecretsStore,
  readHttpsFile,
  readSettings,
  renewServer,
  SecretService,
  type SecretStore,
  socketPathFor,
  Vault,
  VaultWriter,
  withHttpsLock,
  writeHttpsFile,
} from "@pompom/core";
import Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { WebSocket } from "ws";
import { closeAndWait } from "../../../test/close-server.ts";
import { STAND_IN } from "../../../test/window-stand-in.ts";
import {
  approveClient,
  clientById,
  holdCancelling,
  requestClient,
} from "../../core/src/privacy/clients.ts";
import { KeyringError, LOCKED } from "../../core/src/secrets/secret-service.ts";
import { type RunningServer, startServer } from "./server.ts";

/**
 * A signal for the window stand-in, written whole: the stand-in polls for the file every 20 ms and
 * reads it at once, so a file seen between its creation and its write read as empty (a JSON parse
 * that threw ended the stand-in, or a tab not named): the Dock window tests' recurring misses on
 * busy runners (Stream D's triage, 2 December 2026).
 */
function signal(file: string, text: string) {
  writeFileSync(`${file}.part`, text);
  renameSync(`${file}.part`, file);
}

const HOST = "pompom-test.localhost";
const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-https-server-"));
const DAY = 86_400_000;

// A screen to open a browser on, as a desktop session has (a Linux runner may have none): without one
// the sign-in opener answers "screen" and never starts the stand-in browser (server.test.ts does the same).
if (process.platform === "linux") process.env.DISPLAY ??= ":0";

function memorySecrets(): SecretStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get: async (a) => map.get(a) ?? null,
    getBytes: async () => null,
    set: async (a, v) => {
      map.set(a, Buffer.from(v).toString());
    },
    delete: async (a) => map.delete(a),
  };
}

const secrets = memorySecrets();
let authority = "";
const started: RunningServer[] = [];

/** Moved, with keys made `daysAgo` ago, so a test can start near a certificate's end. */
async function moved(movedAt = Date.now(), daysAgo = 0) {
  const file = await makeKeys({
    machine: machineDir(),
    secrets,
    host: HOST,
    now: Date.now() - daysAgo * DAY,
  });
  authority = file.authorities.find((a) => a.current)?.cert as string;
  writeHttpsFile(machineDir(), { ...file, state: "moved", movedAt });
}

/** Never moved: no file, no keys, and no certificates' folder (any of it is a trace of a move). */
function neverMoved() {
  rmSync(join(machineDir(), "https.json"), { force: true });
  rmSync(join(machineDir(), "https"), { recursive: true, force: true });
  secrets.map.clear();
}

function vaultCopy(label: string) {
  const vault = join(work, `vault-${label}`);
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  return vault;
}

async function start(label: string, extra: Partial<Parameters<typeof startServer>[0]> = {}) {
  const vault = extra.vault ?? vaultCopy(label);
  const web = join(work, `web-${label}`);
  mkdirSync(web, { recursive: true });
  writeFileSync(join(web, "index.html"), "<!doctype html><title>Pompom</title>");
  const s = await startServer({
    vault,
    cacheDir: join(work, `cache-${label}`),
    port: 0,
    webRoot: web,
    keychain: secrets,
    notifyMac: async () => {},
    ...extra,
  });
  started.push(s);
  return s;
}

/** A request over HTTPS to the test name, trusting the test's authority only. */
function secureGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        servername: HOST,
        ca: authority,
        headers: { host: `${HOST}:${port}`, ...headers },
        agent: false,
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** A JSON POST over HTTPS, as a page at the server's own origin sends it. */
function securePost(
  port: number,
  path: string,
  body: string,
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        servername: HOST,
        ca: authority,
        headers: {
          host: `${HOST}:${port}`,
          origin: `https://${HOST}:${port}`,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        agent: false,
      },
      (res) => {
        let out = "";
        res.on("data", (d) => (out += d));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: out }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

/** A plain-HTTP request at the same port. */
function plainGet(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: { host: `${HOST}:${port}`, ...headers },
        agent: false,
      },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** Whether a socket is closed by the server within `ms`. */
function closedWithin(socket: ReturnType<typeof netConnect>, ms: number) {
  return new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    socket.once("close", () => {
      clearTimeout(t);
      resolve(true);
    });
  });
}

let server: RunningServer;

beforeAll(async () => {
  await moved();
  server = await start("main", {
    frontLimits: {
      waiting: 3,
      waitingMs: 400,
      handshakes: 64,
      handshakeMs: 10_000,
      plain: 16,
      plainMs: 5_000,
      all: 256,
    },
  });
}, 60_000);

// A server a test starts is closed when that test ends, not with the file: each holds its index,
// watchers and copy until closed, and on Linux the file's servers held together grew past 7 GB,
// slowing the last tests past their limit (d-dock-step3, 19 November 2026). Those started for a
// whole describe (beforeAll) are below the mark and close at the end.
let mark = 0;
beforeEach(() => {
  mark = started.length;
});
afterEach(async () => {
  for (const s of started.slice(mark)) await closeAndWait(s);
  started.splice(mark);
});

afterAll(async () => {
  for (const s of started) await closeAndWait(s);
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("one port, the first byte decides", () => {
  test("serves the app over HTTPS, at the one name, with the CSP keeping to it", async () => {
    expect(server.secure).toBe(true);
    expect(server.url).toBe(`https://${HOST}:${server.port}`);
    expect(server.shown).toBe(server.url);
    // The address written for the terminal is the HTTPS one too.
    const record = JSON.parse(readFileSync(join(work, "cache-main", "server.json"), "utf8"));
    expect(record.url).toBe(server.url);
    const r = await secureGet(server.port, "/");
    expect(r.status).toBe(200);
    expect(r.headers["content-security-policy"]).toContain(
      `connect-src https://${HOST}:${server.port} wss://${HOST}:${server.port}`,
    );
    // Another name, even on this port, is not this server.
    expect((await secureGet(server.port, "/", { host: `127.0.0.1:${server.port}` })).status).toBe(
      421,
    );
  });

  test("the plain side gives only the moved page, at every address, and keeps nothing", async () => {
    for (const host of [
      `${HOST}:${server.port}`,
      `127.0.0.1:${server.port}`,
      `localhost:${server.port}`,
    ]) {
      const r = await plainGet(server.port, "/today", { host });
      expect(r.status).toBe(200);
      // The address is Pompom's own, never taken from the request; the path kept (Windows HTTPS
      // plan, section 6), so a bookmark finds the same page at the new address.
      expect(r.body).toContain(
        `Pompom has moved to <a href="https://${HOST}:${server.port}/today">`,
      );
      expect(r.body).toMatch(/do not go past it/);
      expect(r.headers["set-cookie"]).toBeUndefined();
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(r.headers.connection).toBe("close");
    }
    const script = await plainGet(server.port, "/moved.js");
    expect(script.body).toMatch(/localStorage/);
    expect(script.body).not.toMatch(/fetch|XMLHttpRequest|sendBeacon|WebSocket/);
  });

  test("an API request gets the fixed moved answer; the clip bookmark a notice, never a redirect", async () => {
    for (const path of ["/api/status", "/guest/context", "/file/a.png", "/signin/open"]) {
      const post = path.startsWith("/api") || path === "/signin/open";
      const r = await plainGet(server.port, path, {}, post ? "POST" : "GET");
      expect(r.status).toBe(410);
      expect(JSON.parse(r.body).error.code).toBe("moved");
    }
    const clip = await plainGet(server.port, "/clip?url=https://example.com/secret&sel=words");
    expect(clip.status).toBe(200);
    expect(clip.body).toMatch(/clip bookmark has a new address/);
    expect(clip.headers.location).toBeUndefined();
    expect(clip.body).not.toContain("example.com");
  });

  test("a token or an upgrade is refused on the plain side", async () => {
    const t = await plainGet(
      server.port,
      "/guest/context",
      { authorization: `Bearer pp_${"a".repeat(43)}` },
      "POST",
    );
    expect(t.status).toBe(403);
    const signIn = await plainGet(server.port, "/signin?code=abc");
    expect(signIn.status).toBe(403);
    const upgrade = await plainGet(server.port, "/ws", {
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": Buffer.from("the sample nonce").toString("base64"),
    }).catch((e: Error) => ({ status: 0, body: e.message, headers: {} }));
    expect(upgrade.status === 403 || upgrade.status === 0).toBe(true);
  });

  test("a request sent a byte at a time still reaches the plain side", async () => {
    const socket = netConnect(server.port, "127.0.0.1");
    await new Promise((r) => socket.once("connect", r));
    let got = "";
    socket.on("data", (d) => (got += d));
    const closed = new Promise((r) => socket.once("close", r));
    for (const ch of `GET / HTTP/1.1\r\nHost: ${HOST}:${server.port}\r\n\r\n`) {
      socket.write(ch);
      await new Promise((r) => setTimeout(r, 2));
    }
    await closed;
    expect(got).toMatch(/^HTTP\/1.1 200/);
    expect(got).toContain("Pompom has moved");
  });

  test("a connection that sends nothing is closed, and past the limit new ones are closed at once", async () => {
    const silent = netConnect(server.port, "127.0.0.1");
    expect(await closedWithin(silent, 3000)).toBe(true);
    const held = [0, 1, 2].map(() => netConnect(server.port, "127.0.0.1"));
    await Promise.all(held.map((s) => new Promise((r) => s.once("connect", r))));
    await until(() => server.front?.waiting === 3);
    const extra = netConnect(server.port, "127.0.0.1");
    expect(await closedWithin(extra, 200)).toBe(true);
    for (const s of held) s.destroy();
    await until(() => server.front?.waiting === 0);
    // And the port works again.
    expect((await secureGet(server.port, "/")).status).toBe(200);
  });
});

/** Waits for `check`; past `ms`, the error names the wait by its own words, so a failure says which. */
async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end)
      throw new Error(`Timed out after ${ms} ms waiting for: ${String(check).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Sign in over HTTPS: the cookie, and the page's header part. */
async function signIn(s: RunningServer) {
  const url = new URL(s.signInUrl());
  expect(url.origin).toBe(`https://${HOST}:${s.port}`);
  const r = await secureGet(s.port, `${url.pathname}${url.search}`);
  const set = String((r.headers["set-cookie"] as string[])[0]);
  const header = /name="pompom-header" content="([^"]+)"/.exec(r.body)?.[1] as string;
  return { set, cookie: set.split(";")[0] as string, header };
}

describe("past the handshake", () => {
  /** A TLS connection to the test name, handshake done. */
  async function shaken(port: number) {
    const s = tlsConnect({ host: "127.0.0.1", port, servername: HOST, ca: authority });
    await new Promise<void>((resolve, reject) => {
      s.once("secureConnect", () => resolve());
      s.once("error", reject);
    });
    return s;
  }

  test("an idle or slow connection is closed, as a listening server closes one, and the TLS side has a cap", async () => {
    const slow = await start("slow", {
      frontLimits: {
        secure: 2,
        firstRequestMs: 400,
        headersMs: 600,
        requestMs: 600,
        keepAliveMs: 300,
      },
    });
    // Idle after the handshake: closed.
    const idle = await shaken(slow.port);
    expect(await closedWithin(idle, 3000)).toBe(true);
    // Headers sent a line at a time, never finished: closed by the headers' time.
    const trickle = await shaken(slow.port);
    trickle.write(`GET / HTTP/1.1\r\nHost: ${HOST}:${slow.port}\r\n`);
    const writing = setInterval(() => trickle.write("X-Slow: 1\r\n"), 100);
    expect(await closedWithin(trickle, 4000)).toBe(true);
    clearInterval(writing);
    // Idle after an answer, between requests: closed by the keep-alive time.
    const kept = await shaken(slow.port);
    let answered = "";
    kept.on("data", (d) => (answered += d));
    kept.write(`GET / HTTP/1.1\r\nHost: ${HOST}:${slow.port}\r\n\r\n`);
    expect(await closedWithin(kept, 3000)).toBe(true);
    expect(answered).toMatch(/^HTTP\/1.1 200/);
    // A second request's headers trickled after a first answer: closed by Node's own check of
    // the headers' time, which runs only once started for a server that never listens.
    const second = await shaken(slow.port);
    let got = "";
    second.on("data", (d) => (got += d));
    second.write(`GET / HTTP/1.1\r\nHost: ${HOST}:${slow.port}\r\n\r\n`);
    await until(() => got.includes("</title>"));
    second.write(`GET / HTTP/1.1\r\nHost: ${HOST}:${slow.port}\r\n`);
    const again = setInterval(() => second.write("X-Slow: 1\r\n"), 100);
    expect(await closedWithin(second, 5000)).toBe(true);
    clearInterval(again);
    // At most two past the handshake at once; a third is closed at once.
    const a = await shaken(slow.port);
    const b = await shaken(slow.port);
    await until(() => slow.front?.secure === 2);
    const c = await shaken(slow.port).catch(() => undefined);
    if (c) expect(await closedWithin(c, 300)).toBe(true);
    a.destroy();
    b.destroy();
    await until(() => slow.front?.secure === 0);
    await closeAndWait(slow);
  }, 60_000);
});

describe("the loopbacks", () => {
  test("::1 held by another program stops the start, since the name leads there too", async () => {
    // A port another program holds on ::1 only: one free on 127.0.0.1 too, or the start fails there
    // first and says only "in use" (on a busy Linux runner a client's socket had it, 27 November 2026).
    // Picked below 32768, outside the ranges the systems hand out for outgoing sockets and port 0
    // (Linux 32768-60999, macOS and Windows 49152-65535), so no client takes it before the start
    // binds it (Claude's review, 27 November 2026).
    const freeOn = (p: number, host: string) =>
      new Promise<boolean>((resolve) => {
        const probe = createNetServer();
        probe.once("error", () => resolve(false));
        probe.listen(p, host, () => probe.close(() => resolve(true)));
      });
    const holdOn = (p: number, host: string) =>
      new Promise<NetServer | undefined>((resolve) => {
        const held = createNetServer();
        held.once("error", () => resolve(undefined));
        held.listen(p, host, () => resolve(held));
      });
    let other: NetServer | undefined;
    let port = 0;
    for (let tries = 1; tries <= 50 && !other; tries++) {
      port = 20_000 + Math.floor(Math.random() * 12_000);
      if (!(await freeOn(port, "127.0.0.1"))) continue;
      other = await holdOn(port, "::1");
    }
    if (!other) throw new Error("no port below 32768 free on both loopbacks after 50 tries");
    try {
      await expect(start("six-taken", { port })).rejects.toThrow(
        /on ::1 is held by another program/,
      );
    } finally {
      other.close();
    }
  }, 60_000);
});

describe("signed in over HTTPS", () => {
  test("the cookie is __Host-, Secure, HttpOnly and SameSite=Strict", async () => {
    const { set, cookie, header } = await signIn(server);
    expect(set).toMatch(new RegExp(`^__Host-pompom-${server.port}=`));
    expect(set).toMatch(/; Secure; HttpOnly; SameSite=Strict; Path=\//);
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpsRequest(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/api/tag/list",
          method: "POST",
          servername: HOST,
          ca: authority,
          agent: false,
          headers: {
            host: `${HOST}:${server.port}`,
            cookie,
            "x-pompom-session": header,
            "content-type": "application/json",
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end("{}");
    });
    expect(status).not.toBe(401);
  });

  test("the change feed works over wss from the HTTPS origin only", async () => {
    const { cookie, header } = await signIn(server);
    const open = (origin: string) =>
      new Promise<boolean>((resolve) => {
        const ws = new WebSocket(`wss://127.0.0.1:${server.port}/ws`, ["pompom", header], {
          ca: authority,
          servername: HOST,
          headers: { host: `${HOST}:${server.port}`, origin, cookie },
        });
        ws.once("open", () => {
          ws.close();
          resolve(true);
        });
        ws.once("error", () => resolve(false));
      });
    expect(await open(`https://${HOST}:${server.port}`)).toBe(true);
    expect(await open(`http://${HOST}:${server.port}`)).toBe(false);
  });
});

describe("the certificate", () => {
  test("reloads another server's renewed certificate even when no renewal is due here", async () => {
    const fingerprint = () =>
      new Promise<string>((resolve, reject) => {
        const socket = tlsConnect(
          { host: "127.0.0.1", port: server.port, servername: HOST, ca: authority },
          () => {
            resolve(socket.getPeerCertificate().fingerprint256);
            socket.destroy();
          },
        );
        socket.on("error", reject);
      });
    const before = await fingerprint();
    // Another process replaces the shared leaf; this server has no renewal left to do itself.
    const renewedElsewhere = await renewServer({ machine: machineDir(), secrets, host: HOST });
    const expected = new X509Certificate(renewedElsewhere.cert).fingerprint256;
    expect(expected).not.toBe(before);
    expect(await server.renewNow()).toBe(false);
    expect(await fingerprint()).toBe(expected);
    expect((await secureGet(server.port, "/")).status).toBe(200);
  });

  test("is renewed 30 days before its end and loaded without a restart", async () => {
    const fingerprint = () =>
      new Promise<string>((resolve, reject) => {
        const t = tlsConnect(
          { host: "127.0.0.1", port: server.port, servername: HOST, ca: authority },
          () => {
            resolve(t.getPeerCertificate().fingerprint256);
            t.destroy();
          },
        );
        t.on("error", reject);
      });
    const before = await fingerprint();
    expect(await server.renewNow()).toBe(false);
    // The certificate on disk made to end in ten days, as if 794 days had passed.
    await renewServer({ machine: machineDir(), secrets, host: HOST, now: Date.now() - 814 * DAY });
    expect(await server.renewNow()).toBe(true);
    const after = await fingerprint();
    expect(after).not.toBe(before);
    expect((await secureGet(server.port, "/")).status).toBe(200);
  });

  test("a server whose key cannot be read waits and notifies once, rather than crashing", async () => {
    // Both keys gone: a lost server key alone is renewed from the authority's, with no wait.
    const names = keyNames(machineDir());
    const kept = secrets.map.get(names.server) as string;
    const keptAuthority = secrets.map.get(names.authority) as string;
    secrets.map.delete(names.server);
    secrets.map.delete(names.authority);
    const notices: string[] = [];
    const starting = start("nokey", {
      keyRetryMs: 50,
      notifyMac: async (title, body) => {
        notices.push(`${title}: ${body}`);
      },
    });
    await until(() => notices.length > 0, 30_000);
    await new Promise((r) => setTimeout(r, 300));
    expect(notices).toEqual(["Pompom cannot start: Run pompom doctor in Terminal."]);
    secrets.map.set(names.server, kept);
    secrets.map.set(names.authority, keptAuthority);
    const s = await starting;
    expect(s.secure).toBe(true);
    expect(notices).toHaveLength(1);
  }, 60_000);

  test("a moved server whose keyring is locked says to unlock it, never doctor --fix, and serves once it is (Fedora, 19 December 2026)", async () => {
    let locked = true;
    let told = false;
    const vault = vaultCopy("locked-moved");
    const starting = start("locked-moved", {
      vault,
      keyRetryMs: 50,
      keychain: {
        ...secrets,
        get: async (a) => {
          if (locked) throw new KeyringError(LOCKED);
          return secrets.get(a);
        },
      },
      notifyMac: async () => {
        told = true;
      },
    });
    const terminal = new VaultWriter(new Vault(vault), join(work, "cache-locked-moved-terminal"));
    try {
      await until(() => told, 30_000);
      expect(() =>
        terminal.write({ path: "W.md", content: "x", expected: null, author: "you", reason: "" }),
      ).toThrow(/waits to start: the system's secrets store does not answer\. Unlock it/);
    } finally {
      terminal.close();
      locked = false;
    }
    expect((await starting).secure).toBe(true);
  }, 60_000);
});

describe("outside clients on the terminal's socket", () => {
  test("the HTTPS restart gate holds new commands until released", async () => {
    const s = await start("restart-hold");
    const hold = await askServer(s.socket, "POST", "/control/https/hold", {});
    expect(hold.status).toBe(200);
    const token = (hold.json as { token: string }).token;
    expect(typeof token).toBe("string");
    const command = () => askServer(s.socket, "POST", "/api/search", { query: "world" });
    expect((await command()).status).toBe(503);
    await askServer(s.socket, "POST", "/control/https/release", { token: "wrong" });
    expect((await command()).status).toBe(503);
    await askServer(s.socket, "POST", "/control/https/release", { token });
    expect((await command()).status).toBe(200);
  });
  test("pompom mcp reaches Pompom through the socket, with the token from its environment", async () => {
    const vault = join(work, "vault-main");
    const vaultId = readSettings(new Vault(vault)).settings.id as string;
    const c = requestClient(vaultId, { name: "Bridged agent", scope: "read" });
    approveClient(vaultId, c.client.id);
    const mcp = COMMANDS.find((x) => x.name === "mcp");
    if (!mcp) throw new Error("no mcp command");
    const input = new PassThrough();
    const output = new PassThrough();
    let out = "";
    output.on("data", (d) => (out += d));
    const saved = process.env.POMPOM_TOKEN;
    process.env.POMPOM_TOKEN = c.token;
    try {
      const ctx = new Context({
        vault,
        cacheDir: join(work, "cache-main"),
        stdio: { input, output },
      });
      const running = mcp.run(ctx, {});
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`,
      );
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "context", arguments: { topic: "world models" } } })}\n`,
      );
      input.end();
      expect(await running).toEqual({ messages: 2 });
      ctx.close();
    } finally {
      if (saved === undefined) delete process.env.POMPOM_TOKEN;
      else process.env.POMPOM_TOKEN = saved;
    }
    const [first, second] = out
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(first.result.serverInfo.name).toBe("pompom");
    expect(second.result.isError).toBe(false);
    const db = new Database(join(work, "cache-main", "records.db"), { readonly: true });
    const rows = db
      .prepare("select command, outcome from guest_calls where client = ?")
      .all(c.client.id) as { command: string; outcome: string }[];
    db.close();
    expect(rows).toEqual([{ command: "context", outcome: "ok" }]);
  });

  test("asking to connect over the HTTPS port is refused as over plain HTTP (security card S1)", async () => {
    // As a program sends it: no Origin, no cookie, JSON.
    const asked = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpsRequest(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/guest/client/connect",
          method: "POST",
          servername: HOST,
          ca: authority,
          headers: { host: `${HOST}:${server.port}`, "content-type": "application/json" },
          agent: false,
        },
        (res) => {
          let out = "";
          res.on("data", (d) => (out += d));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: out }));
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ name: "Port agent", scope: "read" }));
    });
    expect(asked.status).toBe(403);
    expect(asked.body).toMatch(/pompom client connect/);
    expect(asked.body).not.toMatch(/pp_/);
  });

  test("the socket's guest route checks the token, the grants and the audit as the TCP route does", async () => {
    // Through askServer, as pompom mcp goes: the socket here, the loopback with its key on Windows.
    const guest = (path: string, input: unknown, token?: string) =>
      askServer(server.socket, "POST", path, input, 60_000, {
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
    const asked = (await guest("/guest/client/connect", { name: "Socket agent", scope: "read" }))
      .json as { id: string; token: string };
    expect(asked.token).toMatch(/^pp_/);
    // Waiting: refused, as over TCP.
    expect((await guest("/guest/context", { topic: "world" }, asked.token)).status).toBe(401);
    expect((await guest("/guest/context", { topic: "world" }, `pp_${"B".repeat(43)}`)).status).toBe(
      401,
    );
    // A browser's request is turned away here too.
    const fromPage = await askServer(server.socket, "GET", "/guest/context").catch(() => null);
    expect(fromPage?.status).toBe(405);
    const vaultId = readSettings(new Vault(join(work, "vault-main"))).settings.id as string;
    approveClient(vaultId, asked.id);
    expect((await guest("/guest/context", { topic: "world" }, asked.token)).status).toBe(200);
    // The terminal's commands are not an outside client's: a guest token gets nothing more there.
    expect((await guest("/guest/client/approve", { id: asked.id }, asked.token)).status).toBe(404);
    const db = new Database(join(work, "cache-main", "records.db"), { readonly: true });
    const rows = db
      .prepare("select command, outcome from guest_calls where client = ? order by id")
      .all(asked.id) as { command: string; outcome: string }[];
    db.close();
    expect(rows.map((r) => [r.command, r.outcome])).toEqual(
      expect.arrayContaining([
        ["context", "not waiting"],
        ["context", "ok"],
      ]),
    );
  });
});

describe("the first start in moved", () => {
  test("cancels every session and outside client's token from before the move, before any request", async () => {
    // Plain first, as before the move: no file, no key, no certificates.
    neverMoved();
    const vault = vaultCopy("before");
    const plain = await start("before", { vault });
    expect(plain.secure).toBe(false);
    const code = new URL(plain.signInUrl()).searchParams.get("code") as string;
    const signed = await plainGet(plain.port, `/signin?code=${code}`, {
      host: `127.0.0.1:${plain.port}`,
    });
    expect(signed.status).toBe(200);
    const id = readSettings(new Vault(vault)).settings.id as string;
    const c = requestClient(id, { name: "Old agent", scope: "read" });
    approveClient(id, c.client.id);
    await closeAndWait(plain);
    // Moved now; anything made from here on is kept.
    await moved(Date.now());
    const s = await start("before", { vault });
    expect(clientById(id, c.client.id)?.state).toBe("revoked");
    const db = new Database(join(work, "cache-before", "records.db"), { readonly: true });
    expect(
      (db.prepare("select count(*) as n from browser_sessions").get() as { n: number }).n,
    ).toBe(0);
    db.close();
    // A client that connects after the move keeps its token across the next start.
    const fresh = requestClient(id, { name: "New agent", scope: "read" });
    await closeAndWait(s);
    await start("before", { vault });
    expect(clientById(id, fresh.client.id)?.state).toBe("waiting");
  }, 60_000);

  test("a server still on plain HTTP when moved is written stops at once, and what it issued since does not survive", async () => {
    neverMoved();
    const vault = vaultCopy("late");
    const plain = await start("late", { vault, httpsCheckMs: 50 });
    expect(plain.secure).toBe(false);
    const movedAt = Date.now();
    await new Promise((r) => setTimeout(r, 20));
    // Issued after the moment `moved` records, by the server still on plain HTTP: a browser
    // session and an outside client's token.
    const code = new URL(plain.signInUrl()).searchParams.get("code") as string;
    const signed = await plainGet(plain.port, `/signin?code=${code}`, {
      host: `127.0.0.1:${plain.port}`,
    });
    expect(signed.status).toBe(200);
    const id = readSettings(new Vault(vault)).settings.id as string;
    const late = requestClient(id, { name: "Late agent", scope: "read" });
    approveClient(id, late.client.id);
    // A request let in before the move, its body still coming when `moved` is written.
    const cookie = String((signed.headers["set-cookie"] as string[])[0]).split(";")[0] as string;
    const header = /name="pompom-header" content="([^"]+)"/.exec(signed.body)?.[1] as string;
    const body = JSON.stringify({ note: "世界模型综述.md" });
    let answer = "";
    const answered = new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: plain.port,
          path: "/api/note/headings",
          method: "POST",
          headers: {
            host: `127.0.0.1:${plain.port}`,
            cookie,
            "x-pompom-session": header,
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
          },
          agent: false,
        },
        (res) => {
          res.on("data", (d) => (answer += d));
          res.on("end", () => resolve(res.statusCode ?? 0));
        },
      );
      req.on("error", reject);
      req.write(body.slice(0, 5));
      setTimeout(async () => {
        await moved(movedAt);
        req.end(body.slice(5));
      }, 300);
    });
    expect(await answered).toBe(410);
    expect(answer).not.toContain("headings");
    // It answers nothing but "moved" from now on, and ends.
    const r = await plainGet(
      plain.port,
      "/api/status",
      { host: `127.0.0.1:${plain.port}` },
      "POST",
    );
    expect(r.status).toBe(410);
    expect(JSON.parse(r.body).error.code).toBe("moved");
    expect(await plain.lost).toMatch(/moved to HTTPS/);
    await closeAndWait(plain);
    const s = await start("late", { vault });
    expect(s.secure).toBe(true);
    expect(clientById(id, late.client.id)?.state).toBe("revoked");
    const db = new Database(join(work, "cache-late", "records.db"), { readonly: true });
    expect(
      (db.prepare("select count(*) as n from browser_sessions").get() as { n: number }).n,
    ).toBe(0);
    db.close();
  }, 60_000);

  test("a secrets store that does not answer keeps a plain user from serving at all until it does", async () => {
    neverMoved();
    let answering = false;
    const flaky: SecretStore = {
      ...secrets,
      get: async (a) => {
        if (!answering) throw new Error("locked");
        return secrets.get(a);
      },
    };
    const notices: string[] = [];
    let up = false;
    const vault = vaultCopy("flaky");
    const starting = start("flaky", {
      vault,
      keychain: flaky,
      keyRetryMs: 50,
      notifyMac: async (title) => {
        notices.push(title);
      },
    }).then((x) => {
      up = true;
      return x;
    });
    await until(() => notices.length > 0, 30_000);
    await new Promise((r) => setTimeout(r, 200));
    expect(up).toBe(false);
    expect(notices).toEqual(["Pompom cannot start"]);
    // A terminal writing meanwhile is told the server waits to start, and why: never to try again
    // once it has finished, which waiting would not bring (D's upgrade pass, Linux finding 2).
    const terminal = new VaultWriter(new Vault(vault), join(work, "cache-flaky-terminal"));
    const write = () =>
      terminal.write({
        path: "Waiting.md",
        content: "x\n",
        expected: null,
        author: "you",
        reason: "",
      });
    try {
      expect(write).toThrow(
        /^The Pompom server \(process \d+\) holds the vault while it waits to start: the system's secrets store does not answer\. Unlock it if the system asks; the server tries again each minute\.$/,
      );
      answering = true;
      await starting;
      // Started: the waiting note is gone, and the usual words are back.
      expect(write).toThrow(/being written by the Pompom server/);
      expect(write).not.toThrow(/waits to start/);
    } finally {
      terminal.close();
      // A failed check still lets the server start, so it is closed with the others, never left
      // retrying with the vault held.
      answering = true;
      await starting.catch(() => {});
    }
    const s = await starting;
    // Never taken for moved: no key and no file is plain, and recorded so for a later start.
    expect(s.secure).toBe(false);
    expect(readHttpsFile(machineDir())).toMatchObject({ state: "plain", authorities: [] });
  }, 60_000);

  test("a start waiting on the store, which then finds a terminal moving to HTTPS, says the move, not the store (Claude review, round 4)", async () => {
    neverMoved();
    let answering = false;
    const flaky: SecretStore = {
      ...secrets,
      get: async (a) => {
        if (!answering) throw new Error("locked");
        return secrets.get(a);
      },
    };
    const notices: string[] = [];
    const vault = vaultCopy("flaky-move");
    const starting = start("flaky-move", {
      vault,
      keychain: flaky,
      keyRetryMs: 50,
      notifyMac: async (title) => {
        notices.push(title);
      },
    });
    const terminal = new VaultWriter(new Vault(vault), join(work, "cache-flaky-move-terminal"));
    const said = () => {
      try {
        terminal.write({ path: "W.md", content: "x\n", expected: null, author: "you", reason: "" });
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let locked = false;
    try {
      // Waiting in its retry loop for the store (the start's own move wait is another path).
      await until(() => notices.length > 0, 30_000);
      expect(said()).toMatch(/waits to start: the system's secrets store does not answer/);
      // A terminal starts moving to HTTPS and holds the lock; then the store answers.
      const terminalMove = withHttpsLock(machineDir(), async () => {
        locked = true;
        await held;
      });
      await until(() => locked, 10_000);
      answering = true;
      await until(() => said().includes("a move to HTTPS"), 30_000);
      expect(said()).toMatch(
        /waits to start: a move to HTTPS started in a terminal has not finished\. Finish or cancel it there\.$/,
      );
      release();
      await terminalMove;
      const s = await starting;
      expect(s.secure).toBe(false);
    } finally {
      release();
      terminal.close();
      answering = true;
      await starting.catch(() => {});
    }
  }, 60_000);

  test("a start waiting on a move's leftovers says so, not that the store is silent (Codex r2)", async () => {
    neverMoved();
    // The certificates' folder without a file or a key: the store answers, but the move decides.
    mkdirSync(join(machineDir(), "https"), { recursive: true });
    const vault = vaultCopy("traces");
    const starting = start("traces", { vault, keyRetryMs: 50 });
    const terminal = new VaultWriter(new Vault(vault), join(work, "cache-traces-terminal"));
    const said = () => {
      try {
        terminal.write({ path: "W.md", content: "x\n", expected: null, author: "you", reason: "" });
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    try {
      await until(() => said().includes("waits to start"), 30_000);
      expect(said()).toMatch(/waits to start: its HTTPS certificates are here but its key is not/);
    } finally {
      terminal.close();
      // The leftovers gone, the start reads plain and serves, and is closed with the others.
      rmSync(join(machineDir(), "https"), { recursive: true, force: true });
      await starting.catch(() => {});
    }
  }, 60_000);

  test("a start waiting for a terminal's move to HTTPS says so beside the vault lock (Codex)", async () => {
    neverMoved();
    const vault = vaultCopy("move-wait");
    let release = () => {};
    const released = new Promise<void>((r) => {
      release = r;
    });
    let entered = () => {};
    const holding = new Promise<void>((r) => {
      entered = r;
    });
    // A terminal moving, at its trust prompt, holds the HTTPS lock.
    const terminalMove = withHttpsLock(machineDir(), async () => {
      entered();
      await released;
    });
    await holding;
    const starting = start("move-wait", { vault });
    const terminal = new VaultWriter(new Vault(vault), join(work, "cache-move-wait-terminal"));
    const write = () =>
      terminal.write({
        path: "Waiting.md",
        content: "x\n",
        expected: null,
        author: "you",
        reason: "",
      });
    try {
      // The start gives the lock up to 10 seconds a try, then notes that it waits.
      await until(() => {
        try {
          write();
        } catch (error) {
          return /waits to start: a move to HTTPS started in a terminal/.test(
            (error as Error).message,
          );
        }
        return false;
      }, 30_000);
      release();
      await terminalMove;
      await starting;
      expect(write).toThrow(/being written by the Pompom server/);
    } finally {
      terminal.close();
      release();
      await terminalMove.catch(() => {});
      await starting.catch(() => {});
    }
  }, 60_000);

  test("a keyring that is not running waits too, though Linux's store says it holds nothing (Codex)", async () => {
    neverMoved();
    let running = false;
    const backend = {
      get: async (a: string) => {
        if (!running) throw new NoSecretsStore();
        return secrets.map.get(a) ?? null;
      },
      set: async () => {},
      delete: async () => false,
    };
    const notices: string[] = [];
    let up = false;
    const starting = start("no-keyring", {
      keychain: new SecretService({ backend }),
      keyRetryMs: 50,
      notifyMac: async (title) => {
        notices.push(title);
      },
    }).then((x) => {
      up = true;
      return x;
    });
    await until(() => notices.length > 0, 30_000);
    await new Promise((r) => setTimeout(r, 200));
    expect(up).toBe(false);
    expect(readHttpsFile(machineDir())).toBe("none");
    running = true;
    expect((await starting).secure).toBe(false);
    expect(readHttpsFile(machineDir())).toMatchObject({ state: "plain" });
  }, 60_000);
});

/**
 * A guest call from another program (a separate Node process, as an impostor's or another
 * account's would be): over HTTPS trusting the test's authority, or plain HTTP, at the port.
 */
async function replayFromAnotherProgram(
  port: number,
  token: string,
  secure: boolean,
): Promise<number> {
  const { execFile } = await import("node:child_process");
  const script = `
    const mod = require(process.env.SECURE === "1" ? "node:https" : "node:http");
    const body = JSON.stringify({ topic: "world" });
    const req = mod.request({
      host: "127.0.0.1", port: Number(process.env.PORT), path: "/guest/context", method: "POST",
      servername: process.env.HOST_NAME, ca: process.env.CA, agent: false,
      headers: { host: process.env.HOST_NAME + ":" + process.env.PORT, authorization: "Bearer " + process.env.TOKEN,
        "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    }, (res) => { res.resume(); res.on("end", () => { process.stdout.write(String(res.statusCode)); }); });
    req.on("error", (e) => { process.stdout.write("error " + e.message); });
    req.end(body);`;
  const out = await new Promise<string>((resolve, reject) =>
    execFile(
      process.execPath,
      ["-e", script],
      {
        env: {
          PATH: process.env.PATH ?? "",
          PORT: String(port),
          TOKEN: token,
          SECURE: secure ? "1" : "0",
          HOST_NAME: HOST,
          CA: authority,
        },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    ),
  );
  return Number(out);
}

/**
 * A guest call over the terminal's socket, as `pompom mcp` makes it: through askServer, so on
 * Windows it goes by the loopback with the socket's key file, as the terminal does there.
 */
async function socketGuest(socket: string, path: string, input: unknown, token: string) {
  const r = await askServer(socket, "POST", path, input, 60_000, {
    headers: { authorization: `Bearer ${token}` },
  });
  return r.status;
}

describe("connected apps' tokens at the browser's address (Windows HTTPS plan, section 7)", () => {
  // A server of its own, moved with keys made now: earlier tests make new keys, which the main
  // server no longer serves.
  let server: RunningServer;
  beforeAll(async () => {
    await moved();
    server = await start("apps", { vault: vaultCopy("apps-main") });
  }, 60_000);
  const mainId = () => readSettings(new Vault(join(work, "vault-apps-main"))).settings.id as string;
  let made = 0;
  const app = (id: string, which: "codex" | "claude-desktop" | "antigravity" = "codex") => {
    const c = requestClient(id, { name: `App ${made++}`, scope: "append", app: which });
    approveClient(id, c.client.id);
    return c;
  };

  test("the terminal's socket takes a connected app's token, as pompom mcp sends it", async () => {
    const id = mainId();
    const c = app(id);
    expect(await socketGuest(server.socket, "/guest/context", { topic: "world" }, c.token)).toBe(
      200,
    );
    expect(clientById(id, c.client.id)?.state).toBe("approved");
  });

  test("at the HTTPS port a connected app's token is refused and the app cancelled; a hand-set token still works", async () => {
    const id = mainId();
    const c = app(id);
    expect(await replayFromAnotherProgram(server.port, c.token, true)).toBe(401);
    const after = clientById(id, c.client.id);
    expect(after?.state).toBe("revoked");
    expect(after?.cancelled).toBe("browser");
    // Cancelled for good: the terminal's socket no longer takes it either.
    expect(await socketGuest(server.socket, "/guest/context", { topic: "world" }, c.token)).toBe(
      401,
    );
    // A client given its token by hand is not a connected app: the route checks it as always.
    const hand = requestClient(id, { name: `By hand ${made++}`, scope: "read" });
    approveClient(id, hand.client.id);
    expect(await replayFromAnotherProgram(server.port, hand.token, true)).toBe(200);
    expect(clientById(id, hand.client.id)?.state).toBe("approved");
  }, 30_000);

  test("on the plain side a connected app's token is looked up, refused and its app cancelled", async () => {
    const id = mainId();
    const c = app(id, "claude-desktop");
    expect(await replayFromAnotherProgram(server.port, c.token, false)).toBe(403);
    expect(clientById(id, c.client.id)?.state).toBe("revoked");
    expect(clientById(id, c.client.id)?.cancelled).toBe("browser");
    // Any other token is refused there too, and left as it is.
    const hand = requestClient(id, { name: `By hand ${made++}`, scope: "read" });
    approveClient(id, hand.client.id);
    expect(await replayFromAnotherProgram(server.port, hand.token, false)).toBe(403);
    expect(clientById(id, hand.client.id)?.state).toBe("approved");
  }, 30_000);

  test("capture refuses a connected app's token at the HTTPS port before reading the body", async () => {
    const id = mainId();
    const c = app(id, "antigravity");
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpsRequest(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/guest/capture/submit",
          method: "POST",
          servername: HOST,
          ca: authority,
          agent: false,
          headers: {
            host: `${HOST}:${server.port}`,
            authorization: `Bearer ${c.token}`,
            "content-type": "application/octet-stream",
            // A body promised and never sent: an answer can only come before it is read.
            "content-length": String(10 * 1024 * 1024),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
          req.destroy();
        },
      );
      req.on("error", (e) => {
        if (!(e as NodeJS.ErrnoException).code?.startsWith("ECONNRESET")) reject(e);
      });
      req.write("x");
    });
    expect(status).toBe(401);
    expect(clientById(id, c.client.id)?.cancelled).toBe("browser");
  }, 30_000);

  test("a connected app's token at the feed's upgrade, over HTTPS or on the plain side, is refused and its app cancelled", async () => {
    const id = mainId();
    for (const secure of [true, false]) {
      const c = app(id);
      const status = await new Promise<number>((resolve, reject) => {
        const opts = {
          host: "127.0.0.1",
          port: server.port,
          path: "/ws",
          agent: false as const,
          headers: {
            host: `${HOST}:${server.port}`,
            connection: "Upgrade",
            upgrade: "websocket",
            "sec-websocket-version": "13",
            "sec-websocket-key": Buffer.from("the sample nonce").toString("base64"),
            authorization: `Bearer ${c.token}`,
          },
        };
        const req = secure
          ? httpsRequest({ ...opts, servername: HOST, ca: authority })
          : httpRequest(opts);
        req.on("response", (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("upgrade", () => resolve(101));
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(403);
      expect(clientById(id, c.client.id)?.cancelled).toBe("browser");
    }
  }, 30_000);

  test("requests Node or its adapter would turn away by themselves still cancel a connected app's token", async () => {
    const id = mainId();
    const raw = (secure: boolean, text: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = secure
          ? tlsConnect({ host: "127.0.0.1", port: server.port, servername: HOST, ca: authority })
          : netConnect({ host: "127.0.0.1", port: server.port });
        let got = "";
        socket.on(secure ? "secureConnect" : "connect", () => socket.write(text));
        socket.on("data", (d) => (got += d));
        socket.on("close", () => resolve(got));
        socket.on("error", (e) => (got ? resolve(got) : reject(e)));
        setTimeout(() => socket.destroy(), 3000);
      });
    const host = `${HOST}:${server.port}`;
    for (const secure of [true, false]) {
      for (const request of [
        (t: string) => `OPTIONS * HTTP/1.1\r\nHost: ${host}\r\nAuthorization: Bearer ${t}\r\n\r\n`,
        (t: string) => `GET / HTTP/1.1\r\nHost: [\r\nAuthorization: Bearer ${t}\r\n\r\n`,
        (t: string) =>
          `GET / HTTP/1.1\r\nHost: ${host}\r\nExpect: something-else\r\nAuthorization: Bearer ${t}\r\n\r\n`,
        (t: string) =>
          `CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\nAuthorization: Bearer ${t}\r\n\r\n`,
      ]) {
        const c = app(id);
        await raw(secure, request(c.token));
        expect(clientById(id, c.client.id)?.cancelled, `${secure} ${request("T")}`).toBe("browser");
      }
    }
  }, 60_000);

  test("before any move, plain HTTP is the browser's address too", async () => {
    neverMoved();
    const vault = vaultCopy("apps-plain");
    const plain = await start("apps-plain", { vault });
    expect(plain.secure).toBe(false);
    const id = readSettings(new Vault(vault)).settings.id as string;
    const c = app(id);
    expect(await replayFromAnotherProgram(plain.port, c.token, false)).toBe(401);
    expect(clientById(id, c.client.id)?.cancelled).toBe("browser");
    const kept = app(id);
    expect(await socketGuest(plain.socket, "/guest/context", { topic: "world" }, kept.token)).toBe(
      200,
    );
    await closeAndWait(plain);
  }, 60_000);

  test("a cancelling held from before a restart is written at the next start, before any request", async () => {
    neverMoved();
    const vault = vaultCopy("apps-held");
    const first = await start("apps-held", { vault });
    const id = readSettings(new Vault(vault)).settings.id as string;
    const c = app(id);
    await closeAndWait(first);
    holdCancelling(id, c.token);
    const s = await start("apps-held", { vault });
    expect(clientById(id, c.client.id)).toMatchObject({ state: "revoked", cancelled: "browser" });
    expect(await socketGuest(s.socket, "/guest/context", { topic: "world" }, c.token)).toBe(401);
    await closeAndWait(s);
  }, 60_000);

  test("a cancelling that could be written nowhere is still written once it can be, and refused until then", async () => {
    neverMoved();
    const vault = vaultCopy("apps-nowhere");
    const s = await start("apps-nowhere", { vault });
    const id = readSettings(new Vault(vault)).settings.id as string;
    const c = app(id);
    const guest = () => socketGuest(s.socket, "/guest/context", { topic: "world" }, c.token);
    expect(await guest()).toBe(200);
    const clients = grantsFile(id, "clients");
    const kept = readFileSync(clients);
    // Neither file can be written: the list cannot be read, and a folder is in the other's place.
    writeFileSync(clients, "{");
    mkdirSync(grantsFile(id, "cancelling"));
    expect(await replayFromAnotherProgram(s.port, c.token, false)).toBe(401);
    rmdirSync(grantsFile(id, "cancelling"));
    // The list reads again, the app in it as it was: its token stays refused, then is cancelled.
    writeFileSync(clients, kept);
    expect(clientById(id, c.client.id)?.state).toBe("approved");
    expect(await guest()).toBe(401);
    await expect
      .poll(() => clientById(id, c.client.id)?.cancelled, { timeout: 15_000 })
      .toBe("browser");
    expect(await guest()).toBe(401);
    await closeAndWait(s);
  }, 60_000);

  test("the first start in moved keeps connected apps only when the move said every server cancels them at the browser", async () => {
    for (const keepApps of [true, false]) {
      neverMoved();
      const label = `apps-moved-${keepApps}`;
      const vault = vaultCopy(label);
      const plain = await start(label, { vault });
      const id = readSettings(new Vault(vault)).settings.id as string;
      const connected = app(id);
      const hand = requestClient(id, { name: `By hand ${made++}`, scope: "read" });
      approveClient(id, hand.client.id);
      // The server says it enforces the rule, which the move asks before writing `moved`.
      const said = (await askServer(plain.socket, "GET", "/control/https")).json as {
        appTokens?: unknown;
        version?: unknown;
      };
      expect(said.appTokens).toBe(1);
      expect(typeof said.version).toBe("string");
      await closeAndWait(plain);
      await moved(Date.now());
      const file = readHttpsFile(machineDir());
      if (typeof file === "string" || !file) throw new Error("no https.json");
      writeHttpsFile(machineDir(), { ...file, ...(keepApps ? { keepApps: true } : {}) });
      const s = await start(label, { vault });
      expect(s.secure).toBe(true);
      expect(clientById(id, connected.client.id)?.state).toBe(keepApps ? "approved" : "revoked");
      // A token given by hand goes at the move whatever: Pompom cannot know where else it went.
      expect(clientById(id, hand.client.id)?.state).toBe("revoked");
      expect(clientById(id, hand.client.id)?.cancelled).toBe("move");
      if (keepApps)
        expect(
          await socketGuest(s.socket, "/guest/context", { topic: "world" }, connected.token),
        ).toBe(200);
      await closeAndWait(s);
    }
  }, 120_000);
});

describe("the Dock app's window copy after a restart (dock-step2-plan, 2.6)", () => {
  /** A stand-in copy in `mode`, its log, and a way to start a server on one vault and cache. */
  function setUp(label: string, mode: string) {
    const dir = mkdtempSync(join(tmpdir(), `pompom-window-${label}-`));
    const script = join(dir, "stand-in.cjs");
    writeFileSync(script, STAND_IN);
    const ca = join(dir, "ca.pem");
    writeFileSync(ca, authority);
    const log = join(dir, "log");
    writeFileSync(log, "");
    const vault = vaultCopy(label);
    const read = () => readFileSync(log, "utf8");
    const until = async (ok: () => boolean) => {
      for (let t = 0; t < 1500 && !ok(); t++) await new Promise((r) => setTimeout(r, 20));
      // The copy's log tail with it, so a miss says how far the copy got (recurring triage, 2 Dec).
      expect(
        ok(),
        `Timed out waiting for: ${String(ok).slice(0, 200)}\ncopy log tail:\n${read().slice(-3000)}`,
      ).toBe(true);
    };
    // A copy come back is attached once the server has found it genuine and taken it, not when
    // its upgrade answered 101: the server's first request to it then (the window state) is the
    // sign. A show sent between the two found no copy and went to the tabs (a flake on a busy
    // runner, 27 November 2026).
    const adopted = () =>
      until(() => {
        const l = read();
        const at = l.lastIndexOf("attach 101");
        return at >= 0 && l.indexOf('"op":"window-state"', at) > at;
      });
    // A restart keeps the server's port, as Pompom's own does: the session's cookie is named by it.
    const serve = (port = 0, extra: Partial<Parameters<typeof startServer>[0]> = {}) =>
      start(label, {
        vault,
        port,
        windowBuilt: true,
        webkitGatePassed: true,
        windowCopy: {
          program: process.execPath,
          machine: dir,
          args: [script, log, mode, ca, socketPathFor(vault)],
          defaultVault: true,
        },
        peerCheck: async () => true,
        spawnBrowser: async () => {},
        ...extra,
      });
    const cleanUp = () => {
      for (const m of read().matchAll(/started (\d+)/g))
        try {
          process.kill(Number(m[1]), "SIGKILL");
        } catch {}
      rmSync(dir, { recursive: true, force: true });
    };
    return { read, until, adopted, serve, cleanUp, ca, log, machine: dir, vault };
  }

  test.skipIf(process.platform === "win32")(
    "the own-app button never retires and replaces a copy come back with no window session (Codex, dock-steps4-6-plan 6.4)",
    async () => {
      const t = setUp("window-signin-app-adopted", "signin-silent");
      try {
        const first = await t.serve();
        const port = Number(new URL(first.url).port);
        await t.until(() => /^token /m.test(t.read()));
        await closeAndWait(first);
        const second = await t.serve(port);
        await t.adopted();
        const asked = await securePost(port, "/signin/open", '{"app":true}');
        expect(JSON.parse(asked.body)).toMatchObject({ opened: false, reason: "appFailed" });
        await new Promise((r) => setTimeout(r, 1_000));
        // The adopted copy stays; no second is started for the button.
        expect(t.read().match(/started \d+/g)?.length).toBe(1);
        expect(t.read()).not.toContain('"op":"retire"');
        await closeAndWait(second);
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "Safari's signed-out page is told a copy runs only while one does, and asking starts none (dock-steps4-6-plan 6.4)",
    async () => {
      const t = setUp("window-signin-app", "signin-silent");
      let launched = 0;
      try {
        const s = await t.serve(0, {
          spawnBrowser: async () => {
            launched++;
          },
        });
        const port = Number(new URL(s.url).port);
        await t.until(() => /^token /m.test(t.read()));
        // The copy never answers its sign-in ("signin-silent"): the app's show fails, and no tab,
        // app or browser is opened in its place (Claude's review).
        const silent = await securePost(port, "/signin/open", '{"app":true}');
        expect(JSON.parse(silent.body)).toMatchObject({ opened: false, reason: "appFailed" });
        expect(launched).toBe(0);
        const running = await secureGet(port, "/signin/app");
        expect(running.status).toBe(200);
        expect(running.headers["cache-control"]).toBe("no-store");
        expect(JSON.parse(running.body)).toEqual({ app: true });
        // Quit as a stop does: no copy runs, and the page is told so.
        await askServer(s.socket, "POST", "/control/window/quit", {}, 10_000);
        expect(JSON.parse((await secureGet(port, "/signin/app")).body)).toEqual({ app: false });
        await new Promise((r) => setTimeout(r, 300));
        expect(t.read().match(/started \d+/g)?.length).toBe(1);
        // Asked to show Pompom with no copy running: says so, starts none and opens no browser.
        const none = await securePost(port, "/signin/open", '{"app":true}');
        expect(JSON.parse(none.body)).toMatchObject({ opened: false, reason: "noApp" });
        await new Promise((r) => setTimeout(r, 300));
        expect(t.read().match(/started \d+/g)?.length).toBe(1);
        expect(launched).toBe(0);
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "the user's Quit is kept across a restart, and the terminal's open brings the copy back (dock-steps4-6-plan 6.1)",
    async () => {
      // Each copy, once attached, says quit-asked, as the user's Quit, and ends.
      const t = setUp("window-person-quit", "quit-after-token");
      const starts = () => t.read().match(/started \d+/g)?.length ?? 0;
      try {
        const first = await t.serve();
        await t.until(() => starts() === 1);
        await t.until(() => existsSync(join(t.machine, "window-quit.json")));
        await new Promise((r) => setTimeout(r, 300));
        expect(starts()).toBe(1);
        const port = Number(new URL(first.url).port);
        await closeAndWait(first);
        // An update's restart: the Quit holds, no copy starts.
        const second = await t.serve(port);
        await new Promise((r) => setTimeout(r, 1_000));
        expect(starts()).toBe(1);
        // The user opens Pompom: `pompom open` runs in the terminal's own process and asks the
        // control socket's `show`.
        await askServer(second.socket, "POST", "/control/run/show", {}, 15_000);
        await t.until(() => starts() === 2);
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "an adopted copy keeps its window session: its cookie and header still work, and a show goes to it without a new sign-in",
    async () => {
      const t = setUp("window-back", "signin-silent");
      try {
        const first = await t.serve();
        await t.until(() => /^token /m.test(t.read()));
        await askServer(first.socket, "POST", "/control/run/show", {});
        const [, status, cookie, header] = /redeemed (\d+) (\S+) (\S+)/.exec(t.read()) ?? [];
        expect(status).toBe("200");
        await closeAndWait(first);
        const second = await t.serve(Number(new URL(first.url).port));
        await t.adopted();
        await t.until(() => t.read().split(/^token /m).length === 3);
        const after = await secureGet(Number(new URL(second.url).port), "/api/status", {
          cookie: cookie as string,
          "x-pompom-session": header as string,
        });
        expect(after.status).toBe(200);
        const shown = await askServer(second.socket, "POST", "/control/run/show", {});
        expect(shown.json).toMatchObject({ shown: "tab", app: true });
        expect(t.read().split('"op":"sign-in"').length).toBe(2);
        expect(t.read().match(/started \d+/g)?.length).toBe(1);
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "quit over the control socket (a stop) ends the copy's window session, its cookie refused after, and the next server starts a fresh copy (2.7)",
    async () => {
      const t = setUp("window-quit", "signin-silent");
      try {
        const first = await t.serve();
        await t.until(() => /^token /m.test(t.read()));
        await askServer(first.socket, "POST", "/control/run/show", {});
        const [, status, cookie, header] = /redeemed (\d+) (\S+) (\S+)/.exec(t.read()) ?? [];
        expect(status).toBe("200");
        const port = Number(new URL(first.url).port);
        const auth = { cookie: cookie as string, "x-pompom-session": header as string };
        expect((await secureGet(port, "/api/status", auth)).status).toBe(200);
        const quit = await askServer(first.socket, "POST", "/control/window/quit", {}, 10_000);
        expect(quit.json).toEqual({ copy: "quit" });
        expect(t.read()).toContain('"op":"quit"');
        expect((await secureGet(port, "/api/status", auth)).status).toBe(401);
        // No copy is started again by this server; its hashes are gone, so none comes back to the
        // next, which starts a fresh one at once.
        await new Promise((r) => setTimeout(r, 300));
        expect(t.read().match(/started \d+/g)?.length).toBe(1);
        await closeAndWait(first);
        const second = await t.serve(port);
        await t.until(() => (t.read().match(/started \d+/g)?.length ?? 0) === 2);
        expect(t.read()).not.toContain("attach 101");
        expect(
          (await secureGet(Number(new URL(second.url).port), "/api/status", auth)).status,
        ).toBe(401);
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "an adopted copy with no window session is retired when a window is wanted, and the fresh copy signs in over its pipe",
    async () => {
      const t = setUp("window-retire", "signin");
      try {
        const first = await t.serve();
        await t.until(() => /^token /m.test(t.read()));
        await closeAndWait(first);
        const second = await t.serve();
        await t.adopted();
        await askServer(second.socket, "POST", "/control/run/show", {});
        const log = t.read();
        // Retired, then a second copy started, which alone was asked to sign in, and did.
        const retired = log.indexOf('"op":"retire"');
        const fresh = log.indexOf("started", log.indexOf("started") + 1);
        expect(retired).toBeGreaterThan(0);
        expect(fresh).toBeGreaterThan(retired);
        expect(log.indexOf('"op":"sign-in"')).toBeGreaterThan(fresh);
        expect(log).toMatch(/^signin 200 /m);
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );
  test.skipIf(process.platform === "win32")(
    "a restart while the window signs in keeps the session it redeemed, and the same copy comes back signed in (Codex, Fable, 2.8)",
    async () => {
      const t = setUp("window-mid-signin", "signin-silent");
      try {
        const first = await t.serve();
        await t.until(() => /^token /m.test(t.read()));
        // The show waits on the sign-in's answer, which this copy never gives.
        const showing = askServer(first.socket, "POST", "/control/run/show", {}).catch(() => {});
        await t.until(() => /redeemed 200 /.test(t.read()));
        const [, , cookie, header] = /redeemed (\d+) (\S+) (\S+)/.exec(t.read()) ?? [];
        // An orderly restart closes the pipe before the answer: no refusal, so nothing is ended.
        await closeAndWait(first);
        await showing;
        const second = await t.serve(Number(new URL(first.url).port));
        await t.adopted();
        const after = await secureGet(Number(new URL(second.url).port), "/api/status", {
          cookie: cookie as string,
          "x-pompom-session": header as string,
        });
        expect(after.status).toBe(200);
        expect(t.read().match(/started \d+/g)?.length).toBe(1);
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "a move to HTTPS: the copy started on plain HTTP comes back with no window session, is retired when a window is wanted, and the fresh copy signs in (2.8)",
    async () => {
      neverMoved();
      const t = setUp("window-move", "signin");
      try {
        const plain = await t.serve();
        expect(plain.secure).toBe(false);
        await t.until(() => /^token /m.test(t.read()));
        // Without HTTPS the copy is never signed in.
        expect(t.read()).not.toContain('"op":"sign-in"');
        await closeAndWait(plain);
        await moved(Date.now());
        // ca.pem holds the authority of the move just made, which the copy trusts.
        writeFileSync(t.ca, authority);
        const secure = await t.serve();
        expect(secure.secure).toBe(true);
        await t.adopted();
        const [old] = [...t.read().matchAll(/started (\d+)/g)].map((m) => Number(m[1]));
        await askServer(secure.socket, "POST", "/control/run/show", {});
        const log = t.read();
        const retired = log.indexOf('"op":"retire"');
        const fresh = log.indexOf("started", log.indexOf("started") + 1);
        expect(retired).toBeGreaterThan(0);
        expect(fresh).toBeGreaterThan(retired);
        expect(log.indexOf('"op":"sign-in"')).toBeGreaterThan(fresh);
        expect(log).toMatch(/^signin 200 /m);
        // The retired copy has gone: one tile.
        await t.until(() => {
          try {
            process.kill(old as number, 0);
            return false;
          } catch {
            return true;
          }
        });
      } finally {
        t.cleanUp();
        await moved();
      }
    },
    60_000,
  );
  /**
   * A feed as a window's page opens it, with the window session's cookie and header, saying its
   * tab (and `app` when given): the `show` messages it is sent, as they come.
   */
  async function windowFeed(port: number, cookie: string, header: string, said: object) {
    const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, ["pompom", header], {
      ca: authority,
      servername: HOST,
      headers: { host: `${HOST}:${port}`, origin: `https://${HOST}:${port}`, cookie },
    });
    const shows: string[] = [];
    const notices: Record<string, unknown>[] = [];
    /** Shows and notices in the order they came, as "show <landing>" and "notice <kind>". */
    const order: string[] = [];
    ws.on("message", (d) => {
      const m = JSON.parse(String(d)) as { type?: string; landing?: string; kind?: string };
      if (m.type === "show" && m.landing) {
        shows.push(m.landing);
        order.push(`show ${m.landing}`);
      }
      if (m.type === "notice") {
        const { type: _t, id: _i, ...notice } = m as Record<string, unknown>;
        notices.push(notice);
        order.push(`notice ${m.kind}`);
      }
    });
    try {
      await new Promise((r, j) => {
        ws.once("open", r);
        ws.once("error", j);
      });
    } catch (error) {
      // A refused feed names itself, and whether its session still answers (cloud Mac 403, 27 Nov).
      const status = await secureGet(port, "/api/status", {
        cookie,
        "x-pompom-session": header,
      }).then(
        (r) => r.status,
        (e) => String(e),
      );
      throw new Error(
        `feed ${JSON.stringify(said)} refused (${String(error)}); the session's /api/status: ${status}; at ${new Date().toISOString()}`,
      );
    }
    ws.send(JSON.stringify(said));
    return { ws, shows, notices, order };
  }
  /** The window signed in by a first show: its cookie and header, as the stand-in logged them. */
  async function signedInWindow(t: ReturnType<typeof setUp>, s: RunningServer) {
    await t.until(() => t.read().includes('"op":"menu-list"'));
    const first = await askServer(s.socket, "POST", "/control/run/show", {});
    expect(first.json).toMatchObject({ shown: "tab", app: true });
    const [, status, cookie, header] = /redeemed (\d+) (\S+) (\S+)/.exec(t.read()) ?? [];
    expect(status).toBe("200");
    // With HTTPS on, the copy is never told Pompom is in the browser only.
    expect(t.read()).not.toContain('"op":"browser-only"');
    return {
      cookie: cookie as string,
      header: header as string,
      port: Number(new URL(s.url).port),
    };
  }

  test.skipIf(process.platform === "win32")(
    "a show's place reaches the tab the window named over that page's own feed, and no other (dock-step3-plan, 3.1)",
    async () => {
      const t = setUp("window-tab", "signin-tab");
      const state = { x: 30, y: 40, width: 1000, height: 700, zoom: 1.5 };
      writeFileSync(
        join(t.machine, "window-state.json"),
        JSON.stringify({ version: 1, slots: { 0: state } }),
      );
      try {
        const s = await t.serve();
        const w = await signedInWindow(t, s);
        const a = await windowFeed(w.port, w.cookie, w.header, { tab: "tabA", focused: true });
        const b = await windowFeed(w.port, w.cookie, w.header, { tab: "tabB", focused: true });
        // The show frame itself carries no place: the page's feed does (3.1).
        signal(`${t.log}.tab`, "tabA");
        const r = await askServer(s.socket, "POST", "/control/run/show", { note: "Notes/a b.md" });
        expect(r.json).toMatchObject({ shown: "tab", app: true });
        expect(r.json).not.toHaveProperty("placed");
        await t.until(() => a.shows.length === 1);
        expect(a.shows).toEqual(["#/note/Notes/a%20b.md"]);
        signal(`${t.log}.tab`, "tabB");
        await askServer(s.socket, "POST", "/control/run/show", { note: "Notes/c.md" });
        await t.until(() => b.shows.length === 1);
        expect(b.shows).toEqual(["#/note/Notes/c.md"]);
        expect(a.shows).toHaveLength(1);
        const sent = t
          .read()
          .split("\n")
          .filter((l) => l.includes('"op":"show"'))
          .map((l) => JSON.parse(l).fields);
        expect(sent.length).toBeGreaterThan(0);
        for (const fields of sent) expect(fields).toEqual({ slot: 0, state });
        const signIn = t
          .read()
          .split("\n")
          .find((line) => line.includes('"op":"sign-in"'));
        expect(JSON.parse(signIn as string).fields).toMatchObject({ slot: 0, state });
        // A tab named that has not connected yet is waited for; one that never does leaves the
        // window forward without the place.
        signal(`${t.log}.tab`, "tabC");
        const waiting = askServer(s.socket, "POST", "/control/run/show", { note: "Notes/d.md" });
        await new Promise((r) => setTimeout(r, 500));
        const c = await windowFeed(w.port, w.cookie, w.header, { tab: "tabC" });
        expect((await waiting).json).toMatchObject({ shown: "tab", app: true });
        expect(c.shows).toEqual(["#/note/Notes/d.md"]);
        signal(`${t.log}.tab`, "tabGone");
        const missed = await askServer(s.socket, "POST", "/control/run/show", {
          note: "Notes/e.md",
        });
        expect(missed.json).toMatchObject({ shown: "tab", app: true, placed: false });
        for (const f of [a, b, c]) {
          expect(f.shows).not.toContain("#/note/Notes/e.md");
          f.ws.close();
        }
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  /** The copy's show requests so far, from its log. */
  const showsAsked = (t: ReturnType<typeof setUp>) =>
    t
      .read()
      .split("\n")
      .filter((l) => l.includes('"op":"show"')).length;

  test.skipIf(process.platform === "win32")(
    "a drop of captures on the tile: an open window comes forward where it stands and says how many went to Captures; with none open, Pompom shows Today (dock-steps4-6-plan, 4.4)",
    async () => {
      const t = setUp("window-drop", "signin-tab");
      try {
        const s = await t.serve();
        const w = await signedInWindow(t, s);
        // The window's page, on its note; another window's page used since.
        const a = await windowFeed(w.port, w.cookie, w.header, { tab: "tabA", focused: true });
        await new Promise((r) => setTimeout(r, 50));
        const b = await windowFeed(w.port, w.cookie, w.header, { tab: "tabB", focused: true });
        signal(`${t.log}.tab`, "tabA");
        const before = showsAsked(t);
        // A signal seen before its words are written (empty) is waited for, never the stand-in's
        // end: the busy runners' miss, made certain (Stream D's triage, 2 December 2026).
        writeFileSync(`${t.log}.drop`, "");
        await t.until(() => t.read().includes("signal not ready .drop"));
        expect(t.read()).not.toContain("sent dropped");
        signal(`${t.log}.drop`, JSON.stringify({ captured: 2, opened: false, windowOpen: true }));
        await t.until(() => a.notices.length === 1);
        expect(a.notices).toEqual([{ kind: "captured", count: 2 }]);
        // Brought forward, never moved off its note (rule 15); the other window told nothing.
        expect(showsAsked(t)).toBe(before + 1);
        expect(a.shows).toEqual([]);
        expect(b.notices).toEqual([]);
        // The copy saw no window of its own, but a page of Pompom's is open (a browser tab, or a
        // window opened since the drop): it stays on its note, told the line (Claude's review).
        signal(`${t.log}.drop`, JSON.stringify({ captured: 1, opened: false, windowOpen: false }));
        await t.until(() => a.notices.length === 2);
        expect(a.notices[1]).toEqual({ kind: "captured", count: 1 });
        expect(a.shows).toEqual([]);
        // Nothing open at all: Today, where the card sits, and no line.
        for (const f of [a, b]) f.ws.close();
        await new Promise((r) => setTimeout(r, 300));
        signal(`${t.log}.drop`, JSON.stringify({ captured: 1, opened: false, windowOpen: false }));
        await new Promise((r) => setTimeout(r, 300));
        const c = await windowFeed(w.port, w.cookie, w.header, {
          tab: "tabA",
          focused: true,
        }).catch((error) => {
          // The copy's log tail says whether a sign-in again replaced the window's session.
          throw new Error(`${String(error)}\ncopy log tail:\n${t.read().slice(-3000)}`);
        });
        await t.until(() => c.shows.length === 1);
        expect(c.shows).toEqual(["#/"]);
        await new Promise((r) => setTimeout(r, 300));
        expect(c.notices).toEqual([]);
        c.ws.close();
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "a drop's refusal and an own open's refusal are said in the window the show brought forward, never in the tab used last; with a Markdown file in the drop it shows first, then the line (dock-steps4-6-plan, 4.4)",
    async () => {
      const t = setUp("window-drop-why", "signin-tab");
      try {
        const s = await t.serve();
        const w = await signedInWindow(t, s);
        const a = await windowFeed(w.port, w.cookie, w.header, { tab: "tabA", focused: true });
        await new Promise((r) => setTimeout(r, 50));
        const b = await windowFeed(w.port, w.cookie, w.header, { tab: "tabB", focused: true });
        signal(`${t.log}.tab`, "tabA");
        // Nothing captured, one refused: the window first, then why, in the page's fixed reasons.
        signal(
          `${t.log}.drop`,
          JSON.stringify({ captured: 0, refused: "grew", opened: false, windowOpen: true }),
        );
        await t.until(() => a.notices.length === 1);
        expect(a.notices).toEqual([{ kind: "not captured", reason: "unreadable" }]);
        // An own open refused (not Markdown): told in that window too, not in tabB, used last.
        const odd = join(t.machine, "list.csv");
        writeFileSync(odd, "a,b\n");
        signal(`${t.log}.received`, JSON.stringify([odd]));
        await t.until(() => a.notices.length === 2);
        expect(a.notices[1]).toEqual({ kind: "why", reason: "not-markdown" });
        // Markdown and a capture in one drop, told back to back: the file shows, then the line
        // counts the capture in the window that file's show brought, never in the one an earlier
        // show brought (Claude's review: the line once went ahead of the open).
        signal(`${t.log}.tab`, "tabB");
        await askServer(s.socket, "POST", "/control/run/show", {});
        signal(`${t.log}.tab`, "tabA");
        // Another program's open of a file not there comes between, and is never waited for in its
        // place (Codex): the drop's number matches its own open only.
        const md = join(t.vault, "Attention.md");
        signal(
          `${t.log}.received`,
          JSON.stringify([
            { paths: [md], drop: 5 },
            { ownAct: false, paths: ["/no/such/file.md"] },
          ]),
        );
        signal(
          `${t.log}.drop`,
          JSON.stringify({ drop: 5, captured: 1, opened: true, windowOpen: true }),
        );
        await t.until(() => a.notices.length === 3);
        expect(a.notices[2]).toEqual({ kind: "captured", count: 1 });
        expect(a.shows).toEqual(["#/note/Attention.md"]);
        // The file first, then its line (Codex).
        expect(a.order.slice(-2)).toEqual(["show #/note/Attention.md", "notice captured"]);
        expect(b.notices).toEqual([]);
        expect(b.shows).toEqual([]);
        // A line kept for a window whose page has not connected goes to that window's page only,
        // never to another page that speaks first (Codex).
        signal(`${t.log}.tab`, "tabC");
        signal(
          `${t.log}.drop`,
          JSON.stringify({ drop: 6, captured: 2, opened: false, windowOpen: true }),
        );
        await new Promise((r) => setTimeout(r, 500));
        const d = await windowFeed(w.port, w.cookie, w.header, { tab: "tabD", focused: true });
        const c = await windowFeed(w.port, w.cookie, w.header, { tab: "tabC" });
        await t.until(() => c.notices.length === 1);
        expect(c.notices).toEqual([{ kind: "captured", count: 2 }]);
        expect(d.notices).toEqual([]);
        for (const f of [c, d]) f.ws.close();
        for (const f of [a, b]) f.ws.close();
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "with the window off, a drop's Markdown opens a new tab, and its line reaches that tab, known by its show's mark, never a tab the user opened meanwhile, whichever spoke first (Codex's rechecks, dock-steps4-6-plan 4.4)",
    async () => {
      const t = setUp("window-drop-tab", "signin-tab");
      const launched: string[] = [];
      try {
        const s = await t.serve(0, {
          webkitGatePassed: false,
          spawnBrowser: async (program, args) => {
            for (const a of [program, ...args])
              if (a.endsWith(".html")) launched.push(readFileSync(a, "utf8"));
          },
        });
        await t.until(() => t.read().includes('"op":"menu-list"'));
        const md = join(t.vault, "Attention.md");
        signal(`${t.log}.received`, JSON.stringify([{ paths: [md], drop: 3 }]));
        await t.until(() => launched.length === 1);
        const code = /code=([A-Za-z0-9_-]+)/.exec(launched[0] as string)?.[1] as string;
        const port = Number(new URL(s.url).port);
        const signed = await secureGet(port, `/signin?code=${code}`);
        const cookie = String(signed.headers["set-cookie"] ?? "").split(";")[0] as string;
        const header = /name="pompom-header" content="([^"]+)"/.exec(signed.body)?.[1] as string;
        // The sign-in page leaves the show's mark for the tab it opens.
        const shown = /name="pompom-shown" content="([^"]+)"/.exec(signed.body)?.[1] as string;
        expect(shown).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
        // A tab the user opens while Pompom's own is still loading speaks first (Codex's second
        // recheck): the line is never its.
        const other = await windowFeed(port, cookie, header, { tab: "t2", focused: true });
        await new Promise((r) => setTimeout(r, 100));
        // Pompom's own tab connects and says its show, before the drop's captures are answered.
        const first = await windowFeed(port, cookie, header, { tab: "t1", focused: true, shown });
        await new Promise((r) => setTimeout(r, 300));
        // Reloaded while the captures are answered (Codex's third recheck): gone when the line
        // comes, back under a new name that says the same show.
        first.ws.close();
        await new Promise((r) => setTimeout(r, 200));
        signal(
          `${t.log}.drop`,
          JSON.stringify({ drop: 3, captured: 1, opened: true, windowOpen: false }),
        );
        await new Promise((r) => setTimeout(r, 300));
        const tab = await windowFeed(port, cookie, header, { tab: "t1b", focused: true, shown });
        await t.until(() => tab.notices.length === 1);
        expect(tab.notices).toEqual([{ kind: "captured", count: 1 }]);
        await new Promise((r) => setTimeout(r, 300));
        expect(other.notices).toEqual([]);
        expect(first.notices).toEqual([]);
        for (const f of [tab, other]) f.ws.close();
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "a copy of the new tab says the same show: closed before the line, the line still reaches the tab left open (Codex's fourth recheck, dock-steps4-6-plan 4.4)",
    async () => {
      const t = setUp("window-drop-copy", "signin-tab");
      const launched: string[] = [];
      try {
        const s = await t.serve(0, {
          webkitGatePassed: false,
          spawnBrowser: async (program, args) => {
            for (const a of [program, ...args])
              if (a.endsWith(".html")) launched.push(readFileSync(a, "utf8"));
          },
        });
        await t.until(() => t.read().includes('"op":"menu-list"'));
        const md = join(t.vault, "Attention.md");
        signal(`${t.log}.received`, JSON.stringify([{ paths: [md], drop: 3 }]));
        await t.until(() => launched.length === 1);
        const code = /code=([A-Za-z0-9_-]+)/.exec(launched[0] as string)?.[1] as string;
        const port = Number(new URL(s.url).port);
        const signed = await secureGet(port, `/signin?code=${code}`);
        const cookie = String(signed.headers["set-cookie"] ?? "").split(";")[0] as string;
        const header = /name="pompom-header" content="([^"]+)"/.exec(signed.body)?.[1] as string;
        // The sign-in page leaves the show's mark for the tab it opens.
        const shown = /name="pompom-shown" content="([^"]+)"/.exec(signed.body)?.[1] as string;
        expect(shown).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
        // A tab the user opens while Pompom's own is still loading speaks first (Codex's second
        // recheck): the line is never its.
        const other = await windowFeed(port, cookie, header, { tab: "t2", focused: true });
        await new Promise((r) => setTimeout(r, 100));
        // Pompom's own tab connects and says its show, before the drop's captures are answered.
        const tab = await windowFeed(port, cookie, header, { tab: "t1", focused: true, shown });
        await new Promise((r) => setTimeout(r, 200));
        // The user copies the tab (its storage comes with it), then closes the copy.
        const copy = await windowFeed(port, cookie, header, { tab: "t1c", focused: true, shown });
        await new Promise((r) => setTimeout(r, 200));
        copy.ws.close();
        await new Promise((r) => setTimeout(r, 200));
        signal(
          `${t.log}.drop`,
          JSON.stringify({ drop: 3, captured: 1, opened: true, windowOpen: false }),
        );
        await t.until(() => tab.notices.length === 1);
        expect(tab.notices).toEqual([{ kind: "captured", count: 1 }]);
        await new Promise((r) => setTimeout(r, 300));
        expect(other.notices).toEqual([]);
        expect(copy.notices).toEqual([]);
        for (const f of [tab, other]) f.ws.close();
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "eight copies of the new tab opened and closed never push out the tab still open (Codex's fifth recheck, dock-steps4-6-plan 4.4)",
    async () => {
      const t = setUp("window-drop-copies", "signin-tab");
      const launched: string[] = [];
      try {
        const s = await t.serve(0, {
          webkitGatePassed: false,
          spawnBrowser: async (program, args) => {
            for (const a of [program, ...args])
              if (a.endsWith(".html")) launched.push(readFileSync(a, "utf8"));
          },
        });
        await t.until(() => t.read().includes('"op":"menu-list"'));
        const md = join(t.vault, "Attention.md");
        signal(`${t.log}.received`, JSON.stringify([{ paths: [md], drop: 3 }]));
        await t.until(() => launched.length === 1);
        const code = /code=([A-Za-z0-9_-]+)/.exec(launched[0] as string)?.[1] as string;
        const port = Number(new URL(s.url).port);
        const signed = await secureGet(port, `/signin?code=${code}`);
        const cookie = String(signed.headers["set-cookie"] ?? "").split(";")[0] as string;
        const header = /name="pompom-header" content="([^"]+)"/.exec(signed.body)?.[1] as string;
        const shown = /name="pompom-shown" content="([^"]+)"/.exec(signed.body)?.[1] as string;
        const tab = await windowFeed(port, cookie, header, { tab: "t1", focused: true, shown });
        await new Promise((r) => setTimeout(r, 200));
        // Eight copies, each opened (saying the same show) and closed before the line.
        const copies = [];
        for (let i = 0; i < 8; i++) {
          const copy = await windowFeed(port, cookie, header, {
            tab: `t1c${i}`,
            focused: true,
            shown,
          });
          await new Promise((r) => setTimeout(r, 100));
          copy.ws.close();
          await new Promise((r) => setTimeout(r, 100));
          copies.push(copy);
        }
        signal(
          `${t.log}.drop`,
          JSON.stringify({ drop: 3, captured: 1, opened: true, windowOpen: false }),
        );
        await t.until(() => tab.notices.length === 1);
        expect(tab.notices).toEqual([{ kind: "captured", count: 1 }]);
        for (const c of copies) expect(c.notices).toEqual([]);
        tab.ws.close();
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "a drop's line for a new tab not yet connected is kept for that tab alone; with no tab open at all it is kept for the next that opens, never lost (Codex's second recheck, dock-steps4-6-plan 4.4)",
    async () => {
      const t = setUp("window-drop-kept", "signin-tab");
      const launched: string[] = [];
      try {
        const s = await t.serve(0, {
          webkitGatePassed: false,
          spawnBrowser: async (program, args) => {
            for (const a of [program, ...args])
              if (a.endsWith(".html")) launched.push(readFileSync(a, "utf8"));
          },
        });
        await t.until(() => t.read().includes('"op":"menu-list"'));
        const port = Number(new URL(s.url).port);
        const md = join(t.vault, "Attention.md");
        signal(`${t.log}.received`, JSON.stringify([{ paths: [md], drop: 4 }]));
        await t.until(() => launched.length === 1);
        const code = /code=([A-Za-z0-9_-]+)/.exec(launched[0] as string)?.[1] as string;
        // The drop is answered before Pompom's own tab has loaded.
        await new Promise((r) => setTimeout(r, 300));
        signal(
          `${t.log}.drop`,
          JSON.stringify({ drop: 4, captured: 2, opened: true, windowOpen: false }),
        );
        await new Promise((r) => setTimeout(r, 300));
        const signed = await secureGet(port, `/signin?code=${code}`);
        const cookie = String(signed.headers["set-cookie"] ?? "").split(";")[0] as string;
        const header = /name="pompom-header" content="([^"]+)"/.exec(signed.body)?.[1] as string;
        const shown = /name="pompom-shown" content="([^"]+)"/.exec(signed.body)?.[1] as string;
        // The user's own tab speaks first: the kept line waits for the show's tab.
        const other = await windowFeed(port, cookie, header, { tab: "t2", focused: true });
        await new Promise((r) => setTimeout(r, 200));
        const tab = await windowFeed(port, cookie, header, { tab: "t1", focused: true, shown });
        await t.until(() => tab.notices.length === 1);
        expect(tab.notices).toEqual([{ kind: "captured", count: 2 }]);
        expect(other.notices).toEqual([]);
        for (const f of [tab, other]) f.ws.close();
        await new Promise((r) => setTimeout(r, 300));
        // A drop whose opens this server never saw (started since), with no tab open: kept, and
        // said in the next tab that opens.
        signal(
          `${t.log}.drop`,
          JSON.stringify({ drop: 9, captured: 1, opened: true, windowOpen: false }),
        );
        await new Promise((r) => setTimeout(r, 300));
        const next = await windowFeed(port, cookie, header, { tab: "t3", focused: true });
        await t.until(() => next.notices.length === 1);
        expect(next.notices).toEqual([{ kind: "captured", count: 1 }]);
        next.ws.close();
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  /** Each sign-in frame's fields, and each code the stand-in redeemed, from the log. */
  const signIns = (t: ReturnType<typeof setUp>) =>
    t
      .read()
      .split("\n")
      .filter((l) => l.includes('"op":"sign-in"'))
      .map((l) => JSON.parse(l).fields as Record<string, unknown>);
  const redeemed = (t: ReturnType<typeof setUp>) =>
    [...t.read().matchAll(/redeemed (\d+) (\S+) (\S+)/g)].map(([, status, cookie, header]) => ({
      status,
      auth: { cookie: cookie as string, "x-pompom-session": header as string },
    }));

  test.skipIf(process.platform === "win32")(
    "a window signed out under its copy is signed in again where it stands, its old session ended; past three in ten minutes it shows its line until Sign in asks (3.9)",
    async () => {
      const t = setUp("window-again", "signin-tab");
      try {
        const s = await t.serve();
        const w = await signedInWindow(t, s);
        const old = { cookie: w.cookie, "x-pompom-session": w.header };
        expect((await secureGet(w.port, "/api/status", old)).status).toBe(200);
        for (let n = 2; n <= 4; n++) {
          signal(`${t.log}.signed-out`, "");
          await t.until(() => redeemed(t).length === n);
          const asked = signIns(t)[n - 1] ?? {};
          // Where it stands: no window place, never brought forward.
          expect(asked.again).toBe(true);
          expect(asked).not.toHaveProperty("slot");
          const now = redeemed(t)[n - 1];
          expect(now?.status).toBe("200");
          expect((await secureGet(w.port, "/api/status", now?.auth ?? {})).status).toBe(200);
          const before = redeemed(t)[n - 2];
          expect((await secureGet(w.port, "/api/status", before?.auth ?? {})).status).toBe(401);
        }
        // The fourth within ten minutes: no sign-in, the copy told to show its line.
        signal(`${t.log}.signed-out`, "");
        await t.until(() => t.read().includes('"op":"signed-out-line"'));
        await new Promise((r) => setTimeout(r, 300));
        expect(signIns(t)).toHaveLength(4);
        // Its Sign in asks for one more, and only one within a few seconds.
        signal(`${t.log}.asked`, "");
        await t.until(() => redeemed(t).length === 5);
        expect(signIns(t)[4]?.again).toBe(true);
        signal(`${t.log}.asked`, "");
        await new Promise((r) => setTimeout(r, 500));
        expect(signIns(t)).toHaveLength(5);
        // The show queue is unharmed: a show still goes to the window.
        const r = await askServer(s.socket, "POST", "/control/run/show", {});
        expect(r.json).toMatchObject({ shown: "tab", app: true });
      } finally {
        t.cleanUp();
      }
    },
    90_000,
  );

  test.skipIf(process.platform === "win32")(
    "one loss told by every window is one sign-in again; past the cap the lost session still ends (3.9, Codex xhigh 5 and 6)",
    async () => {
      const t = setUp("window-again-once", "signin-tab");
      try {
        const s = await t.serve();
        const w = await signedInWindow(t, s);
        // Three windows say so at once: one sign-in again, and its session stays good.
        signal(`${t.log}.signed-out`, "3");
        await t.until(() => redeemed(t).length === 2);
        await new Promise((r) => setTimeout(r, 800));
        expect(signIns(t)).toHaveLength(2);
        const now = redeemed(t)[1]?.auth ?? {};
        expect((await secureGet(w.port, "/api/status", now)).status).toBe(200);
        // Two more losses, each once the one before is done: the cap of three is reached.
        for (let n = 3; n <= 4; n++) {
          signal(`${t.log}.signed-out`, "");
          await t.until(() => redeemed(t).length === n);
        }
        const last = redeemed(t)[3]?.auth ?? {};
        expect((await secureGet(w.port, "/api/status", last)).status).toBe(200);
        // The fourth loss: no sign-in, but the session it lost ends all the same.
        signal(`${t.log}.signed-out`, "");
        await t.until(() => t.read().includes('"op":"signed-out-line"'));
        expect(signIns(t)).toHaveLength(4);
        expect((await secureGet(w.port, "/api/status", last)).status).toBe(401);
        // Sign in pressed, and a late report from another window while it runs: the report is the
        // same loss, so the session Sign in made stays good (Codex's last recheck).
        signal(`${t.log}.asked-then-out`, "");
        await t.until(() => redeemed(t).length === 5);
        await new Promise((r) => setTimeout(r, 800));
        expect(signIns(t)).toHaveLength(5);
        const asked = redeemed(t)[4]?.auth ?? {};
        expect((await secureGet(w.port, "/api/status", asked)).status).toBe(200);
      } finally {
        t.cleanUp();
      }
    },
    90_000,
  );

  test.skipIf(process.platform === "win32")(
    "an adopted copy signed out under it is retired, and the fresh copy signs in over its pipe (3.9)",
    async () => {
      const t = setUp("window-again-adopted", "signin-tab");
      try {
        const first = await t.serve();
        await t.until(() => /^token /m.test(t.read()));
        await signedInWindow(t, first);
        const port = Number(new URL(first.url).port);
        await closeAndWait(first);
        const second = await t.serve(port);
        await t.adopted();
        const old = redeemed(t)[0]?.auth ?? {};
        expect((await secureGet(port, "/api/status", old)).status).toBe(200);
        signal(`${t.log}.signed-out`, "");
        await t.until(() => redeemed(t).length === 2);
        const log = t.read();
        const retired = log.indexOf('"op":"retire"');
        const fresh = log.indexOf("started", log.indexOf("started") + 1);
        expect(retired).toBeGreaterThan(0);
        expect(fresh).toBeGreaterThan(retired);
        // The fresh copy's first sign-in, over its pipe: brought forward as any first one.
        const asked = signIns(t)[1] ?? {};
        expect(asked).not.toHaveProperty("again");
        expect((await secureGet(port, "/api/status", old)).status).toBe(401);
        expect((await secureGet(port, "/api/status", redeemed(t)[1]?.auth ?? {})).status).toBe(200);
        void second;
      } finally {
        t.cleanUp();
      }
    },
    90_000,
  );

  test.skipIf(process.platform === "win32")(
    "a copy that says no window is signed in is signed in first, then shown (3.1)",
    async () => {
      const t = setUp("window-out", "signin-tab");
      try {
        const s = await t.serve();
        await signedInWindow(t, s);
        signal(`${t.log}.out`, "");
        const r = await askServer(s.socket, "POST", "/control/run/show", {});
        expect(r.json).toMatchObject({ shown: "tab", app: true });
        expect(t.read().split('"op":"sign-in"').length).toBe(3);
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );

  test.skipIf(process.platform === "win32")(
    "a window's page that says it is the app is never taken for the Chromium app: no app recorded, never raised by open -b (3.1)",
    async () => {
      const t = setUp("window-not-app", "signin-tab");
      const spawned: string[][] = [];
      try {
        const s = await t.serve(0, {
          webApp: async () => "local.pompom.test-app",
          appSystem: () => "darwin",
          spawnBrowser: async (_program, args) => {
            spawned.push([...args]);
          },
        });
        const w = await signedInWindow(t, s);
        const page = await windowFeed(w.port, w.cookie, w.header, {
          tab: "w1",
          app: true,
          focused: true,
        });
        // The copy gone, a show falls back to the tabs: the window's tab is not one of them, and
        // with no app window recorded nothing runs `open -b`.
        const pid = Number(/started (\d+)/.exec(t.read())?.[1]);
        process.kill(pid, "SIGKILL");
        await new Promise((r) => setTimeout(r, 300));
        await askServer(s.socket, "POST", "/control/run/show", { note: "Notes/a b.md" });
        expect(spawned.some((a) => a.includes("local.pompom.test-app"))).toBe(false);
        expect(page.shows).toEqual([]);
        // And the session's row never says the app window was seen: a show after a restart, with no
        // copy, would otherwise raise the app (the copy coming back above can hide that).
        const db = new Database(join(work, "cache-window-not-app", "records.db"), {
          readonly: true,
        });
        expect(
          (
            db
              .prepare("select count(*) as n from browser_sessions where app_seen is not null")
              .get() as { n: number }
          ).n,
        ).toBe(0);
        db.close();
        page.ws.close();
      } finally {
        t.cleanUp();
      }
    },
    60_000,
  );
});

describe("the Dock app's window copy signs in over its pipe (dock-step2-plan, 2.5)", () => {
  test.skipIf(process.platform === "win32")(
    "a code redeemed by a window that then fails leaves no session behind, and the window is not asked to show (Codex)",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "pompom-window-ends-"));
      const script = join(dir, "stand-in.cjs");
      writeFileSync(script, STAND_IN);
      const ca = join(dir, "ca.pem");
      writeFileSync(ca, authority);
      const log = join(dir, "log");
      writeFileSync(log, "");
      const read = () => readFileSync(log, "utf8");
      const until = async (ok: () => boolean) => {
        for (let t = 0; t < 1500 && !ok(); t++) await new Promise((r) => setTimeout(r, 20));
        expect(ok()).toBe(true);
      };
      const s = await start("window-ends", {
        windowBuilt: true,
        webkitGatePassed: true,
        windowCopy: {
          program: process.execPath,
          args: [script, log, "signin-ends", ca],
          defaultVault: true,
        },
        peerCheck: async () => true,
        spawnBrowser: async () => {},
      });
      try {
        await until(() => read().includes('"op":"menu-list"'));
        await askServer(s.socket, "POST", "/control/run/show", {});
        const [, status, cookie, header] = /redeemed (\d+) (\S+) (\S+)/.exec(read()) ?? [];
        // The code was redeemed: the session existed for a moment.
        expect(status).toBe("200");
        // The copy said its page ended: the session is gone, and its window was never asked to show.
        const after = await secureGet(Number(new URL(s.url).port), "/api/status", {
          cookie: cookie as string,
          "x-pompom-session": header as string,
        });
        expect(after.status).toBe(401);
        expect(read()).not.toContain('"op":"show"');
      } finally {
        await closeAndWait(s);
        const pid = /started (\d+)/.exec(read())?.[1];
        if (pid)
          try {
            process.kill(Number(pid), "SIGKILL");
          } catch {}
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
  test.skipIf(process.platform === "win32")(
    "a sign-in answered late keeps the session the window may hold, and the next show finds it (Codex recheck)",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "pompom-window-silent-"));
      const script = join(dir, "stand-in.cjs");
      writeFileSync(script, STAND_IN);
      const ca = join(dir, "ca.pem");
      writeFileSync(ca, authority);
      const log = join(dir, "log");
      writeFileSync(log, "");
      const read = () => readFileSync(log, "utf8");
      const until = async (ok: () => boolean) => {
        for (let t = 0; t < 1500 && !ok(); t++) await new Promise((r) => setTimeout(r, 20));
        expect(ok()).toBe(true);
      };
      const s = await start("window-silent", {
        windowBuilt: true,
        webkitGatePassed: true,
        windowCopy: {
          program: process.execPath,
          args: [script, log, "signin-silent", ca],
          defaultVault: true,
        },
        peerCheck: async () => true,
        spawnBrowser: async () => {},
      });
      try {
        await until(() => read().includes('"op":"menu-list"'));
        // The copy redeems its code and never answers: the show waits its 11 seconds, then the tabs.
        await askServer(s.socket, "POST", "/control/run/show", {});
        const [, status, cookie, header] = /redeemed (\d+) (\S+) (\S+)/.exec(read()) ?? [];
        expect(status).toBe("200");
        expect(read()).not.toContain('"op":"show"');
        // No answer said nothing: the session the window may hold still works.
        const after = await secureGet(Number(new URL(s.url).port), "/api/status", {
          cookie: cookie as string,
          "x-pompom-session": header as string,
        });
        expect(after.status).toBe(200);
        // And the next show finds it: no second code, shown in the window.
        const again = await askServer(s.socket, "POST", "/control/run/show", {});
        expect(again.json).toMatchObject({ shown: "tab", app: true });
        expect(read().split('"op":"sign-in"').length).toBe(2);
      } finally {
        await closeAndWait(s);
        const pid = /started (\d+)/.exec(read())?.[1];
        if (pid)
          try {
            process.kill(Number(pid), "SIGKILL");
          } catch {}
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
  // On a Mac only, as the window copy is: a browser tab is the fallback here, and a Linux run with no
  // screen opens none (Stream D, 17 November 2026).
  test.skipIf(process.platform !== "darwin")(
    "no route on the control socket gives out a code or a sign-in address, every route and control command called in turn",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "pompom-window-routes-"));
      const script = join(dir, "stand-in.cjs");
      writeFileSync(script, STAND_IN);
      const log = join(dir, "log");
      writeFileSync(log, "");
      const read = () => readFileSync(log, "utf8");
      const until = async (ok: () => boolean) => {
        for (let t = 0; t < 1500 && !ok(); t++) await new Promise((r) => setTimeout(r, 20));
        expect(ok()).toBe(true);
      };
      // What a browser was started with: a browser's link carries a code too.
      const launched: string[] = [];
      const s = await start("window-routes", {
        windowBuilt: true,
        webkitGatePassed: true,
        // A copy that takes each code and never uses it, so every show sends a new one.
        windowCopy: {
          program: process.execPath,
          args: [script, log, "normal"],
          defaultVault: true,
        },
        peerCheck: async () => true,
        // The link is written to a page in the run folder, which the browser is given.
        spawnBrowser: async (program, args) => {
          for (const a of [program, ...args]) {
            launched.push(a);
            if (a.endsWith(".html")) launched.push(readFileSync(a, "utf8"));
          }
        },
      });
      try {
        await until(() => read().includes('"op":"menu-list"'));
        // The fixed routes, read from the server's own source, so a new one is called here too.
        const source = readFileSync(join(import.meta.dirname, "server.ts"), "utf8");
        const fixed = [...source.matchAll(/control\.(get|post)\("([^"]+)"/g)].map(
          (m) => `${m[1]?.toUpperCase()} ${m[2]}`,
        );
        expect(new Set(fixed)).toEqual(
          new Set([
            "GET /api/status",
            "POST /control/sign-in",
            "GET /control/https",
            "POST /control/https/hold",
            "POST /control/https/release",
            "POST /control/stop",
            "POST /control/restart",
            "POST /control/window/quit",
            "POST /api/*",
            "POST /control/run/*",
          ]),
        );
        const answers: string[] = [];
        const ask = async (method: "GET" | "POST", path: string, body?: unknown) => {
          const r = await askServer(s.socket, method, path, body, 20_000).catch((e: Error) => ({
            status: 0,
            json: e.message,
          }));
          answers.push(`${method} ${path} ${r.status} ${JSON.stringify(r.json ?? null)}`);
          return r.json as Record<string, unknown> | null;
        };
        // A show first, so a window code is out over the pipe while the rest are asked. The copy
        // never uses it: not signed in, its window is not asked to show, and for a minute it is
        // not asked to sign in again (Opus, 2.5).
        await ask("POST", "/control/run/show", {});
        await until(() => read().includes('"op":"sign-in"'));
        expect(read()).not.toContain('"op":"show"');
        await ask("POST", "/control/run/show", {});
        expect(read().split('"op":"sign-in"').length).toBe(2);
        expect(read()).not.toContain('"op":"show"');
        await ask("GET", "/api/status");
        await ask("POST", "/control/sign-in", {});
        await ask("GET", "/control/https");
        // A hold holds every command: let go of at once.
        const held = await ask("POST", "/control/https/hold", {});
        await ask("POST", "/control/https/release", { token: held?.token });
        await ask("POST", "/control/restart", {});
        // Every command the control client may run. Only open and show, whose browsers and
        // windows are stand-ins here: a new one fails this line until it is looked at, since a
        // command run here for real may open a window or an app on this Mac (on 17 November 2026
        // this test once ran every terminal command and opened System Settings on the user's screen).
        const controlCommands = COMMANDS.filter((c) => c.clients.includes("control"));
        expect(controlCommands.map((c) => c.name).sort()).toEqual(["open", "show"]);
        for (const c of controlCommands) await ask("POST", `/control/run/${c.name}`, {});
        // The terminal's route, once, with a command that reads the settings only.
        await ask("POST", "/api/settings/show", {});
        // An outside client's route with no token, and a show again with a code still out.
        await ask("POST", "/guest/status", {});
        await ask("POST", "/control/run/show", {});
        // The copy told to quit, last but the stop, since its window goes with it (2.7).
        await ask("POST", "/control/window/quit", {});
        await ask("POST", "/control/stop", {});
        const windowCodes = read()
          .split("\n")
          .filter((l) => l.includes('"op":"sign-in"'))
          .map((l) => JSON.parse(l).fields.code as string);
        const browserCodes = launched.flatMap((l) =>
          [...l.matchAll(/code=([\w-]+)/g)].map((m) => m[1] as string),
        );
        // Codes were out while the routes were asked: a window's and a browser's.
        expect(windowCodes.length).toBe(1);
        expect(browserCodes.length).toBeGreaterThanOrEqual(1);
        const codes = [...windowCodes, ...browserCodes];
        expect(answers.length).toBeGreaterThanOrEqual(12);
        for (const a of answers) {
          expect(a).not.toMatch(/\/signin/i);
          for (const code of codes) expect(a).not.toContain(code);
        }
      } finally {
        await closeAndWait(s);
        const pid = /started (\d+)/.exec(read())?.[1];
        if (pid)
          try {
            process.kill(Number(pid), "SIGKILL");
          } catch {}
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
  test.skipIf(process.platform === "win32")(
    "a code and the address go over the pipe only; the code works once from a body, with Pompom's Origin, for a cookie kept only while the copy runs",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "pompom-window-signin-"));
      const script = join(dir, "stand-in.cjs");
      writeFileSync(script, STAND_IN);
      const ca = join(dir, "ca.pem");
      writeFileSync(ca, authority);
      const log = join(dir, "log");
      writeFileSync(log, "");
      const read = () => readFileSync(log, "utf8");
      const until = async (ok: () => boolean) => {
        for (let t = 0; t < 1500 && !ok(); t++) await new Promise((r) => setTimeout(r, 20));
        expect(ok()).toBe(true);
      };
      const s = await start("window", {
        windowBuilt: true,
        webkitGatePassed: true,
        windowCopy: {
          program: process.execPath,
          args: [script, log, "signin", ca],
          defaultVault: true,
        },
        peerCheck: async () => true,
        spawnBrowser: async () => {},
      });
      try {
        await until(() => read().includes('"op":"menu-list"'));
        // Nothing on the control socket carries a code; a show signs the copy's first window in.
        const shown = await askServer(s.socket, "POST", "/control/run/show", {});
        expect(JSON.stringify(shown.json)).not.toMatch(/code|signin/i);
        await until(() => read().includes("in-address"));
        const sent = read()
          .split("\n")
          .filter((l) => l.includes('"op":"sign-in"'))
          .map((l) => JSON.parse(l).fields);
        // The window to make (slot 0, 3.8) and, with none kept yet, no state: nothing else.
        expect(sent).toEqual([{ code: expect.any(String), address: s.url, slot: 0 }]);
        expect(read()).toContain("null-origin 403");
        // The cookie has no Max-Age: it lasts while the copy runs.
        expect(read()).toMatch(/signin 200 Secure;HttpOnly;SameSite=Strict;Path=\/\n/);
        expect(read()).toContain("in-address 403");
        // Signed in already: the next show sends no second code.
        await askServer(s.socket, "POST", "/control/run/show", {});
        await until(() => read().split('"op":"show"').length >= 3);
        expect(read().split('"op":"sign-in"').length).toBe(2);
      } finally {
        await closeAndWait(s);
        const pid = /started (\d+)/.exec(read())?.[1];
        if (pid)
          try {
            process.kill(Number(pid), "SIGKILL");
          } catch {}
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
