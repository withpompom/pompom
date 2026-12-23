import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import {
  Agent,
  type ClientRequest,
  type IncomingMessage,
  type RequestListener,
  request,
  type ServerResponse,
} from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { platform } from "../platform/platform.ts";
import { machineDir } from "./config.ts";

/**
 * What the CLI and the server say to each other: raised whenever a change on one side would leave
 * the other half-working. A CLI and a server on different ones refuse to work together (release
 * plan, Updating), whatever their versions.
 */
export const PROTOCOL = 1;

export interface ServerRecord {
  pid: number;
  port: number;
  instance: string;
  vault: string;
  /** The CLI's way in: a Unix socket, or the owner-only file naming a loopback port (Windows). */
  socket: string;
  /** The address people are given: `https://pompom.localhost:<port>` once moved. */
  url?: string;
  /**
   * The address the server sends the browser to: its friendly name only while it holds both
   * loopbacks, else the plain one (server.ts `shown`).
   */
  shown?: string;
}

/**
 * Where a vault's server listens for the CLI on this computer: on a Mac and Linux a Unix socket in
 * an owner-only folder, with no token written anywhere; on Windows the owner-only file naming a
 * loopback port and the key for the proofs. Named from the vault folder's identity on disk, like
 * its lock.
 */
export function socketPathFor(
  vaultRealPath: string,
  loopback = platform().cliOverLoopback,
): string {
  const st = statSync(vaultRealPath);
  const key = createHash("sha256").update(`${st.dev}:${st.ino}`).digest("hex").slice(0, 16);
  return loopback
    ? join(machineDir(), "run", `${key}.key`)
    : platform().socketPath(machineDir(), key);
}

/**
 * Whether a process with this number exists. On Windows a process in another logon session of the
 * same person (the desktop's server, asked from an SSH session) answers EPERM: it exists, and was
 * taken for gone, so `pompom stop` there left the server running. Elsewhere EPERM is another
 * person's process, never this person's server. Only `pompom stop` on Windows counts EPERM
 * (`otherSession`), and acts only once the server has proved itself over the proofs: everywhere
 * else a stale record whose number Windows gave to a protected process would be taken for a server.
 */
export function processExists(pid: number, system: string = platform().system): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return system === "win32" && (error as { code?: unknown }).code === "EPERM";
  }
}

/**
 * The server recorded in a cache folder's `server.json`, if its process is still alive. Only a hint:
 * whoever uses it must confirm with the server itself that it serves this vault.
 */
export function recordedServer(
  cacheDir: string,
  o: { otherSession?: boolean; system?: string } = {},
): ServerRecord | undefined {
  try {
    const r = JSON.parse(
      readFileSync(join(cacheDir, "server.json"), "utf8"),
    ) as Partial<ServerRecord>;
    if (
      typeof r.pid !== "number" ||
      typeof r.instance !== "string" ||
      typeof r.vault !== "string" ||
      typeof r.socket !== "string"
    )
      return undefined;
    if (!Number.isInteger(r.port) || (r.port as number) < 1 || (r.port as number) > 65535)
      return undefined;
    const system = o.otherSession ? (o.system ?? platform().system) : "strict";
    if (!processExists(r.pid, system)) return undefined;
    if (
      r.url !== undefined &&
      !(typeof r.url === "string" && /^https?:\/\/[a-z0-9.:[\]-]+$/.test(r.url))
    )
      delete r.url;
    if (
      r.shown !== undefined &&
      !(typeof r.shown === "string" && /^https?:\/\/[a-z0-9.:[\]-]+$/.test(r.shown))
    )
      delete r.shown;
    return r as ServerRecord;
  } catch {
    return undefined;
  }
}

/**
 * Every Pompom server running for this user, by the vault each says it serves: each listens on a
 * socket in the machine folder (on Windows, a loopback port its way-in file there names), and only one that answers counts.
 */
export async function runningServers(): Promise<Array<{ vault: string; socket: string }>> {
  const dir = join(machineDir(), "run");
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => /^[0-9a-f]+\.(sock|key)$/.test(n));
  } catch {
    return [];
  }
  const found = await Promise.all(
    names.map(async (n) => {
      const socket = join(dir, n);
      try {
        const r = await askServer(socket, "GET", "/api/status", undefined, 2000);
        const vault = (r.json as { vault?: unknown }).vault;
        return typeof vault === "string" ? { vault, socket } : undefined;
      } catch {
        return undefined;
      }
    }),
  );
  return found.filter((f): f is { vault: string; socket: string } => f !== undefined);
}

/**
 * Whether a way in is a loopback one: the owner-only file the server wrote naming its port and the
 * key for the proofs (Windows), rather than a Unix socket.
 */
export const overLoopback = (socket: string) => /[0-9a-f]{16}\.key$/.test(socket);

/** The way in the server wrote for the CLI: its loopback port and the key for the proofs. */
export interface WayIn {
  key: Buffer;
  port: number;
}

/** What the server writes to the way-in file: the key in hex, then the port. */
export const wayInText = (w: WayIn) => `${w.key.toString("hex")}\n${w.port}\n`;

/** The way in, or null when there is none to read (no server for this user). */
export function readWayIn(file: string): WayIn | null {
  try {
    const [key, port] = readFileSync(file, "utf8").split("\n");
    if (!key || !/^[0-9a-f]{64}$/.test(key) || !port || !/^[1-9][0-9]{0,4}$/.test(port))
      return null;
    if (Number(port) > 65535) return null;
    return { key: Buffer.from(key, "hex"), port: Number(port) };
  } catch {
    return null;
  }
}

/** A new key for a server's proofs. */
export const newProofKey = () => randomBytes(32);

const mac = (key: Buffer, ...parts: string[]) =>
  createHmac("sha256", key).update(parts.join("\n")).digest("hex");

/** Equal, in constant time; never throws, whatever was sent (bytes, not characters, compared). */
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const NONCE = /^[0-9a-f]{32}$/;
const PROOF = /^[0-9a-f]{64}$/;

/**
 * The server's side of the proofs, before any request reaches Pompom's routes. A connection first
 * asks `/control/hello` with a fresh number of its own; the server answers with one of its own
 * and a proof over both made with the key, which only someone who can read this user's machine
 * folder could make. Every later request on that connection must carry the CLI's proof over both
 * numbers, its method and its path, made with the same key. A request without it is refused
 * before anything is read. So another account that can reach the port cannot use it, and one
 * holding a port the CLI was sent to cannot answer as Pompom (docs/windows-build.md).
 */
export function proofGuard(key: Buffer, next: RequestListener): RequestListener {
  const seen = new WeakMap<Socket, { cli: string; server: string }>();
  return (req: IncomingMessage, res: ServerResponse) => {
    const socket = req.socket;
    const refuse = () => {
      res.writeHead(401, { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify({ error: { code: "refused", message: "Not Pompom's own CLI." } }));
    };
    if (req.method === "GET" && req.url === "/control/hello") {
      const cli = String(req.headers["x-pompom-hello"] ?? "");
      if (!NONCE.test(cli)) return refuse();
      const server = randomBytes(16).toString("hex");
      seen.set(socket, { cli, server });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ nonce: server, proof: mac(key, "server", cli, server) }));
      return;
    }
    const s = seen.get(socket);
    const proof = String(req.headers["x-pompom-proof"] ?? "");
    if (
      !s ||
      !PROOF.test(proof) ||
      !same(proof, mac(key, "cli", s.server, s.cli, req.method ?? "", req.url ?? ""))
    )
      return refuse();
    next(req, res);
  };
}

/** Said when the server at the CLI's way in could not prove it is this user's Pompom. */
export const NOT_POMPOM =
  "Something else answers where Pompom should, and could not prove it is your Pompom, so nothing was sent to it.";

/** Where a request goes: a Unix socket, or a port on this computer's loopback. */
type Address = { socketPath: string } | { host: string; port: number };

/**
 * One request to the server over its Unix socket or its loopback port. Rejects if nothing answers
 * in time. Over loopback (Windows), the server proves itself on the connection first and the
 * request goes on that same connection with the CLI's proof; nothing of it is sent before.
 * `o.headers` adds headers, such as an outside client's token for `pompom mcp`; `o.key` and
 * `o.port` are for tests: a key for a socket or a port given directly.
 */
export async function askServer(
  socket: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  timeoutMs = 60_000,
  o: { key?: Buffer; port?: number; headers?: Record<string, string> } = {},
): Promise<{ status: number; json: unknown; leftOut?: boolean }> {
  let key = o.key ?? null;
  let at: Address = o.port ? { host: "127.0.0.1", port: o.port } : { socketPath: socket };
  if (!key && overLoopback(socket)) {
    const way = readWayIn(socket);
    if (!way) throw new Error("Pompom's server is not running for you.");
    key = way.key;
    at = { host: "127.0.0.1", port: way.port };
  }
  const extra = o.headers ?? {};
  if (!key) return send(at, method, path, body, timeoutMs, { headers: extra });
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const cli = randomBytes(16).toString("hex");
    let first: Socket | undefined;
    const hello = await send(at, "GET", "/control/hello", undefined, timeoutMs, {
      agent,
      headers: { "x-pompom-hello": cli },
      onSocket: (s) => {
        first = s;
        return true;
      },
    });
    const h = hello.json as { nonce?: unknown; proof?: unknown };
    if (
      hello.status !== 200 ||
      typeof h.nonce !== "string" ||
      !NONCE.test(h.nonce) ||
      typeof h.proof !== "string" ||
      !PROOF.test(h.proof) ||
      !same(h.proof, mac(key, "server", cli, h.nonce))
    )
      throw new Error(NOT_POMPOM);
    const server = h.nonce;
    return await send(at, method, path, body, timeoutMs, {
      agent,
      headers: { ...extra, "x-pompom-proof": mac(key, "cli", server, cli, method, path) },
      // Only on the connection the server proved itself on: never a new one.
      onSocket: (s) => s === first,
    });
  } finally {
    agent.destroy();
  }
}

function send(
  at: Address,
  method: "GET" | "POST",
  path: string,
  body: unknown,
  timeoutMs: number,
  o: {
    agent?: Agent;
    headers?: Record<string, string>;
    /** Asked once the connection is known, before anything is written; false stops the request. */
    onSocket?: (s: Socket) => boolean;
  } = {},
): Promise<{ status: number; json: unknown; leftOut?: boolean }> {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const req: ClientRequest = request(
      {
        ...at,
        path,
        method,
        ...(o.agent ? { agent: o.agent } : {}),
        headers: {
          host: "pompom",
          ...(o.headers ?? {}),
          ...(text === undefined
            ? {}
            : { "content-type": "application/json", "content-length": Buffer.byteLength(text) }),
        },
        timeout: timeoutMs,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (data += d));
        res.on("end", () => {
          try {
            resolve({
              status: res.statusCode ?? 0,
              json: JSON.parse(data),
              ...(res.headers["x-pompom-left-out"] === "1" ? { leftOut: true } : {}),
            });
          } catch {
            reject(new Error(`The server's answer was not JSON (status ${res.statusCode})`));
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("The server did not answer in time")));
    req.on("error", reject);
    const go = () => {
      if (text !== undefined) req.write(text);
      req.end();
    };
    if (!o.onSocket) return go();
    req.once("socket", (s: Socket) => {
      if (!o.onSocket?.(s)) return req.destroy(new Error(NOT_POMPOM));
      go();
    });
  });
}

/** The HTTP path for a command: words become path parts, so `note new` is `/api/note/new`. */
export const commandPath = (name: string) => `/api/${name.split(" ").join("/")}`;
