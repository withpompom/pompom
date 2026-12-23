// Secrets on Windows live in the Credential Manager (the user's own credential store, protected by
// their sign-in), never in the vault, the cache, the repo or a log (rule 10). It is reached through
// the same module as Linux's keyring, `@napi-rs/keyring`, whose Windows part calls the system's
// `CredWriteW` and `CredReadW` itself: a secret passes by a library call, never in any program's
// arguments. The calls run in the same worker thread with a time limit (secret-service.ts), so a
// call that hangs never holds up the server. Values are stored base64-encoded, as on the Mac and
// Linux, so bytes and text both go in and out unchanged. The Credential Manager is always there
// and never asks to be unlocked, so the server asks it directly; docs/windows-build.md says why.
import { CommandError } from "../commands/registry.ts";
import { underTests } from "../platform/test-guard.ts";
import type { SecretStore } from "../platform/types.ts";
import {
  KeyringError,
  keyringBackend,
  NoSecretsStore,
  type SecretBackend,
} from "./secret-service.ts";

/** A name an item can carry: letters, digits and a few marks only, as on the Mac and Linux. */
const NAME = /^[A-Za-z0-9._:@-]{1,200}$/;

/**
 * The most a secret may hold, in bytes. Windows keeps at most 2,560 bytes for one credential; the
 * module stores the base64 text as UTF-16 there, so 900 bytes (1,200 characters of base64, 2,400
 * bytes) leaves room. Pompom's own secrets are far smaller (a model key is about 110 characters).
 */
export const MOST_BYTES = 900;

/** Said for each kind of trouble, in Pompom's words: never the module's or the system's. */
export const CREDENTIALS_WORDS = {
  late: "The Credential Manager did not answer in time. Try again; if it keeps happening, restart Windows.",
  missing:
    "Pompom could not reach the Credential Manager on this computer, so it cannot keep secrets here.",
  failed: (what: string) => `The Credential Manager could not ${what} the secret.`,
  big: `A secret for Pompom can hold at most ${MOST_BYTES} bytes on Windows.`,
};

/** A problem with the Credential Manager, in Pompom's own fixed words. */
export class CredentialsError extends CommandError {
  constructor(message: string, name: string) {
    super("failed", message);
    // A name the log can carry (it never carries messages): which trouble, in one word.
    this.name = name;
  }
}

/** The Credential Manager's backend: the keyring thread, never a lock check (it never prompts). */
export function credentialBackend(
  o: {
    background?: boolean;
    /** The module the keyring's thread loads, by name or path: a test's stand-in. */
    modulePath?: string;
    timeoutMs?: number;
  } = {},
): SecretBackend {
  return keyringBackend({
    background: !!o.background,
    // Windows never shows a prompt to read a credential: there is nothing to check first.
    lock: async () => "unlocked",
    ...(o.modulePath ? { modulePath: o.modulePath } : {}),
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
  });
}

/**
 * Windows's secrets store. The same rules as the Mac's and Linux's: names checked, values base64,
 * and every error said in Pompom's words.
 */
export class CredentialManager implements SecretStore {
  readonly #backend: SecretBackend;

  constructor(o: { backend?: SecretBackend; background?: boolean } = {}) {
    // Under the test runner, the user's own credentials are never used: every call refused.
    const refused = () =>
      Promise.reject(
        new Error("Tests must give their own secrets store, never the person's credentials."),
      );
    this.#backend =
      o.backend ??
      (underTests()
        ? { get: refused, set: refused, delete: refused }
        : credentialBackend({ background: !!o.background }));
  }

  #check(account: string) {
    if (!NAME.test(account)) throw new Error("Not a usable name for a secret.");
  }

  /** The module's and the shared backend's errors, said for Windows. */
  #plain(what: string) {
    return (error: unknown): never => {
      if (error instanceof CredentialsError) throw error;
      const name = (error as Error)?.name ?? "";
      if (name === "KeyringTimedOut")
        throw new CredentialsError(CREDENTIALS_WORDS.late, "CredentialsTimedOut");
      if (error instanceof NoSecretsStore)
        throw new CredentialsError(CREDENTIALS_WORDS.missing, "CredentialsUnavailable");
      // Anything else is not the store's answer (a test's refusal): passed on as it is.
      if (!(error instanceof KeyringError)) throw error;
      throw new CredentialsError(CREDENTIALS_WORDS.failed(what), "CredentialsError");
    };
  }

  async getBytes(account: string): Promise<Buffer | null> {
    this.#check(account);
    const v = await this.#backend.get(account).catch(this.#plain("read"));
    return v === null ? null : Buffer.from(v, "base64");
  }

  async get(account: string): Promise<string | null> {
    return (await this.getBytes(account))?.toString("utf8") ?? null;
  }

  async set(account: string, secret: string | Uint8Array): Promise<void> {
    this.#check(account);
    const bytes = Buffer.from(secret);
    if (bytes.length > MOST_BYTES) throw new CredentialsError(CREDENTIALS_WORDS.big, "TooBig");
    await this.#backend.set(account, bytes.toString("base64")).catch(this.#plain("keep"));
  }

  async delete(account: string): Promise<boolean> {
    this.#check(account);
    return this.#backend.delete(account).catch(this.#plain("remove"));
  }
}
