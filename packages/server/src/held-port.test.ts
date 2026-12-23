// The port held for this user: a server started by the login service serves on the sockets launchd
// or systemd holds, handed over as descriptors, and refuses one that is not the loopback's.
import { type ChildProcess, spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { machineDir, makeKeys, writeHttpsFile } from "@pompom/core";
import { afterAll, afterEach, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../../..");
const work = mkdtempSync(join(tmpdir(), "pompom-held-"));
const vault = join(work, "vault");
cpSync(join(ROOT, "fixtures/sample-vault"), vault, { recursive: true, verbatimSymlinks: true });

// A server as the launcher starts it: the socket is descriptor 3, named in the environment.
const SCRIPT = join(work, "serve.mts");
writeFileSync(
  SCRIPT,
  `import { takeListenSockets } from ${JSON.stringify(join(ROOT, "packages/core/src/index.ts"))};
import { startServer } from ${JSON.stringify(join(ROOT, "packages/server/src/server.ts"))};
import { readFileSync as readKeys } from "node:fs";
const secrets = new Map(process.env.TEST_SECRETS ? Object.entries(JSON.parse(readKeys(process.env.TEST_SECRETS, "utf8"))) : []);
const keychain = { get: async (a) => secrets.get(a) ?? null, getBytes: async () => null, set: async (a, v) => { secrets.set(a, v); }, delete: async (a) => secrets.delete(a) };
try {
  const s = await startServer({ vault: ${JSON.stringify(vault)}, cacheDir: ${JSON.stringify(join(work, "cache"))}, keychain, notifyMac: async () => {}, listen: takeListenSockets(process.env) });
  console.log("URL " + s.url + (s.secure ? " SECURE" : "") + " LEFT " + (process.env.POMPOM_LISTEN_FD_4 ?? "none"));
  process.once("SIGTERM", async () => { await s.close(); process.exit(0); });
} catch (e) {
  console.log("REFUSED " + e.message);
  process.exit(1);
}
`,
);

const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGTERM");
  rmSync(work, { recursive: true, force: true });
});

function listening(host: string, port = 0): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(port, host, () => resolve(s));
  });
}

/**
 * Start the server as the launcher leaves it: `four` as descriptor 3 and `six` as 4, named in the
 * environment with `extra`; read its first line.
 */
async function serveOn(
  four: Server | null,
  six: Server | null = null,
  extra: Record<string, string> = {},
): Promise<string> {
  const fdOf = (s: Server) => (s as unknown as { _handle: { fd: number } })._handle.fd;
  const env: Record<string, string | undefined> = { ...process.env, ...extra };
  if (four) env.POMPOM_LISTEN_FD_4 = "3";
  if (six) env.POMPOM_LISTEN_FD_6 = "4";
  // Node itself, with tsx as a loader, as the launch agent runs it: no wrapper process between.
  const child = spawn(process.execPath, ["--import", "tsx", "--conditions=source", SCRIPT], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "inherit", four ? fdOf(four) : "ignore", six ? fdOf(six) : "ignore"],
  });
  children.push(child);
  // The child has its own copies now; this process lets go of its own.
  for (const s of [four, six]) if (s) await new Promise<void>((r) => s.close(() => r()));
  let out = "";
  let exited = false;
  child.stdout?.on("data", (d) => {
    out += String(d);
  });
  child.once("exit", () => {
    exited = true;
  });
  const end = Date.now() + 60_000;
  while (!/\n/.test(out) && !exited && Date.now() < end)
    await new Promise((r) => setTimeout(r, 100));
  return out.trim();
}

/** Stop the last server started, so the next can open the vault. */
async function stopLast() {
  const child = children.pop();
  if (!child || child.exitCode !== null) return;
  const gone = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await gone;
}

const portOf = (s: Server) => (s.address() as { port: number }).port;

describe.skipIf(process.platform === "win32")("the port held for this user", () => {
  afterEach(stopLast);

  it("serves on both sockets it was given, and leaves nothing named for programs it starts", async () => {
    const four = await listening("127.0.0.1");
    const port = portOf(four);
    const six = await listening("::1", port);
    const line = await serveOn(four, six, { POMPOM_HELD_PORT: String(port) });
    expect(line).toBe(`URL http://127.0.0.1:${port} LEFT none`);
    // Pompom's own answers: the status needs a session, and ::1 is only for the friendly name.
    expect([401, 403]).toContain((await fetch(`http://127.0.0.1:${port}/api/status`)).status);
    expect((await fetch(`http://[::1]:${port}/api/status`)).status).toBe(421);
  }, 90_000);

  it("once moved, serves HTTPS and the moved page on both sockets it was given", async () => {
    const secrets = new Map<string, string>();
    const store = {
      get: async (a: string) => secrets.get(a) ?? null,
      getBytes: async () => null,
      set: async (a: string, v: string | Uint8Array) => {
        secrets.set(a, Buffer.from(v).toString());
      },
      delete: async (a: string) => secrets.delete(a),
    };
    const host = "pompom-test.localhost";
    const file = await makeKeys({ machine: machineDir(), secrets: store, host });
    writeHttpsFile(machineDir(), { ...file, state: "moved", movedAt: Date.now() });
    const keys = join(work, "keys.json");
    writeFileSync(keys, JSON.stringify(Object.fromEntries(secrets)));
    try {
      const four = await listening("127.0.0.1");
      const port = portOf(four);
      const six = await listening("::1", port);
      const line = await serveOn(four, six, { POMPOM_HELD_PORT: String(port), TEST_SECRETS: keys });
      expect(line).toBe(`URL https://${host}:${port} SECURE LEFT none`);
      const ca = file.authorities[0]?.cert as string;
      for (const address of ["127.0.0.1", "::1"]) {
        const plain = await fetch(
          `http://${address.includes(":") ? `[${address}]` : address}:${port}/`,
        );
        expect(await plain.text()).toContain(
          `Pompom has moved to <a href="https://${host}:${port}/">`,
        );
        const status = await new Promise<number>((resolve, reject) => {
          const req = httpsRequest(
            {
              host: address,
              port,
              path: "/",
              servername: host,
              ca,
              headers: { host: `${host}:${port}` },
            },
            (res) => {
              res.resume();
              resolve(res.statusCode ?? 0);
            },
          );
          req.on("error", reject);
          req.end();
        });
        expect(status).toBe(200);
      }
    } finally {
      // Never moved again for the tests after: the certificates' folder alone is a trace of a move.
      rmSync(join(machineDir(), "https.json"), { force: true });
      rmSync(join(machineDir(), "https"), { recursive: true, force: true });
    }
  }, 90_000);

  it("refuses a socket that is not 127.0.0.1", async () => {
    const line = await serveOn(await listening("::1"));
    expect(line).toMatch(/^REFUSED The socket the login service gave is not 127\.0\.0\.1/);
  }, 90_000);

  it("refuses a socket at another port than the one held", async () => {
    const four = await listening("127.0.0.1");
    const six = await listening("::1", portOf(four));
    const line = await serveOn(four, six, { POMPOM_HELD_PORT: String(portOf(four) + 1) });
    expect(line).toMatch(/^REFUSED The socket the login service gave is not 127\.0\.0\.1 at port/);
  }, 90_000);

  it("takes no port itself when launchd held only one of the two", async () => {
    const line = await serveOn(await listening("127.0.0.1"), null, { POMPOM_HELD_PORT: "4747" });
    expect(line).toMatch(/^REFUSED (macOS|Linux) could not hold port 4747 for Pompom on both/);
  }, 90_000);

  it("says so, and takes no port itself, when launchd could not hold it", async () => {
    const line = await serveOn(null, null, { POMPOM_HELD_PORT: "4747" });
    expect(line).toMatch(
      /^REFUSED (macOS|Linux) could not hold port 4747 for Pompom on both 127\.0\.0\.1 and ::1/,
    );
  }, 90_000);
});
