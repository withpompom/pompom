// The certificates for HTTPS per user: what they say, and that the authority vouches for
// `pompom.localhost` and nothing else, as OpenSSL, Node's own TLS and (on a Mac) Apple's checker
// read them.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AUTHORITY_DAYS,
  describe as describeCert,
  dueForRenewal,
  HOST,
  type Made,
  makeAuthority,
  makeServer,
  nameConstraints,
  SERVER_DAYS,
} from "./certs.ts";

let dir: string;
let ca: Made;
let server: Made;
let other: Made;
const NOW = Date.UTC(2026, 9, 18);
const DAY = 86_400_000;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-certs-"));
  ca = await makeAuthority({ now: NOW });
  server = await makeServer(ca, { now: NOW });
  // The same authority asked to sign another name: its own limit must make that worthless.
  other = await makeServer(ca, { now: NOW, host: "evil.example.com" });
  for (const [name, m] of [
    ["ca", ca],
    ["server", server],
    ["other", other],
  ] as const)
    writeFileSync(join(dir, `${name}.pem`), m.cert);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const openssl = (args: string[]) => spawnSync("openssl", args, { encoding: "utf8", cwd: dir });

describe("the certificates", () => {
  it("say what they are: one name, P-256, the lifetimes, a fingerprint", async () => {
    const s = await describeCert(server.cert);
    expect(s.names).toEqual([HOST]);
    expect(s.notAfter).toBe(server.notAfter);
    expect(Math.round((server.notAfter - NOW) / DAY)).toBe(SERVER_DAYS);
    expect((server.notAfter - NOW + 3_600_000) / DAY).toBeLessThanOrEqual(825);
    expect(Math.round((ca.notAfter - NOW) / DAY)).toBe(AUTHORITY_DAYS);
    expect(server.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(ca.key).toMatch(/^-----BEGIN PRIVATE KEY-----/);
    const text = openssl(["x509", "-in", "ca.pem", "-noout", "-text"]).stdout;
    expect(text).toMatch(/prime256v1|P-256/);
    expect(text).toMatch(/CA:TRUE, pathlen:0/);
    expect(text).toMatch(/Name Constraints: critical/);
    expect(text).toMatch(/Permitted:\s+DNS:pompom\.localhost/);
    expect(text).toMatch(
      /Excluded:\s+IP:0\.0\.0\.0\/0\.0\.0\.0\s+IP:(::|0:0:0:0:0:0:0:0)\/(::|0:0:0:0:0:0:0:0)/,
    );
    expect(text).toMatch(/TLS Web Server Authentication/);
    const leaf = openssl(["x509", "-in", "server.pem", "-noout", "-text"]).stdout;
    expect(leaf).toMatch(/CA:FALSE/);
    expect(leaf).toMatch(/DNS:pompom\.localhost/);
  });

  it("give each authority a name of its own, so NSS never takes one for another (Codex)", async () => {
    const { X509Certificate } = await import("node:crypto");
    const subjects = new Set(
      await Promise.all(
        [1, 2, 3].map(async () => new X509Certificate((await makeAuthority()).cert).subject),
      ),
    );
    expect(subjects.size).toBe(3);
    for (const s of subjects)
      expect(s).toMatch(/^CN=Pompom on this computer [0-9a-f]{8}\nO=Pompom$/);
    // The server certificate names its own authority as issuer.
    expect(new X509Certificate(server.cert).issuer).toBe(new X509Certificate(ca.cert).subject);
  });

  it("encode the name constraint as RFC 5280 says", () => {
    const der = Buffer.from(nameConstraints()).toString("hex");
    expect(der.startsWith("30")).toBe(true);
    expect(der).toContain(Buffer.from(HOST).toString("hex"));
  });

  it("vouch for pompom.localhost only, as OpenSSL reads them", () => {
    expect(openssl(["verify", "-CAfile", "ca.pem", "server.pem"]).stdout).toMatch(/OK/);
    const refused = openssl(["verify", "-CAfile", "ca.pem", "other.pem"]);
    expect(refused.status).not.toBe(0);
    expect(refused.stdout + refused.stderr).toMatch(/permitted subtree violation/);
  });

  it.runIf(process.platform === "darwin")(
    "vouch for pompom.localhost only, as Apple's own checker reads them",
    () => {
      const check = (leaf: string, host: string) =>
        spawnSync(
          "/usr/bin/security",
          ["verify-cert", "-c", leaf, "-r", "ca.pem", "-p", "ssl", "-s", host, "-L"],
          { encoding: "utf8", cwd: dir },
        );
      expect(check("server.pem", HOST).status).toBe(0);
      expect(check("other.pem", "evil.example.com").status).not.toBe(0);
    },
  );

  it("serve TLS that Node trusts with the authority, and only for the one name", async () => {
    const tls = createServer({ cert: server.cert, key: server.key }, (_q, r) => r.end("ok"));
    await new Promise<void>((r) => tls.listen(0, "127.0.0.1", () => r()));
    const port = (tls.address() as { port: number }).port;
    const hello = (servername: string) =>
      new Promise<string>((resolve) => {
        const s = connect({ host: "127.0.0.1", port, servername, ca: ca.cert }, () => {
          resolve("trusted");
          s.end();
        });
        s.on("error", (e) => resolve(e.message));
      });
    try {
      expect(await hello(HOST)).toBe("trusted");
      expect(await hello("localhost")).toMatch(/altnames|does not match/i);
    } finally {
      tls.close();
    }
  });

  it("are due for renewal 30 days before they end", () => {
    expect(dueForRenewal(server.notAfter, server.notAfter - 31 * DAY)).toBe(false);
    expect(dueForRenewal(server.notAfter, server.notAfter - 29 * DAY)).toBe(true);
  });

  it("never put a key in the certificate", () => {
    expect(server.cert).not.toMatch(/PRIVATE KEY/);
    expect(
      execFileSync("openssl", ["x509", "-in", "server.pem", "-noout", "-pubkey"], {
        cwd: dir,
        encoding: "utf8",
      }),
    ).toMatch(/PUBLIC KEY/);
  });
});
