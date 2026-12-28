// Fetching, staging and moving (docs/auto-update-plan.md, sections 1, 3 and 4). Pompom fetches the
// package itself, checks its size and SHA-256 against the signed release file, unpacks it with the
// install script's checks, runs the staged version's own `pompom version`, and only then moves the
// `current` link to it (on Windows, the `current.txt` pointer), in one rename. It never runs a
// downloaded script.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import {
  closeSync,
  type Dirent,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { type FileHandle, open, readdir } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { get, Agent as HttpsAgent } from "node:https";
import { BlockList, isIP, type Socket } from "node:net";
import { basename, dirname, isAbsolute, join, relative, sep, win32 } from "node:path";
import { Readable } from "node:stream";
import {
  type ConnectionOptions,
  getCACertificates,
  rootCertificates,
  connect as tlsConnect,
} from "node:tls";
import { promisify } from "node:util";
import { createGunzip } from "node:zlib";
import { grantArgs, readerInstall } from "../capture/read/paddle/launch.ts";
import { machineDir } from "../commands/config.ts";
import { MACHINE_MONTHS, type OutboundKind, recordOutbound } from "../outbound/log.ts";
import { platform } from "../platform/platform.ts";
import type { ProxyAddress } from "./proxy.ts";
import type { Package } from "./release.ts";

/** Hosts each channel may be fetched from, redirects included (section 1). */
export const HOSTS = {
  friends: ["withpompom.com"],
  public: ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"],
} as const;

export class FetchFailed extends Error {
  /** The network was not there, rather than an answer Pompom refused. */
  readonly network: boolean;
  constructor(message: string, network = false) {
    super(message);
    this.name = "FetchFailed";
    this.network = network;
  }
}

/**
 * Addresses Pompom may fetch from (Codex, 25 October 2026: the list of refused ranges it replaces let
 * through some reserved and multicast ones). IPv4: anything but IANA's special-purpose ranges,
 * multicast and the reserved block; IPv6: only global unicast (2000::/3), and of that nothing special.
 */
const NOT_PUBLIC = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  NOT_PUBLIC.addSubnet(net, bits, "ipv4");
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  NOT_PUBLIC.addSubnet(net, bits, "ipv6");

/**
 * Errors of a network that is not there or went away: asked again sooner. A certificate that does not
 * hold, or an answer that is not HTTP, is a refusal, never one of these (Codex).
 */
const NETWORK_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETDOWN",
  "EPIPE",
]);

/** Whether a connection's error is a network that is not there, rather than a refusal. */
export const networkError = (e: unknown): boolean =>
  NETWORK_CODES.has((e as NodeJS.ErrnoException)?.code ?? "");

/** Whether an address is on the public internet, never this computer or a local or special network. */
export function publicAddress(a: string): boolean {
  const kind = isIP(a);
  if (kind === 4) return !NOT_PUBLIC.check(a, "ipv4");
  if (kind === 6) return GLOBAL_V6.check(a, "ipv6") && !NOT_PUBLIC.check(a, "ipv6");
  return false;
}

const FAKE_IP = new BlockList();
FAKE_IP.addSubnet("198.18.0.0", 15, "ipv4");
const NAT64 = new BlockList();
NAT64.addSubnet("64:ff9b::", 96, "ipv6");

/** The IPv4 address in the last 32 bits of an IPv6 address, written either way. */
function lastIpv4(a: string): string {
  const dotted = a.slice(a.lastIndexOf(":") + 1);
  if (dotted.includes(".")) return dotted;
  const [head = "", tail = ""] = a.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = [...front, ...Array(8 - front.length - back.length).fill("0"), ...back];
  const high = Number.parseInt(groups[6] as string, 16);
  const low = Number.parseInt(groups[7] as string, 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/**
 * The address rule of the update fetch alone: public, or what a fake-IP tool such as Clash answers
 * every lookup with (198.18.0.0/15), or a NAT64 network's translation of a public IPv4 address
 * (64:ff9b::/96). Connections carry nothing and packages are trusted by their signature, so this
 * exposes nothing; the clipper and the model download keep their own rule.
 */
export function updateFetchAddress(a: string): boolean {
  const kind = isIP(a);
  if (kind === 4 && FAKE_IP.check(a, "ipv4")) return true;
  if (kind === 6 && NAT64.check(a, "ipv6")) return publicAddress(lastIpv4(a));
  return publicAddress(a);
}

/**
 * A lookup that answers with the address already checked, never a second lookup's (Codex). Node
 * asks for every address (`all: true`) when it picks a family itself, as Node 24 does by default.
 */
export function pinnedLookup(pinned: { address: string; family: number }) {
  return ((_host: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) =>
    opts?.all
      ? cb(null, [{ address: pinned.address, family: pinned.family }])
      : cb(null, pinned.address, pinned.family)) as never;
}

/** The machine's log of updates and downloads, and the kind each attempt is recorded as. */
export interface OutboundLog {
  dir: string;
  kind: Extract<OutboundKind, "update-check" | "update-download" | "model-download">;
}

/**
 * Fetch one file over HTTPS only, from an allowed host, following at most 5 redirects to allowed
 * hosts, carrying nothing but a fixed User-Agent, within the byte limit and time limits.
 */
export async function fetchLimited(
  url: string,
  o: {
    hosts: readonly string[];
    maxBytes: number;
    /** Every address fetched must start with this (the friends' own folder). */
    prefix?: string;
    /** Whether a redirect may be followed at all (the friends' channel: never). */
    redirects?: boolean;
    /** Where each attempt is recorded, and as what (docs/outbound-log-plan.md). */
    log: OutboundLog;
    /** Ends the fetch at once: updates switched off meanwhile (2.3). */
    signal?: AbortSignal;
    /** How long a name's lookup may take (2.3). */
    lookupMs?: number;
    /** The proxy this computer is set to use for a host, if any (decision 4). */
    proxyFor?: (host: string) => Promise<ProxyAddress | undefined>;
  },
): Promise<Buffer> {
  let at = new URL(url);
  // The system's own roots as well, read only after a certificate check failed (2.2): a network
  // that inspects traffic installs its root there. It can be slow, and typing must never wait.
  let systemRoots: string[] | undefined;
  for (let hop = 0; hop <= 5; hop++) {
    if (
      at.protocol !== "https:" ||
      !o.hosts.includes(at.hostname) ||
      at.port !== "" ||
      at.username ||
      at.password ||
      (o.prefix !== undefined && !at.toString().startsWith(o.prefix))
    )
      // Fixed words: a refused address's path is never kept where update status shows it.
      throw new FetchFailed("Pompom does not fetch updates from that address.");
    // Each hop is recorded before its lookup: a name is a call once it is asked for.
    recordOutbound(o.log.dir, { kind: o.log.kind, site: at.hostname }, Date.now(), MACHINE_MONTHS);
    // Through a proxy the proxy looks the name up, so the check that the address is public cannot
    // apply; the signature still decides what is trusted (decision 4).
    const proxy = await o.proxyFor?.(at.hostname).catch(() => undefined);
    const addresses = proxy
      ? []
      : await withDeadline(lookup(at.hostname, { all: true }), o.lookupMs ?? LOOKUP_MS).catch(
          () => [],
        );
    if (o.signal?.aborted) throw new FetchFailed("Updates were switched off.");
    if (proxy) {
      const host = at.hostname;
      const viaProxy = async () =>
        one({ agent: throughTunnel(await tunnel(proxy, host, o.signal)) }, () => {});
      let got: { redirect?: string; body?: Buffer };
      try {
        got = await viaProxy();
      } catch (error) {
        // As below: a network that inspects traffic, as many with a proxy do (2.2).
        if (systemRoots || !(error as { certificate?: boolean }).certificate) throw error;
        systemRoots = [...rootCertificates, ...systemCertificates()];
        got = await viaProxy();
      }
      if (got.body) return got.body;
      at = new URL(got.redirect as string);
      continue;
    }
    // Not found at all is a network that is not there (offline, a Mac just woken); found at an
    // address that is not public is refused, and said differently (27 October 2026).
    if (addresses.length === 0)
      throw new FetchFailed(
        `${at.hostname} could not be found; this computer may have been offline.`,
        true,
      );
    if (!addresses.every((a) => updateFetchAddress(a.address)))
      throw new FetchFailed(`${at.hostname} could not be reached as a public address.`);
    // Each address in turn, IPv6 and IPv4 alike, until one answers; each connection goes to the
    // address just checked, never to a second lookup's (Codex).
    function one(
      route: { address: string; family: number } | { agent: HttpsAgent },
      answered: () => void,
    ) {
      return new Promise<{ redirect?: string; body?: Buffer }>((resolve, reject) => {
        const req = get(
          at,
          {
            headers: { "user-agent": "Pompom", accept: "*/*" },
            timeout: 10_000,
            servername: at.hostname,
            ...("agent" in route ? { agent: route.agent } : { lookup: pinnedLookup(route) }),
            ...(systemRoots ? { ca: systemRoots } : {}),
            ...(o.signal ? { signal: o.signal } : {}),
          },
          (res) => {
            answered();
            // The 10 seconds are for reaching the host; the stall limit below does the rest.
            req.setTimeout(0);
            const code = res.statusCode ?? 0;
            if (code >= 300 && code < 400 && res.headers.location) {
              // A refused body is not read to its end (Codex).
              res.destroy();
              if (o.redirects === false) {
                reject(
                  new FetchFailed(
                    `${at.hostname} sent Pompom elsewhere, which it does not follow.`,
                  ),
                );
                return;
              }
              resolve({ redirect: new URL(res.headers.location, at).toString() });
              return;
            }
            if (code !== 200) {
              res.destroy();
              reject(new FetchFailed(`${at.hostname} answered ${code}.`));
              return;
            }
            const parts: Buffer[] = [];
            let size = 0;
            const stalled = () => res.destroy(new FetchFailed("The download stalled.", true));
            let idle = setTimeout(stalled, 30_000);
            res.on("data", (c: Buffer) => {
              size += c.length;
              if (size > o.maxBytes)
                res.destroy(new FetchFailed("The download is larger than allowed."));
              else parts.push(c);
              clearTimeout(idle);
              idle = setTimeout(stalled, 30_000);
            });
            res.on("end", () => {
              clearTimeout(idle);
              resolve({ body: Buffer.concat(parts) });
            });
            res.on("error", (e) => {
              clearTimeout(idle);
              // A connection lost part way is the network, so it is asked again soon; one ended
              // by switching updates off is not.
              reject(
                e instanceof FetchFailed
                  ? e
                  : o.signal?.aborted
                    ? new FetchFailed("Updates were switched off.")
                    : new FetchFailed(`The download failed (${e.name}).`, true),
              );
            });
          },
        );
        req.on("timeout", () =>
          req.destroy(new FetchFailed(`${at.hostname} did not answer in time.`, true)),
        );
        req.on("error", (e) =>
          reject(
            e instanceof FetchFailed
              ? e
              : o.signal?.aborted
                ? new FetchFailed("Updates were switched off.")
                : Object.assign(
                    new FetchFailed(
                      `${at.hostname} could not be reached (${e.name}).`,
                      networkError(e),
                    ),
                    { certificate: certificateRefused(e) },
                  ),
          ),
        );
      });
    }
    let got: { redirect?: string; body?: Buffer } | undefined;
    let last: unknown;
    for (const [i, pinned] of addresses.entries()) {
      let answered = false;
      // Each further address is another connection, so another request in the Call log (Codex).
      if (i > 0)
        recordOutbound(
          o.log.dir,
          { kind: o.log.kind, site: at.hostname },
          Date.now(),
          MACHINE_MONTHS,
        );
      try {
        try {
          got = await one(pinned, () => {
            answered = true;
          });
        } catch (error) {
          // Its certificate refused: once more, trusting the system's roots as well (2.2). What
          // makes a package trusted is its signature, which this does not change.
          if (systemRoots || !(error as { certificate?: boolean }).certificate) throw error;
          systemRoots = [...rootCertificates, ...systemCertificates()];
          got = await one(pinned, () => {
            answered = true;
          });
        }
        break;
      } catch (error) {
        last = error;
        // Only an address that could not be reached gives way to the next.
        if (answered || !(error instanceof FetchFailed && error.network)) throw error;
      }
    }
    if (!got) throw last;
    if (got.body) return got.body;
    at = new URL(got.redirect as string);
  }
  throw new FetchFailed("Too many redirects.");
}

/**
 * A connection to `host` on port 443 through an HTTP proxy's CONNECT, for TLS to the host on top:
 * the proxy sees the host's name, never what is asked of it (decision 4).
 */
function tunnel(proxy: ProxyAddress, host: string, signal?: AbortSignal): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: proxy.host,
      port: proxy.port,
      method: "CONNECT",
      path: `${host}:443`,
      headers: {
        host: `${host}:443`,
        "user-agent": "Pompom",
        ...(proxy.auth
          ? { "proxy-authorization": `Basic ${Buffer.from(proxy.auth).toString("base64")}` }
          : {}),
      },
      timeout: 10_000,
      ...(signal ? { signal } : {}),
    });
    req.on("connect", (res, socket) => {
      req.setTimeout(0);
      if (res.statusCode === 200) {
        resolve(socket);
        return;
      }
      socket.destroy();
      reject(new FetchFailed(`The proxy would not reach ${host} (it answered ${res.statusCode}).`));
    });
    // A proxy that answers CONNECT as an ordinary request is not one Pompom can go through.
    req.on("response", (res) => {
      res.destroy();
      reject(new FetchFailed(`The proxy would not reach ${host} (it answered ${res.statusCode}).`));
    });
    req.on("timeout", () =>
      req.destroy(new FetchFailed("The proxy did not answer in time.", true)),
    );
    req.on("error", (e) =>
      reject(
        e instanceof FetchFailed
          ? e
          : signal?.aborted
            ? new FetchFailed("Updates were switched off.")
            : new FetchFailed(`The proxy could not be reached (${e.name}).`, networkError(e)),
      ),
    );
    req.end();
  });
}

/** An agent whose one connection is TLS over the proxy's tunnel, checked as any other. */
function throughTunnel(socket: Socket): HttpsAgent {
  const agent = new HttpsAgent({ keepAlive: false });
  (agent as unknown as { createConnection: (o: ConnectionOptions) => Socket }).createConnection = (
    opts: ConnectionOptions,
  ) => tlsConnect({ ...opts, socket });
  return agent;
}

/** How long a name's lookup may take before the network counts as not there (2.3). */
export const LOOKUP_MS = 30_000;
/** How long each `tar` of staging may take (2.3). */
export const TAR_MS = 10 * 60 * 1000;

/** A promise that rejects once `ms` has passed. */
function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Too slow.")), ms);
    timer.unref?.();
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** Errors that say a certificate was not trusted, as a network that inspects traffic causes. */
const CERTIFICATE_CODES = new Set([
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_GET_ISSUER_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_UNTRUSTED",
]);
export const certificateRefused = (e: unknown) =>
  CERTIFICATE_CODES.has(String((e as { code?: unknown }).code));

/** The system's own trusted roots; none when they cannot be read. */
function systemCertificates(): string[] {
  try {
    return getCACertificates("system");
  } catch {
    return [];
  }
}

/** Why a download's signal ended it: its deadline ("no connection") or Stop ("stopped"). */
function abortedWhy(signal: AbortSignal | undefined): string | undefined {
  if (!signal?.aborted) return undefined;
  return (signal.reason as { name?: string } | undefined)?.name === "TimeoutError"
    ? "no connection"
    : "stopped";
}

/** One file to fetch whole into a file: its exact size and hash, both written into Pompom's code. */
export interface FileSpec {
  url: string;
  size: number;
  sha256: string;
}

/**
 * Connect to one fixed address, guarded as `fetchLimited` is (HTTPS, the one host, the path's
 * prefix, a public address the connection is pinned to), and hand back the response, unread.
 */
export async function guardedGet(
  url: string,
  o: {
    hosts: readonly string[];
    prefix: string;
    signal?: AbortSignal | undefined;
    /** Ask only for the bytes from here on (`Range`), to continue a partial file. */
    from?: number | undefined;
    /** Where the attempt is recorded, and as what (docs/outbound-log-plan.md). */
    log: OutboundLog;
  },
): Promise<IncomingMessage> {
  const at = new URL(url);
  if (
    at.protocol !== "https:" ||
    !o.hosts.includes(at.hostname) ||
    at.port !== "" ||
    at.username ||
    at.password ||
    !at.toString().startsWith(o.prefix)
  )
    throw new FetchFailed("Pompom does not fetch files from that address.");
  // Already stopped: nothing is asked, so nothing is recorded.
  if (o.signal?.aborted) throw new FetchFailed(abortedWhy(o.signal) ?? "stopped");
  recordOutbound(o.log.dir, { kind: o.log.kind, site: at.hostname }, Date.now(), MACHINE_MONTHS);
  // The lookup too ends with the download's deadline or its Stop (Codex).
  const addresses = await new Promise<{ address: string; family: number }[]>((resolve, reject) => {
    const stop = () => reject(new FetchFailed(abortedWhy(o.signal) ?? "stopped"));
    if (o.signal?.aborted) return stop();
    o.signal?.addEventListener("abort", stop, { once: true });
    lookup(at.hostname, { all: true })
      .catch(() => [])
      .then((a) => {
        o.signal?.removeEventListener("abort", stop);
        resolve(a);
      });
  });
  if (addresses.length === 0 || !addresses.every((a) => publicAddress(a.address)))
    throw new FetchFailed("no connection");
  const pinned = addresses[0] as { address: string; family: number };
  return new Promise((resolve, reject) => {
    const req = get(
      at,
      {
        headers: {
          "user-agent": "Pompom",
          accept: "*/*",
          "accept-encoding": "identity",
          ...(o.from ? { range: `bytes=${o.from}-` } : {}),
        },
        timeout: 10_000,
        servername: at.hostname,
        lookup: pinnedLookup(pinned),
        signal: o.signal,
      },
      (res) => {
        // The connect timeout is for reaching the host; the body has its own stall and deadline.
        req.setTimeout(0);
        resolve(res);
      },
    );
    req.on("timeout", () => req.destroy(new FetchFailed("no connection")));
    req.on("error", (e) =>
      reject(
        e instanceof FetchFailed ? e : new FetchFailed(abortedWhy(o.signal) ?? "no connection"),
      ),
    );
  });
}

const onWindows = () => platform().system === "win32";

/**
 * Windows 11 refuses to follow a folder link a standard user made, so an install there names its
 * running version in `current.txt` (one line, the folder's name under `versions`) instead of linking
 * `current` to it (docs/windows-pointer-plan.md).
 */
const POINTER = "current.txt";
export const VERSION_NAME_LIMIT = 64;
export const VERSION_NAME = /^[0-9A-Za-z][0-9A-Za-z.-]*$/;

/** The version the pointer names, or null when there is none or it names anything but a version. */
export function readPointer(data: string): string | null {
  try {
    const name = readFileSync(join(data, POINTER), "utf8").trim();
    return name.length <= VERSION_NAME_LIMIT && VERSION_NAME.test(name) ? name : null;
  } catch {
    return null;
  }
}

/** The pointer put over the old one in one rename (replacing a file is one step on Windows). */
export function writePointer(data: string, version: string): void {
  if (!VERSION_NAME.test(version) || version.length > VERSION_NAME_LIMIT)
    throw new FetchFailed("The version's name is not one Pompom writes.");
  const tmp = join(data, `.current-${process.pid}.txt`);
  writeFileSync(tmp, `${version}\r\n`, { mode: 0o600 });
  // On the disk before the rename, so a power cut cannot leave a pointer naming nothing (2.8 c).
  flushPath(tmp);
  renameSync(tmp, join(data, POINTER));
  flushPath(data, true);
}

/**
 * Flush a file, or on macOS and Linux a folder's names, to the disk; Windows cannot open a folder to
 * flush it. Best effort: a power cut must not leave a record truer than the files (2.8 c), but a
 * flush refused is no reason to stop an update the files are already written for.
 */
export function flushPath(path: string, folder = false): void {
  if (folder && onWindows()) return;
  let fd: number | undefined;
  try {
    // Windows flushes only a file open for writing.
    fd = openSync(path, onWindows() ? "r+" : "r");
    fsyncSync(fd);
  } catch {
    // As above.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** As flushPath, off the main thread: a version has many files, and typing must never wait. */
async function flushPathAsync(path: string, folder = false): Promise<void> {
  if (folder && onWindows()) return;
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, onWindows() ? "r+" : "r");
    await handle.sync();
  } catch {
    // As flushPath.
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Every file and folder of a version flushed, deepest first, then the folder that holds it. One at
 * a time and off the main thread (Claude review: on a Mac each flush reaches the disk itself and
 * takes milliseconds, so done in one go on the main thread it held the server for seconds).
 */
export async function flushTree(root: string): Promise<void> {
  const walk = async (dir: string) => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = join(dir, e.name);
      if (e.isDirectory()) await walk(path);
      else if (e.isFile()) await flushPathAsync(path);
    }
    await flushPathAsync(dir, true);
  };
  await walk(root);
  await flushPathAsync(dirname(root), true);
}

/**
 * A path under an install's stable `current` folder, as the install's pointer resolves it, so a
 * program started through `<data>\current\...` is known by the version folder it runs from. On
 * other systems, and for any other path, the path as it is.
 */
export function resolveStable(path: string): string {
  if (!onWindows()) return path;
  const m = /^(.*)[\\/]current[\\/](.*)$/i.exec(path);
  if (!m) return path;
  const name = readPointer(m[1] as string);
  return name ? join(m[1] as string, "versions", name, m[2] as string) : path;
}

/** The version `current` leads to now: the pointer, else (an older install's link) where it leads. */
export function currentName(install: Install): string {
  if (onWindows()) {
    const name = readPointer(install.data);
    if (name) return name;
  }
  try {
    return basename(readlinkSync(join(install.data, "current")));
  } catch {
    return "";
  }
}

/** Where an install the script made keeps its versions: `<data>/versions/<v>`, `<data>/current`. */
export interface Install {
  data: string;
  /** The version folder running now, by its real path. */
  running: string;
}

/**
 * The install this program runs from, if the install script made it (a version folder under
 * `versions`, and the script's `update.json`, or the `current` or `current.txt` that says which
 * version runs, beside them); otherwise undefined: an npm, Homebrew or copied install, or the
 * repository, never updates itself. A missing or damaged `update.json` alone is not "not ours".
 */
export function ownInstall(programDir: string): Install | undefined {
  try {
    const here = realpathSync(programDir);
    if (basename(dirname(here)) !== "versions") return undefined;
    const data = dirname(dirname(here));
    const there = (name: string) => {
      try {
        lstatSync(join(data, name));
        return true;
      } catch {
        return false;
      }
    };
    if (!there("update.json") && !there("current") && !there("current.txt")) return undefined;
    return { data, running: here };
  } catch {
    return undefined;
  }
}

const run = promisify(execFile);

/**
 * Windows: the command that opens the picture reader's wall to a version just staged, before the
 * pointer moves, as `install.ps1` does; null where there is none. Best effort: without it the
 * reader asks for these itself.
 */
export function readerWallGrant(
  target: string,
  system: string = platform().system,
  exists: (path: string) => boolean = existsSync,
): { file: string; args: string[] } | null {
  if (system !== "win32") return null;
  const i = readerInstall(target, win32.join(target, "libexec", "node.exe"), "win32");
  if (!exists(i.helper)) return null;
  return { file: i.helper, args: ["--grant", ...grantArgs(i)] };
}
/**
 * How long a new version has to say what it is. Generous: the first run of a fresh copy is by far
 * its slowest (macOS checks it first; 15 seconds under Rosetta, 9 November 2026), this runs in the
 * background with nobody waiting, and a limit is needed only so a version that hangs cannot.
 */
const VERSION_ANSWER_MS = 180_000;
/**
 * How many times one run asks. A time-out keeps the unpacked copy and asks again, rather than
 * deleting it and fetching it tomorrow, because macOS's slow first-run check happens once.
 */
const VERSION_ASKS = 3;

/** What a new version says when asked, or why it did not say: too slow, or it failed. */
async function versionOf(
  c: { file: string; args: string[]; env: NodeJS.ProcessEnv },
  timeout: number,
): Promise<{ said: string } | { failed: "slow" | "crashed" }> {
  try {
    const { stdout } = await run(c.file, c.args, {
      encoding: "utf8",
      env: c.env,
      timeout,
      maxBuffer: 4096,
    });
    return { said: stdout };
  } catch (error) {
    return { failed: (error as { killed?: boolean }).killed ? "slow" : "crashed" };
  }
}

/** A program run off the event loop, so the server keeps answering (rule 15); null when it failed. */
async function quietly(
  file: string,
  args: string[],
  o: { env?: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number } = {},
): Promise<string | null> {
  try {
    const { stdout } = await run(file, args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      ...o,
    });
    return stdout;
  } catch {
    return null;
  }
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * The package fetched is the one the release file names, by size and SHA-256. Checked by the
 * updater before staging starts too, so bytes the address got wrong count as the address's
 * failure, not this computer's (Codex).
 */
export function checkPackage(pkg: Package, bytes: Buffer): void {
  if (bytes.length !== pkg.size || sha256(bytes) !== pkg.sha256)
    throw new FetchFailed("The package is not the one the release file names.");
}

export const ENTRY_LIMIT = 20_000;

/** Every entry a plain file or folder inside the one top folder, as the install script checks. */
function checkEntries(names: string[], top: string) {
  if (names.length === 0 || names.length > ENTRY_LIMIT)
    throw new FetchFailed("The package holds too many or no entries.");
  for (const n of names) {
    const clean = n.replace(/\/$/, "");
    if (
      clean.startsWith("/") ||
      clean.split("/").some((p) => p === ".." || p === "") ||
      (clean !== top && !clean.startsWith(`${top}/`))
    )
      throw new FetchFailed(`The package holds an entry outside its folder: ${n}.`);
  }
}

/** At most this many bytes unpacked, counted before anything is written (Codex). */
export const UNPACKED_LIMIT = 1536 * 1024 * 1024;

/** The archive's size once ungzipped, counted as it streams, stopping past the limit. */
async function unpackedSize(bytes: Buffer): Promise<number> {
  let size = 0;
  const gunzip = createGunzip();
  try {
    for await (const chunk of Readable.from([bytes]).pipe(gunzip)) {
      size += (chunk as Buffer).length;
      if (size > UNPACKED_LIMIT) throw new FetchFailed("The package unpacks to more than allowed.");
    }
  } catch (error) {
    gunzip.destroy();
    if (error instanceof FetchFailed) throw error;
    throw new FetchFailed("The package could not be read.");
  }
  return size;
}

/** The listing's types, as `tar -tv` writes them: only plain files and folders, no links of either kind. */
function checkTypes(verbose: string[]) {
  for (const line of verbose)
    if (!/^[-d]/.test(line) || / link to | -> /.test(line))
      throw new FetchFailed("The package holds something other than a file or folder.");
}

/** Walk an unpacked folder: only plain files (each with one name) and folders, at most 1.5 GB. */
function checkTree(root: string) {
  if (!lstatSync(root).isDirectory())
    throw new FetchFailed("The package's folder is not a folder.");
  let bytes = 0;
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && st.nlink === 1) bytes += st.size;
      else throw new FetchFailed(`The package holds something other than a file or folder: ${e}.`);
      if (bytes > UNPACKED_LIMIT)
        throw new FetchFailed("The package unpacks to more than allowed.");
    }
  };
  walk(root);
}

/**
 * The last rename of staging. On Windows an antivirus may hold a new file for a while: tried again
 * for up to 30 seconds (2.4). Elsewhere once.
 */
export async function renameWaiting(from: string, to: string, waitMs = 30_000): Promise<void> {
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const held = code === "EPERM" || code === "EACCES" || code === "EBUSY";
      if (!onWindows() || !held || Date.now() >= end) throw error;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/**
 * Ask a version folder's own program `version --check`, as staging does and once more before
 * `current` moves to it (2.8 c): throws unless it starts and says it is that version. Windows: the
 * version's own Node run on its own main.js, never through cmd.exe (a .cmd). Only a version newer
 * than this one is ever asked, so it understands --check.
 */
export async function askVersion(
  folder: string,
  version: string,
  answerMs = VERSION_ANSWER_MS,
): Promise<void> {
  const ask = () =>
    versionOf(
      onWindows()
        ? {
            file: join(folder, "libexec", "node.exe"),
            args: [join(folder, "lib", "main.js"), "version", "--check"],
            env: {
              SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
              PATH: win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
            },
          }
        : {
            file: join(folder, "bin", "pompom"),
            args: ["version", "--check"],
            env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "" },
          },
      answerMs,
    );
  let answer = await ask();
  for (
    let asked = 1;
    asked < VERSION_ASKS && "failed" in answer && answer.failed === "slow";
    asked++
  )
    answer = await ask();
  if ("failed" in answer && answer.failed === "slow")
    throw new FetchFailed(`${version} took too long to start on this computer.`);
  if ("failed" in answer) throw new FetchFailed(`${version} did not start on this computer.`);
  // The first line: `--check` may go on to name optional parts that did not load, or say a part
  // runs on the built-in engine.
  if (answer.said.split(/\r?\n/)[0]?.trim() !== version)
    throw new FetchFailed(`The staged version does not say it is ${version}.`);
}

/**
 * Stage a version: check the bytes against the signed package, unpack into a fresh folder, check
 * every entry, run its own `pompom version`, then place it under `versions/`. Returns its folder.
 */
export async function stageVersion(
  install: Install,
  version: string,
  pkg: Package,
  bytes: Buffer,
  o: { answerMs?: number } = {},
): Promise<string> {
  checkPackage(pkg, bytes);
  const versions = join(install.data, "versions");
  const target = join(versions, version);
  if (realpathSync(install.running) === target)
    throw new FetchFailed(`${version} is the version running.`);
  const work = mkdtempSync(join(install.data, ".update-"));
  try {
    const archive = join(work, pkg.name);
    writeFileSync(archive, bytes, { mode: 0o600 });
    const zip = pkg.name.endsWith(".zip");
    const top = pkg.name.replace(/\.(tar\.gz|zip)$/, "");
    if (zip) zipUnpackedSize(bytes);
    else await unpackedSize(bytes);
    // bsdtar (tar.exe, which Windows 10 and later ship) reads a zip as it reads a tarball.
    const [tl, tv, tx] = zip ? ["-tf", "-tvf", "-xf"] : ["-tzf", "-tvzf", "-xzf"];
    const list = await quietly(tarProgram(), [tl as string, archive], { timeout: TAR_MS });
    const verbose = await quietly(tarProgram(), [tv as string, archive], { timeout: TAR_MS });
    if (list === null || verbose === null) throw new FetchFailed("The package could not be read.");
    checkEntries(list.split("\n").filter(Boolean), top);
    checkTypes(verbose.split("\n").filter(Boolean));
    const out = join(work, "out");
    mkdirSync(out, { mode: 0o700 });
    if (
      (await quietly(tarProgram(), [tx as string, archive, "-C", out], { timeout: TAR_MS })) ===
      null
    )
      throw new FetchFailed("The package could not be unpacked.");
    const unpacked = join(out, top);
    checkTree(unpacked);
    listShipped(unpacked);
    await askVersion(unpacked, version, o.answerMs);
    // A version of that name not running is replaced; the running one never is (checked above).
    // A folder of that name another Pompom still runs is never replaced (Codex).
    if (existsSync(target)) {
      if (readPointer(install.data) === version || !(await notRunning(target)))
        throw new FetchFailed(`${version} is in use; it is left as it is.`);
      const left = removeVersion(install, version);
      if (left === "notes")
        throw new FetchFailed(
          `${target} holds files of yours, so it is left as it is. Move them out, then update.`,
        );
      if (left === "late")
        throw new FetchFailed(
          `Something was saved in ${target} as it was being replaced, so it stays. Move it out, then update.`,
        );
      if (left === "unread")
        throw new FetchFailed(`${target} could not be looked through, so it is left as it is.`);
    }
    await renameWaiting(unpacked, target);
    // On the disk before anything records it as staged (2.8 c).
    await flushTree(target);
    const opened = readerWallGrant(target);
    if (opened) await quietly(opened.file, opened.args, { timeout: 120_000, maxBuffer: 4096 });
    return target;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Whether a version's folder is there with its program, so it can be moved to. */
export function versionIsWhole(folder: string): boolean {
  const parts = onWindows()
    ? [join("libexec", "node.exe"), join("lib", "main.js")]
    : [join("bin", "pompom"), join("libexec", "node"), join("lib", "main.js")];
  return parts.every((p) => existsSync(join(folder, p)));
}

/** Move `current` to a version folder in one rename, so it always leads to a whole version. */
export function moveCurrent(install: Install, version: string): void {
  if (onWindows()) {
    writePointer(install.data, version);
    if (readPointer(install.data) !== version)
      throw new FetchFailed("The current pointer did not move.");
    // An older install's link is taken away, never followed.
    const old = join(install.data, "current");
    try {
      if (lstatSync(old).isSymbolicLink()) {
        try {
          rmdirSync(old); // a junction goes by rmdir, a link by unlink
        } catch {
          unlinkSync(old);
        }
      }
    } catch {
      // Not there.
    }
    return;
  }
  const link = join(install.data, "current");
  const tmp = join(install.data, `.current-${process.pid}`);
  rmSync(tmp, { force: true });
  symlinkSync(join("versions", version), tmp);
  renameSync(tmp, link);
  flushPath(install.data, true);
  if (readlinkSync(link) !== join("versions", version))
    throw new FetchFailed("The current link did not move.");
}

/** Whether no process runs this version folder's program; unknown counts as running. */
async function notRunning(dir: string): Promise<boolean> {
  const processes = await processList();
  return processes !== null && !runs(processes, dir);
}

/** Whether a Pompom server runs from any version of this install; unknown counts as yes. */
export async function serverRunsFrom(install: Install): Promise<boolean> {
  const processes = await processList();
  if (processes === null) return true;
  // Windows lists a process's program and its command line as separate entries; only the command
  // line says `serve`, and paths there may differ from ours in case.
  const windows = onWindows();
  const versions = windows
    ? `${install.data}\\versions\\`.toLowerCase()
    : `${install.data}/versions/`;
  return processes
    .split("\n")
    .some((l) => (windows ? l.toLowerCase() : l).includes(versions) && / serve\b/.test(l));
}

/** bsdtar: on Windows the one in System32, never one found on the PATH. */
const tarProgram = () =>
  onWindows() ? win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

/**
 * Every process's command line and program, one per line; null when they could not be listed. On
 * Windows each is sent as UTF-8 in base64, so no console code page can spoil a path with accents
 * or Chinese in it (a running version then looked as if nothing ran it).
 */
async function processList(): Promise<string | null> {
  if (!onWindows()) return quietly("ps", ["-Ao", "command"]);
  const root = process.env.SystemRoot ?? "C:\\Windows";
  return decodeProcessList(
    await quietly(
      win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | ForEach-Object { foreach ($s in @($_.ExecutablePath, $_.CommandLine)) { if ($s) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s)) } } }",
      ],
      { timeout: 30_000 },
    ),
  );
}

/** The lines of base64 as text, one entry per line; null when nothing came back or a line is not base64. */
export function decodeProcessList(out: string | null): string | null {
  if (out === null) return null;
  const lines = out.split(/\r?\n/).filter((l) => l.trim() !== "");
  // Windows always has processes: an empty answer is an unreadable one.
  if (lines.length === 0 || lines.some((l) => !/^[A-Za-z0-9+/]+={0,2}$/.test(l.trim())))
    return null;
  return lines.map((l) => Buffer.from(l.trim(), "base64").toString("utf8")).join("\n");
}

/** Whether a listed process runs from this version folder. */
const runs = (processes: string, dir: string) =>
  onWindows()
    ? processes.toLowerCase().includes(`${dir.toLowerCase()}\\`)
    : processes.includes(`${dir}/lib/main.js`);

const u32 = (b: Buffer, at: number) => b.readUInt32LE(at);

/**
 * A zip's unpacked size, from its central directory, counted before anything is written (the
 * archive's bytes are already checked against the signed release file). Zip64 is refused: no
 * package of Pompom's is that big.
 */
export function zipUnpackedSize(bytes: Buffer): number {
  const bad = () => new FetchFailed("The package could not be read.");
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65535); at--)
    if (u32(bytes, at) === 0x06054b50) {
      end = at;
      break;
    }
  if (end < 0) throw bad();
  const entries = bytes.readUInt16LE(end + 10);
  const size = u32(bytes, end + 12);
  let at = u32(bytes, end + 16);
  if (entries === 0xffff || size === 0xffffffff || at === 0xffffffff)
    throw new FetchFailed("The package is a kind of zip Pompom does not read.");
  if (entries === 0 || entries > ENTRY_LIMIT)
    throw new FetchFailed("The package holds too many or no entries.");
  let total = 0;
  for (let i = 0; i < entries; i++) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) throw bad();
    const unpacked = u32(bytes, at + 24);
    if (unpacked === 0xffffffff)
      throw new FetchFailed("The package is a kind of zip Pompom does not read.");
    total += unpacked;
    if (total > UNPACKED_LIMIT) throw new FetchFailed("The package unpacks to more than allowed.");
    at +=
      46 + bytes.readUInt16LE(at + 28) + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  // The declared count must use the whole central directory, which must end where the end record
  // begins: bsdtar reads records until the directory stops, and would unpack any this count left out.
  if (at !== end || u32(bytes, end + 16) + size !== end) throw bad();
  return total;
}

/** The list of a version's own files, kept in its folder: written as it is staged, removed last. */
const SHIPPED = ".shipped.json";
/** What a desktop writes into a folder by itself when it is looked at. */
const LITTER = new Set([".ds_store", "thumbs.db"]);
/** A version's folder is named by its number: a folder of any other name there is not Pompom's. */
const NUMBERED = /^\d+\.\d+\.\d+([-+][0-9A-Za-z.+-]+)?$/;

interface Entries {
  /** Files and links, then folders with the deepest first, relative to the folder. */
  files: string[];
  folders: string[];
}

/** Everything in a folder, never through a link. Throws when a folder cannot be read. */
function entriesOf(folder: string): Entries {
  const found: Entries = { files: [], folders: [] };
  const look = (dir: string) => {
    for (const e of readdirSync(join(folder, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        look(rel);
        found.folders.push(rel);
      } else found.files.push(rel);
    }
  };
  look("");
  return found;
}

/** A file's size and time, which a save over it changes and a rename of its folder does not. */
function stampOf(path: string): string {
  const st = lstatSync(path);
  return `${st.size}:${Math.trunc(st.mtimeMs)}`;
}

/** Write down what a freshly unpacked version holds, so its removal takes that and nothing else. */
function listShipped(folder: string): void {
  const path = join(folder, SHIPPED);
  const list = entriesOf(folder).files.map((f) => [f, stampOf(join(folder, f))]);
  writeFileSync(path, JSON.stringify(list), { flag: "wx" });
  // On the disk before the version has its name, so a power cut leaves no version with half a list.
  flushPath(path);
}

/**
 * The list written at staging; null for a version an install script put there, which has none, and
 * for a damaged list, or a version with one could never be replaced. Throws when the disk refuses.
 */
function shippedIn(folder: string): Map<string, string> | null {
  const path = join(folder, SHIPPED);
  if (!existsSync(path)) return null;
  const text = readFileSync(path, "utf8");
  try {
    const list: unknown = JSON.parse(text);
    const pair = (f: unknown) =>
      Array.isArray(f) && f.length === 2 && f.every((x) => typeof x === "string");
    if (Array.isArray(list) && list.length > 0 && list.every(pair)) return new Map(list);
  } catch {
    // Damaged: as if there were none.
  }
  return null;
}

/**
 * Whether a file is one of yours and not the version's. With its list: anything not on it, or saved
 * over since, but for Pompom's own program, which a power cut can damage: kept, a version that no
 * longer starts could never be replaced. Without a list, the install scripts' rule, `marksNotes`.
 */
function isYours(folder: string, file: string, shipped: Map<string, string> | null): boolean {
  if (!shipped) return marksNotes(file);
  if (file === SHIPPED || LITTER.has(basename(file).toLowerCase())) return false;
  const stamp = shipped.get(file);
  if (stamp === undefined) return true;
  if (/^(bin|lib|libexec)\//.test(file) && !/\.md$/i.test(file)) return false;
  return stamp !== stampOf(join(folder, file));
}

/**
 * The install scripts' rule (`holds_notes`, `Test-HoldsNotes`), for a file or a folder: a notebook's
 * marks wherever they are, and a name ending in .md, in any case, but for what Pompom's packages hold.
 */
function marksNotes(path: string): boolean {
  const parts = path.toLowerCase().split("/");
  const name = parts.at(-1) as string;
  if (name === "pompom.yaml" || parts.includes(".git")) return true;
  return name.endsWith(".md") && !path.startsWith("lib/node_modules/");
}

/** Whether the notebook set up on this computer is in this folder, or is it. Throws when unknown. */
function holdsVault(folder: string): boolean {
  // The machine's own folder: on Windows not the one the versions are in.
  const config = join(machineDir(), "config.json");
  if (!existsSync(config)) return false;
  const vault: unknown = JSON.parse(readFileSync(config, "utf8"))?.defaultVault;
  if (typeof vault !== "string" || vault === "") return false;
  const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path);
  const from = relative(real(folder), real(vault));
  return from !== ".." && !from.startsWith(`..${sep}`) && !isAbsolute(from);
}

/**
 * Remove a version's folder: "gone"; "notes" when it holds something of yours, and "unread" when it
 * could not be looked through: both leave it whole. Only what was looked at is removed, file by
 * file, and a folder only once empty, so a note saved there meanwhile stays: "late".
 */
export function removeVersion(
  install: Install,
  version: string,
): "gone" | "notes" | "unread" | "late" {
  const folder = join(install.data, "versions", version);
  let found: Entries;
  let shipped: Map<string, string> | null;
  try {
    const there = lstatSync(folder, { throwIfNoEntry: false });
    if (!there) return "gone";
    if (!NUMBERED.test(version) || !there.isDirectory()) return "notes";
    if (holdsVault(folder)) return "notes";
    found = entriesOf(folder);
    shipped = shippedIn(folder);
    if (found.files.some((f) => isYours(folder, f, shipped))) return "notes";
    if (!shipped && found.folders.some(marksNotes)) return "notes";
  } catch {
    return "unread";
  }
  // Its program first, so a removal cut short never leaves what looks like a whole version; the list
  // last, so it is taken up again by the same rule.
  const program = "lib/main.js";
  const first = found.files.filter((f) => f === program);
  for (const f of [...first, ...found.files.filter((f) => f !== program && f !== SHIPPED)]) {
    const path = join(folder, f);
    // Looked at once more: one saved over since the look is yours, and stays.
    if (lstatSync(path, { throwIfNoEntry: false }) && !isYours(folder, f, shipped))
      rmSync(path, { force: true });
  }
  const emptied = (dir: string) => {
    try {
      rmdirSync(dir);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOTEMPTY" || code === "EEXIST") return false;
      throw error;
    }
  };
  let whole = true;
  for (const d of found.folders) whole = emptied(join(folder, d)) && whole;
  if (!whole) return "late";
  if (readdirSync(folder).some((n) => n !== SHIPPED)) return "late";
  const path = join(folder, SHIPPED);
  const list = existsSync(path) ? readFileSync(path) : null;
  rmSync(path, { force: true });
  let gone = false;
  try {
    gone = emptied(folder);
  } finally {
    // What came meanwhile is judged by the list next time too.
    if (!gone && list) writeFileSync(path, list);
  }
  return gone ? "gone" : "late";
}

/**
 * Whether a folder in the data folder is one staging made (`mkdtemp`), holding only its own parts:
 * the package, and what it unpacked to with nothing of yours in it. Throws when it cannot be read.
 */
export function isStagingFolder(path: string): boolean {
  if (!/^\.update-[0-9A-Za-z]{6}$/.test(basename(path))) return false;
  if (!lstatSync(path).isDirectory()) return false;
  const inside = readdirSync(path);
  if (!inside.every((n) => n === "out" || /^pompom-.+\.(tar\.gz|zip)$/.test(n))) return false;
  if (!inside.includes("out")) return true;
  return readdirSync(join(path, "out")).every((n) => {
    const top = join(path, "out", n);
    if (!n.startsWith("pompom-") || !lstatSync(top).isDirectory()) return false;
    const found = entriesOf(top);
    const shipped = shippedIn(top);
    if (!shipped && found.folders.some(marksNotes)) return false;
    return !found.files.some((f) => isYours(top, f, shipped));
  });
}

/**
 * Remove versions other than the one running, the one current leads to, those kept, and any a
 * Pompom process still runs (Codex: another server may still be on an older one); nothing when it
 * cannot tell which one current leads to. One that holds something of yours stays.
 */
export async function tidyVersions(install: Install, keep: string[]): Promise<void> {
  const processes = await processList();
  // Without the list of processes, nothing is removed (Codex: never fail open).
  if (processes === null) return;
  const versions = join(install.data, "versions");
  const running = basename(install.running);
  const current = currentName(install);
  // Without knowing which version current leads to, nothing is removed either: on Windows a pointer
  // another program holds for a moment reads as none, and the version just made current would go.
  if (!current) return;
  for (const v of readdirSync(versions))
    if (v !== running && v !== current && !keep.includes(v) && !runs(processes, join(versions, v)))
      try {
        removeVersion(install, v);
      } catch {
        // A file still in use (Windows): the version goes at the next update.
      }
}
