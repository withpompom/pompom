import { parseArgs } from "node:util";
import {
  BGE_M3,
  type Command,
  CommandError,
  Context,
  cliOnlyFields,
  commandsOn,
  diagnostic,
  EXIT_CODES,
  fields,
  flag,
  KEY_WAIT,
  LEFT_OUT_NOTICE,
  loadModelFiles,
  loadModelFilesOf,
  modelDirOf,
  NO_NOTEBOOK,
  NOT_STARTED,
  plainText,
  platform,
  runForClient,
  START_THEN_OPEN,
  STILL_STARTING,
  STOPPED_STARTING,
  STORE_WAIT,
  withOpenParts,
} from "@pompom/core";
import { greeting, here, type Terminal } from "./greeting.ts";
import { throughServer } from "./route.ts";
import { askTerminal, SHELL, wrapWords } from "./shell.ts";

/** Arguments that are a folder or file on this Mac: extra words are refused, never joined. */
const PATHS = new Set(["path", "from"]);

/** Every command comes from the core registry. */
// The commands of the pieces that are on, as they were when this command started (features.ts).
const ALL: Command[] = commandsOn();

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
}

const GLOBAL = {
  json: { type: "boolean", description: "Print JSON instead of text" },
  vault: { type: "string", description: "The vault folder" },
  "cache-dir": { type: "string", description: "Keep the index in this folder" },
  help: { type: "boolean", short: "h", description: "Show help" },
} as const;

function usage(command?: Command): string {
  if (!command) {
    const width = Math.max(...ALL.map((c) => c.name.length));
    return [
      "Agents: run pompom guide first.",
      "pompom: a Markdown notebook where agents work as co-authors",
      "",
      "Usage: pompom <command> [arguments] [--json] [--vault <folder>]",
      "At a terminal, pompom alone starts Pompom if it is not running and opens it.",
      "",
      "Commands:",
      ...ALL.filter((c) => c.clients.includes("cli")).map(
        (c) => `  ${c.name.padEnd(width)}  ${c.summary}`,
      ),
      "",
      "Run pompom <command> --help for its options.",
    ].join("\n");
  }
  const pos = command.positional ?? [];
  const lines = [
    command.summary,
    "",
    `Usage: pompom ${command.name}${pos.map((p) => ` <${p}>`).join("")} [options]`,
    "",
  ];
  const opts = [...fields(command).filter(([n]) => !pos.includes(n)), ...cliOnlyFields(command)];
  for (const p of pos) {
    const f = fields(command).find(([n]) => n === p)?.[1];
    lines.push(`  <${p}>  ${f?.description ?? ""}`);
  }
  lines.push("", "Options:");
  for (const [n, f] of opts)
    lines.push(
      `  --${flag(n)}${f.kind === "boolean" ? (f.optional && !f.yesOnly ? ` (or --no-${flag(n)})` : "") : ` <${f.kind}>`}  ${f.description ?? ""}`,
    );
  for (const [option, field] of Object.entries(command.repeated ?? {}))
    lines.push(`  --${option} <string>  Repeat for each item of --${flag(field)}`);
  for (const [n, g] of Object.entries(GLOBAL))
    lines.push(`  --${n}${g.type === "string" ? " <folder>" : ""}  ${g.description}`);
  return lines.join("\n");
}

/** What a run leaves to say once it ends: an error for the system's dialog. */
interface Ending {
  dialog?: string;
}

/** The environment a run is given: tests stand in for the input, the clock and the dialog. */
export interface CliEnv {
  cwd?: string;
  now?: number;
  stdin?: () => Promise<string>;
  ask?: (question: string, fallback: string, signal?: AbortSignal) => Promise<string | null>;
  /** The system's error dialog (`open --launched`); without it, the platform's own. */
  showError?: (text: string) => Promise<boolean>;
  /** The window's width; without it, standard output's, none when that is not a terminal. */
  columns?: number;
  /** Whether a person is at a terminal; without it, whether input and output are one. */
  interactive?: boolean;
  /** Stands in for a command `pompom` alone runs, so a test starts no service. */
  runStep?: (argv: string[], io: Io) => Promise<number>;
  /** Stands in for the terminal what is printed goes to; without it, standard output. */
  terminal?: Terminal;
}

/** The greeting to stand above `init`'s answer; nothing, never a failure, where it cannot be drawn. */
function hello(terminal: Terminal | undefined): string {
  try {
    const drawn = greeting(terminal ?? here());
    return drawn ? `${drawn}\n` : "";
  } catch {
    return "";
  }
}

/**
 * Where a command's steps are said: the error stream at a terminal; nowhere for `--json` or for a
 * launch, which has no terminal and whose error stream is a desktop's log that gets codes alone,
 * never a step's words (they may name a path, as a certificate import does; Codex review).
 */
export function progressTo(io: Pick<Io, "err">, json: boolean, launched: boolean) {
  return (m: string) => {
    if (!json && !launched) io.err(wrapWords(m, process.stderr.columns));
  };
}

/**
 * `pompom` alone, at a terminal: Pompom opened, started first if it is not running. With no
 * terminal, as for a program, the usage instead (`runOnce`), and nothing starts. A program running
 * inside a terminal cannot be told from a person, and is treated as one.
 */
async function openOrStart(io: Io, step: (argv: string[], to: Io) => Promise<number>) {
  // Only the plain "not started": a port taken, or a key that cannot be read, is said as it is,
  // and what opening says on its way (a move to HTTPS, its questions) is said as it happens.
  let idle = false;
  const opened = await step(["open"], {
    out: io.out,
    err: (t) => {
      if (t.includes(NOT_STARTED)) idle = true;
      else io.err(t);
    },
  });
  if (!idle) return opened;
  // Started, but not seen serving (still starting on a busy computer, or stopped while starting):
  // already said what to do, so opening is not tried only to say it again.
  let notServing = false;
  const started = await step(["start"], {
    out: (t) => {
      if ([STILL_STARTING, STOPPED_STARTING, KEY_WAIT, STORE_WAIT].some((w) => t.includes(w)))
        notServing = true;
      io.out(t.replace(`\n${START_THEN_OPEN}`, ""));
    },
    err: io.err,
  });
  return started === 0 && !notServing ? step(["open"], io) : started;
}

/** Run the CLI with these arguments. Returns the exit code. */
export async function runCli(argv: string[], io: Io, env: CliEnv = {}): Promise<number> {
  const ending: Ending = {};
  const code = await runOnce(argv, io, env, ending);
  if (ending.dialog !== undefined) {
    const show = env.showError ?? platform().showError;
    // With no dialog to show it in, the code alone was written already, never the words.
    if (show) await show(ending.dialog).catch(() => false);
  }
  return code;
}

async function runOnce(argv: string[], io: Io, env: CliEnv, ending: Ending): Promise<number> {
  // `pompom --version` and `-V`, as most programs take them, are `pompom version`.
  if (argv[0] === "--version" || argv[0] === "-V") argv = ["version", ...argv.slice(1)];
  const name = argv[0];
  if (!name && (env.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY))) {
    const step = env.runStep ?? ((a, to) => runOnce(a, to, env, ending));
    const code = await openOrStart(io, step);
    if (code === 0) {
      let answer = "";
      const read = await step(["settings", "needs", "--json"], {
        out: (s) => {
          answer = s;
        },
        err: () => {},
      });
      if (read === 0) {
        try {
          const out = JSON.parse(answer) as { things: { waits: boolean }[] };
          const count = out.things.filter((t) => t.waits === true).length;
          if (count)
            io.err(
              `Settings: ${count} ${count === 1 ? "thing needs" : "things need"} you. Run pompom settings needs to see it.`,
            );
        } catch {
          // Opening succeeded; a missing or older answer does not turn it into a failure.
        }
      }
    }
    return code;
  }
  if (
    !name ||
    name === "--help" ||
    name === "-h" ||
    (name === "help" && !argv.slice(1).some((a) => ["--json", "--help", "-h"].includes(a)))
  ) {
    io.out(usage());
    return name ? 0 : EXIT_CODES.usage;
  }
  // A command's name may be several words, such as `note new`: the longest name that fits wins,
  // each word its own argument (a quoted "note new" would take the next argument's place).
  const found = [3, 2, 1]
    .map((n) => ({ n, words: argv.slice(0, n) }))
    .filter(({ n, words }) => words.length === n && words.every((w) => !/\s/.test(w)))
    .map(({ n, words }) => ({
      n,
      command: ALL.find((c) => c.name === words.join(" ") && c.clients.includes("cli")),
    }))
    .find((f) => f.command);
  const command = found?.command;
  if (!found || !command) {
    io.err(`Unknown command "${name}".\n\n${usage()}`);
    return EXIT_CODES.usage;
  }
  const rest = argv.slice(found.n);
  // Every error said in the system's dialog too, for a launch with no terminal to read it.
  const dialogFlag = command.dialogWhen ? `--${flag(command.dialogWhen)}` : undefined;
  const toDialog = dialogFlag !== undefined && rest.includes(dialogFlag);
  const own = fields(command);
  const options: Record<
    string,
    { type: "string" | "boolean"; short?: string; multiple?: boolean }
  > = { ...GLOBAL };
  for (const [n, f] of own)
    if (!(command.positional ?? []).includes(n))
      options[flag(n)] = { type: f.kind === "boolean" ? "boolean" : "string" };
  const terminalOnly = cliOnlyFields(command);
  for (const [n, f] of terminalOnly)
    options[flag(n)] = { type: f.kind === "boolean" ? "boolean" : "string" };
  for (const option of Object.keys(command.repeated ?? {}))
    options[option] = { type: "string", multiple: true };

  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: rest,
      options,
      allowPositionals: true,
      strict: true,
      allowNegative: true,
    });
  } catch (error) {
    if (toDialog) {
      ending.dialog = "Pompom could not understand how it was started.";
      io.err("usage");
    } else io.err(`${(error as Error).message}\n\n${usage(command)}`);
    return EXIT_CODES.usage;
  }
  const values = parsed.values as Record<string, string | string[] | boolean | undefined>;
  if (values.help) {
    io.out(usage(command));
    return 0;
  }
  const json = values.json === true;
  const raw: Record<string, unknown> = {};
  for (const [option, field] of Object.entries(command.repeated ?? {})) {
    if (values[option] === undefined) continue;
    if (values[flag(field)] !== undefined) {
      io.err(`Give either --${option} or --${flag(field)}, not both.`);
      return EXIT_CODES.usage;
    }
    raw[field] = values[option];
  }
  const kinds = new Map(own);
  const variadic =
    command.variadic && values[flag(command.variadic.when)] === true ? command.variadic : undefined;
  if (variadic) {
    // Each word one path, as the file manager passed it: a path with spaces stays one.
    if (values[flag(variadic.field)] !== undefined) {
      if (toDialog) {
        ending.dialog = "Pompom could not understand how it was started.";
        io.err("usage");
      } else io.err(`--${flag(variadic.field)} is not given with --${flag(variadic.when)}.`);
      return EXIT_CODES.usage;
    }
    if (parsed.positionals.length > 0) raw[variadic.field] = [...parsed.positionals];
  } else
    (command.positional ?? []).forEach((p, i) => {
      const v = parsed.positionals[i];
      if (v !== undefined) raw[p] = kinds.get(p)?.kind === "number" ? Number(v) : v;
    });
  if (!variadic && parsed.positionals.length > (command.positional ?? []).length) {
    // Extra words join the last positional, so `pompom search world models` works without quotes.
    // Never for a folder or file on the Mac: words copied after a command would become its path.
    const last = (command.positional ?? []).at(-1);
    if (last && PATHS.has(last)) {
      io.err(
        `Too many words for <${last}>. A path with spaces goes in quotes, as "~/My notes".\n\n${usage(command)}`,
      );
      return EXIT_CODES.usage;
    }
    if (last) raw[last] = parsed.positionals.slice((command.positional ?? []).length - 1).join(" ");
  }
  for (const [n, f] of own) {
    const v = values[flag(n)];
    if (v === undefined) continue;
    if (f.kind === "json") {
      // A list, such as the tasks of `task move all`, is given as JSON text.
      try {
        raw[n] = JSON.parse(String(v));
      } catch {
        io.err(`--${flag(n)} must be JSON.\n\n${usage(command)}`);
        return EXIT_CODES.usage;
      }
    } else raw[n] = f.kind === "number" ? Number(v) : v;
  }
  // What must not appear in a command line, such as a secret to forget or a recovery key, is
  // read from input when given as "-".
  const fromInput: Record<string, string> = {
    forget: "text",
    restore: "recoveryKey",
    // A block of code is long and full of quotes: given on input as "-".
    "code guess": "text",
  };
  const field = fromInput[command.name];
  if (field && raw[field] === "-")
    raw[field] = (await (env.stdin ?? readStdin)()).replace(/\r?\n$/, "");

  const fail = (code: keyof typeof EXIT_CODES, message: string, data?: Record<string, string>) => {
    if (toDialog) {
      // No terminal is there to read it: said in the system's dialog once the run ends, and the
      // error stream (a desktop's log) gets the code and reason alone, never a path.
      // Made plain here as well as by the dialog: a message may carry a path as the system gave it.
      // A launch the input's schema refused (a path past the longest kept) is said as any launch
      // not understood: the schema's words are for a terminal.
      ending.dialog =
        data?.reason === "no-vault"
          ? NO_NOTEBOOK
          : code === "usage"
            ? "Pompom could not understand how it was started."
            : plainText(message);
      io.err(data?.reason ? `${code}: ${data.reason}` : code);
      return EXIT_CODES[code];
    }
    if (json) io.out(JSON.stringify({ error: { code, message, ...(data ? { data } : {}) } }));
    // A question a command asks before going on: how to answer it from here.
    else
      io.err(
        wrapWords(
          data?.flag ? `${message}\nTo go ahead, run it again with ${data.flag}.` : message,
          process.stderr.columns,
        ),
      );
    return EXIT_CODES[code];
  };
  // Set by `init` once this computer's first notebook is made: a person is greeted above its answer.
  let greet = false;
  const ctx = new Context(
    withOpenParts(
      {
        ...(typeof values.vault === "string" ? { vault: values.vault } : {}),
        ...(typeof values["cache-dir"] === "string" ? { cacheDir: values["cache-dir"] } : {}),
        ...(env.cwd ? { cwd: env.cwd } : {}),
        ...(env.now !== undefined ? { now: env.now } : {}),
        progress: progressTo(io, json, toDialog),
        // Questions only for a person: never when the output is for a program.
        shell: json
          ? SHELL
          : {
              ...SHELL,
              ask: env.ask ?? askTerminal,
              firstNotebook: () => {
                greet = true;
              },
            },
        // `related build` runs the embedding model here, loaded only when asked.
        makeEmbedder: async (dir) => {
          const { loadEmbedder } = await import("@pompom/ai");
          return loadEmbedder(loadModelFiles(dir));
        },
        // Search by meaning's model, here only for `meaning build` and a search with no server.
        makeMeaningEmbedder: async () => {
          const { loadEmbedder } = await import("@pompom/ai");
          return loadEmbedder(loadModelFilesOf(BGE_M3, modelDirOf(BGE_M3)), { record: BGE_M3 });
        },
      },
      // Headless, the CLI starts Open itself for the panel and the default app (never the peer
      // check), found when asked: init builds the app after its own start (macapp/open.ts).
      ["chooser", "defaultApps"],
    ),
  );
  // The terminal's own options, turned into the command's input here, in this process.
  let prepared: Record<string, unknown> = raw;
  let terminalOwn: Record<string, unknown> = {};
  if (command.cliOnly && command.prepare) {
    const own: Record<string, unknown> = {};
    for (const [n] of terminalOnly) if (values[flag(n)] !== undefined) own[n] = values[flag(n)];
    const checked = command.cliOnly.safeParse(own);
    if (!checked.success)
      return fail("usage", checked.error.issues.map((i) => i.message).join("\n"));
    terminalOwn = checked.data as Record<string, unknown>;
    try {
      prepared = await command.prepare(
        checked.data as Record<string, unknown>,
        raw,
        env.cwd ?? process.cwd(),
        // The vault this run would use, found only if asked (capture submit's private place).
        { vault: () => ctx.vault() },
      );
    } catch (error) {
      if (error instanceof CommandError) return fail(error.code, error.message, error.data);
      return fail("failed", `Something went wrong (${diagnostic(error)}).`);
    }
  }
  const input = command.input.safeParse(prepared);
  if (!input.success) {
    const message = input.error.issues
      .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
      .join("\n");
    return fail("usage", json ? message : `${message}\n\n${usage(command)}`);
  }
  try {
    const routed = await throughServer(ctx, command, input.data);
    if (routed && !routed.ok)
      return fail(
        routed.error.code as keyof typeof EXIT_CODES,
        routed.error.message,
        routed.error.data,
      );
    const write = (result: unknown) => {
      // The terminal's own part of the work (a picture written to --out), here in this process.
      const output = command.deliver
        ? command.deliver(terminalOwn, result, env.cwd ?? process.cwd())
        : result;
      // A command with nothing to say says nothing, not an empty line.
      const said = json ? JSON.stringify(output) : command.format(output);
      // Setting up speaks in sentences, for a person: broken between words, never inside them.
      if (said !== "") {
        const text =
          name === "init" && !json ? wrapWords(said, env.columns ?? process.stdout.columns) : said;
        // The greeting is a picture: it stands above the words, never wrapped with them.
        io.out(greet ? `${hello(env.terminal)}${text}` : text);
      }
      // Beside the result, never in it (`handover`'s private line).
      const notice = command.notice?.(result);
      if (notice) io.err(notice);
    };
    // Written the moment it is checked, under the grant lock when the terminal holds the grant.
    // An error is written the same way, inside the check, and its exit code kept.
    let failed: number | undefined;
    const ran = routed
      ? { output: routed.output, leftOut: routed.leftOut === true }
      : await runForClient(command, ctx, input.data, write, (error) => {
          if (error instanceof CommandError) failed = fail(error.code, error.message, error.data);
        }).catch((error) => {
          if (failed !== undefined) throw new Reported(failed);
          throw error;
        });
    if (routed) write(ran.output);
    // Said once, apart from the result, so the result itself is the same either way.
    if (ran.leftOut) io.err(LEFT_OUT_NOTICE);
    if (!routed) {
      try {
        await ctx.finish();
      } catch (error) {
        // The command did its work and its result is written; only recording it afterwards failed.
        // Said as a warning, so a script never sees both a result and an error.
        io.err(`Done, but history could not record it yet (${diagnostic(error)}).`);
      }
    }
    return 0;
  } catch (error) {
    if (error instanceof Reported) return error.exit;
    if (error instanceof CommandError) return fail(error.code, error.message, error.data);
    // Never an error's own text: it can hold a note's words. Only its kind and code.
    return fail("failed", `Something went wrong (${diagnostic(error)}).`);
  } finally {
    ctx.close();
  }
}

/** An error already written out, inside the last check: only its exit code is left to give. */
class Reported extends Error {
  readonly exit: number;
  constructor(exit: number) {
    super("reported");
    this.exit = exit;
  }
}

/** Everything on standard input, as text. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
