// Secrets live in the macOS Keychain, never in the vault, the cache, the repo or a log (rule 10).
// Apple's `security` tool is driven through its input (`security -i`), so a secret never appears in
// any process's arguments. Values are stored base64-encoded, so no character in a secret can be
// read as part of the command around it.
import { spawn } from "node:child_process";
import { CommandError } from "../commands/registry.ts";
import { underTests } from "../platform/test-guard.ts";

/** The Keychain service Pompom's items are filed under. */
export const SERVICE = "Pompom";

/** How long to wait for a Keychain that macOS is asking the user to unlock. */
const UNLOCK_WAIT_MS = 120_000;

/** A test that gave no keychain of its own asked for a secret: there is none, and none is written. */
export class NoTestKeychain extends Error {
  constructor() {
    super("Tests must use a keychain file of their own, never the login keychain.");
    this.name = "NoTestKeychain";
  }
}

export interface KeychainOptions {
  /** A keychain file instead of the user's own: tests use a temporary one. */
  keychain?: string;
  service?: string;
  program?: string;
}

/** A name a Keychain command can carry as one word: letters, digits and a few marks only. */
const NAME = /^[A-Za-z0-9._:@-]{1,200}$/;

export class Keychain {
  readonly #keychain: string | undefined;
  readonly #service: string;
  readonly #program: string;

  constructor(o: KeychainOptions = {}) {
    if (o.keychain !== undefined && (o.keychain === "" || /[\s"'\\]/.test(o.keychain)))
      throw new Error("A keychain path for Pompom cannot contain spaces or quotes.");
    this.#keychain = o.keychain;
    this.#service = o.service ?? SERVICE;
    this.#program = o.program ?? "/usr/bin/security";
    if (!NAME.test(this.#service)) throw new Error("Not a usable Keychain service name.");
  }

  /** One command on `security`'s input. Its arguments are names and base64 only. */
  #run(line: string): Promise<{ code: number; out: string; err: string }> {
    // Under the test runner, the user's own keychain is never used: a test that forgets to give
    // its own keychain file fails here instead of writing into theirs.
    if (!this.#keychain && underTests()) return Promise.reject(new NoTestKeychain());
    return new Promise((resolve, reject) => {
      const child = spawn(this.#program, ["-i"], { stdio: ["pipe", "pipe", "pipe"] });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      const timer = setTimeout(() => child.kill(), UNLOCK_WAIT_MS);
      child.stdout.on("data", (b: Buffer) => out.push(b));
      child.stderr.on("data", (b: Buffer) => err.push(b));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(new CommandError("failed", `The Keychain could not be reached: ${e.message}`));
      });
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        if (signal)
          return reject(
            new CommandError(
              "failed",
              "The Keychain is locked. Unlock it when macOS asks, then try again.",
            ),
          );
        resolve({
          code: code ?? -1,
          out: Buffer.concat(out).toString("utf8"),
          err: Buffer.concat(err).toString("utf8"),
        });
      });
      child.stdin.end(`${line}\n`);
    });
  }

  #args(account: string): string {
    if (!NAME.test(account)) throw new Error("Not a usable Keychain account name.");
    return `-s ${this.#service} -a ${account}`;
  }

  #where(): string {
    return this.#keychain ? ` ${this.#keychain}` : "";
  }

  /** Store a secret, replacing one of the same name. */
  async set(account: string, secret: string | Uint8Array): Promise<void> {
    const value = Buffer.from(secret).toString("base64");
    const r = await this.#run(
      `add-generic-password -U ${this.#args(account)} -w ${value}${this.#where()}`,
    );
    // An error from `security` never repeats the command, so it is safe to show; the secret is
    // also taken out, should a future version start to.
    if (r.code !== 0)
      throw new CommandError(
        "failed",
        `The Keychain did not take the secret: ${r.err.split(value).join("…").trim()}`,
      );
  }

  /** A secret's bytes, or null when the Keychain has none of that name. */
  async getBytes(account: string): Promise<Buffer | null> {
    const r = await this.#run(`find-generic-password ${this.#args(account)} -w${this.#where()}`);
    if (r.code === 44) return null; // errSecItemNotFound
    if (r.code !== 0)
      throw new CommandError("failed", `The Keychain could not be read: ${r.err.trim()}`);
    return Buffer.from(r.out.trim(), "base64");
  }

  /** A secret as text, or null. */
  async get(account: string): Promise<string | null> {
    return (await this.getBytes(account))?.toString("utf8") ?? null;
  }

  /** Remove a secret; true if there was one. */
  async delete(account: string): Promise<boolean> {
    const r = await this.#run(`delete-generic-password ${this.#args(account)}${this.#where()}`);
    if (r.code === 44) return false;
    if (r.code !== 0)
      throw new CommandError("failed", `The Keychain could not remove it: ${r.err.trim()}`);
    return true;
  }
}
