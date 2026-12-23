import {
  askServer,
  type Command,
  type Context,
  commandPath,
  compareVersions,
  EXIT_CODES,
  lookForCache,
  PROTOCOL,
  pompomVersion,
  recordedServer,
  runsInServer,
} from "@pompom/core";

/** A version as releases name it: 0.1.0, or 0.1.0-alpha.31. */
const RELEASE = /^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;

type Routed =
  | { ok: true; output: unknown; leftOut?: boolean }
  | { ok: false; error: { code: string; message: string; data?: Record<string, string> } };

/**
 * When a server is running for this vault, a command goes through it, so only one process ever
 * writes the vault and the index. `server.json` names a live process and the Unix socket it
 * listens on for the CLI; the CLI asks it which vault it serves.
 *
 * - It serves this vault: the command goes through it, and its errors are reported as they are.
 * - It serves another vault: the record is stale, so the command runs here.
 * - Nothing answers: a server may be running but stuck, so the CLI stops rather than act beside it.
 *
 * Returns undefined to run the command here.
 */
export async function throughServer(
  ctx: Context,
  command: Command,
  input: unknown,
): Promise<Routed | undefined> {
  if (!runsInServer(command) || command.localWhen?.(input)) return undefined;
  // A command that needs no vault, asked where there is none yet (the install's question, before
  // init): no server can serve a vault that is not there, so it runs here (Codex, step 8).
  let root: string;
  try {
    root = ctx.vault().root;
  } catch (error) {
    if (command.needsVault === false) return undefined;
    throw error;
  }
  // Found, never claimed: asking whether a server runs changes nothing in the cache (Codex). A
  // cache now refused (in or around the vault) is never routed to: the command runs here, where
  // doctor says why and anything needing the cache is refused (Codex, cache check recheck).
  const found = lookForCache(root, ctx.options);
  if (found.refused) return undefined;
  const record = recordedServer(found.cache);
  if (!record) return undefined;
  let vault: unknown;
  let about: { protocol?: unknown; version?: unknown };
  try {
    const status = await askServer(record.socket, "GET", "/api/status", undefined, 3000);
    about = status.json as typeof about;
    vault = (status.json as { vault?: unknown }).vault;
  } catch {
    return {
      ok: false,
      error: {
        code: "refused",
        message: `A server for this vault is recorded as running (process ${record.pid}) but does not answer. pompom restart stops it and starts it again.`,
      },
    };
  }
  if (vault !== root) return undefined;
  // Another version of Pompom, which this CLI cannot be sure of speaking to as it expects.
  if (about.protocol !== PROTOCOL) {
    const theirs =
      typeof about.version === "string" ? `version ${about.version}` : "an older version";
    return {
      ok: false,
      error: {
        code: "refused",
        message: `The Pompom running for this vault (process ${record.pid}) is ${theirs}, and this pompom is version ${pompomVersion()}; they cannot work together. Restart it as this version: pompom restart if it starts by itself, or stop pompom serve and run it again.`,
      },
    };
  }
  try {
    const res = await askServer(record.socket, "POST", commandPath(command.name), input);
    const body = res.json as { error?: { code?: unknown; message?: unknown; data?: unknown } };
    if (res.status !== 200) {
      const e = body.error;
      const code =
        typeof e?.code === "string" && Object.hasOwn(EXIT_CODES, e.code) ? e.code : "failed";
      const data =
        e?.data && typeof e.data === "object" && !Array.isArray(e.data)
          ? Object.fromEntries(
              Object.entries(e.data).filter(
                (kv): kv is [string, string] => typeof kv[1] === "string",
              ),
            )
          : undefined;
      return {
        ok: false,
        error: {
          code,
          message:
            typeof e?.message === "string" ? e.message : `The server answered ${res.status}.`,
          ...(data ? { data } : {}),
        },
      };
    }
    const output = command.output.safeParse(body);
    if (output.success) return { ok: true, output: output.data, leftOut: res.leftOut === true };
    // Just after an update the version before still runs until nothing has been written for a
    // while, speaking the same protocol but answering some commands in an older shape (Stream D's
    // upgrade pass, 27 November 2026): say so, and that it passes by itself. Only for a server
    // known to be older: a newer one means this pompom is the one to update (Claude review r2).
    const ours = pompomVersion();
    const theirs = about.version;
    if (typeof theirs === "string" && RELEASE.test(theirs) && RELEASE.test(ours)) {
      const order = compareVersions(theirs, ours);
      if (order < 0)
        return {
          ok: false,
          error: {
            code: "failed",
            message: `The Pompom running for this vault (process ${record.pid}) is version ${theirs}, and this pompom is version ${ours}. Just after an update, the Pompom that starts by itself moves to the new version once nothing has been written for a few minutes: try again then. Or restart it as this version now: pompom restart if it starts by itself, or stop pompom serve and run it again.`,
          },
        };
      if (order > 0)
        return {
          ok: false,
          error: {
            code: "failed",
            message: `The Pompom running for this vault (process ${record.pid}) is version ${theirs}, newer than this pompom (version ${ours}). Use the pompom that came with it, or update this one.`,
          },
        };
    }
    return {
      ok: false,
      error: { code: "failed", message: "The server's answer was not in the expected form." },
    };
  } catch (error) {
    return {
      ok: false,
      error: {
        code: "failed",
        message: `The server for this vault did not answer: ${(error as Error).message}`,
      },
    };
  }
}
