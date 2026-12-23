// The keyring's calls, in a thread of their own (secret-service.ts). `@napi-rs/keyring` builds its
// connection to the Secret Service synchronously when an entry is made, so a call that hangs there
// would hold up whatever thread made it, and no timer in that thread could end it. Here it holds up
// only this thread, which the caller ends at its time limit. Only the module's answer, or its
// error's name and words, go back; the caller says in Pompom's own words what they mean.
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

type Request = {
  id: number;
  op: "get" | "set" | "delete";
  service: string;
  account: string;
  value?: string;
};
type Entry = {
  getPassword(): Promise<string | null | undefined>;
  setPassword(password: string): Promise<void>;
  deletePassword(): Promise<boolean>;
};
type Keyring = {
  AsyncEntry: new (
    service: string,
    account: string,
    options?: { linux?: { store?: "secret-service" | "keyutils" } },
  ) => Entry;
};

let keyring: Keyring | null;
try {
  keyring = createRequire(import.meta.url)(
    (workerData as { module?: string } | undefined)?.module ?? "@napi-rs/keyring",
  ) as Keyring;
} catch {
  keyring = null;
}

parentPort?.postMessage({ type: "loaded" });

parentPort?.on("message", async (r: Request) => {
  if (!keyring) return parentPort?.postMessage({ id: r.id, missing: true });
  try {
    // The real Secret Service, required: never the kernel's keyring, which forgets at a restart.
    const entry = new keyring.AsyncEntry(r.service, r.account, {
      linux: { store: "secret-service" },
    });
    const value =
      r.op === "get"
        ? await entry.getPassword()
        : r.op === "set"
          ? await entry.setPassword(r.value ?? "")
          : await entry.deletePassword();
    parentPort?.postMessage({ id: r.id, value: value ?? null });
  } catch (error) {
    parentPort?.postMessage({
      id: r.id,
      error: {
        name: String((error as Error)?.name ?? "Error"),
        message: String((error as Error)?.message ?? error),
      },
    });
  }
});
