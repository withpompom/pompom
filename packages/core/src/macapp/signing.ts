// The identity Pompom signs its Mac app with (docs/markdown-reader-step3-plan.md, "Signing it with an
// identity made on this Mac"). Ad hoc signing ties every permission macOS gives (folders,
// notifications) to one build, so each rebuild would ask again; a certificate made once on this Mac
// keeps them, since macOS then checks `identifier "…" and certificate leaf = H"…"`, which every
// build signed by it meets.
//
// The certificate and its key live in a keychain of their own, never the login keychain, inside a
// home folder of their own: `security` and `codesign` are run with HOME set to it, so the keychain
// search list they read and write is that folder's (only Pompom's keychain), and the user's own
// list is never touched. The keychain's password is random and kept in the system's secret store
// (rule 10); it reaches `security` only on its input, never in a program's arguments.
import { spawn } from "node:child_process";
import { createHash, createPrivateKey, randomBytes, webcrypto } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as x509 from "@peculiar/x509";
import { makePrivateDir, writePrivateFile } from "../platform/private.ts";
import type { SecretStore } from "../platform/types.ts";

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

/** The certificate's name, as Keychain Access shows it. */
export const SIGNING_NAME = "Pompom Local Signing";
/** Its life: long enough that it is never renewed under a working app. */
export const SIGNING_DAYS = 7305;
/** The keychain's file, by name inside the signing home's Library/Keychains. */
const KEYCHAIN = "pompom-signing.keychain-db";
/**
 * The secret store's name for the keychain's password: one per machine folder, from its real
 * path, so a run with another POMPOM_HOME never writes over this Mac's own (the install script
 * names it the same way, from `pwd -P`).
 */
export function passwordAccount(dir: string): string {
  let real: string;
  try {
    real = join(realpathSync.native(dirname(dir)), basename(dir));
  } catch {
    real = dir;
  }
  return `signing-keychain-${createHash("sha256").update(real).digest("hex").slice(0, 12)}`;
}
/** The record of the identity, beside the signing home. */
const RECORD = "signing.json";

const DAY = 86_400_000;
const ALG = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
} as const;

export interface SigningOptions {
  /** The folder holding the signing home and its record: `<machine folder>/signing`. */
  dir: string;
  secrets: SecretStore;
  /** Apple's programs, by absolute path; tests give stand-ins where they need to. */
  security?: string;
  codesign?: string;
  now?: number;
}

/**
 * What the app is signed with: Pompom's certificate, or ad hoc when it could not be made.
 * `unavailable`: the certificate is there but could not be used just now (the secret store or the
 * keychain did not answer); nothing was removed, and a build keeps the app already in place.
 */
export type Identity =
  | { kind: "certificate"; sha1: string; keychain: string; home: string }
  | { kind: "adhoc"; reason: string; unavailable?: true };

interface Record_ {
  sha1: string;
  made: string;
}

const homeOf = (dir: string) => join(dir, "home");
const keychainOfHome = (home: string) => join(home, "Library", "Keychains", KEYCHAIN);

/** Run a program with HOME at the signing home, without a shell, within a time limit. */
function run(
  program: string,
  args: string[],
  home: string,
  input?: string,
  timeout = 60_000,
): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
    child.stdout.on("data", (b: Buffer) => out.push(b));
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        code: signal ? -1 : (code ?? -1),
        out: Buffer.concat(out).toString("utf8"),
        err: Buffer.concat(err).toString("utf8"),
      });
    });
    child.stdin.end(input ?? "");
  });
}

/**
 * `security` commands on its input, one a line, stopping at the first that fails. The password is
 * base64url, the keychain a bare name: nothing on a line needs quoting.
 */
async function securityInput(security: string, home: string, lines: string[]): Promise<void> {
  // `security -i` goes on after a failed line; each is run on its own so a failure stops the rest.
  for (const line of lines) {
    const r = await run(security, ["-i"], home, `${line}\n`);
    // `-i` reports a failed command on its error output ("returned n"), with exit code 0.
    if (r.code !== 0 || /returned [1-9]/.test(r.err))
      throw new Error(`security ${line.split(" ")[0]} failed`);
  }
}

/** The SHA-1 of a certificate in PEM, upper-case hex, as `codesign -s` takes it. */
async function sha1Of(cert: x509.X509Certificate): Promise<string> {
  return Buffer.from(await cert.getThumbprint("SHA-1"))
    .toString("hex")
    .toUpperCase();
}

/** A new self-signed certificate for code signing only, and its key as PKCS #1 PEM. */
export async function makeSigningCertificate(now = Date.now()): Promise<{
  cert: string;
  key: string;
  sha1: string;
}> {
  const keys = (await webcrypto.subtle.generateKey(ALG, true, [
    "sign",
    "verify",
  ])) as unknown as CryptoKeyPair;
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: randomBytes(16)
      .toString("hex")
      .replace(/^[89a-f]/, "1"),
    name: `CN=${SIGNING_NAME}`,
    notBefore: new Date(now - DAY),
    notAfter: new Date(now + SIGNING_DAYS * DAY),
    signingAlgorithm: ALG,
    keys,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.codeSigning], true),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
    ],
  });
  // `security import` takes an RSA key in the traditional PEM form, not PKCS #8.
  const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey("pkcs8", keys.privateKey));
  const key = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" })
    .export({ type: "pkcs1", format: "pem" })
    .toString();
  return { cert: cert.toString("pem"), key, sha1: await sha1Of(cert) };
}

/**
 * The record, or undefined when it is known to be gone or not Pompom's (no file, or one that is
 * not a record); a file there that cannot be read just now (permissions, a disk error) throws
 * Unavailable, so an identity that may still be there is never made again (Codex).
 */
function readRecord(dir: string): Record_ | undefined {
  let text: string;
  try {
    text = readFileSync(join(dir, RECORD), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Unavailable(`the signing record could not be read (${(e as Error).message})`);
  }
  try {
    const r = JSON.parse(text) as Partial<Record_>;
    return typeof r.sha1 === "string" && /^[0-9A-F]{40}$/.test(r.sha1) && typeof r.made === "string"
      ? { sha1: r.sha1, made: r.made }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the keychain holds a code signing identity with this SHA-1, as codesign would find it:
 * "no" only when `security` answered and it is not there; "unknown" when it did not answer.
 */
async function holds(
  security: string,
  home: string,
  sha1: string,
): Promise<"yes" | "no" | "unknown"> {
  const r = await run(security, ["find-identity", "-p", "codesigning", keychainOfHome(home)], home);
  if (r.code !== 0) return "unknown";
  return r.out.includes(sha1) ? "yes" : "no";
}

/** Some keychain or secret-store step did not answer: the identity may well still be there. */
class Unavailable extends Error {}

/**
 * Unlock the keychain with its password from the secret store. "gone" when the password is not
 * there (the store answered that it has none); an Unavailable error when the store or `security`
 * did not answer, so nothing is ever removed on a passing failure.
 */
async function unlock(o: SigningOptions, home: string): Promise<"unlocked" | "gone"> {
  let password: string | null;
  try {
    password = await o.secrets.get(passwordAccount(o.dir));
  } catch (e) {
    throw new Unavailable(`the secret store did not answer (${(e as Error).message})`);
  }
  if (!password || !/^[A-Za-z0-9_-]{20,}$/.test(password)) return "gone";
  if (!existsSync(keychainOfHome(home))) return "gone";
  try {
    await securityInput(o.security ?? "/usr/bin/security", home, [
      `unlock-keychain -p ${password} ${KEYCHAIN}`,
    ]);
    return "unlocked";
  } catch {
    throw new Unavailable("Pompom's signing keychain could not be unlocked just now");
  }
}

/** Work folders a make cut short by a forced stop left behind (they may hold a key). */
function sweep(dir: string): void {
  try {
    for (const name of readdirSync(dir))
      if (name.startsWith(".key-")) rmSync(join(dir, name), { recursive: true, force: true });
  } catch {
    // No folder yet.
  }
}

/**
 * The identity to sign with: the one made earlier on this Mac, or a new one made now when it is
 * known to be gone (no record, no keychain, no password, or the keychain answering without it).
 * Never throws: a failure gives ad hoc, with the reason in plain words; one where the identity
 * may still be there (`unavailable`) removes nothing. Call holding the app's build lock, so two
 * builds never make two identities.
 */
export async function signingIdentity(o: SigningOptions): Promise<Identity> {
  const security = o.security ?? "/usr/bin/security";
  const home = homeOf(o.dir);
  sweep(o.dir);
  try {
    const record = readRecord(o.dir);
    if (record && existsSync(keychainOfHome(home)) && (await unlock(o, home)) === "unlocked") {
      const there = await holds(security, home, record.sha1);
      if (there === "yes")
        return { kind: "certificate", sha1: record.sha1, keychain: keychainOfHome(home), home };
      if (there === "unknown") throw new Unavailable("the signing keychain did not answer");
    }
    return await make(o, security, home);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return e instanceof Unavailable
      ? { kind: "adhoc", reason, unavailable: true }
      : { kind: "adhoc", reason };
  }
}

async function make(o: SigningOptions, security: string, home: string): Promise<Identity> {
  makePrivateDir(o.dir);
  makePrivateDir(home);
  makePrivateDir(join(home, "Library"));
  makePrivateDir(join(home, "Library", "Keychains"));
  makePrivateDir(join(home, "Library", "Preferences"));
  // A new identity replaces whatever was there: the record first, so a cut-short make is never
  // taken for a finished one.
  rmSync(join(o.dir, RECORD), { force: true });
  rmSync(keychainOfHome(home), { force: true });
  const password = randomBytes(24).toString("base64url");
  // Kept before the keychain is made with it, so a keychain is never left whose password is lost.
  await o.secrets.set(passwordAccount(o.dir), password);
  const made = await makeSigningCertificate(o.now);
  // The key is written only into an owner-only folder of its own, removed straight after.
  const work = mkdtempSync(join(o.dir, ".key-"));
  try {
    const keyFile = join(work, "key.pem");
    const certFile = join(work, "cert.pem");
    writePrivateFile(keyFile, made.key);
    writePrivateFile(certFile, made.cert);
    await securityInput(security, home, [
      `create-keychain -p ${password} ${KEYCHAIN}`,
      // No automatic locking: Pompom unlocks it before each signing anyway, and a lock on sleep
      // must never make macOS ask for its password in a window.
      `set-keychain-settings ${KEYCHAIN}`,
      `unlock-keychain -p ${password} ${KEYCHAIN}`,
    ]);
    for (const [file, type] of [
      [keyFile, "priv"],
      [certFile, "cert"],
    ] as const) {
      const r = await run(
        security,
        [
          "import",
          file,
          "-k",
          keychainOfHome(home),
          "-t",
          type,
          ...(type === "priv" ? ["-f", "openssl", "-T", o.codesign ?? "/usr/bin/codesign"] : []),
        ],
        home,
      );
      if (r.code !== 0) throw new Error(`security import failed`);
    }
    // Apple's own tools may use the key with no window asking.
    await securityInput(security, home, [
      `set-key-partition-list -S apple-tool:,apple: -s -k ${password} ${KEYCHAIN}`,
    ]);
    // The signing home's search list: Pompom's keychain alone.
    const listed = await run(
      security,
      ["list-keychains", "-d", "user", "-s", keychainOfHome(home)],
      home,
    );
    if (listed.code !== 0) throw new Error("security list-keychains failed");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  if ((await holds(security, home, made.sha1)) !== "yes")
    throw new Error("the new certificate is not usable for signing");
  writePrivateFile(
    join(o.dir, RECORD),
    `${JSON.stringify({ sha1: made.sha1, made: new Date(o.now ?? Date.now()).toISOString(), account: passwordAccount(o.dir) })}\n`,
  );
  return { kind: "certificate", sha1: made.sha1, keychain: keychainOfHome(home), home };
}

/** The requirement every build signed by this identity meets, as macOS writes it. */
export function designatedRequirement(identifier: string, identity: Identity): string {
  if (identity.kind !== "certificate")
    throw new Error("An ad hoc signature has no lasting requirement.");
  return `identifier "${identifier}" and certificate leaf = H"${identity.sha1.toLowerCase()}"`;
}

/**
 * Sign one program or bundle. With the certificate, the keychain is unlocked first and codesign
 * runs with HOME at the signing home, so it finds the identity on that home's search list only.
 */
export async function signCode(
  path: string,
  identity: Identity,
  o: SigningOptions & { identifier?: string; runtime?: boolean; entitlements?: string },
): Promise<void> {
  const codesign = o.codesign ?? "/usr/bin/codesign";
  const args = ["--force", "--timestamp=none"];
  if (o.identifier) args.push("-i", o.identifier);
  if (o.runtime) args.push("--options", "runtime");
  let entitlementsDir: string | undefined;
  if (o.entitlements !== undefined) {
    entitlementsDir = mkdtempSync(join(tmpdir(), "pompom-ent-"));
    const file = join(entitlementsDir, "entitlements.plist");
    writeFileSync(file, o.entitlements, { mode: 0o600 });
    args.push("--entitlements", file);
  }
  let home: string;
  if (identity.kind === "certificate") {
    home = identity.home;
    if ((await unlock(o, home)) !== "unlocked")
      throw new Error("Pompom's signing keychain could not be unlocked");
    args.push("-s", identity.sha1, "--keychain", identity.keychain);
  } else {
    home = homeOf(o.dir);
    args.push("-s", "-");
  }
  try {
    const r = await run(codesign, [...args, path], home, undefined, 120_000);
    if (r.code !== 0) throw new Error(`codesign did not sign ${path.replace(/^.*\//, "")}`);
  } finally {
    if (entitlementsDir) rmSync(entitlementsDir, { recursive: true, force: true });
  }
}

/** Forget this Mac's identity: the keychain, its password and the record (uninstall). */
export async function removeSigningIdentity(o: SigningOptions): Promise<void> {
  rmSync(join(o.dir, RECORD), { force: true });
  rmSync(homeOf(o.dir), { recursive: true, force: true });
  await o.secrets.delete(passwordAccount(o.dir));
}
