import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { z } from "zod";
import {
  createOnly,
  EXAMPLES_FOLDER,
  type ExampleFile,
  examplesRoot,
  realFolders,
  shippedList,
  writeExamples,
} from "../examples/bundle.ts";
import { featuresAtStart } from "../features.ts";
import { gitTrouble } from "../history/git.ts";
import { readHttps, recordNoKeyring } from "../https/state.ts";
import { KEY_WAIT, STORE_WAIT } from "../https/waiting.ts";
import { platform } from "../platform/platform.ts";
import { refuseRealHomeInTests, underTests } from "../platform/test-guard.ts";
import { diagnostic } from "../privacy/diagnostic.ts";
import { cachePathFor, vaultSyncedWarning } from "../search/cache.ts";
import { inside, realOrParent } from "../vault/paths.ts";
import { noteId, vaultId } from "../vault/settings.ts";
import { vaultRootOf } from "../vault/vault.ts";
import { sha256 } from "../write/records.ts";
import {
  changeMachineConfig,
  type MachineConfig,
  machineDir,
  readMachineConfig,
  writeMachineConfig,
} from "./config.ts";
import { Context, type ShellPowers, VAULT_MARKER } from "./context.ts";
import { movedFirst, openSignedIn, runningServer } from "./open-command.ts";
import { defineCommand, PlainError } from "./registry.ts";
import { recordedServer } from "./server-file.ts";
import {
  clearedLine,
  installFor,
  loginVaults,
  STILL_STARTING,
  STOPPED_STARTING,
} from "./service-commands.ts";

const FOLDERS = ["Inbox", "Daily", "Attachments", "Private"];

export const GUIDELINES = `# Guidelines

Conventions for anyone, person or agent, working in this vault. Agents read this note before they start: Pompom's own, and AI tools that work in this folder, which look for a file called AGENTS.md.

## Naming

- Notes are named for their topic, in the language you think about it in.
- Daily notes are \`Daily/YYYY-MM-DD\`.

## Tags

- Write down here what each tag means as you start using it.

## Leave alone

- Anything in \`Private/\`.
- Quotes. Never reword a quoted passage.

## For agents

AI tools working in this folder from outside Pompom: run \`pompom guide\` first.
`;

/** Where the vault goes unless the user says: Notes in the home, never Documents (often synced). */
const DEFAULT_FOLDER = "Notes";

/**
 * Whether a folder has its marker: a file, never a folder of the person's with that name. One that
 * cannot be looked at (a closed folder, a disk gone) has none to show, and never stops init.
 */
const isVault = (dir: string) => {
  try {
    return statSync(join(dir, VAULT_MARKER)).isFile();
  } catch {
    return false;
  }
};

/**
 * No Pompom ran on this computer before this vault: no other vault's cache in Pompom's folder of
 * caches. Only then can no browser tab, bookmark or installed app hold an old address (Codex).
 */
function noEarlierUse(root: string): boolean {
  const base = process.env.POMPOM_CACHE ?? join(machineDir(), "vaults");
  const mine = basename(cachePathFor(vaultRootOf(root)));
  try {
    return readdirSync(base, { withFileTypes: true }).every(
      (e) => !e.isDirectory() || e.name === mine,
    );
  } catch {
    return !existsSync(base);
  }
}

/** A path as typed, with `~` for the home. */
function expandHome(path: string, home: string): string {
  return /^~(?=$|[/\\])/.test(path) ? join(home, path.slice(1)) : path;
}

/**
 * A folder as typed at the question, or dragged in from Finder: surrounding quotes taken off, and
 * the backslashes Terminal puts before spaces and other characters.
 */
function typedPath(answer: string, separator = sep): string {
  const a = answer.trim();
  const quoted = /^(["'])(.*)\1$/.exec(a);
  if (quoted) return quoted[2] as string;
  // On Windows a backslash separates folders (C:\Users\a\Notes): nothing to take off.
  return separator === "\\" ? a : a.replace(/\\(.)/g, "$1");
}

/** For tests: the path typed, as read on a system with this separator. */
export const typedPathFor = typedPath;

/** Files a system puts in any folder it shows; a folder holding only these counts as empty. */
const LITTER = new Set([".DS_Store", ".localized", "Thumbs.db", "desktop.ini"]);

/**
 * Refuse a vault inside Pompom's own folders: the machine folder (where it is set, and where this
 * system keeps it) and the folder of caches. Removing Pompom's records removes what is in those,
 * so notes must never live there.
 */
function checkNotPompoms(root: string, home: string) {
  // The Mac's and Windows' disks ignore case by default.
  const fold = (p: string) => (platform().system === "linux" ? p : p.toLowerCase());
  const at = fold(realOrParent(root));
  const cacheBase = process.env.POMPOM_CACHE ?? join(machineDir(), "vaults");
  for (const own of [machineDir(), platform().machineDir(home, process.env), cacheBase]) {
    // Plain: it names only folders the user chose, so the terminal says it as it is.
    if (inside(fold(realOrParent(own)), at))
      throw new PlainError(
        "refused",
        `${root} is inside Pompom's own folder (${own}), whose records Pompom may delete. Choose a folder for your notes outside it.`,
      );
  }
}

const anotherInit = (root: string) =>
  `Another pompom init has just made ${root}. Run pompom init again to see what is set up.`;

/** The Guidelines note as init writes it. */
const agentsText = (id: string) => `---\nid: ${id}\ncreated_by: pompom\n---\n\n${GUIDELINES}`;

/** The marker as init writes it. */
const markerText = (id: string) =>
  `# Pompom vault settings. This file marks the folder as a Pompom vault.\nversion: 1\n# This vault's id, so backups find their vault wherever it moves. Do not change it.\nid: ${id}\n`;

/** Whether a Guidelines note is exactly as init writes it, whatever its id. */
const ownAgents = (text: string) => {
  const head = /^---\nid: [^\n]+\ncreated_by: pompom\n---\n\n/.exec(text);
  return head !== null && text.slice(head[0].length) === GUIDELINES;
};

/** Where Claude Code looks for its own note, and what that note says: read the Guidelines. */
const CLAUDE_FOLDER = ".claude";
const CLAUDE_NOTE = "@../AGENTS.md\n";

/**
 * A temporary file of `createOnly`'s, left by a crash between writing it and taking it away. Named so
 * for one of init's own files, it is passed over and left where it is, whatever it holds: no name and
 * no bytes prove a file is not the person's, and there is no history yet to bring one back (Codex,
 * 26 December 2026).
 */
const LEFT_TMP = /\.\d+\.[0-9a-f]{8}\.tmp$/;

/**
 * Whether `.claude` is the person's, never to be written in: it holds Claude Code's own settings,
 * made by opening it in the folder first, and stays as it is, the vault made round it, also by an init
 * run again after a stop part way; or it is no real folder, a link come since init looked, which its
 * next look refuses.
 */
function claudesOwn(at: string): boolean {
  if (!lstatSync(at).isDirectory()) return true;
  try {
    return readdirSync(at, { withFileTypes: true }).some((e) => {
      if (LITTER.has(e.name)) return false;
      if (!e.isFile()) return true;
      if (e.name === "CLAUDE.md") return readFileSync(join(at, e.name), "utf8") !== CLAUDE_NOTE;
      return e.name.replace(LEFT_TMP, "") !== "CLAUDE.md";
    });
  } catch {
    // Closed to this account: not init's, whose own opens.
    return true;
  }
}

/**
 * A vault init began and did not finish (stopped by a crash before its marker, which is written
 * last): nothing in the folder but what init itself makes, each as init made it. The folders
 * empty, the Guidelines note as written, `.claude/` with only the note init writes there or with the
 * person's own settings, every file under `Examples/` one of the shipped examples with its bytes
 * unchanged (a changed one means the person has been there: not ours), and leftover temporary files.
 * Init then finishes it, creating only what is still absent and taking nothing away. Asked again as
 * the vault is made, since what init has made by then is also only its own.
 */
function halfMade(root: string): boolean {
  const names = readdirSync(root).filter((n) => !LITTER.has(n));
  // The list is read only when there is an `Examples/` folder to judge, so with the examples piece
  // off (or a list missing or broken) init is as it was. Unreadable: not a set init left.
  let list: ExampleFile[] = [];
  if (names.includes(EXAMPLES_FOLDER))
    try {
      list = shippedList(examplesRoot());
    } catch {
      return false;
    }
  const shipped = new Map(list.map((f) => [f.path, f.hash]));
  const folders = new Set(
    [...shipped.keys()].flatMap((p) =>
      p
        .split("/")
        .slice(0, -1)
        .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
    ),
  );
  /** Whether `rel` is named as a leftover of one of init's own files. */
  const leftOf = (rel: string, own: (of: string) => boolean) =>
    LEFT_TMP.test(rel) && own(rel.replace(LEFT_TMP, ""));
  const examplesOk = (rel: string): boolean => {
    for (const e of readdirSync(join(root, ...rel.split("/")), { withFileTypes: true })) {
      if (LITTER.has(e.name)) continue;
      const path = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!folders.has(path) || !examplesOk(path)) return false;
      } else if (!e.isFile()) return false;
      else if (
        !leftOf(path, (p) => shipped.has(p)) &&
        shipped.get(path) !== sha256(readFileSync(join(root, ...path.split("/"))))
      )
        return false;
    }
    return true;
  };
  for (const n of names) {
    const st = lstatSync(join(root, n));
    if (FOLDERS.includes(n)) {
      if (!st.isDirectory() || readdirSync(join(root, n)).some((m) => !LITTER.has(m))) return false;
    } else if (n === "AGENTS.md") {
      if (!st.isFile() || !ownAgents(readFileSync(join(root, n), "utf8"))) return false;
    } else if (n === CLAUDE_FOLDER) {
      // What is in it is init's own, or the person's, which init never writes into.
      if (!st.isDirectory()) return false;
    } else if (n === EXAMPLES_FOLDER) {
      if (!st.isDirectory() || !examplesOk(n)) return false;
    } else if (!st.isFile() || !leftOf(n, (p) => p === "AGENTS.md" || p === VAULT_MARKER))
      return false;
  }
  return true;
}

/** The vault a folder would sit inside, if any: the nearest folder above it with a vault marker. */
function enclosingVault(root: string): string | undefined {
  for (const start of new Set([resolve(root), realOrParent(root)]))
    for (let dir = dirname(start); ; dir = dirname(dir)) {
      if (isVault(dir)) return dir;
      if (dirname(dir) === dir) break;
    }
  return undefined;
}

/** Refuse a folder Pompom must not make a vault in, before anything is made. */
function checkFolder(root: string) {
  let st: ReturnType<typeof lstatSync> | undefined;
  try {
    st = lstatSync(root);
  } catch {
    return;
  }
  if (st.isSymbolicLink() && !existsSync(root))
    throw new PlainError("refused", `${root} is a link to a folder that is not there.`);
  if (!statSync(root).isDirectory())
    throw new PlainError("refused", `${root} is a file, not a folder.`);
  if (readdirSync(root).some((n) => !LITTER.has(n)) && !halfMade(root))
    throw new PlainError(
      "refused",
      `${root} is not empty. Pompom creates a vault only in an empty or new folder.`,
    );
}

/** A yes or no from the user, Enter for `fallback`; null when no one can be asked. */
async function askYes(
  shell: ShellPowers | undefined,
  question: string,
  fallback: "yes" | "no" = "yes",
): Promise<boolean | null> {
  for (let tries = 0; tries < 3; tries++) {
    const a = await shell?.ask?.(tries === 0 ? question : "Please answer yes or no.", fallback);
    if (a === null || a === undefined) return null;
    if (/^\s*y(es)?\s*$/i.test(a)) return true;
    if (/^\s*no?\s*$/i.test(a)) return false;
  }
  return false;
}

const output = z.object({
  vault: z.string(),
  /** False when it was already a vault: then nothing was changed. */
  made: z.boolean(),
  /** An existing vault recorded again as this computer's, its records having gone. */
  recorded: z.boolean().optional(),
  created: z.array(z.string()),
  isDefault: z.boolean(),
  startsAtLogin: z.boolean(),
  running: z.boolean(),
  /** On a vault set up before: the user said yes to starting Pompom, so more than words changed. */
  started: z.boolean().optional(),
  /** The address opened in the browser, signed in. */
  opened: z.string().optional(),
  /** The address, when no browser was opened. */
  address: z.string().optional(),
  /** Warnings and next steps, in plain words, in the order they apply. */
  said: z.array(z.string()),
});
type Output = z.infer<typeof output>;

export const init = defineCommand({
  name: "init",
  noNoteData: true,
  summary: "Set up Pompom: make a vault, start it at login and open it",
  input: z.object({
    path: z
      .string()
      .optional()
      .describe("Folder for the new vault (asked; ~/Notes if no one can be asked)"),
    service: z
      .boolean()
      .optional()
      .describe("Start Pompom at login (asked, yes by default; not done when no one can be asked)"),
    open: z.boolean().default(true).describe("Open the browser once Pompom runs"),
    examples: z
      .boolean()
      .optional()
      .describe(
        "Add the example notes to a new vault (yes when the examples piece is on; --no-examples leaves them out)",
      ),
  }),
  output,
  positional: ["path"],
  effects: { vault: "write", cache: "none" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: false,
  async run(ctx, input) {
    const shell = ctx.options.shell;
    const home = homedir();
    const config = readMachineConfig();
    let path = input.path;
    let asked = false;
    // Run again with no folder: the vault set up before.
    if (path === undefined && config.defaultVault && isVault(config.defaultVault))
      path = config.defaultVault;
    if (path === undefined) {
      // Under the test runner, the real ~/Pompom is never looked at, let alone adopted: a test
      // that runs init with no folder gives its own HOME first (fresh-eyes review, 4 December 2026).
      // userInfo() only under tests: an account with no entry in the user records can still run init.
      if (underTests()) refuseRealHomeInTests("home, with your notes", home, userInfo().homedir);
      const fallback = join(home, DEFAULT_FOLDER);
      const answer = await shell?.ask?.("Where should your notes go?", fallback);
      asked = answer !== null && answer !== undefined;
      path = asked ? typedPath(answer as string) : fallback;
    }
    // A folder named at the question is in the home unless it says otherwise.
    const typed = expandHome(path, home);
    const root = asked ? resolve(home, typed) : resolve(typed);
    checkNotPompoms(root, home);
    if (isVault(root)) return already(ctx, root, config, input);
    checkFolder(root);
    if (asked) ctx.progress(`Your notes will go in ${root}.`);
    const said: string[] = [];
    const synced = vaultSyncedWarning(root);
    if (synced) {
      said.push(synced);
      if (shell?.ask) {
        ctx.progress(synced);
        if ((await askYes(shell, "Keep your notes there anyway?", "no")) === false)
          throw new PlainError(
            "refused",
            "Nothing was made. Run pompom init again and choose a folder on this computer's own disk.",
          );
      }
    }

    // Starting at login, decided before anything is made, so stopping at a question changes nothing.
    const found = await loginVaults(ctx.options.service ?? {}, root);
    let service = input.service ?? null;
    if (found === null) {
      if (service) throw new PlainError("refused", NOT_HERE);
      service = false;
      said.push(`${NOT_HERE} Start Pompom with pompom serve.`);
    } else if (found.others.length > 0) {
      const other = found.others[0];
      if (service)
        throw new PlainError(
          "refused",
          `Pompom already starts at login for the vault at ${other}. One vault starts at login for now.`,
        );
      service = false;
      said.push(
        `Pompom already starts at login for the vault at ${other}, so this one does not. Start it with pompom serve --vault "${root}" --port 0.`,
      );
    } else if (service === null) {
      service = await askYes(shell, START_QUESTION);
      if (service === null) {
        service = false;
        said.push(
          "Pompom will not start automatically: there was no one to ask. pompom start sets it up.",
        );
      } else if (!service)
        said.push(notStarting(root, !config.defaultVault || !isVault(config.defaultVault)));
    }
    if (service && !shell)
      throw new PlainError("refused", "Only the pompom command can install the service.");

    // Looked at again: the questions may have waited while something was put in the folder.
    checkNotPompoms(root, home);
    if (isVault(root)) throw new PlainError("conflict", anotherInit(root));
    checkFolder(root);
    // The examples: a new vault only (never one already set up, an import or a restore, none of
    // which reach here), with the piece on and not left out. Tests and generated vaults leave them
    // out unless they ask (POMPOM_NO_EXAMPLES, set by test/setup.ts).
    // Read and checked before anything is written. A list missing or broken (a broken install)
    // leaves the examples out, said, rather than refusing the vault: the vault is init's work, the
    // examples a welcome. Nor are they written into a folder inside another vault, where they
    // would land among that vault's notes.
    let examples: ExampleFile[] | undefined;
    if (
      (ctx.options.features ?? featuresAtStart()).examples === true &&
      input.examples !== false &&
      (input.examples === true || process.env.POMPOM_NO_EXAMPLES !== "1")
    ) {
      const outer = enclosingVault(root);
      if (outer)
        said.push(
          `The example notes were left out: this folder is inside the vault at ${outer}, and they would land among its notes.`,
        );
      else
        try {
          examples = shippedList(examplesRoot());
        } catch (error) {
          // The reason is shippedList's own words, naming only Pompom's own files.
          said.push(`The example notes were left out: ${(error as Error).message}.`);
        }
    }
    const created = makeVault(root, examples);
    // Left by an init that stopped part way, and no more are added now: said, with the way out.
    if (!examples && existsSync(join(root, EXAMPLES_FOLDER)))
      said.push(
        `Some example notes from an earlier start are in ${EXAMPLES_FOLDER}/. Delete that folder if you do not want them.`,
      );
    // From here the vault is made: what fails is said, never thrown, so the rest still happens.
    const isDefault = !config.defaultVault || !isVault(config.defaultVault);
    if (isDefault)
      try {
        writeMachineConfig({ ...config, defaultVault: root });
      } catch (error) {
        said.push(
          `This computer could not remember it as the default vault (${diagnostic(error)}); give --vault "${root}" to commands.`,
        );
      }
    const out: Output = {
      vault: root,
      made: true,
      created,
      isDefault,
      startsAtLogin: false,
      running: false,
      said,
    };
    const own = ownContext(ctx, root);
    try {
      // History starts with the new vault, so the first checkpoint is the vault as Pompom made it.
      try {
        await own.catchUpHistory();
      } catch (error) {
        said.push(
          `History could not start yet (${diagnostic(error)}); Pompom starts it when it next opens the vault.`,
        );
      }
      // History needs git 2.41 or later: where it is missing or older, said with how to get it
      // (the install script says it better, for its own system, and then says so).
      try {
        const trouble = process.env.POMPOM_GIT_SAID ? undefined : await gitTrouble();
        if (trouble) said.push(trouble);
      } catch {
        // Only a note: the vault is made either way.
      }
      // The vault is made by now: a disk lost in this moment means no first-time extras, never a failure.
      let first = false;
      try {
        first = !config.defaultVault && noEarlierUse(root);
      } catch {
        // As above.
      }
      if (service && shell) await startAndOpen(own, shell, input.open, out, first);
      // Started by hand later, its server needs the same record, or it waits on a locked keyring.
      else if (first && shell) await recordNewComputer(own, out);
      if (first && (!service || out.running)) shell?.firstNotebook?.();
      // Offered once, on a new vault: moving in from where the notes are now.
      said.push("Notes in Obsidian or Notion? Import a copy from Settings, or with pompom import.");
      return out;
    } finally {
      own.close();
    }
  },
  format: (o) =>
    [
      o.made ? `Your notebook is ready in ${o.vault}.` : `Pompom is already set up at ${o.vault}.`,
      o.recorded
        ? "It is the vault Pompom opens on this computer again."
        : !o.made && o.isDefault
          ? "It is the default vault on this computer."
          : "",
      o.startsAtLogin
        ? o.running
          ? "Pompom is running, and starts automatically whenever you turn on your computer."
          : "Pompom starts automatically whenever you turn on your computer."
        : !o.made && o.running
          ? "Pompom is running."
          : "",
      o.opened ? `Opened Pompom in your browser, at ${o.opened}. Bookmark it to come back.` : "",
      o.address ? `Pompom is at ${o.address}` : "",
      ...o.said,
      o.made || o.recorded || o.started ? "" : "Nothing was changed.",
    ]
      .filter(Boolean)
      .join("\n"),
});

/** Starting at login, asked of a new vault and of one set up before that nothing starts. */
const START_QUESTION =
  "Start Pompom automatically whenever you turn on your computer? It runs quietly in the background, so it is always ready in your browser. Yes is recommended.";
/** A command for this vault: named unless it is the one Pompom opens by itself. */
const forVault = (command: string, root: string, isDefault: boolean) =>
  isDefault ? command : `${command} --vault "${root}"`;
const notStarting = (root: string, isDefault: boolean) =>
  `Pompom will not start automatically. To use it, run ${forVault("pompom serve", root, isDefault)} and keep that window open.`;
const startsIt = (root: string, isDefault: boolean) =>
  `${forVault("pompom start", root, isDefault)} starts it, now and whenever you turn on your computer.`;

/**
 * This command's context on the vault at `root`. The options' getters kept, not read now: Open's
 * parts are there only once the service install has built the app (macapp/open.ts withOpenParts).
 */
function ownContext(ctx: Context, root: string): Context {
  return new Context(
    Object.defineProperties(
      {},
      {
        ...Object.getOwnPropertyDescriptors(ctx.options),
        vault: { value: root, enumerable: true, writable: true, configurable: true },
      },
    ) as typeof ctx.options,
  );
}

/**
 * A computer whose keyring cannot be asked (none running, or locked) cannot tell the server whether
 * Pompom ever moved to HTTPS, and the server then waits and never opens. Setting up a first vault
 * is the user at the terminal saying nothing has moved: recorded as `doctor --fix` does, and
 * refused the same way when a file or the certificates' folder says it may have (so a user who
 * moved still waits for the keyring), and done only when no Pompom ran here before (a lost file and
 * folder could hide a move whose key is in a locked keyring). Linux's keyring errors only; the Mac's
 * keychain failures are read as not answering and still wait. The server never does this on its own (docs/https-plan.md).
 */
async function recordNewComputer(own: Context, out: Output) {
  try {
    // A store that answers and holds no key records `plain` itself, as the server does; this
    // process may reach a keyring the server's (background) one cannot.
    const found = await readHttps(machineDir(), own.keychain(), { record: true });
    if (
      found.state !== "unknown" ||
      (found.unavailable !== "none" && found.unavailable !== "locked")
    )
      return;
    if (await recordNoKeyring(machineDir()))
      out.said.push(
        "Your keyring is not available, so Pompom recorded that it has not moved to HTTPS on this computer, and serves plain HTTP. When a keyring runs, pompom doctor --fix moves it to HTTPS.",
      );
  } catch {
    // Only a convenience: the server still waits, and pompom doctor says what to do.
  }
}

/**
 * Install the login service, wait for Pompom to run, and open it in the browser, signed in, or say
 * its address when no browser here would reach the user. The vault is made by now, so a failure
 * is said, never thrown.
 */
async function startAndOpen(
  own: Context,
  shell: ShellPowers,
  open: boolean,
  out: Output,
  /** No Pompom ran here before: its move to HTTPS is said plainly (move.ts). */
  firstSetup: boolean,
) {
  let log: string;
  if (firstSetup) await recordNewComputer(own, out);
  try {
    const status = await installFor(own, shell);
    out.said.push(...status.cleared.map(clearedLine), ...status.said);
    out.startsAtLogin = status.installed;
    log = status.log;
    // Not seen serving: still starting on a busy computer, waiting for its HTTPS key, or stopped
    // while starting; said as such, never as a failure to send on.
    if (status.serving === false) {
      out.running = false;
      out.said.push(
        `${status.keyWait ? (status.storeWait ? STORE_WAIT : KEY_WAIT) : status.starting ? STILL_STARTING : STOPPED_STARTING} If it does not start, run pompom doctor to see why. Its log: ${status.log}`,
      );
      return;
    }
  } catch (error) {
    out.said.push(
      `${out.made ? "The vault is made, but " : ""}Pompom could not be set to start at login: ${(error as Error).message}`,
    );
    return;
  }
  let record = await runningServer(own);
  out.running = record !== undefined;
  if (!record)
    out.said.push(
      `Pompom has not started yet. Try pompom open in a minute; if it still does not open, run pompom doctor to see why. Its log: ${log}`,
    );
  else if (!platform().hasDesktop(process.env)) {
    out.address = record.url ?? `http://127.0.0.1:${record.port}`;
    out.said.push("To open Pompom in a browser, run pompom open at this computer's own screen.");
  } else if (!open) out.said.push("Run pompom open to open it in the browser.");
  else {
    try {
      record = await movedFirst(own, record, firstSetup);
      // The server opens the browser with a one-time link, which never comes back here.
      const opened = await openSignedIn(record, undefined, own.options.spawnBrowser);
      out.opened = opened.address ?? record.url ?? `http://127.0.0.1:${record.port}`;
    } catch (error) {
      out.said.push(`${(error as Error).message} Then run pompom open.`);
    }
  }
}

const NOT_HERE = "Starting at login is not ready on this system yet.";

/**
 * Make the vault's folders, its guidelines note, Claude Code's note, the examples when asked, and its
 * marker, last, so a vault stopped part way is not yet a vault: init run again finishes it (`halfMade`), creating
 * only what is still absent and never replacing a file. Returns what was made.
 */
function makeVault(root: string, examples: ExampleFile[] | undefined): string[] {
  // A folder Pompom makes opens only for this account, which closes everything in it, Private/ and the
  // history included, to others on the computer (security card S4). The folders above it are made as
  // usual, and a folder already there keeps the rights the user gave it. On Windows the mode says
  // nothing: the folder takes its parent's rights.
  const make = () => {
    try {
      mkdirSync(root, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  };
  // The folders above it only when they are missing: asking Windows to make a drive's own top folder
  // is refused, so `D:\Notes` would never be made (Claude's review, 12 December 2026).
  try {
    make();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    mkdirSync(dirname(root), { recursive: true });
    make();
  }
  // Looked at again: the folder was judged before the questions, and a sync or another app may have
  // put something in it since. Then nothing is made, and nothing taken away.
  const changed = () =>
    new PlainError(
      "conflict",
      existsSync(join(root, VAULT_MARKER))
        ? anotherInit(root)
        : `Something else was put in ${root} while Pompom was setting it up, so the vault was not made. Look in the folder, then run pompom init again.`,
    );
  if (!halfMade(root)) throw changed();
  const created: string[] = [];
  for (const f of FOLDERS) {
    // Never through a link that came since: what is written there would land outside the vault.
    if (!realFolders(root, [f])) throw changed();
    created.push(`${f}/`);
  }
  if (createOnly(join(root, "AGENTS.md"), agentsText(noteId()))) created.push("AGENTS.md");
  // Claude Code reads AGENTS.md only when it finds no CLAUDE.md there or above, so a new vault has
  // one that says only to read the Guidelines. In a hidden folder, where Claude Code also looks: not
  // a note, so never in Files, search or the index (12 and 13 December 2026).
  if (!realFolders(root, [CLAUDE_FOLDER])) throw changed();
  // One already there with something of the user's in it stays as it is: nothing is written into it.
  try {
    const at = join(root, CLAUDE_FOLDER);
    if (!claudesOwn(at) && createOnly(join(at, "CLAUDE.md"), CLAUDE_NOTE))
      created.push(`${CLAUDE_FOLDER}/CLAUDE.md`);
  } catch {
    // Only a pointer for one tool: never a notebook left half made for it.
  }
  // Looked at again before the examples and before the marker: another init may have finished here
  // without the examples, or a git repository or a note of the person's have come, which must never
  // be taken for the vault's own. What comes after a look, while the examples or the marker are being
  // written, is not seen.
  if (examples) {
    if (!halfMade(root)) throw changed();
    const written = writeExamples(root, examplesRoot(), examples);
    if (written === undefined) throw changed();
    if (written.length > 0) created.push(`${EXAMPLES_FOLDER}/`);
  }
  if (!halfMade(root)) throw changed();
  const marked = createOnly(join(root, VAULT_MARKER), markerText(vaultId()));
  // Two of them at once, in two terminals: the one that marks it carries on, the other stops here.
  if (!marked) throw new PlainError("conflict", anotherInit(root));
  created.push(VAULT_MARKER);
  return created;
}

/**
 * Run again on a vault: say what is set up, and change nothing unasked. Where nothing runs or starts
 * Pompom (removed and installed again, so its records and login service went while the notes
 * stayed), the user is asked as on a new vault, and a yes starts and opens it: the install line
 * run again left a browser that "refused to connect" (seen on a PC, 13 December 2026).
 */
async function already(
  ctx: Context,
  root: string,
  config: MachineConfig,
  input: { service?: boolean | undefined; open: boolean },
): Promise<Output> {
  const { service } = input;
  const said: string[] = [];
  const synced = vaultSyncedWarning(root);
  if (synced) said.push(synced);
  // A vault whose computer's records went (Pompom's folder deleted at an uninstall, then installed
  // again): it becomes this computer's vault again, or pompom open would find none (the Windows 11 test machine).
  // Only when none is recorded, read again under the settings' lock: one recorded but not there
  // now (a disk unplugged) is never replaced, nor one another init recorded meanwhile (Codex).
  let recorded = false;
  const now = changeMachineConfig((c) => {
    if (c.defaultVault) return c;
    recorded = true;
    return { ...c, defaultVault: root };
  });
  const isDefault = now.defaultVault === root;
  let startsAtLogin = false;
  let serviceRunning = false;
  try {
    const s = await platform().service.status({ vault: root, ...(ctx.options.service ?? {}) });
    startsAtLogin = s.installed;
    serviceRunning = s.running;
  } catch {
    // Not on this system yet, or the folder cannot be read: said as not starting at login.
  }
  let running = serviceRunning;
  try {
    // The vault's real path as the server names its cache (on Windows, the disk's own spelling).
    running ||= recordedServer(cachePathFor(vaultRootOf(root), ctx.options)) !== undefined;
  } catch {
    // As above.
  }
  if (service !== undefined && service !== startsAtLogin)
    said.push(`--${service ? "" : "no-"}service changes nothing on a vault already set up.`);
  const out: Output = {
    vault: root,
    made: false,
    created: [],
    ...(recorded ? { recorded } : {}),
    isDefault,
    startsAtLogin,
    running,
    said,
  };
  if (running || startsAtLogin) {
    if (!startsAtLogin) said.push(startsIt(root, isDefault));
    else if (!running) said.push("It is not running now: pompom start starts it.");
    said.push("pompom open opens it in the browser.");
    return out;
  }
  const shell = ctx.options.shell;
  const found = await loginVaults(ctx.options.service ?? {}, root);
  const other = found?.others[0];
  if (found === null) said.push(`${forVault("pompom serve", root, isDefault)} starts it.`);
  else if (other !== undefined)
    said.push(
      `Pompom already starts at login for the vault at ${other}, so this one does not. Start it with pompom serve --vault "${root}" --port 0.`,
    );
  else {
    const yes = service === undefined ? await askYes(shell, START_QUESTION) : null;
    if (yes && shell) {
      out.started = true;
      const own = ownContext(ctx, root);
      try {
        // Never a first setup: Pompom ran for this vault before, so an address may have moved.
        await startAndOpen(own, shell, input.open, out, false);
      } finally {
        own.close();
      }
    } else if (yes === false || service === false) said.push(notStarting(root, isDefault));
    else said.push(startsIt(root, isDefault));
  }
  return out;
}
