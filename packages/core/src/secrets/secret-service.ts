// Secrets on Linux live in the desktop's Secret Service (GNOME Keyring, KWallet, KeePassXC), never
// in the vault, the cache, the repo or a log (rule 10). It is reached through `@napi-rs/keyring`, a
// maintained module with prebuilt parts that speaks D-Bus itself, so a secret passes by a library
// call and never appears in any program's arguments (docs/linux-build.md says why this and not
// `secret-tool`). Values are stored base64-encoded, as in the Mac's Keychain, so bytes and text
// both go in and out unchanged.
//
// Where no Secret Service is running (a server, WSL, a minimal desktop), Pompom does not invent one
// (D16): it says so, and the model provider's key may come from an environment variable for that
// run only. The key of the old check on private quotations is still kept in memory for the run
// (`REMADE` below) until `quotes.ts` itself goes in 0.1.1; nothing opens that check any more
// (`docs/private-strictness-plan.md`, card 1). Every other secret is refused there.
import { execFile } from "node:child_process";
import { Worker } from "node:worker_threads";
import { CommandError } from "../commands/registry.ts";
import { underTests } from "../platform/test-guard.ts";
import type { SecretStore } from "../platform/types.ts";
import { stopStuckNativeWorker, watchLoaded } from "../platform/worker-end.ts";

/** The service Pompom's items are filed under, as on the Mac. */
export const SERVICE = "Pompom";

/** The variable a provider key may arrive in for one run when no secrets store is running (D16). */
export const KEY_VARIABLE = "POMPOM_ANTHROPIC_API_KEY";

/** The account the provider's key is kept under (models/call.ts's KEY_ACCOUNT). */
const PROVIDER_ACCOUNT = "provider.anthropic";

/** Secrets Pompom makes for itself and can make again, which may live in memory for one run. */
const REMADE = /^quote-key\./;

/** A name an item can carry: letters, digits and a few marks only, as on the Mac. */
const NAME = /^[A-Za-z0-9._:@-]{1,200}$/;

/** No Secret Service is running here, or it has no keyring to keep things in. */
export class NoSecretsStore extends CommandError {
  constructor(what = "keep secrets") {
    super(
      "refused",
      `No keyring is running on this computer, so Pompom cannot ${what}. Most desktops start one (GNOME Keyring, KWallet) when you log in; on a computer without one, start Pompom with a model key in ${KEY_VARIABLE}, which it uses for that run only.`,
    );
    this.name = "NoKeyring";
  }
}

/**
 * What the Secret Service, or the bus to it, says when there is nothing to keep secrets in: no
 * service on the session's bus, no bus at all, or a service with no keyring set up (it then reads
 * nothing and refuses to keep anything, saying it found no keyring).
 */
export const NO_STORE =
  /not.*provided by any \.service|ServiceUnknown|autolaunch|DBUS_SESSION_BUS_ADDRESS|Could not connect|no result found|No such interface/i;

/** The Secret Service as Pompom uses it: text in and out, by service and account. */
export interface SecretBackend {
  /** The text kept under this account, or null. Throws NoSecretsStore when there is no store. */
  get(account: string): Promise<string | null>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<boolean>;
}

type Entry = {
  getPassword(signal?: AbortSignal): Promise<string | null | undefined>;
  setPassword(password: string, signal?: AbortSignal): Promise<void>;
  deletePassword(signal?: AbortSignal): Promise<boolean>;
};
/** The part of `@napi-rs/keyring` Pompom uses; tests give a stand-in. */
export type Keyring = {
  AsyncEntry: new (
    service: string,
    account: string,
    options?: { linux?: { store?: "secret-service" | "keyutils" } },
  ) => Entry;
};

/** One call to the keyring: what it does, and to which item. */
type Call = { op: "get" | "set" | "delete"; service: string; account: string; value?: string };
type Run = (call: Call, signal: AbortSignal) => Promise<unknown>;

/**
 * The keyring's calls in a worker thread (keyring-worker.ts), one thread kept while it answers. The
 * module connects to the Secret Service synchronously as an entry is made, so on this thread a call
 * that hangs there could not be given up; there, the time limit ends the thread, and the next call
 * starts another. `module` is the module to load: the real one, or a test's stand-in by its path.
 */
function keyringThread(module = "@napi-rs/keyring"): Run {
  let worker: { w: Worker; end(error: Error): void } | undefined;
  /**
   * Threads given up but not yet gone. A native call cannot be interrupted, so a thread stuck in
   * one stays until the call returns; while one does, no other is started, so at most one is ever
   * stuck at a time, and calls are refused as late until it has gone.
   */
  const ending = new Set<Worker>();
  let next = 0;
  const waiting = new Map<
    number,
    { w: Worker; resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  const start = () => {
    // The thread runs from the same kind of file as this one: .ts in development, .js when built.
    const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
    const w = watchLoaded(
      new Worker(new URL(`./keyring-worker.${ext}`, import.meta.url), {
        workerData: { module },
      }),
    );
    const end = (error: Error) => {
      if (worker?.w === w) worker = undefined;
      for (const [id, p] of waiting)
        if (p.w === w) {
          waiting.delete(id);
          p.reject(error);
        }
      if (ending.has(w)) return;
      ending.add(w);
      // The bounded wait can finish before the thread does. Only exit releases its place.
      void stopStuckNativeWorker(w);
    };
    w.unref();
    w.on(
      "message",
      (
        m: { type: "loaded" } | { id: number; value?: unknown; missing?: boolean; error?: Error },
      ) => {
        if ("type" in m) return;
        const p = waiting.get(m.id);
        if (!p) return;
        waiting.delete(m.id);
        if (![...waiting.values()].some((x) => x.w === w)) w.unref();
        if (m.missing) p.reject(new NoSecretsStore());
        else if (m.error)
          p.reject(Object.assign(new Error(m.error.message), { name: m.error.name }));
        else p.resolve(m.value);
      },
    );
    w.on("error", () => end(new Error("The keyring's thread stopped.")));
    w.on("exit", () => {
      end(new Error("The keyring's thread stopped."));
      ending.delete(w);
    });
    return { w, end };
  };
  return (call, signal) => {
    if (signal.aborted || ending.size)
      return Promise.reject(Object.assign(new Error("timed out"), { name: "AbortError" }));
    worker ??= start();
    const { w, end } = worker;
    const id = ++next;
    // Held open while a call waits, so a command does not end before its answer.
    w.ref();
    return new Promise((resolve, reject) => {
      waiting.set(id, { w, resolve, reject });
      signal.addEventListener(
        "abort",
        () => end(Object.assign(new Error("timed out"), { name: "AbortError" })),
        { once: true },
      );
      w.postMessage({ id, ...call });
    });
  };
}

/** A test's stand-in module, called on this thread (tests only: Pompom always uses the thread). */
function onThisThread(k: Keyring | null): Run {
  return (call, signal) => {
    if (!k) return Promise.reject(new NoSecretsStore());
    const entry = new k.AsyncEntry(call.service, call.account, {
      linux: { store: "secret-service" },
    });
    return call.op === "get"
      ? entry.getPassword(signal)
      : call.op === "set"
        ? entry.setPassword(call.value ?? "", signal)
        : entry.deletePassword(signal);
  };
}

/**
 * A problem with the keyring, in Pompom's own fixed words: never the module's or the bus's, so it
 * can be shown as it is (in Settings, say).
 */
export class KeyringError extends CommandError {
  constructor(message: string) {
    super("failed", message);
    // A name the log can carry (it never carries messages): which trouble, in one word.
    this.name =
      message === LOCKED
        ? "KeyringLocked"
        : message === UNAVAILABLE
          ? "KeyringUnavailable"
          : message.startsWith(LATE)
            ? "KeyringTimedOut"
            : "KeyringError";
  }
}

/** Said when the keyring did not answer within the time limit. */
const LATE = "The keyring did not answer in time.";

/** Said when the server could not tell whether asking the keyring might show a prompt. */
export const UNAVAILABLE =
  "Pompom could not tell whether the keyring is unlocked, so it left it alone. Check that it runs and is unlocked, or run the command in a terminal, where it may ask.";

/** Said when the keyring is locked: Pompom never unlocks it, and its login service never asks to. */
export const LOCKED =
  "The keyring is locked. Unlock it (log in at the desktop, or open its Passwords and Keys app), then try again.";

export type LockState = "locked" | "unlocked" | "missing" | "unknown";

/** One question to the Secret Service over the session's bus, by `busctl`, as JSON. */
function askBus(
  busctl: string,
  args: string[],
): Promise<{ data?: unknown } | "missing" | "unknown"> {
  // Under the test runner, only the real Secret Service test (in a virtual machine) asks the bus.
  if (underTests() && !process.env.POMPOM_TEST_SECRET_SERVICE && busctl === "/usr/bin/busctl")
    return Promise.reject(new Error("Tests must give their own busctl, never the system's."));
  return new Promise((resolve) => {
    execFile(
      busctl,
      ["--user", "--timeout=5", "--json=short", ...args],
      { timeout: 10_000 },
      (error, out, err) => {
        if (!error)
          try {
            return resolve(JSON.parse(String(out)) as { data?: unknown });
          } catch {
            return resolve("unknown");
          }
        const said = `${err}`;
        if (/ENOENT/.test(String((error as NodeJS.ErrnoException).code))) return resolve("unknown");
        resolve(
          NO_STORE.test(said) || /Unknown object|No such object|does not exist/i.test(said)
            ? "missing"
            : "unknown",
        );
      },
    );
  });
}

/**
 * Whether the keyring could be asked for Pompom's items without an unlock prompt, asked over D-Bus
 * by `busctl` (every systemd system has it), unlocking nothing: the library would show a prompt for
 * a locked item, in whichever collection, and for a new item in a locked default collection. So
 * "unlocked" only when no item filed under Pompom's service is locked, wherever it is kept, and the
 * default collection, where a new item goes, is unlocked. "missing" when no Secret Service runs or
 * no keyring is set up; "unknown" when the bus could not be asked or answered in a way not known.
 * No secret passes this way: the service's name goes out, item paths and a property come back.
 */
export async function keyringLock(
  service = SERVICE,
  busctl = "/usr/bin/busctl",
): Promise<LockState> {
  const found = await askBus(busctl, [
    "call",
    "org.freedesktop.secrets",
    "/org/freedesktop/secrets",
    "org.freedesktop.Secret.Service",
    "SearchItems",
    "a{ss}",
    "1",
    "service",
    service,
  ]);
  if (typeof found === "string") return found;
  const [open, locked] = (Array.isArray(found.data) ? found.data : []) as unknown[];
  if (!Array.isArray(open) || !Array.isArray(locked)) return "unknown";
  if (locked.length) return "locked";
  const collection = await askBus(busctl, [
    "get-property",
    "org.freedesktop.secrets",
    "/org/freedesktop/secrets/aliases/default",
    "org.freedesktop.Secret.Collection",
    "Locked",
  ]);
  if (typeof collection === "string") return collection;
  return collection.data === false ? "unlocked" : collection.data === true ? "locked" : "unknown";
}

/** How long a call to the keyring may take: a prompt answered in a terminal, or none at all. */
const TIMEOUT = { foreground: 60_000, background: 10_000 };

/**
 * The real Secret Service, required, never the kernel's keyring the module would otherwise fall
 * back to: that one forgets everything at a restart. Every call has a time limit. In the
 * background (the server, and so its login service), nothing may show an unlock prompt: a locked
 * keyring is said to be locked without the library being asked, and remembered so for a while,
 * so a busy vault never asks again and again.
 */
export function keyringBackend(
  o: {
    service?: string;
    background?: boolean;
    /** Tests only: a stand-in module called on this thread. */
    module?: Keyring | null;
    /** The module the keyring's thread loads, by name or path: a test's stand-in. */
    modulePath?: string;
    lock?: () => Promise<LockState>;
    timeoutMs?: number;
  } = {},
): SecretBackend {
  const service = o.service ?? SERVICE;
  const timeoutMs = o.timeoutMs ?? (o.background ? TIMEOUT.background : TIMEOUT.foreground);
  const lock = o.lock ?? (() => keyringLock(service));
  const run = o.module !== undefined ? onThisThread(o.module) : keyringThread(o.modulePath);
  /** What the lock check last said, when it said no, remembered for a while. */
  let refusedUntil = 0;
  let refused: Error | undefined;
  /**
   * In the background, the keyring is asked only when the lock check says plainly that nothing
   * Pompom would touch is locked: locked, or not known, it is never asked, since it might prompt.
   */
  const mayAsk = async () => {
    if (!o.background) return;
    if (refused && Date.now() < refusedUntil) throw refused;
    const state = await lock();
    if (state === "unlocked") return;
    refused =
      state === "missing"
        ? new NoSecretsStore()
        : new KeyringError(state === "locked" ? LOCKED : UNAVAILABLE);
    refusedUntil = Date.now() + 30_000;
    throw refused;
  };
  // The module's own messages may name the store's internals; Pompom says what happened in its words.
  const plain = (what: string) => (error: unknown) => {
    if (error instanceof CommandError) throw error;
    const text = String((error as Error)?.message ?? error);
    if (NO_STORE.test(text)) throw new NoSecretsStore();
    if ((error as Error)?.name === "AbortError" || /abort|timed? ?out/i.test(text))
      throw new KeyringError(`${LATE} If it is asking to be unlocked, unlock it, then try again.`);
    throw new KeyringError(
      /lock|prompt|dismiss/i.test(text) ? LOCKED : `The keyring could not ${what} the secret.`,
    );
  };
  /** One call, given up at the time limit even if the library does not stop. */
  const timed = <T>(call: (signal: AbortSignal) => Promise<T>, what: string): Promise<T> => {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(Object.assign(new Error("timed out"), { name: "AbortError" }));
      }, timeoutMs);
    });
    return Promise.race([
      Promise.resolve()
        .then(mayAsk)
        .then(() => {
          // The check answered after the time limit: the caller has been told, and nothing starts.
          if (controller.signal.aborted)
            throw Object.assign(new Error("timed out"), { name: "AbortError" });
          return call(controller.signal);
        }),
      late,
    ])
      .catch(plain(what))
      .finally(() => clearTimeout(timer));
  };
  return {
    get: (account) =>
      timed((signal) => run({ op: "get", service, account }, signal), "read").then(
        (v) => (v as string | null | undefined) ?? null,
      ),
    set: (account, value) =>
      timed((signal) => run({ op: "set", service, account, value }, signal), "keep").then(() => {}),
    delete: (account) =>
      timed((signal) => run({ op: "delete", service, account }, signal), "remove").then((v) => !!v),
  };
}

/**
 * Linux's secrets store: the Secret Service, or, where none runs, what D16 allows. The provider's
 * key given for this run is used when the store holds none, and never written into it.
 */
export class SecretService implements SecretStore {
  readonly #backend: SecretBackend;
  readonly #providerKey: () => string | undefined;
  /** The provider's key was removed in this run: one given for the run is not used again. */
  #providerKeyRemoved = false;
  /** Secrets Pompom can make again, kept for this run when there is no store. */
  readonly #memory = new Map<string, string>();

  constructor(
    o: {
      backend?: SecretBackend;
      providerKey?: () => string | undefined;
      /** The server: nothing it does may show an unlock prompt. */
      background?: boolean;
    } = {},
  ) {
    // Under the test runner, the user's own keyring is never used: made freely, every call refused.
    const refused = () =>
      Promise.reject(
        new Error("Tests must give their own secrets store, never the person's keyring."),
      );
    this.#backend =
      o.backend ??
      (underTests()
        ? { get: refused, set: refused, delete: refused }
        : keyringBackend({ background: !!o.background }));
    this.#providerKey = o.providerKey ?? (() => undefined);
  }

  #check(account: string) {
    if (!NAME.test(account)) throw new Error("Not a usable name for a secret.");
  }

  #runKey(): string | undefined {
    return this.#providerKeyRemoved ? undefined : this.#providerKey();
  }

  /**
   * Whether a store is running, whether it can keep anything (a keyring answers but may have none
   * set up), whether it is locked, and whether a provider key came for this run. Keeping is tried
   * with a scratch item, removed at once; a locked keyring is not tried, so nothing prompts.
   */
  async state(): Promise<SecretsState> {
    const providerKeyFromEnvironment = this.#runKey() !== undefined;
    const none = { running: false, canKeep: false, locked: false, providerKeyFromEnvironment };
    try {
      await this.#backend.get("doctor-check");
    } catch (error) {
      if (error instanceof NoSecretsStore) return none;
      if (error instanceof KeyringError && error.message === LOCKED)
        return { running: true, canKeep: false, locked: true, providerKeyFromEnvironment };
      throw error;
    }
    try {
      await this.#backend.set("doctor-check", Buffer.from("scratch").toString("base64"));
      await this.#backend.delete("doctor-check");
    } catch (error) {
      if (error instanceof NoSecretsStore)
        return { running: true, canKeep: false, locked: false, providerKeyFromEnvironment };
      if (error instanceof KeyringError && error.message === LOCKED)
        return { running: true, canKeep: false, locked: true, providerKeyFromEnvironment };
      throw error;
    }
    return { running: true, canKeep: true, locked: false, providerKeyFromEnvironment };
  }

  async getBytes(account: string): Promise<Buffer | null> {
    this.#check(account);
    let v: string | null = null;
    try {
      v = await this.#backend.get(account);
    } catch (error) {
      if (!(error instanceof NoSecretsStore)) throw error;
    }
    if (v !== null) return Buffer.from(v, "base64");
    if (account === PROVIDER_ACCOUNT) {
      const key = this.#runKey();
      return key === undefined ? null : Buffer.from(key, "utf8");
    }
    const kept = REMADE.test(account) ? this.#memory.get(account) : undefined;
    return kept === undefined ? null : Buffer.from(kept, "base64");
  }

  async get(account: string): Promise<string | null> {
    return (await this.getBytes(account))?.toString("utf8") ?? null;
  }

  /**
   * Only what the keyring keeps: no key for this run, nothing from memory, and no keyring is
   * thrown (NoSecretsStore), never taken for "none kept". HTTPS needs the difference: a keyring
   * that cannot be asked may hold the key of a user who has moved (docs/https-plan.md, section 4).
   */
  async lookup(account: string): Promise<string | null> {
    this.#check(account);
    const v = await this.#backend.get(account);
    return v === null ? null : Buffer.from(v, "base64").toString("utf8");
  }

  async set(account: string, secret: string | Uint8Array): Promise<void> {
    this.#check(account);
    const value = Buffer.from(secret).toString("base64");
    try {
      await this.#backend.set(account, value);
    } catch (error) {
      if (!(error instanceof NoSecretsStore)) throw error;
      if (!REMADE.test(account))
        throw account === PROVIDER_ACCOUNT ? new NoSecretsStore("keep a model key") : error;
      this.#memory.set(account, value);
    }
  }

  /**
   * Remove a secret. Removing the provider's key also stops one given for this run from being used
   * again until Pompom starts again: removed means no model key, whichever place it came from.
   */
  async delete(account: string): Promise<boolean> {
    this.#check(account);
    let ranKey = false;
    if (account === PROVIDER_ACCOUNT) {
      ranKey = this.#runKey() !== undefined;
      this.#providerKeyRemoved = true;
      forgetProviderKey();
    }
    try {
      return (await this.#backend.delete(account)) || ranKey;
    } catch (error) {
      if (!(error instanceof NoSecretsStore)) throw error;
      return this.#memory.delete(account) || ranKey;
    } finally {
      this.#memory.delete(account);
    }
  }
}

/** What `state()` finds (SecretStore's `state`). */
export type SecretsState = {
  running: boolean;
  canKeep: boolean;
  locked: boolean;
  providerKeyFromEnvironment: boolean;
};

let fromEnvironment: string | undefined;

/**
 * Take the provider's key from the environment, once, at start, and remove the variable at once,
 * so nothing Pompom starts sees it and no login service or log can be given it (D16). Used only
 * where the secrets store holds no key (Linux, where none may run). Taken on every system, so the
 * variable never lingers.
 */
export function takeProviderKey(env: NodeJS.ProcessEnv): void {
  const v = env[KEY_VARIABLE];
  delete env[KEY_VARIABLE];
  if (v !== undefined && v.trim()) fromEnvironment = v.trim();
}

/** The key taken from the environment for this run, if one was and it has not been removed. */
export const providerKeyFromEnvironment = (): string | undefined => fromEnvironment;

/** The provider's key was removed: the one from the environment is not used again in this run. */
function forgetProviderKey(): void {
  fromEnvironment = undefined;
}
