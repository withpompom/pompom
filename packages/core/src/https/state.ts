// HTTPS per user, kept on this machine (docs/https-plan.md, sections 1 and 4). `https.json` in the
// machine folder says how far this user has come (plain, keyed, trusted, moved) and lists every
// authority Pompom ever trusted, with the stores it reached, so an old one can be taken out again.
// The keys live in the system's secrets store (rule 10); the certificates are public, kept as files
// beside `https.json`. When in doubt, the state is `moved`: never plain HTTP again.
import { createHash, createPrivateKey, X509Certificate } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import { CommandError } from "../commands/registry.ts";
import { DamagedDatabase, isDamage } from "../platform/damaged-database.ts";
import { platform } from "../platform/platform.ts";
import { makePrivateDir, privateDatabase, writePrivateFile } from "../platform/private.ts";
import type { AuthorityFile, TrustOptions, TrustStore } from "../platform/trust.ts";
import { NotOnThisSystem, type SecretStore } from "../platform/types.ts";
import { diagnostic } from "../privacy/diagnostic.ts";
import { NoTestKeychain } from "../secrets/keychain.ts";
import { KeyringError, LOCKED, NoSecretsStore } from "../secrets/secret-service.ts";
import { dueForRenewal, HOST, type Made, makeAuthority, makeServer } from "./certs.ts";

/**
 * How far this user has come. `blocked` (Windows only, docs/windows-https-plan.md section 5): the
 * computer's own settings refused Pompom's key or its authority before anything moved, so Pompom
 * stays on plain HTTP, with its keys removed, until `pompom doctor --fix` tries again.
 */
export type HttpsState = "plain" | "keyed" | "trusted" | "moved" | "blocked";

/** An authority Pompom made and may have trusted, kept listed until no store holds it. */
export interface ListedAuthority {
  /** SHA-256 of the certificate, hex. */
  fingerprint: string;
  /** The certificate, PEM: public, and needed to take it out of a store again. */
  cert: string;
  notAfter: number;
  made: number;
  /** The stores it reached (`keychain:<path>`, `nss:<folder>`), and is still in as far as Pompom knows. */
  stores: string[];
  /**
   * Stores it may have reached: listed before the system's trust window is shown and cleared once
   * its answer is recorded, so a crash in between never leaves a trusted authority unlisted.
   */
  maybe?: string[];
  /** The one whose key is in the secrets store now; every other is old, to be removed. */
  current: boolean;
}

export interface HttpsFile {
  v: 1;
  state: HttpsState;
  /** The name the certificates are for: `pompom.localhost`, or a test's own. */
  host: string;
  /** When `moved` was written: sessions and tokens from before it are cancelled. */
  movedAt?: number;
  /**
   * Connected apps keep their tokens at the move: written with `moved` only when every server
   * running then cancels a connected app's token seen at the browser's address (Windows HTTPS
   * plan, section 7). Without it, every token from before the move is cancelled, as before.
   */
  keepApps?: true;
  /** A repair changed keys but has not yet restarted the server that loaded the old ones. */
  restartDue?: true;
  /** Why the state is `blocked`, in plain words, for Settings and doctor. */
  blockedWhy?: string;
  authorities: ListedAuthority[];
}

/** The secrets store's names for the two keys, for this user's own machine folder. */
export const AUTHORITY_KEY = "https-authority";
export const SERVER_KEY = "https-server";

const realOrResolved = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * The names the two keys have in the secrets store for a machine folder. This user's own folder
 * uses the plain names; any other (`POMPOM_HOME`, as dev scripts and benchmarks set it) gets names
 * of its own, so it never reads, let alone replaces, the real keys in the login keychain.
 */
export function keyNames(machine: string): { authority: string; server: string } {
  const here = realOrResolved(machine);
  if (here === realOrResolved(platform().machineDir(homedir(), process.env)))
    return { authority: AUTHORITY_KEY, server: SERVER_KEY };
  const tag = createHash("sha256").update(here).digest("hex").slice(0, 12);
  return { authority: `${AUTHORITY_KEY}-${tag}`, server: `${SERVER_KEY}-${tag}` };
}

/** SHA-256 of a certificate, hex, as the authorities list keeps it. */
const fingerprintOf = (cert: X509Certificate) =>
  cert.fingerprint256.replace(/:/g, "").toLowerCase();

export const httpsFile = (machine: string) => join(machine, "https.json");
const certsDir = (machine: string) => join(machine, "https");
export const authorityFile = (machine: string) => join(certsDir(machine), "authority.pem");
export const serverFile = (machine: string) => join(certsDir(machine), "server.pem");

const STATES: HttpsState[] = ["plain", "keyed", "trusted", "moved", "blocked"];

function parse(text: string): HttpsFile | undefined {
  const raw = JSON.parse(text) as Partial<HttpsFile>;
  if (
    raw?.v !== 1 ||
    !STATES.includes(raw.state as HttpsState) ||
    typeof raw.host !== "string" ||
    !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost$/.test(raw.host) ||
    !Array.isArray(raw.authorities)
  )
    return undefined;
  const authorities = raw.authorities.filter(
    (a): a is ListedAuthority =>
      !!a &&
      typeof a.fingerprint === "string" &&
      /^[0-9a-f]{64}$/.test(a.fingerprint) &&
      typeof a.cert === "string" &&
      Array.isArray(a.stores) &&
      a.stores.every((s) => typeof s === "string") &&
      (a.maybe === undefined ||
        (Array.isArray(a.maybe) && a.maybe.every((s) => typeof s === "string"))),
  );
  return {
    v: 1,
    state: raw.state as HttpsState,
    host: raw.host,
    ...(typeof raw.movedAt === "number" ? { movedAt: raw.movedAt } : {}),
    ...(raw.keepApps === true ? { keepApps: true } : {}),
    ...(raw.restartDue === true ? { restartDue: true } : {}),
    ...(raw.state === "blocked" && typeof raw.blockedWhy === "string"
      ? { blockedWhy: raw.blockedWhy }
      : {}),
    authorities,
  };
}

/** What `https.json` says: the file, none at all, or one that cannot be read (which means moved). */
export function readHttpsFile(machine: string): HttpsFile | "none" | "unreadable" {
  let text: string;
  try {
    text = readFileSync(httpsFile(machine), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "unreadable";
  }
  try {
    return parse(text) ?? "unreadable";
  } catch {
    return "unreadable";
  }
}

/** Written atomically and synced to disk before it is renamed into place. */
export function writeHttpsFile(machine: string, file: HttpsFile): void {
  makePrivateDir(machine);
  writePrivateFile(httpsFile(machine), `${JSON.stringify(file, null, 2)}\n`);
}

export interface HttpsNow {
  /** `unknown`: no file, and the secrets store could not be asked, so no one can tell yet. */
  state: HttpsState | "unknown";
  /** The file, when there is a readable one. */
  file?: HttpsFile;
  /** Why the state is `moved` or `unknown` without a file that says so, for doctor. */
  why?: string;
  /** This system has no secrets store yet (Linux, for now): HTTPS waits for it, and stays plain. */
  noStore?: true;
  /**
   * Why the store could not be asked, when the state is `unknown`: no keyring runs or none is set
   * up (Linux, D16), it is locked, or it did not answer; or it answered and holds no key while
   * the certificates' folder is there (`traces`), which only a move can settle.
   */
  unavailable?: "none" | "locked" | "silent" | "traces";
  /** Unknown only because a terminal is moving this user to HTTPS just now. */
  moving?: true;
}

/**
 * A key as the secrets store itself keeps it: null only when the store answered that it holds
 * none. A store that cannot be asked (no keyring, a locked one, no answer) is thrown, never null.
 */
export const keptKey = (secrets: SecretStore, name: string): Promise<string | null> =>
  secrets.lookup ? secrets.lookup(name) : secrets.get(name);

/** Why the secrets store could not be asked: which case, and in a few plain words. */
export const storeTrouble = (
  error: unknown,
): { kind: "missing" | "locked" | "error"; why: string } =>
  error instanceof NoSecretsStore
    ? { kind: "missing", why: "no keyring is running" }
    : error instanceof KeyringError && error.message === LOCKED
      ? { kind: "locked", why: "the keyring is locked" }
      : { kind: "error", why: "the system's secrets store did not answer" };

/** How long a start waits for this user's HTTPS lock to record `plain`, before leaving it for later. */
const RECORD_LOCK_MS = 2_000;

/**
 * Whether anything of a move is in the machine folder without a file saying so: the certificates'
 * folder. Its being there means this user may have moved, so no one may record or trust `plain`
 * (the same rule `pompom doctor --fix` uses where no keyring runs).
 */
export const httpsTraces = (machine: string): boolean => existsSync(certsDir(machine));

/** The store holds no key but the certificates are here: the move decides, and the server waits. */
const TRACES: HttpsNow = {
  state: "unknown",
  unavailable: "traces",
  why: "Pompom's HTTPS certificates are in its folder but its key is not in the secrets store, so it may have moved to HTTPS before",
};

/**
 * What the machine folder says once the store has answered that it holds no key: a file other
 * than `plain` (or one that cannot be read) as it says; the certificates' folder, `unknown`; a
 * `plain` file, plain; nothing at all, undefined, which a caller that records may record.
 */
function settled(machine: string): HttpsNow | undefined {
  const found = readHttpsFile(machine);
  if (found === "unreadable")
    return { state: "moved", why: `${httpsFile(machine)} cannot be read` };
  if (found !== "none" && found.state !== "plain") return { state: found.state, file: found };
  if (httpsTraces(machine)) return TRACES;
  return found !== "none" ? { state: "plain", file: found } : undefined;
}

/**
 * Record `plain` once a secrets store that answered holds no key and no file says otherwise, so a
 * later start whose store cannot be asked (a keychain locked at login) still knows this user never
 * moved. Under this user's HTTPS lock, and only while there is still no file and nothing of a move
 * in the machine folder, so it never writes over one a terminal moving to HTTPS has just written.
 * Whatever is on disk once the lock is held is what is returned: a move that finished meanwhile
 * is `moved`, never `plain`. Busy, it is left for a later start.
 */
async function recordPlain(machine: string, held: boolean): Promise<HttpsNow> {
  const write = async (): Promise<HttpsNow> => {
    const now = settled(machine);
    if (now) return now;
    const file: HttpsFile = { v: 1, state: "plain", host: HOST, authorities: [] };
    writeHttpsFile(machine, file);
    return { state: "plain", file };
  };
  if (held) return write();
  try {
    return await withHttpsLock(machine, write, RECORD_LOCK_MS);
  } catch (error) {
    // Busy: a terminal is moving (or has just moved) to HTTPS. What it wrote wins; with nothing
    // written yet, wait and ask again rather than guess plain.
    if (error instanceof HttpsBusy)
      return (
        settled(machine) ?? {
          state: "unknown",
          unavailable: "silent",
          why: "another Pompom is moving to HTTPS",
          moving: true,
        }
      );
    throw error;
  }
}

/**
 * How far this user has come. A file says, except that a file saying `plain` never outweighs the
 * store: there, as with no file, the secrets store is asked for Pompom's key. Kept, the state is
 * `moved`, since a server that guessed plain could serve plain HTTP again to someone who moved.
 * The store answered and holds none: with the certificates' folder there, `unknown` (the move
 * decides, the server waits); else `plain`, recorded in a file at once (by a caller that records).
 * A store that cannot be asked (none running, locked, not answering) leaves it `unknown` without a
 * file, and the server waits for it; with a `plain` file, the file stands. No file is ever written
 * as `plain` merely because files are missing (docs/https-plan.md, section 4). Only a server
 * starting and the move record (`record`); doctor and the rest only read. `held`: the caller holds
 * this user's HTTPS lock already.
 */
export async function readHttps(
  machine: string,
  secrets: SecretStore,
  o: { record?: boolean; held?: boolean } = {},
): Promise<HttpsNow> {
  const found = readHttpsFile(machine);
  if (found === "unreadable")
    return { state: "moved", why: `${httpsFile(machine)} cannot be read` };
  if (found !== "none" && found.state !== "plain") return { state: found.state, file: found };
  const plainFile = found !== "none" ? found : undefined;
  let key: string | null;
  try {
    key = await keptKey(secrets, keyNames(machine).authority);
  } catch (error) {
    // A file saying plain stands while the store cannot be asked: that is what it was kept for.
    if (plainFile) return { state: "plain", file: plainFile };
    // A system with no secrets store yet has never kept a key; nor has a test without one.
    if (error instanceof NotOnThisSystem) return { state: "plain", noStore: true };
    if (error instanceof NoTestKeychain) return { state: "plain" };
    if (error instanceof NoSecretsStore)
      return {
        state: "unknown",
        unavailable: "none",
        why: "no keyring runs here, so Pompom cannot look for its HTTPS key",
      };
    if (error instanceof KeyringError && error.message === LOCKED)
      return { state: "unknown", unavailable: "locked", why: "the keyring is locked" };
    return {
      state: "unknown",
      unavailable: "silent",
      why: "the system's secrets store did not answer",
    };
  }
  if (key !== null)
    return {
      state: "moved",
      why: plainFile
        ? `Pompom's key is kept though ${httpsFile(machine)} says plain`
        : `Pompom's key is kept but ${httpsFile(machine)} is missing`,
    };
  return o.record ? recordPlain(machine, !!o.held) : (settled(machine) ?? { state: "plain" });
}

/**
 * Record `plain` where no keyring runs (Linux, D16), asked for by the user at the terminal
 * (`pompom doctor --fix`), since the keyring cannot be asked whether they moved before. Refused,
 * with false, when anything of HTTPS is in the machine folder (its certificates' folder), which
 * says they may have; never done by a start on its own (docs/https-plan.md, section 4).
 */
export async function recordNoKeyring(machine: string): Promise<boolean> {
  return withHttpsLock(machine, async () => {
    if (readHttpsFile(machine) !== "none" || httpsTraces(machine)) return false;
    writeHttpsFile(machine, { v: 1, state: "plain", host: HOST, authorities: [] });
    return true;
  });
}

/**
 * Whether the secrets store can keep Pompom's HTTPS keys now: "none" where no keyring runs or none
 * is set up to keep things in (Linux, D16), "locked" where it is locked, else "yes". A store that
 * cannot say (the Mac's Keychain, Windows' Credential Manager) is always there.
 */
export async function secretsKeep(secrets: SecretStore): Promise<"yes" | "none" | "locked"> {
  if (!secrets.state) return "yes";
  const s = await secrets.state();
  if (s.locked) return "locked";
  return s.running && s.canKeep ? "yes" : "none";
}

const LOCK_WAIT_MS = 10_000;

/** Another terminal (or server) holds this user's HTTPS lock for longer than the wait. */
export class HttpsBusy extends CommandError {
  constructor() {
    super(
      "conflict",
      "Another terminal is setting up HTTPS for Pompom. Let it finish, then try again.",
    );
    this.name = "HttpsBusy";
  }
}

/**
 * Run `fn` holding this user's HTTPS lock, so two terminals never make two keys or show two
 * password windows. The lock is an exclusive SQLite lock, which the system lets go the moment the
 * process ends, however it ends.
 */
export async function withHttpsLock<T>(
  machine: string,
  fn: () => Promise<T>,
  waitMs = LOCK_WAIT_MS,
): Promise<T> {
  makePrivateDir(join(machine, "locks"));
  const db = new Database(privateDatabase(join(machine, "locks", "https.db")), { timeout: 0 });
  try {
    db.pragma("locking_mode = EXCLUSIVE");
    const end = Date.now() + waitMs;
    for (;;) {
      try {
        db.exec("BEGIN EXCLUSIVE");
        break;
      } catch (error) {
        // A lock is an empty file; one SQLite says is damaged is named, in plain words.
        if (isDamage(error))
          throw new DamagedDatabase(join(machine, "locks", "https.db"), "lock", { cause: error });
        if ((error as { code?: string }).code !== "SQLITE_BUSY") throw error;
        if (Date.now() > end) throw new HttpsBusy();
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    try {
      return await fn();
    } finally {
      db.exec("ROLLBACK");
    }
  } finally {
    db.close();
  }
}

/** The current authority as the trust store needs it: its file and fingerprint. */
export function currentAuthority(machine: string, file: HttpsFile): AuthorityFile | undefined {
  const a = file.authorities.find((x) => x.current);
  return a ? { file: authorityFile(machine), fingerprint: a.fingerprint } : undefined;
}

/**
 * Make a new authority and server certificate for this user, safe against a crash at any point:
 * `https.json` is written first, listing the new authority as the current one (any earlier one
 * stays listed, as old, until it is out of every store, and an authority file the list does not
 * know is listed too, so none is ever lost); then the keys go into the secrets store, then the
 * certificates beside the file. Stopped part way, the keys and files do not match what is listed,
 * which `checkKeys` finds, and the next run makes them again. The file written is returned.
 */
export async function makeKeys(o: {
  machine: string;
  secrets: SecretStore;
  file?: HttpsFile;
  host?: string;
  now?: number;
  /** The stores an unlisted authority file may have reached, to take it out of them later. */
  stores?: string[];
  /** Trust a staged public pair and take the final restart hold before replacing live keys.
   * Undefined leaves the old keys and certificates in place; the candidate stays inventoried.
   */
  beforeReplace?(
    file: HttpsFile,
    authority: AuthorityFile,
    server: string,
  ): Promise<HttpsFile | undefined>;
}): Promise<HttpsFile> {
  const now = o.now ?? Date.now();
  const host = o.host ?? o.file?.host ?? HOST;
  const names = keyNames(o.machine);
  const authority = await makeAuthority({ now, host });
  const server = await makeServer(authority, { now, host });
  const old: ListedAuthority[] = (o.file?.authorities ?? []).map((a) => ({ ...a, current: false }));
  // An authority file from a list that was lost or damaged: listed as old, never forgotten.
  try {
    const pem = readFileSync(authorityFile(o.machine), "utf8");
    const cert = new X509Certificate(pem);
    const fingerprint = fingerprintOf(cert);
    if (!old.some((a) => a.fingerprint === fingerprint))
      old.push({
        fingerprint,
        cert: pem,
        notAfter: new Date(cert.validTo).getTime(),
        made: now,
        stores: [],
        maybe: o.stores ?? [],
        current: false,
      });
  } catch {
    // None, or one that cannot be read: nothing to list.
  }
  let file: HttpsFile = {
    v: 1,
    state: o.file?.state === "moved" ? "moved" : "keyed",
    host,
    ...(o.file?.movedAt !== undefined ? { movedAt: o.file.movedAt } : {}),
    ...(o.file?.keepApps ? { keepApps: true } : {}),
    ...(o.file?.restartDue ? { restartDue: true } : {}),
    authorities: [
      ...old,
      {
        fingerprint: authority.fingerprint,
        cert: authority.cert,
        notAfter: authority.notAfter,
        made: now,
        stores: [],
        current: true,
      },
    ],
  };
  writeHttpsFile(o.machine, file);
  makePrivateDir(certsDir(o.machine));
  if (o.beforeReplace) {
    // Only public certificates are staged on disk. The private keys stay in memory until the
    // trust prompt has finished and a restart can follow. Every authority is inventoried first,
    // so interruption never loses one that the system may now trust.
    const ca = join(certsDir(o.machine), "pending-authority.pem");
    const cert = join(certsDir(o.machine), "pending-server.pem");
    try {
      writePrivateFile(ca, authority.cert);
      writePrivateFile(cert, server.cert);
      const approved = await o.beforeReplace(
        file,
        { file: ca, fingerprint: authority.fingerprint },
        cert,
      );
      if (!approved) return file;
      file = approved;
      writeHttpsFile(o.machine, file);
    } finally {
      rmSync(ca, { force: true });
      rmSync(cert, { force: true });
    }
  }
  await o.secrets.set(names.authority, authority.key);
  await o.secrets.set(names.server, server.key);
  writePrivateFile(authorityFile(o.machine), authority.cert);
  writePrivateFile(serverFile(o.machine), server.cert);
  return file;
}

/** Whether a private key (PEM) is the one a certificate was made for. */
function keyFits(cert: X509Certificate, key: string): boolean {
  try {
    return cert.checkPrivateKey(createPrivateKey(key));
  } catch {
    return false;
  }
}

/**
 * Whether the kept keys and the certificate files belong together and to what `https.json`
 * lists: the authority file is the current one listed, each key is the one its certificate was
 * made for, and the server certificate is signed by the authority. Each part says why not, in
 * plain words. The secrets store not answering is thrown, never taken for a mismatch.
 */
export async function checkKeys(
  machine: string,
  file: HttpsFile,
  secrets: SecretStore,
): Promise<{ authority?: string; server?: string }> {
  const names = keyNames(machine);
  const current = file.authorities.find((a) => a.current);
  if (!current) return { authority: "no current authority is listed" };
  let ca: X509Certificate;
  try {
    ca = new X509Certificate(readFileSync(authorityFile(machine), "utf8"));
  } catch {
    return { authority: "the authority's certificate file is missing or damaged" };
  }
  const caKey = await keptKey(secrets, names.authority);
  const serverKey = await keptKey(secrets, names.server);
  const out: { authority?: string; server?: string } = {};
  if (fingerprintOf(ca) !== current.fingerprint)
    out.authority = "the authority's certificate file is not the one listed";
  else if (!caKey) out.authority = "the authority's key is not in the secrets store";
  else if (!keyFits(ca, caKey))
    out.authority = "the authority's key does not match its certificate";
  let server: X509Certificate | undefined;
  try {
    server = new X509Certificate(readFileSync(serverFile(machine), "utf8"));
  } catch {
    out.server = "the server's certificate file is missing or damaged";
  }
  if (server && !out.server) {
    if (!serverKey) out.server = "the server's key is not in the secrets store";
    else if (!keyFits(server, serverKey))
      out.server = "the server's key does not match its certificate";
    else if (!server.verify(ca.publicKey))
      out.server = "the server's certificate is not signed by the current authority";
  }
  return out;
}

/** What a server serves with: its certificate and key, and when it ends. */
export interface ServerTls {
  host: string;
  cert: string;
  key: string;
  notAfter: number;
}

/** Thrown when the server's key or certificate cannot be read: the server waits, and doctor fixes it. */
export class NoServerKey extends Error {
  /** The secrets store did not answer (a locked keyring): waited for, never a new key made. */
  readonly unanswered: boolean;
  constructor(why: string, unanswered = false) {
    super(
      `Pompom's HTTPS key cannot be read: ${why}.${unanswered ? "" : " Run pompom doctor --fix at the terminal."}`,
    );
    this.name = "NoServerKey";
    this.unanswered = unanswered;
  }
}

/**
 * The server's certificate and key, renewed first when within 30 days of its end, or when its key
 * and certificate do not match (a renewal stopped part way). A renewal that cannot happen now (the
 * lock busy, the authority's key not answering) serves the current certificate while it is still
 * good, and says why in `renewFailed`, to be tried again later.
 */
export async function serverTls(o: {
  machine: string;
  secrets: SecretStore;
  host: string;
  now?: number;
}): Promise<ServerTls & { renewed: boolean; renewFailed?: string }> {
  let cert: string;
  let key: string | null;
  try {
    cert = readFileSync(serverFile(o.machine), "utf8");
  } catch {
    throw new NoServerKey("its certificate file is missing");
  }
  try {
    key = await keptKey(o.secrets, keyNames(o.machine).server);
  } catch (error) {
    throw new NoServerKey(storeTrouble(error).why, true);
  }
  let parsed: X509Certificate;
  try {
    parsed = new X509Certificate(cert);
  } catch {
    throw new NoServerKey("its certificate file is damaged");
  }
  if (!parsed.checkHost(o.host)) throw new NoServerKey(`its certificate is not for ${o.host}`);
  const notAfter = new Date(parsed.validTo).getTime();
  const fits = !!key && keyFits(parsed, key);
  if (fits && !dueForRenewal(notAfter, o.now))
    return { host: o.host, cert, key: key as string, notAfter, renewed: false };
  try {
    const made = await renewServer({ ...o });
    return { host: o.host, cert: made.cert, key: made.key, notAfter: made.notAfter, renewed: true };
  } catch (error) {
    // Not now: the current certificate while it is good, else the server waits for doctor --fix.
    if (fits && notAfter > (o.now ?? Date.now()))
      return {
        host: o.host,
        cert,
        key: key as string,
        notAfter,
        renewed: false,
        renewFailed: (error as Error).message,
      };
    if (error instanceof NoServerKey) throw error;
    if (!key) throw new NoServerKey("it is not in the secrets store");
    throw new NoServerKey(
      fits
        ? `its certificate has ended and could not be renewed (${(error as Error).message})`
        : "its key does not match its certificate",
    );
  }
}

/** How long a renewal waits for this user's HTTPS lock before trying another time. */
const RENEW_LOCK_MS = 2_000;

/**
 * A new server certificate, signed by the authority whose key is kept: no password, no restart.
 * Taken under this user's HTTPS lock, so it never interleaves with a terminal making new keys or
 * another vault's server renewing.
 */
export async function renewServer(o: {
  machine: string;
  secrets: SecretStore;
  host: string;
  now?: number;
}): Promise<Made> {
  return withHttpsLock(o.machine, () => renewHeld(o), RENEW_LOCK_MS);
}

/** The renewal itself, for a caller already holding the lock. */
export async function renewHeld(o: {
  machine: string;
  secrets: SecretStore;
  host: string;
  now?: number;
}): Promise<Made> {
  let caKey: string | null;
  try {
    caKey = await keptKey(o.secrets, keyNames(o.machine).authority);
  } catch (error) {
    throw new NoServerKey(storeTrouble(error).why, true);
  }
  if (!caKey) throw new NoServerKey("the authority's key is not in the secrets store");
  let caCert: string;
  try {
    caCert = readFileSync(authorityFile(o.machine), "utf8");
  } catch {
    throw new NoServerKey("the authority's certificate file is missing");
  }
  if (!keyFits(new X509Certificate(caCert), caKey))
    throw new NoServerKey("the authority's key does not match its certificate");
  const made = await makeServer(
    { cert: caCert, key: caKey },
    { host: o.host, ...(o.now !== undefined ? { now: o.now } : {}) },
  );
  // The key first: stopped in between, the pair does not match, and the next start renews again.
  // A store that refuses is said in our words: its own can reach the server's log.
  try {
    await o.secrets.set(keyNames(o.machine).server, made.key);
  } catch (error) {
    throw new NoServerKey(storeTrouble(error).why, true);
  }
  writePrivateFile(serverFile(o.machine), made.cert);
  return made;
}

/**
 * Take every old authority (or, with `all`, every one) out of the stores it reached. One that
 * cannot be reached now stays listed, with the stores still holding it, for doctor to name.
 */
export async function removeOldAuthorities(o: {
  machine: string;
  file: HttpsFile;
  trust: TrustStore;
  trustOptions?: TrustOptions;
  all?: boolean;
}): Promise<{ file: HttpsFile; left: string[] }> {
  const kept: ListedAuthority[] = [];
  const left: string[] = [];
  for (const a of o.file.authorities) {
    if (a.current && !o.all) {
      kept.push(a);
      continue;
    }
    const stores = [...new Set([...a.stores, ...(a.maybe ?? [])])];
    if (!stores.length) continue;
    // Written to a file of its own for the store's program, then gone.
    const pem = join(certsDir(o.machine), `old-${a.fingerprint.slice(0, 16)}.pem`);
    makePrivateDir(certsDir(o.machine));
    writePrivateFile(pem, a.cert);
    try {
      const r = await o.trust.remove(
        { file: pem, fingerprint: a.fingerprint },
        stores,
        o.trustOptions,
      );
      if (r.left.length) {
        const { maybe: _maybe, ...rest } = a;
        kept.push({ ...rest, stores: r.left });
        left.push(...r.left);
      }
    } finally {
      rmSync(pem, { force: true });
    }
  }
  return { file: { ...o.file, authorities: kept }, left };
}

/**
 * Everything HTTPS left on this computer taken away (removing Pompom): every listed authority out
 * of every store it reached, both keys out of the secrets store, the certificates and the file.
 * What could not be reached is given back, and the file stays listing it. With the keys gone, a
 * file kept for that says `plain` again: left as `moved`, a Pompom installed again would wait for
 * a key that no longer exists and never serve (Windows' removal box answered No, Sunday 13
 * December 2026). Installed again, it moves afresh and takes the old authority out then.
 */
export async function removeHttps(o: {
  machine: string;
  secrets: SecretStore;
  trust: TrustStore;
  trustOptions?: TrustOptions;
}): Promise<{ left: string[] }> {
  return withHttpsLock(o.machine, async () => {
    const found = readHttpsFile(o.machine);
    const traces = httpsTraces(o.machine);
    // Without the list of authorities, nothing of the trust is touched (Codex): the certificates
    // left are what finding them in the stores again needs, so they stay, and the cleanup is said
    // unfinished. The keys go whatever (below).
    const left: string[] = [];
    let listed: HttpsFile | undefined;
    if (found === "unreadable" || (found === "none" && traces))
      left.push("Pompom's list of its authorities cannot be read; its certificates were kept");
    else if (found !== "none") {
      // Anything going wrong here (a folder that cannot be written, a list that cannot be kept)
      // is said, and never stops the keys' deletion below (Codex, step 6).
      try {
        const r = await removeOldAuthorities({ ...o, file: found, all: true });
        if (r.left.length) {
          left.push(...r.left);
          writeHttpsFile(o.machine, r.file);
          listed = r.file;
        }
      } catch (error) {
        left.push(
          `Pompom's authorities could not all be taken out of this computer's trust (${diagnostic(error)}); its certificates were kept`,
        );
      }
    }
    // The private keys are deleted whatever the removal answered (Windows HTTPS plan, section 8),
    // and checked gone: an authority left trusted with no key can vouch for nothing new.
    let keyKept = false;
    // With no keyring running, nothing says what it holds. Only a user recorded as never moved has
    // no key in it for certain; for anyone else the keys may still be there, and that is said.
    const neverMoved = typeof found === "object" && found.state === "plain" && !traces;
    for (const name of Object.values(keyNames(o.machine))) {
      let kept: boolean;
      let why = "";
      try {
        await o.secrets.delete(name);
        kept = (await keptKey(o.secrets, name)) !== null;
      } catch (error) {
        kept = !(neverMoved && error instanceof NoSecretsStore);
        why = `: ${storeTrouble(error).why}`;
      }
      keyKept ||= kept;
      if (kept)
        left.push(
          `Pompom's HTTPS key could not be removed from the system's secrets store (${name})${why}`,
        );
    }
    if (listed && !keyKept) {
      // The certificates' folder goes too (each authority's certificate is in the list): while it
      // is there, `plain` is not believed. A file of it held open never stops the list being
      // written as `plain`, and a write that fails is said, never thrown (OpenAI review).
      try {
        rmSync(certsDir(o.machine), { recursive: true, force: true, maxRetries: 3 });
      } catch (error) {
        left.push(`Pompom's certificates' folder could not be removed (${diagnostic(error)})`);
      }
      try {
        writeHttpsFile(o.machine, {
          v: 1,
          state: "plain",
          host: listed.host,
          authorities: listed.authorities.map((a) => ({ ...a, current: false })),
        });
      } catch (error) {
        left.push(`Pompom's list of its authorities could not be written (${diagnostic(error)})`);
      }
    }
    if (left.length) return { left };
    rmSync(certsDir(o.machine), { recursive: true, force: true });
    if (existsSync(httpsFile(o.machine))) rmSync(httpsFile(o.machine), { force: true });
    return { left: [] };
  });
}
