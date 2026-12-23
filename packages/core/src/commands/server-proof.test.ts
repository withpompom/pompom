// The CLI's way into the server where the way in needs a proof (Windows' loopback port): checked
// here over a loopback port and a Unix socket, which carry HTTP the same way. Another account that
// can reach the port, and one that holds a port the CLI was sent to, are played by servers and
// clients without the key.
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  request,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stableCommand } from "../platform/windows.ts";
import { takeLogFile } from "../service/windows-run.ts";
import {
  askServer,
  NOT_POMPOM,
  newProofKey,
  overLoopback,
  proofGuard,
  readWayIn,
  socketPathFor,
  wayInText,
} from "./server-file.ts";

let dir: string;
let servers: Server[];
let home: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-proof-"));
  servers = [];
  home = process.env.POMPOM_HOME;
  process.env.POMPOM_HOME = dir;
});
afterEach(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
  if (home === undefined) delete process.env.POMPOM_HOME;
  else process.env.POMPOM_HOME = home;
  rmSync(dir, { recursive: true, force: true });
});

const key = newProofKey();
const socketAt = (name = "0123456789abcdef") => join(dir, `${name}.sock`);

/** A server on a socket, or on a loopback port (0); what reached Pompom's own routes is kept. */
async function serve(socket: string | 0, guard: Buffer | null) {
  const reached: Array<{ url: string; body: string }> = [];
  const inner = (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      reached.push({ url: req.url ?? "", body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, url: req.url }));
    });
  };
  const s = createServer(guard ? proofGuard(guard, inner) : inner);
  await new Promise<void>((r) =>
    socket === 0
      ? s.listen({ host: "127.0.0.1", port: 0 }, () => r())
      : s.listen(socket, () => r()),
  );
  servers.push(s);
  const port = socket === 0 ? (s.address() as AddressInfo).port : 0;
  return Object.defineProperty(reached, "port", {
    value: port,
    enumerable: false,
  }) as typeof reached & {
    port: number;
  };
}

/** One raw request, as another account with no key would send it. */
function raw(socket: string, path: string, headers: Record<string, string> = {}, port = 0) {
  return new Promise<number>((resolve, reject) => {
    const req = request(
      {
        ...(port ? { host: "127.0.0.1", port } : { socketPath: socket }),
        path,
        method: "POST",
        headers,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end("{}");
  });
}

describe("the CLI's way in, with proofs", () => {
  it("lets this user's CLI in once the server has proved itself, on that same connection", async () => {
    const socket = socketAt();
    const reached = await serve(process.platform === "win32" ? 0 : socket, key);
    const r = await askServer(socket, "POST", "/api/note/new", { text: "secret words" }, 5000, {
      key,
      ...(reached.port ? { port: reached.port } : {}),
    });
    expect(r).toMatchObject({ status: 200, json: { ok: true, url: "/api/note/new" } });
    expect(reached).toEqual([{ url: "/api/note/new", body: '{"text":"secret words"}' }]);
  });

  it("refuses anyone without the key before anything reaches Pompom's routes", async () => {
    const socket = socketAt();
    const reached = await serve(process.platform === "win32" ? 0 : socket, key);
    expect(await raw(socket, "/api/note/new", {}, reached.port)).toBe(401);
    expect(
      await raw(socket, "/api/note/new", { "x-pompom-proof": "0".repeat(64) }, reached.port),
    ).toBe(401);
    const wrong = newProofKey();
    await expect(
      askServer(socket, "GET", "/api/status", undefined, 5000, {
        key: wrong,
        ...(reached.port ? { port: reached.port } : {}),
      }),
    ).rejects.toThrow(NOT_POMPOM);
    expect(reached).toEqual([]);
  });

  it("sends nothing to a server that cannot prove itself, such as one holding the port first", async () => {
    const socket = socketAt();
    // An impostor answers everything, the hello included, but has no key.
    const reached = await serve(process.platform === "win32" ? 0 : socket, null);
    await expect(
      askServer(socket, "POST", "/api/note/new", { text: "secret words" }, 5000, {
        key,
        ...(reached.port ? { port: reached.port } : {}),
      }),
    ).rejects.toThrow(NOT_POMPOM);
    expect(reached.map((r) => r.url)).toEqual(["/control/hello"]);
    expect(reached.some((r) => r.body.includes("secret"))).toBe(false);
  });

  it("works the same over a loopback port, where no account can act as the CLI", async () => {
    const reached = await serve(0, key);
    const r = await askServer("unused", "POST", "/api/note/new", { text: "secret words" }, 5000, {
      key,
      port: reached.port,
    });
    expect(r).toMatchObject({ status: 200, json: { ok: true, url: "/api/note/new" } });
    const impostor = await serve(0, null);
    await expect(
      askServer("unused", "POST", "/api/note/new", { text: "secret words" }, 5000, {
        key,
        port: impostor.port,
      }),
    ).rejects.toThrow(NOT_POMPOM);
    expect(impostor.map((x) => x.url)).toEqual(["/control/hello"]);
  });

  /** The guard called directly, as one connection: its answers' status codes. */
  function onOneConnection() {
    const reached: string[] = [];
    const guard = proofGuard(key, (req, res) => {
      reached.push(req.url ?? "");
      res.end();
    });
    const socket = {} as Socket;
    const ask = (method: string, url: string, headers: Record<string, string>) => {
      let status = 200;
      let body = "";
      const res = {
        writeHead: (s: number) => {
          status = s;
          return res;
        },
        end: (b?: string) => {
          body = b ?? "";
        },
      } as unknown as ServerResponse;
      guard({ method, url, headers, socket } as unknown as IncomingMessage, res);
      return { status, body };
    };
    const hmac = (...parts: string[]) =>
      createHmac("sha256", key).update(parts.join("\n")).digest("hex");
    return { ask, reached, hmac };
  }

  it("refuses a proof that is not one, never failing on it (é sixty-four times)", () => {
    const { ask, reached } = onOneConnection();
    const cli = "a".repeat(32);
    expect(ask("GET", "/control/hello", { "x-pompom-hello": cli }).status).toBe(200);
    expect(() => ask("POST", "/control/stop", { "x-pompom-proof": "é".repeat(64) })).not.toThrow();
    expect(ask("POST", "/control/stop", { "x-pompom-proof": "é".repeat(64) }).status).toBe(401);
    expect(ask("POST", "/control/stop", { "x-pompom-proof": "Z".repeat(64) }).status).toBe(401);
    expect(reached).toEqual([]);
  });

  it("binds the CLI's proof to its method and path, so it cannot be used for another request", () => {
    const { ask, reached, hmac } = onOneConnection();
    const cli = "b".repeat(32);
    const hello = JSON.parse(ask("GET", "/control/hello", { "x-pompom-hello": cli }).body) as {
      nonce: string;
    };
    const proof = hmac("cli", hello.nonce, cli, "GET", "/api/status");
    expect(ask("POST", "/control/stop", { "x-pompom-proof": proof }).status).toBe(401);
    expect(ask("GET", "/api/status", { "x-pompom-proof": proof }).status).toBe(200);
    expect(reached).toEqual(["/api/status"]);
  });

  it("finds the port and the key in an owner-only file in the machine folder", () => {
    const file = join(dir, "run", "0123456789abcdef.key");
    expect(overLoopback(file)).toBe(true);
    expect(overLoopback(socketAt())).toBe(false);
    expect(readWayIn(file)).toBeNull();
    const k = newProofKey();
    expect(readWayIn(join(dir, "nothing"))).toBeNull();
    const way = join(dir, "way.key");
    writeFileSync(way, wayInText({ key: k, port: 51234 }));
    expect(readWayIn(way)).toEqual({ key: k, port: 51234 });
    for (const bad of [`${k.toString("hex")}\n70000\n`, "zz\n1\n", `${k.toString("hex")}\n`]) {
      writeFileSync(way, bad);
      expect(readWayIn(way)).toBeNull();
    }
    const path = socketPathFor(dir, true);
    expect(dirname(path)).toBe(join(dir, "run"));
    expect(basename(path)).toMatch(/^[0-9a-f]{16}\.key$/);
  });
});

describe("Windows' login service, around the server", () => {
  it("starts the install's current version through its own Node, never through cmd.exe", () => {
    const root = "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom";
    expect(stableCommand(`${root}\\versions\\0.1.0\\libexec\\node.exe`, () => true)).toEqual([
      `${root}\\current\\libexec\\node.exe`,
      `${root}\\current\\lib\\main.js`,
    ]);
    expect(stableCommand(`${root}\\versions\\0.1.0\\libexec\\node.exe`, () => false)).toBeNull();
    expect(stableCommand(`${root}\\current\\libexec\\node.exe`, () => true)?.[1]).toBe(
      `${root}\\current\\lib\\main.js`,
    );
    expect(stableCommand("C:\\Program Files\\nodejs\\node.exe", () => true)).toBeNull();
  });

  it("writes what Pompom says to the log the service named, cut short once it is long", () => {
    const log = join(dir, "pompom.log");
    writeFileSync(log, `${"x".repeat(5 * 1024 * 1024 - 3)}end`);
    const env: NodeJS.ProcessEnv = { POMPOM_LOG_FILE: log };
    const out = process.stdout.write;
    const err = process.stderr.write;
    try {
      takeLogFile(env);
      process.stdout.write("said\n");
      process.stderr.write("wrong\n");
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
    }
    expect(env.POMPOM_LOG_FILE).toBeUndefined();
    const text = readFileSync(log, "utf8");
    expect(text.length).toBe(1024 * 1024 + "said\nwrong\n".length);
    expect(text.endsWith("xxend said\nwrong\n".replace(" ", ""))).toBe(true);
    // Only a full path is taken.
    const relative: NodeJS.ProcessEnv = { POMPOM_LOG_FILE: "log.txt" };
    takeLogFile(relative);
    expect(relative.POMPOM_LOG_FILE).toBeUndefined();
  });
});
