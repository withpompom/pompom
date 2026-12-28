import { z } from "zod";
import {
  clearDamagedStart,
  DamagedDatabase,
  recordDamagedStart,
  schemaWords,
} from "../platform/damaged-database.ts";
import { platform } from "../platform/platform.ts";
import { portForServe } from "../service/port.ts";
import { notTheVersions, SETTLED_AFTER_MS, StartCount, takeBackStart } from "../update/trial.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

export const DEFAULT_PORT = 4747;

/** Said, and logged, when the server ends for a restart it was asked for. */
const RESTART = "Restarting, as asked: Pompom starts again in a moment.";

/**
 * The server's own lines, with the time in front when they go to a log file (a login service)
 * rather than a terminal, so a log read later says when each thing happened.
 */
export function stamped(
  message: string,
  toFile = !process.stderr.isTTY,
  now: Date = new Date(),
): string {
  return toFile ? `${now.toISOString()} ${message}` : message;
}

/** Where a start is taken back after a minute of serving: Windows, whose session end sends none. */
export const settlesOn = (system = platform().system) => system === "win32";

/** The vault not there (Context.vault): a fault of this computer, never of the version. */
export const isNoVault = (error: unknown) =>
  error instanceof CommandError && error.code === "not_found";

export const serve = defineCommand({
  name: "serve",
  noNoteData: true,
  summary: "Start the local server and open the browser",
  input: z.object({
    port: z
      .number()
      .int()
      .min(0)
      .max(65535)
      .optional()
      .describe(
        "Port on this computer's loopback (127.0.0.1 and ::1); the one Pompom uses for you unless given",
      ),
    open: z.boolean().default(true).describe("Open the browser"),
  }),
  output: z.object({ url: z.string() }),
  effects: { vault: "read", cache: "write" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: true,
  // No vault there is not a version's fault (docs/update-resilience-plan.md, 2.1).
  noVault: takeBackStart,
  async run(ctx, { port, open }) {
    // The server lives in another package; the shell that runs this command supplies it.
    const shell = ctx.options.shell;
    if (!shell) throw new CommandError("refused", "Only the pompom command can start the server.");
    // A start that stops for a cause that is not the version's (no vault, the port held, the disk
    // full) does not count against a version on trial (docs/update-resilience-plan.md, 2.1).
    const count = StartCount.of();
    let root: string;
    try {
      root = ctx.vault().root;
    } catch (error) {
      // Only no vault there: anything else thrown while opening it may be the version's own fault.
      if (isNoVault(error)) count?.takeBack();
      throw error;
    }
    // The whole start inside the catch, the cache folder made included: a full disk can stop it
    // there too (Codex).
    let server: Awaited<ReturnType<typeof shell.startServer>>;
    try {
      server = await shell.startServer({
        vault: root,
        cacheDir: ctx.cacheDir(),
        // This person's own port (service/port.ts): 4747 unless someone else here had it first.
        port: port ?? portForServe(),
        log: (m) => ctx.progress(stamped(m)),
      });
    } catch (error) {
      // A damaged database of Pompom's own is not the version's fault (going back to an older one
      // would not mend it), and is kept for doctor and open to say (docs/records-damaged-plan.md).
      if (error instanceof DamagedDatabase) {
        recordDamagedStart(ctx.cacheDir(), error);
        // "Malformed database schema" can be a schema this version cannot read that the one before
        // could, so it still counts towards going back (Codex recheck).
        if (!schemaWords(error)) count?.takeBack();
      } else if (notTheVersions(error)) count?.takeBack();
      throw error;
    }
    clearDamagedStart(ctx.cacheDir());
    // On Windows only, serving for a minute takes the start back for now: a session ended by
    // signing out or shutting down stops the server with no signal, and is not the version's fault.
    // An end with an error after that counts it again. Elsewhere the system's stop at log out is a
    // signal (untilStopped), so a hard death (out of memory, a native crash) still counts
    // (ultrareview; Claude review).
    const settling = settlesOn()
      ? setTimeout(() => count?.settle(), SETTLED_AFTER_MS).unref()
      : undefined;
    const exited = (code: number) => {
      if (code !== 0) count?.failed();
    };
    if (settling) process.once("exit", exited);
    try {
      // Opened with a one-time sign-in link, which is never printed.
      if (open) {
        const opened = await server.openSignIn();
        if (!opened.opened) ctx.progress(stamped(opened.why));
      } else ctx.progress(stamped("Run pompom open to open it in the browser."));
      ctx.progress(stamped("Press Ctrl-C to stop."));
      // Stopped by the user, or because the vault folder went: then with an error, so a launch
      // agent starts it again once there is a vault to open.
      const lost = await Promise.race([
        shell.untilStopped().then(() => null),
        ...(server.stopAsked ? [server.stopAsked.then(() => null)] : []),
        ...(server.restartAsked ? [server.restartAsked.then(() => RESTART)] : []),
        server.lost,
      ]);
      // Stopped as asked, or restarting as asked: not a failed start of a version on trial (2.1).
      if (lost === null || lost === RESTART) count?.takeBack();
      else count?.failed();
      // A restart asked (the move to HTTPS on Windows): exit 75, so the login service starts it again.
      if (lost === RESTART) throw new PlainError("restart", RESTART);
      // Pompom's own words (the vault folder gone, a new version, the move to HTTPS), shown as
      // they are: never replaced by the fixed text a scoped error gets.
      if (lost) throw new PlainError("failed", lost);
    } finally {
      if (settling) clearTimeout(settling);
      await server.close();
    }
    return { url: server.shown ?? server.url };
  },
  format: (o) => `Stopped serving ${o.url}`,
});
