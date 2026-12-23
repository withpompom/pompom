// Sealing a backup: AES-256-GCM with a fresh nonce each time, the vault's id bound in so a copy can
// only be opened as that vault's, and a recovery key a person can write down.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const MAGIC = Buffer.from("POMPOMBK", "ascii");
const VERSION = 1;

/** A sealed file's start, which is also authenticated: magic, version and the vault's id. */
function header(vaultId: string): Buffer {
  const id = Buffer.from(vaultId, "ascii");
  if (id.length === 0 || id.length > 64) throw new Error("Not a vault id");
  return Buffer.concat([MAGIC, Buffer.from([VERSION, id.length]), id]);
}

/** Encrypt `plain` for one vault, with a nonce never used before. */
export function seal(key: Buffer, vaultId: string, plain: Buffer): Buffer {
  if (key.length !== 32) throw new Error("A backup key is 32 bytes");
  const head = header(vaultId);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(head);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([head, nonce, body, cipher.getAuthTag()]);
}

/** Which vault a sealed file says it belongs to, without opening it; null if it is not one. */
export function sealedVault(file: Buffer): string | null {
  if (file.length < MAGIC.length + 2 || !file.subarray(0, MAGIC.length).equals(MAGIC)) return null;
  if (file[MAGIC.length] !== VERSION) return null;
  const n = file[MAGIC.length + 1] as number;
  return file.subarray(MAGIC.length + 2, MAGIC.length + 2 + n).toString("ascii");
}

export class WrongKey extends Error {}

/** Decrypt a sealed file for `vaultId`; WrongKey if the key or the vault does not match. */
export function open(key: Buffer, vaultId: string, file: Buffer): Buffer {
  const head = header(vaultId);
  if (file.length < head.length + 12 + 16 || !file.subarray(0, head.length).equals(head))
    throw new WrongKey("This copy belongs to another vault, or is not a Pompom backup.");
  const nonce = file.subarray(head.length, head.length + 12);
  const body = file.subarray(head.length + 12, file.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(head);
  decipher.setAuthTag(file.subarray(file.length - 16));
  try {
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new WrongKey("This copy cannot be opened with that key, or it was damaged.");
  }
}

// Recovery keys: the 32-byte key in Crockford base 32, which has no I, L, O or U, so it reads back
// even when copied by hand, with two check characters, in groups of four.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(text: string): Buffer | null {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

const check = (key: Buffer) =>
  base32(createHash("sha256").update(key).digest().subarray(0, 2)).slice(0, 2);

/** The key as a person keeps it: PPK1 and 54 characters in groups of four. */
export function recoveryKey(key: Buffer): string {
  const text = `${base32(key)}${check(key)}`;
  return `PPK1-${text.match(/.{1,4}/g)?.join("-")}`;
}

/** The key from what a person typed, forgiving case, spaces and look-alike letters; null if wrong. */
export function fromRecoveryKey(typed: string): Buffer | null {
  const text = typed
    .toUpperCase()
    .replace(/^\s*PPK1/, "")
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (text.length !== 54) return null;
  const key = unbase32(text.slice(0, 52));
  if (key?.length !== 32 || check(key) !== text.slice(52)) return null;
  return key;
}
