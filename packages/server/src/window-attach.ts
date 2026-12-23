// The window copy's re-attach token (docs/dock-step2-plan.md, 2.6). The token belongs to one copy,
// by its id and generation, never to a window session. The copy holds it in memory only; the cache
// holds its hash, at most two: the new one is written beside the old before the token is sent, and
// the old one is dropped once the copy acknowledges the new, or when either is used. So a server's
// crash at any point leaves the copy holding a token the cache still accepts, and a replay of the old
// token after the acknowledgement is refused. Each hash is used once by a server, compared in
// constant time, and cleared at Quit, on a lost channel and at uninstall (2.7). The raw token is
// never written down or logged.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { writePrivateFile } from "@pompom/core";

/** What the cache holds: the copy, its generation, and one or two hashes of its tokens. */
interface Held {
  copy: string;
  generation: number;
  hashes: string[];
}

/** A copy the hashes belong to, as a redeemed token names it. */
export interface AttachedCopy {
  copy: string;
  generation: number;
}

const COPY_ID = /^[A-Za-z0-9_-]{16,64}$/;
const HASH = /^[0-9a-f]{64}$/;
/** A token as `newToken` makes them (32 bytes, base64url), and nothing else. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** A new copy's id. */
export const newCopyId = () => randomBytes(18).toString("base64url");

export class AttachTokens {
  readonly #path: string;
  /** Set once a token is redeemed: a server adopts one copy, once. */
  #redeemed = false;

  /** `path` is in the vault's cache, a file only this person can read. */
  constructor(path: string) {
    this.#path = path;
  }

  /**
   * What the cache holds, checked: anything else (missing, corrupted, written by hand) is nothing,
   * so no copy can come back with it.
   */
  #read(): Held | undefined {
    let x: unknown;
    try {
      const text = readFileSync(this.#path, "utf8");
      if (text.length > 1024) return undefined;
      x = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (typeof x !== "object" || x === null || Array.isArray(x)) return undefined;
    const o = x as Record<string, unknown>;
    if (
      Object.keys(o).sort().join() !== "copy,generation,hashes" ||
      typeof o.copy !== "string" ||
      !COPY_ID.test(o.copy) ||
      !Number.isSafeInteger(o.generation) ||
      (o.generation as number) < 1 ||
      !Array.isArray(o.hashes) ||
      o.hashes.length < 1 ||
      o.hashes.length > 2 ||
      !o.hashes.every((h) => typeof h === "string" && HASH.test(h))
    )
      return undefined;
    return { copy: o.copy, generation: o.generation as number, hashes: o.hashes as string[] };
  }

  #write(held: Held): void {
    writePrivateFile(this.#path, JSON.stringify(held));
  }

  /** Whether a copy may come back: the cache holds a hash for one. */
  held(): boolean {
    return this.#read() !== undefined;
  }

  /** The generation the cache names, or 0: a fresh copy's generation counts on from it. */
  generation(): number {
    return this.#read()?.generation ?? 0;
  }

  /**
   * A new token for copy `copy` of `generation`, its hash written before it is returned. `kept`, the
   * hash of the token the copy presented to re-attach, stays beside it until the acknowledgement;
   * a fresh copy has none, and every other hash goes.
   */
  issue(copy: string, generation: number, kept?: string): string {
    const token = randomBytes(32).toString("base64url");
    this.#write({ copy, generation, hashes: kept ? [kept, hashOf(token)] : [hashOf(token)] });
    return token;
  }

  /**
   * The copy has `token` now: every other hash goes. Nothing, if it is not the newest. Whether the
   * cache says so now; never throws, since it runs where nothing could hear it (Codex).
   */
  acknowledged(token: string): boolean {
    const held = this.#read();
    const hash = hashOf(token);
    if (!held || held.hashes.at(-1) !== hash) return false;
    try {
      this.#write({ ...held, hashes: [hash] });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The copy `token` belongs to, and its hash to keep through the rotation; or undefined if no hash
   * matches, or this server has already redeemed one. Every held hash is compared, in constant time.
   */
  redeem(token: string): (AttachedCopy & { kept: string }) | undefined {
    if (this.#redeemed || !TOKEN.test(token)) return undefined;
    const held = this.#read();
    if (!held) return undefined;
    const hash = Buffer.from(hashOf(token));
    let found: string | undefined;
    for (const h of held.hashes) if (timingSafeEqual(Buffer.from(h), hash)) found = h;
    if (!found) return undefined;
    this.#redeemed = true;
    return { copy: held.copy, generation: held.generation, kept: found };
  }

  /** A redeemed token's copy was not adopted after all (its peer check failed): it may try again. */
  unredeem(): void {
    this.#redeemed = false;
  }

  /**
   * Every hash cleared: no copy can come back. Only `generation`'s, when given. Whether none of
   * them is left; never throws, so the rest of a copy's end (its sessions) always follows (Codex).
   */
  clear(generation?: number): boolean {
    if (generation !== undefined && this.#read()?.generation !== generation) return true;
    try {
      rmSync(this.#path, { force: true });
      return true;
    } catch {
      return false;
    }
  }
}
