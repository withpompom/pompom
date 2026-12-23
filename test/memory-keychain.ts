import type { SecretStore } from "../packages/core/src/platform/types.ts";

/** A fresh secrets store for a test, without asking the desktop's keyring. */
export function memoryKeychain(): SecretStore {
  const secrets = new Map<string, Buffer>();
  return {
    get: async (key) => secrets.get(key)?.toString("utf8") ?? null,
    getBytes: async (key) => {
      const value = secrets.get(key);
      return value ? Buffer.from(value) : null;
    },
    set: async (key, value) => {
      secrets.set(key, Buffer.from(value));
    },
    delete: async (key) => secrets.delete(key),
  };
}
