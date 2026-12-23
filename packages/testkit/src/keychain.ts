// A keychain kept in memory, for benches and scripts that start a server on a throwaway vault, so
// they never read or write the user's own login Keychain (Codex's recheck of HTTPS, 18 October
// 2026). It has every part of core's SecretStore; pass it as startServer's `keychain`.
export function memoryKeychain() {
  const secrets = new Map<string, Buffer>();
  return {
    get: async (account: string) => secrets.get(account)?.toString("utf8") ?? null,
    getBytes: async (account: string) => secrets.get(account) ?? null,
    set: async (account: string, secret: string | Uint8Array) =>
      void secrets.set(account, Buffer.from(secret)),
    delete: async (account: string) => secrets.delete(account),
  };
}
