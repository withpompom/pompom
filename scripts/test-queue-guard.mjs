// The local marker enables queue checks on a shared test computer.
import { appendFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The marker that makes this computer the shared Mac. */
export const markerPath = (home = homedir()) => join(home, ".config", "pompom", "mac-queue-guard");

const TEST_FILE = /\.test\.(ts|tsx|mjs|js)$/;
// Vitest options that take a value in the next argument (`-t name`, `--reporter verbose`): that value
// is not a file or filter. Any other option is taken as a switch, so a word after it still counts.
const TAKES_VALUE = new Set([
  "-t",
  "--testNamePattern",
  "--reporter",
  "-c",
  "--config",
  "--project",
  "--outputFile",
  "--pool",
  "--maxWorkers",
  "--minWorkers",
  "--testTimeout",
  "--hookTimeout",
  "--retry",
  "--environment",
  "--shard",
  "--exclude",
  "--root",
  "-r",
  "--dir",
  "--bail",
  "--mode",
  "--workspace",
]);

/** The words on a vitest line that name what runs: every one that is not an option or its value. */
function positionals(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("-")) {
      if (TAKES_VALUE.has(a)) i++;
      continue;
    }
    if (a !== "run") out.push(a);
  }
  return out;
}

/**
 * Whether a run may start. `argv` is the command line after the program (vitest's own arguments, or
 * a script's); `env` the environment; `marker` whether this computer is the shared Mac.
 */
export function macQueueCheck({ argv, env, marker }) {
  // The marker alone decides: the cloud lanes and CI have none, and CI set by hand on this Mac does not
  // switch the guard off (Codex's review, 4 December 2026).
  if (!marker) return { ok: true, why: "not the shared Mac" };
  if (env.MAC_QUEUE_HELD) return { ok: true, why: `queued (${env.MAC_QUEUE_HELD})` };
  const named = env.POMPOM_UNQUEUED;
  if (named) {
    const runs = positionals(argv);
    if (runs.length === 1 && TEST_FILE.test(runs[0]) && resolve(runs[0]) === resolve(named))
      return { ok: true, why: `one named file outside the queue: ${named}`, logged: true };
    return {
      ok: false,
      message: `POMPOM_UNQUEUED names one test file, and the command must run that file alone (it ran: ${argv.join(" ") || "nothing named"}).`,
    };
  }
  return {
    ok: false,
    message:
      "On this Mac every test run, Whiskers or bench goes through the Mac queue (the queue sets MAC_QUEUE_HELD). One quick file alone: POMPOM_UNQUEUED=<file> pnpm exec vitest run <file>.",
  };
}

/** Check this process; refuse with exit 3 and one line, or log a named unqueued run. */
export function guardMacQueue(argv = process.argv.slice(2), env = process.env) {
  const result = macQueueCheck({ argv, env, marker: existsSync(markerPath()) });
  if (!result.ok) {
    process.stderr.write(`${result.message}\n`);
    process.exit(3);
  }
  if (result.logged) {
    try {
      const dir = env.MAC_QUEUE_DIR || join(homedir(), "dev", "Pompom", "runs", "mac-queue");
      mkdirSync(dir, { recursive: true });
      appendFileSync(
        join(dir, "unqueued.log"),
        `${new Date().toISOString()} ${process.cwd()} ${argv.join(" ")}\n`,
      );
    } catch {
      // The log is for Desk to read; a run is never stopped for want of it.
    }
  }
}

// Run as a script (the bench and Whiskers entries in package.json): check, then exit 0. Compared as
// real paths, so a folder with a space or a link still counts as run directly.
export function guardIfMain(url) {
  try {
    if (realpathSync(process.argv[1] ?? "") !== realpathSync(fileURLToPath(url))) return;
  } catch {
    return;
  }
  guardMacQueue([]);
}

guardIfMain(import.meta.url);
