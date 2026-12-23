// Linux's secrets store with a stand-in Secret Service: the user's own keyring is never used.
// The real one (GNOME Keyring on a session bus) is checked in Linux virtual machines.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { diagnostic } from "../privacy/diagnostic.ts";
import {
  KEY_VARIABLE,
  type Keyring,
  KeyringError,
  keyringBackend,
  keyringLock,
  LOCKED,
  NO_STORE,
  NoSecretsStore,
  providerKeyFromEnvironment,
  type SecretBackend,
  SecretService,
  takeProviderKey,
  UNAVAILABLE,
} from "./secret-service.ts";

const scratch = mkdtempSync(join(tmpdir(), "pompom-keyring-test-"));

/** A Secret Service in memory, which logs what it was given. */
function fakeStore(): SecretBackend & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    get: async (a) => items.get(a) ?? null,
    set: async (a, v) => {
      items.set(a, v);
    },
    delete: async (a) => items.delete(a),
  };
}

/** No Secret Service: reading finds nothing, keeping is refused, as with no keyring set up. */
const noStore: SecretBackend = {
  get: () => Promise.reject(new NoSecretsStore()),
  set: () => Promise.reject(new NoSecretsStore()),
  delete: () => Promise.reject(new NoSecretsStore()),
};

describe("secrets on Linux", () => {
  it("keeps text and bytes unchanged, encoded so no character is read as anything else", async () => {
    const backend = fakeStore();
    const s = new SecretService({ backend });
    await s.set("provider.anthropic", "sk-ant-é 中文");
    expect(backend.items.get("provider.anthropic")).toBe(
      Buffer.from("sk-ant-é 中文").toString("base64"),
    );
    expect(await s.get("provider.anthropic")).toBe("sk-ant-é 中文");
    await s.set("backup-key.v", new Uint8Array([0, 255, 10, 13]));
    expect([...((await s.getBytes("backup-key.v")) as Buffer)]).toEqual([0, 255, 10, 13]);
    expect(await s.delete("backup-key.v")).toBe(true);
    expect(await s.delete("backup-key.v")).toBe(false);
    expect(await s.get("none")).toBeNull();
  });

  it("refuses a name that is not a plain one", async () => {
    const s = new SecretService({ backend: fakeStore() });
    await expect(s.get("a b")).rejects.toThrow(/usable name/);
    await expect(s.set("a;b", "x")).rejects.toThrow(/usable name/);
  });

  it("with no keyring, says so plainly and keeps no model key", async () => {
    const s = new SecretService({ backend: noStore });
    const refused = await s.set("provider.anthropic", "sk-ant-x").catch((e) => e);
    expect(refused).toBeInstanceOf(NoSecretsStore);
    expect(refused.message).toMatch(/^No keyring is running on this computer/);
    expect(refused.message).toContain(KEY_VARIABLE);
    // A backup's key is refused too: one kept only in memory would make the backup unreadable.
    await expect(s.set("backup-key.v", "k")).rejects.toThrow(NoSecretsStore);
    expect(await s.get("backup-key.v")).toBeNull();
    expect(await s.state()).toEqual({
      running: false,
      canKeep: false,
      locked: false,
      providerKeyFromEnvironment: false,
    });
  });

  it("with no keyring, uses a model key given for this run, and never writes it anywhere", async () => {
    const s = new SecretService({ backend: noStore, providerKey: () => "sk-ant-from-env" });
    expect(await s.get("provider.anthropic")).toBe("sk-ant-from-env");
    expect(await s.state()).toMatchObject({ running: false, providerKeyFromEnvironment: true });
    // Only the provider's key comes this way.
    expect(await s.get("backup-key.v")).toBeNull();
  });

  it("uses the key given for this run only where the keyring holds none", async () => {
    const backend = fakeStore();
    const s = new SecretService({ backend, providerKey: () => "sk-ant-from-env" });
    expect(await s.get("provider.anthropic")).toBe("sk-ant-from-env");
    await s.set("provider.anthropic", "sk-ant-kept");
    expect(await s.get("provider.anthropic")).toBe("sk-ant-kept");
    expect([...backend.items.values()]).not.toContain(
      Buffer.from("sk-ant-from-env").toString("base64"),
    );
  });

  it("with no keyring, keeps the key for private quotations for this run only", async () => {
    const s = new SecretService({ backend: noStore });
    await s.set("quote-key.v1", "ab".repeat(32));
    expect(await s.get("quote-key.v1")).toBe("ab".repeat(32));
    expect(await new SecretService({ backend: noStore }).get("quote-key.v1")).toBeNull();
    expect(await s.delete("quote-key.v1")).toBe(true);
    expect(await s.get("quote-key.v1")).toBeNull();
  });

  it("keeps the quotation key for the run where a keyring answers but has nowhere to keep it", async () => {
    // GNOME Keyring started with no keyring set up: it reads nothing and keeps nothing.
    const s = new SecretService({
      backend: {
        get: async () => null,
        set: () => Promise.reject(new NoSecretsStore()),
        delete: async () => false,
      },
    });
    await s.set("quote-key.v1", "cd".repeat(32));
    expect(await s.get("quote-key.v1")).toBe("cd".repeat(32));
    // doctor is told it answers but keeps nothing, not that all is well.
    expect(await s.state()).toMatchObject({ running: true, canKeep: false, locked: false });
  });

  it("removing the model key stops one given for this run being used again", async () => {
    for (const backend of [fakeStore(), noStore]) {
      const s = new SecretService({ backend, providerKey: () => "sk-ant-from-env" });
      expect(await s.get("provider.anthropic")).toBe("sk-ant-from-env");
      expect(await s.delete("provider.anthropic")).toBe(true);
      expect(await s.get("provider.anthropic")).toBeNull();
      expect(await s.state()).toMatchObject({ providerKeyFromEnvironment: false });
    }
  });

  it("says a working keyring can keep things, trying with a scratch item it removes", async () => {
    const backend = fakeStore();
    const s = new SecretService({ backend });
    expect(await s.state()).toEqual({
      running: true,
      canKeep: true,
      locked: false,
      providerKeyFromEnvironment: false,
    });
    expect(backend.items.size).toBe(0);
  });

  it("knows the Secret Service's words for having nothing to keep secrets in", () => {
    for (const said of [
      "Platform failure: DBus error: The name org.freedesktop.secrets was not provided by any .service files",
      "Platform failure: DBus error: Using X11 for dbus-daemon autolaunch was disabled at compile time, set your DBUS_SESSION_BUS_ADDRESS instead",
      "Couldn't access platform storage: Secret Service: no result found",
    ])
      expect(NO_STORE.test(said), said).toBe(true);
    expect(
      NO_STORE.test(
        "Couldn't access platform storage: Secret Service: unlock prompt was dismissed",
      ),
    ).toBe(false);
  });

  it("is never the user's own keyring under the test runner: made freely, every call refused", async () => {
    const s = new SecretService();
    await expect(s.get("a")).rejects.toThrow(/never the person's keyring/);
    await expect(s.set("a", "b")).rejects.toThrow(/never the person's keyring/);
  });
});

/** A stand-in for `@napi-rs/keyring` whose every call does what `act` says. */
function stubModule(act: (call: string, signal?: AbortSignal) => Promise<unknown>): {
  module: Keyring;
  calls: string[];
} {
  const calls: string[] = [];
  const run = (call: string, signal?: AbortSignal) => {
    calls.push(call);
    return act(call, signal);
  };
  class AsyncEntry {
    getPassword(signal?: AbortSignal) {
      return run("get", signal) as Promise<string | null>;
    }
    setPassword(_v: string, signal?: AbortSignal) {
      return run("set", signal) as Promise<void>;
    }
    deletePassword(signal?: AbortSignal) {
      return run("delete", signal) as Promise<boolean>;
    }
  }
  return { module: { AsyncEntry } as unknown as Keyring, calls };
}

describe("the keyring module's errors, in Pompom's words", () => {
  it("knows no store, a locked keyring and anything else, and never passes the module's words on", async () => {
    const said = async (message: string) => {
      const { module } = stubModule(() => Promise.reject(new Error(message)));
      return keyringBackend({ module })
        .get("a")
        .catch((e) => e);
    };
    expect(
      await said(
        "Platform failure: The name org.freedesktop.secrets was not provided by any .service files",
      ),
    ).toBeInstanceOf(NoSecretsStore);
    const locked = await said(
      "Couldn't access platform storage: Secret Service: unlock prompt was dismissed",
    );
    expect(locked).toBeInstanceOf(KeyringError);
    expect(locked.message).toBe(LOCKED);
    // The log carries only an error's name, so the name says which trouble it was.
    expect(diagnostic(locked)).toBe("KeyringLocked failed");
    const other = await said("Platform failure: object /org/freedesktop/secrets/collection/x 0x1f");
    expect(other).toBeInstanceOf(KeyringError);
    expect(other.message).toBe("The keyring could not read the secret.");
    // No module for this system: no store.
    await expect(keyringBackend({ module: null }).get("a")).rejects.toBeInstanceOf(NoSecretsStore);
  });

  it("gives up at the time limit, even when the module never answers, and stops it", async () => {
    let aborted = false;
    const { module } = stubModule(
      (_call, signal) =>
        new Promise(() => {
          signal?.addEventListener("abort", () => {
            aborted = true;
          });
        }),
    );
    const error = await keyringBackend({ module, timeoutMs: 50 })
      .set("a", "b")
      .catch((e) => e);
    expect(error).toBeInstanceOf(KeyringError);
    expect(error.message).toMatch(/did not answer in time/);
    expect(diagnostic(error)).toBe("KeyringTimedOut failed");
    expect(aborted).toBe(true);
  });

  it("in the background, a lock check that answers after the time limit starts nothing", async () => {
    const { module, calls } = stubModule(async () => "x");
    const backend = keyringBackend({
      module,
      background: true,
      timeoutMs: 50,
      lock: () => new Promise((r) => setTimeout(() => r("unlocked"), 150)),
    });
    const error = await backend.get("a").catch((e) => e);
    expect(diagnostic(error)).toBe("KeyringTimedOut failed");
    await new Promise((r) => setTimeout(r, 250));
    expect(calls).toEqual([]);
  });

  it("in the background, never asks a locked keyring (which would prompt), and remembers it is locked", async () => {
    const { module, calls } = stubModule(async () => "x");
    let asked = 0;
    const backend = keyringBackend({
      module,
      background: true,
      lock: async () => {
        asked++;
        return "locked";
      },
    });
    for (let i = 0; i < 3; i++) {
      const e = await backend.get("quote-key.v").catch((x) => x);
      expect(e).toBeInstanceOf(KeyringError);
      expect(e.message).toBe(LOCKED);
    }
    expect(calls).toEqual([]);
    expect(asked).toBe(1);
    // The server's store says so, and doctor hears it is locked, not missing.
    expect(await new SecretService({ backend }).state()).toMatchObject({
      running: true,
      locked: true,
    });
  });

  it("in the background, a keyring with none set up is no store, and an unlocked one is asked", async () => {
    const { module, calls } = stubModule(async () => "c2VjcmV0");
    const missing = keyringBackend({ module, background: true, lock: async () => "missing" });
    await expect(missing.set("a", "b")).rejects.toBeInstanceOf(NoSecretsStore);
    const open = keyringBackend({ module, background: true, lock: async () => "unlocked" });
    expect(await open.get("a")).toBe("c2VjcmV0");
    expect(calls).toEqual(["get"]);
    // In a terminal, the lock is never looked at first: the desktop may ask, and someone is there.
    let asked = 0;
    const fore = keyringBackend({
      module,
      lock: async () => {
        asked++;
        return "locked";
      },
    });
    await fore.get("a");
    expect(asked).toBe(0);
  });
});

describe("the keyring's own thread", () => {
  /** A stand-in module, as a file the keyring's thread loads in place of the real one. */
  const stand = (name: string, onMaking: string) => {
    const file = join(scratch, `${name}.cjs`);
    writeFileSync(
      file,
      `class AsyncEntry {
  constructor(service, account) { ${onMaking} this.account = account; }
  async getPassword() { return this.account === "none" ? null : "c2VjcmV0"; }
  async setPassword() {}
  async deletePassword() { return true; }
}
module.exports = { AsyncEntry };
`,
    );
    return file;
  };

  it("answers through a thread of its own", async () => {
    const backend = keyringBackend({ modulePath: stand("quick", "") });
    expect(await backend.get("a")).toBe("c2VjcmV0");
    expect(await backend.get("none")).toBeNull();
    await backend.set("a", "b");
    expect(await backend.delete("a")).toBe(true);
    // No module for this system: no store.
    await expect(
      keyringBackend({ modulePath: join(scratch, "not-there.cjs") }).get("a"),
    ).rejects.toBeInstanceOf(NoSecretsStore);
  });

  it("a timeout while the keyring module loads waits for its loaded message before stopping", async () => {
    const ready = join(scratch, "slow-module-loaded");
    const module = stand("slow-module", "");
    writeFileSync(
      module,
      `
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
      require("node:fs").writeFileSync(${JSON.stringify(ready)}, "loaded");
      ${readFileSync(module, "utf8")}
    `,
    );
    const sent = vi.spyOn(Worker.prototype, "postMessage");
    const terminated = vi.spyOn(Worker.prototype, "terminate");
    try {
      const backend = keyringBackend({ modulePath: module, timeoutMs: 100 });
      const error = await backend.get("a").catch((e) => e);
      const worker = sent.mock.contexts[0] as Worker;
      expect(diagnostic(error)).toBe("KeyringTimedOut failed");
      expect(terminated.mock.contexts).not.toContain(worker);
      // A late loaded message is not a request's answer, but it does let shutdown finish.
      await vi.waitFor(() => expect(existsSync(ready)).toBe(true), { timeout: 5000 });
      await vi.waitFor(() => expect(terminated.mock.contexts).toContain(worker));
    } finally {
      sent.mockRestore();
      terminated.mockRestore();
    }
  });

  it("gives up at the time limit even when the module's own constructor holds its thread", async () => {
    // The module connects to the Secret Service as an entry is made, synchronously: here it hangs.
    const stuck = stand(
      "stuck",
      "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);",
    );
    let ticks = 0;
    const tick = setInterval(() => ticks++, 20);
    const t0 = Date.now();
    const error = await keyringBackend({ modulePath: stuck, timeoutMs: 300 })
      .get("a")
      .catch((e) => e);
    const took = Date.now() - t0;
    clearInterval(tick);
    expect(error).toBeInstanceOf(KeyringError);
    expect(diagnostic(error)).toBe("KeyringTimedOut failed");
    expect(took).toBeLessThan(1500);
    // This thread went on meanwhile: the server is never held up.
    expect(ticks).toBeGreaterThan(5);
  });

  it("keeps at most one thread stuck in a call it cannot interrupt, and refuses calls until it has gone", async () => {
    const made = join(scratch, "made.txt");
    const entered = join(scratch, "native-entered");
    const release = join(scratch, "native-release");
    writeFileSync(made, "");
    // A controlled Node child holds execFileSync in native code until this test releases it.
    const child = join(scratch, "native-child.cjs");
    writeFileSync(
      child,
      `
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(entered)}, "");
      const deadline = Date.now() + 15000;
      while (!fs.existsSync(${JSON.stringify(release)})) {
        if (Date.now() > deadline) process.exit(1);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    `,
    );
    const native = stand(
      "native",
      `
      const fs = require("node:fs");
      fs.appendFileSync(${JSON.stringify(made)}, "x");
      if (fs.readFileSync(${JSON.stringify(made)}, "utf8") === "x")
        require("node:child_process").execFileSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(child)}]);
    `,
    );
    // Every replacement takes more than the old test's entire 300 ms call allowance to load.
    writeFileSync(
      native,
      `if (require("node:fs").readFileSync(${JSON.stringify(made)}, "utf8").length) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);\n` +
        readFileSync(native, "utf8"),
    );
    const sent = vi.spyOn(Worker.prototype, "postMessage");
    const realTimeout = globalThis.setTimeout;
    let expire: (() => void) | undefined;
    // Trigger only the deliberate timeout, after observing entry; recovery has its own budget.
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation((fn, ms, ...args) => {
      if (ms === 10_000 && !expire) expire = fn as () => void;
      return realTimeout(fn, ms, ...args);
    });
    const backend = keyringBackend({ modulePath: native, timeoutMs: 10_000 });
    let old: Worker | undefined;
    try {
      const first = backend.get("a").catch((e) => e);
      await vi.waitFor(() => expect(existsSync(entered)).toBe(true), { timeout: 10_000 });
      old = sent.mock.contexts[0];
      expect(old).toBeDefined();
      const gone = new Promise<void>((resolve) => old?.once("exit", () => resolve()));
      expire?.();
      expect(diagnostic(await first)).toBe("KeyringTimedOut failed");
      timer.mockRestore();
      expect(diagnostic(await backend.get("a").catch((e) => e))).toBe("KeyringTimedOut failed");
      expect(new Set(sent.mock.contexts)).toEqual(new Set([old]));
      expect(readFileSync(made, "utf8")).toBe("x");
      writeFileSync(release, "");
      await gone;
      expect(await backend.get("a")).toBe("c2VjcmV0");
      expect(new Set(sent.mock.contexts).size).toBe(2);
      expect(readFileSync(made, "utf8")).toBe("xx");
    } finally {
      writeFileSync(release, "");
      timer.mockRestore();
      sent.mockRestore();
    }
  }, 30_000);
});

describe("the lock check: Pompom's items, wherever they are kept", () => {
  /** A stand-in busctl that answers the item search and the default collection's lock as given. */
  const busctl = (search: string, locked: string, fail = "") => {
    const file = join(scratch, `busctl-${Math.random().toString(36).slice(2)}`);
    writeFileSync(
      file,
      fail
        ? `#!/bin/sh\necho '${fail}' >&2\nexit 1\n`
        : `#!/bin/sh\ncase "$*" in\n  *SearchItems*) echo '${search}' ;;\n  *Locked*) echo '${locked}' ;;\nesac\n`,
    );
    chmodSync(file, 0o700);
    return file;
  };
  const items = (open: string[], locked: string[]) =>
    JSON.stringify({ type: "aoao", data: [open, locked] });
  const prop = (v: boolean) => JSON.stringify({ type: "b", data: v });

  // This Linux Secret Service case executes a POSIX shell stand-in for busctl.
  it.skipIf(process.platform === "win32")(
    "is locked when any of Pompom's items is locked, even in a collection not the default",
    async () => {
      const elsewhere = busctl(
        items([], ["/org/freedesktop/secrets/collection/work/3"]),
        prop(false),
      );
      expect(await keyringLock("Pompom", elsewhere)).toBe("locked");
      // Nothing of Pompom's locked, but a new item would go into a locked default collection.
      expect(await keyringLock("Pompom", busctl(items([], []), prop(true)))).toBe("locked");
      expect(
        await keyringLock(
          "Pompom",
          busctl(items(["/org/freedesktop/secrets/collection/login/1"], []), prop(false)),
        ),
      ).toBe("unlocked");
      expect(
        await keyringLock(
          "Pompom",
          busctl(
            "",
            "",
            "Call failed: The name org.freedesktop.secrets was not provided by any .service files",
          ),
        ),
      ).toBe("missing");
      // No busctl, or an answer not understood: not known.
      expect(await keyringLock("Pompom", join(scratch, "no-busctl"))).toBe("unknown");
      expect(await keyringLock("Pompom", busctl("not json", prop(false)))).toBe("unknown");
    },
  );

  it("in the background, the keyring is asked only when the check says plainly it is unlocked", async () => {
    const { module, calls } = stubModule(async () => "x");
    for (const [state, expected] of [
      ["locked", LOCKED],
      ["unknown", UNAVAILABLE],
    ] as const) {
      const backend = keyringBackend({ module, background: true, lock: async () => state });
      const e = await backend.get("a").catch((x) => x);
      expect(e).toBeInstanceOf(KeyringError);
      expect(e.message).toBe(expected);
    }
    expect(calls).toEqual([]);
    const e = await keyringBackend({ module, background: true, lock: async () => "unknown" })
      .get("a")
      .catch((x) => x);
    expect(diagnostic(e)).toBe("KeyringUnavailable failed");
  });
});

describe("the quotation key with no keyring", () => {
  // The check behind it is no longer started anywhere (28 November 2026, private strictness
  // card 1 a); its engine is deleted after Day 0. Until then, nothing may open it again.
  it("is opened by nothing: the copy check is not started, by the server or the CLI", () => {
    const root = join(import.meta.dirname, "..", "..", "..", "..");
    const opening: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (!["node_modules", "dist"].includes(e.name)) walk(p);
        } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
          if (readFileSync(p, "utf8").includes("QuoteFingerprints.open("))
            opening.push(p.slice(root.length + 1));
      }
    };
    for (const d of ["packages/core/src", "packages/ai/src", "apps/cli/src", "packages/server/src"])
      walk(join(root, d));
    expect(opening).toEqual([]);
  });
});

describe("a model key given for one run (D16)", () => {
  it("is taken from the environment once, at start, and the variable removed at once", () => {
    const env: NodeJS.ProcessEnv = { [KEY_VARIABLE]: " sk-ant-run \n", OTHER: "x" };
    takeProviderKey(env);
    expect(env).toEqual({ OTHER: "x" });
    expect(providerKeyFromEnvironment()).toBe("sk-ant-run");
    // Taken again with nothing there, the key from the start stays for the run.
    takeProviderKey(env);
    expect(providerKeyFromEnvironment()).toBe("sk-ant-run");
  });
});

// The real Secret Service, only where asked for: in a Linux virtual machine, on a session bus with
// a keyring of its own (docs/linux-build.md). Its items are filed under a service of the test's own.
describe.skipIf(!process.env.POMPOM_TEST_SECRET_SERVICE)("the real Secret Service", () => {
  it("keeps, reads and removes a secret through the library, never a program's arguments", async () => {
    const s = new SecretService({ backend: keyringBackend({ service: "PompomTest" }) });
    expect(await s.state()).toMatchObject({ running: true, canKeep: true, locked: false });
    // As the server asks: the lock is looked at first, and an unlocked keyring answers the same.
    const quiet = new SecretService({
      backend: keyringBackend({ service: "PompomTest", background: true }),
    });
    await quiet.set("probe", "background");
    expect(await quiet.get("probe")).toBe("background");
    await s.set("probe", "sk-ant-é 中文");
    expect(await s.get("probe")).toBe("sk-ant-é 中文");
    await s.set("bytes", new Uint8Array([0, 255, 10]));
    expect([...((await s.getBytes("bytes")) as Buffer)]).toEqual([0, 255, 10]);
    expect(await s.delete("probe")).toBe(true);
    expect(await s.delete("bytes")).toBe(true);
    expect(await s.get("probe")).toBeNull();
  });
});
