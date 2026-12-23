// The release file and the key file (docs/auto-update-plan.md, section 2): read strictly, checked
// against the release keys before anything they name is fetched. A release file names a channel's newest
// version and the exact bytes of its packages; a key file, signed only by the recovery key, names
// the signing keys trusted now and those revoked.
import { createPublicKey, verify } from "node:crypto";

/** At most this many bytes of a release or key file are read. */
export const FILE_LIMIT = 16 * 1024;
export const PACKAGE_LIMIT = 300 * 1024 * 1024;
/** A release file valid for longer than this is refused. */
const MAX_VALID_MS = 60 * 24 * 60 * 60 * 1000;
/**
 * A key file that carries dates may be valid for at most this long (1 December 2026, card "a"
 * on Codex's day review: optional dates read now, so a later key file can carry them).
 */
const KEY_MAX_VALID_MS = 400 * 24 * 60 * 60 * 1000;
/** A file issued further ahead of this computer's clock than this says the clock looks wrong. */
const AHEAD_MS = 24 * 60 * 60 * 1000;

export type Channel = "friends" | "public";

export interface Package {
  name: string;
  size: number;
  sha256: string;
}

export interface Release {
  schema: 1;
  product: "pompom";
  channel: Channel;
  serial: number;
  issued: string;
  expires: string;
  version: string;
  key: string;
  next?: "public";
  packages: Record<string, Package>;
}

export interface KeyFile {
  schema: 1;
  product: "pompom";
  generation: number;
  signing: Record<string, string>;
  revoked: string[];
  /** Both or neither: a dated key file stops being trusted once it expires. */
  issued?: string;
  expires?: string;
}

/** What Pompom trusts: the recovery key (built in) and the signing keys of the generation it holds. */
export interface Trust {
  recovery: string;
  generation: number;
  signing: Record<string, string>;
  /** From a dated key file (ms): a same-generation file issued earlier is refused. */
  issued?: number;
  /** From a dated key file (ms): past it, no release file is accepted under these keys. */
  expires?: number;
}

export class UpdateRefused extends Error {
  /** The clock looks wrong rather than the file: said differently to the user. */
  readonly clock: boolean;
  /** No fresh release file has been signed in time: said as it is, never as a fault. */
  readonly stale: boolean;
  constructor(message: string, clock = false, kind?: "stale") {
    super(message);
    this.name = "UpdateRefused";
    this.clock = clock;
    this.stale = kind === "stale";
  }
}

export const SYSTEMS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "linux-arm64",
  "win32-x64",
]);
const HEX64 = /^[0-9a-f]{64}$/;
const NAME = /^pompom-[0-9A-Za-z.-]+-(darwin|linux|win32)-(arm64|x64)\.(tar\.gz|zip)$/;
export const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;

/** JSON with no key given twice in any object, which JSON.parse would silently take the last of. */
function parseStrict(text: string): unknown {
  const seen: Set<string>[] = [];
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i] as string)) i++;
  };
  // A small scan of the object structure for repeated keys; JSON.parse does the rest.
  let inString = false;
  let key = "";
  let escaped = false;
  let readingKey = false;
  for (; i < text.length; i++) {
    const c = text[i] as string;
    if (inString) {
      if (escaped) {
        escaped = false;
        if (readingKey) key += c;
      } else if (c === "\\") {
        escaped = true;
        if (readingKey) key += c;
      } else if (c === '"') {
        inString = false;
        if (readingKey) {
          let j = i + 1;
          while (j < text.length && " \t\n\r".includes(text[j] as string)) j++;
          if (text[j] === ":") {
            // Escapes decoded first, so "ser\u0069al" is "serial" (Codex).
            let name = key;
            try {
              name = JSON.parse(`"${key}"`) as string;
            } catch {
              throw new UpdateRefused("The file is not readable JSON.");
            }
            const set = seen.at(-1);
            if (set?.has(name)) throw new UpdateRefused(`The file names "${name}" twice.`);
            set?.add(name);
          }
          readingKey = false;
        }
      } else if (readingKey) key += c;
      continue;
    }
    if (c === '"') {
      inString = true;
      key = "";
      const prev = text.slice(0, i).trimEnd().at(-1);
      readingKey = prev === "{" || prev === ",";
    } else if (c === "{") seen.push(new Set());
    else if (c === "}") seen.pop();
  }
  ws();
  try {
    return JSON.parse(text);
  } catch {
    throw new UpdateRefused("The file is not readable JSON.");
  }
}

function only(o: Record<string, unknown>, allowed: string[], what: string) {
  for (const k of Object.keys(o))
    if (!allowed.includes(k))
      throw new UpdateRefused(`The ${what} has a field Pompom does not know: ${k}.`);
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** An Ed25519 public key, given as base64 of its 32 raw bytes, ready for `verify`. */
function publicKey(raw: string) {
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length !== 32) throw new UpdateRefused("A key is not an Ed25519 public key.");
  // The SubjectPublicKeyInfo prefix for Ed25519, then the 32 bytes.
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), bytes]);
  return createPublicKey({ key: der, format: "der", type: "spki" });
}

/** Whether `signature` (64 raw bytes) is `key`'s over exactly `bytes`. */
export function signedBy(bytes: Buffer, signature: Buffer, key: string): boolean {
  if (signature.length !== 64) return false;
  try {
    return verify(null, bytes, publicKey(key), signature);
  } catch {
    return false;
  }
}

/** Said when no fresh signed word has come: no fault of this computer's, and never a wrong clock. */
const staleSaid = (issued: number) =>
  `No new word from Pompom's update site since ${new Date(issued).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}, so Pompom stays on the version it has; it keeps working, and asks again tomorrow.`;

/**
 * Read and check a key file signed by the recovery key; a lower generation than held is refused.
 * Its dates are optional (none are issued yet); when present they are checked as a release file's
 * are, and a file of the generation held is refused if it was issued before the one held, so a
 * dated file cannot be replaced by an older or undated copy of the same generation.
 */
export function readKeyFile(bytes: Buffer, signature: Buffer, trust: Trust, now: number): KeyFile {
  if (bytes.length > FILE_LIMIT) throw new UpdateRefused("The key file is too large.");
  if (!signedBy(bytes, signature, trust.recovery))
    throw new UpdateRefused("The key file is not signed by Pompom's recovery key.");
  const raw = parseStrict(bytes.toString("utf8"));
  if (!isObject(raw)) throw new UpdateRefused("The key file is not a list of keys.");
  only(
    raw,
    ["schema", "product", "generation", "signing", "revoked", "issued", "expires"],
    "key file",
  );
  const { schema, product, generation, signing, revoked } = raw;
  if (schema !== 1 || product !== "pompom")
    throw new UpdateRefused("The key file is not Pompom's.");
  if (!Number.isSafeInteger(generation) || (generation as number) < 1)
    throw new UpdateRefused("The key file's generation is not a whole number.");
  if (!isObject(signing) || !Array.isArray(revoked) || !revoked.every((r) => typeof r === "string"))
    throw new UpdateRefused("The key file's keys are not as Pompom expects.");
  for (const [id, k] of Object.entries(signing)) {
    if (typeof k !== "string") throw new UpdateRefused("A signing key is not text.");
    publicKey(k);
    if (revoked.includes(id)) throw new UpdateRefused("A key is both trusted and revoked.");
  }
  if ((generation as number) < trust.generation)
    throw new UpdateRefused("The key file is older than the one Pompom holds.");
  const dates = keyDates(raw);
  // The generation held, renewed: only a dated copy issued no earlier, naming the same keys (an
  // older or undated copy cannot lift a held expiry; Claude review, a renewal cannot swap keys).
  if (generation === trust.generation && trust.issued !== undefined) {
    if (!dates || dates.issued < trust.issued)
      throw new UpdateRefused("The key file is older than the one Pompom holds.");
  }
  if (generation === trust.generation && dates && !sameKeys(signing, trust.signing))
    throw new UpdateRefused("The key file renews the keys Pompom holds with other keys.");
  if (dates) {
    if (dates.expires - dates.issued > KEY_MAX_VALID_MS)
      throw new UpdateRefused("The key file is valid for too long.");
    if (dates.issued - now > AHEAD_MS)
      throw new UpdateRefused("The key file was issued in this computer's future.", true);
    if (now > dates.expires) throw new UpdateRefused(staleSaid(dates.issued), false, "stale");
  }
  return raw as unknown as KeyFile;
}

/** Whether two lists of signing keys name the same keys by the same names. */
const sameKeys = (a: Record<string, unknown>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([id, k]) => b[id] === k);

/** A key file's dates in ms, or undefined when it carries none; one without the other is refused. */
function keyDates(k: Record<string, unknown>): { issued: number; expires: number } | undefined {
  if (k.issued === undefined && k.expires === undefined) return undefined;
  const issued = typeof k.issued === "string" ? Date.parse(k.issued) : Number.NaN;
  const expires = typeof k.expires === "string" ? Date.parse(k.expires) : Number.NaN;
  if (Number.isNaN(issued) || Number.isNaN(expires) || expires <= issued)
    throw new UpdateRefused("The key file's dates are not dates.");
  return { issued, expires };
}

/**
 * The trust a key file gives: its generation, signing keys and dates (the recovery key stays). A
 * renewal of the generation held, issued later, moves the dates on and keeps the keys held.
 */
export function trustAfter(trust: Trust, k: KeyFile): Trust {
  const dates = keyDates(k as unknown as Record<string, unknown>);
  if (k.generation > trust.generation) {
    const next: Trust = { recovery: trust.recovery, generation: k.generation, signing: k.signing };
    return dates ? { ...next, ...dates } : next;
  }
  if (k.generation === trust.generation && dates && dates.issued >= (trust.issued ?? -Infinity))
    return { ...trust, ...dates };
  return trust;
}

/** Read and check a release file against the trust held, the channel, the serial and the clock. */
export function readRelease(
  bytes: Buffer,
  signature: Buffer,
  o: {
    trust: Trust;
    channel: Channel;
    acceptedSerial: number;
    acceptedBytes?: Buffer;
    now: number;
  },
): Release {
  if (bytes.length > FILE_LIMIT) throw new UpdateRefused("The release file is too large.");
  const raw = parseStrict(bytes.toString("utf8"));
  if (!isObject(raw)) throw new UpdateRefused("The release file is not as Pompom expects.");
  only(
    raw,
    [
      "schema",
      "product",
      "channel",
      "serial",
      "issued",
      "expires",
      "version",
      "key",
      "next",
      "packages",
    ],
    "release file",
  );
  const key = typeof raw.key === "string" ? o.trust.signing[raw.key] : undefined;
  if (!key || !signedBy(bytes, signature, key))
    throw new UpdateRefused("The release file is not signed by a key Pompom trusts.");
  // Keys from a dated key file are trusted only until it expires, whether or not a key file came
  // with this release file: leaving keys.json out cannot stretch them (Codex, 1 December 2026).
  if (o.trust.expires !== undefined && o.now > o.trust.expires)
    throw new UpdateRefused(staleSaid(o.trust.issued ?? o.trust.expires), false, "stale");
  if (raw.schema !== 1 || raw.product !== "pompom")
    throw new UpdateRefused("The release file is not Pompom's.");
  if (raw.channel !== o.channel)
    throw new UpdateRefused("The release file is for another channel.");
  if (!Number.isSafeInteger(raw.serial) || (raw.serial as number) < 1)
    throw new UpdateRefused("The release file's serial is not a whole number.");
  if (typeof raw.version !== "string" || !VERSION.test(raw.version))
    throw new UpdateRefused("The release file's version is not a version.");
  if (raw.next !== undefined && raw.next !== "public")
    throw new UpdateRefused("The release file names an unknown next channel.");
  const issued = Date.parse(String(raw.issued));
  const expires = Date.parse(String(raw.expires));
  if (Number.isNaN(issued) || Number.isNaN(expires) || expires <= issued)
    throw new UpdateRefused("The release file's dates are not dates.");
  if (expires - issued > MAX_VALID_MS)
    throw new UpdateRefused("The release file is valid for too long.");
  if (issued - o.now > AHEAD_MS)
    throw new UpdateRefused("The release file was issued in this computer's future.", true);
  // Expired is no fault of this computer's: no fresh file has been signed (said as such, not as
  // a wrong clock; a clock a year out shows as every file expired, which the date said makes plain).
  if (o.now > expires) throw new UpdateRefused(staleSaid(issued), false, "stale");
  const serial = raw.serial as number;
  if (serial < o.acceptedSerial)
    throw new UpdateRefused("The release file is older than one already accepted.");
  if (serial === o.acceptedSerial && o.acceptedBytes && !o.acceptedBytes.equals(bytes))
    throw new UpdateRefused("Two different release files carry the same serial.");
  if (!isObject(raw.packages)) throw new UpdateRefused("The release file names no packages.");
  for (const [system, p] of Object.entries(raw.packages)) {
    if (!SYSTEMS.has(system))
      throw new UpdateRefused(`The release file names an unknown system: ${system}.`);
    if (!isObject(p)) throw new UpdateRefused("A package is not as Pompom expects.");
    only(p, ["name", "size", "sha256"], "package");
    if (typeof p.name !== "string" || !NAME.test(p.name) || !p.name.includes(`-${raw.version}-`))
      throw new UpdateRefused("A package's name is not this version's.");
    if (
      !Number.isSafeInteger(p.size) ||
      (p.size as number) < 1 ||
      (p.size as number) > PACKAGE_LIMIT
    )
      throw new UpdateRefused("A package's size is out of bounds.");
    if (typeof p.sha256 !== "string" || !HEX64.test(p.sha256))
      throw new UpdateRefused("A package's checksum is not a SHA-256.");
  }
  return raw as unknown as Release;
}

/** Compare versions as releases name them: numbers as numbers, a pre-release before its release. */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core, pre] = v.split("-", 2) as [string, string | undefined];
    return { core: core.split(".").map(Number), pre: pre?.split(".") };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (!x.pre && !y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      const d = Number(p) - Number(q);
      if (d) return Math.sign(d);
    } else if (pn !== qn) return pn ? -1 : 1;
    else if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}
