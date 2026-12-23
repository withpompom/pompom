import { randomBytes } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { gitTrouble } from "../history/git.ts";
import { readHttps, recordNoKeyring } from "../https/state.ts";
import { linuxDefaultAppsHere, openParts } from "../macapp/open.ts";
import {
  type DefaultApps,
  readDefaultApp,
  recordAsked,
  setDefaultApp,
} from "../opened/default-app.ts";
import { refreshLinuxDesktop, refreshWindowsHere } from "../platform/desktop-now.ts";
import {
  hereOf,
  NO_WINDOWS_SETTINGS,
  namesFor,
  openingWindowsSettings,
} from "../platform/names.ts";
import { platform } from "../platform/platform.ts";
import { refuseRealHomeInTests, underTests } from "../platform/test-guard.ts";
import { diagnostic } from "../privacy/diagnostic.ts";
import { cachePathFor, vaultSyncedWarning } from "../search/cache.ts";
import { inside, realOrParent } from "../vault/paths.ts";
import { noteId, vaultId } from "../vault/settings.ts";
import { vaultRootOf } from "../vault/vault.ts";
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
  KEY_WAIT,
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

/**
 * Write a new file, never replacing one: the text goes to a temporary file first, then a hard link
 * puts it in place, which fails if anything appeared at that path in the meantime.
 */
function createFile(path: string, text: string) {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { flag: "wx" });
  try {
    linkSync(tmp, path);
  } finally {
    unlinkSync(tmp);
  }
}

/** Where the vault goes unless the user says: Notes in the home, never Documents (often synced). */
const DEFAULT_FOLDER = "Notes";

const isVault = (dir: string) => existsSync(join(dir, VAULT_MARKER));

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
  if (readdirSync(root).some((n) => !LITTER.has(n)))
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

    const created = makeVault(root);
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
      // History needs git 2.41 or later: where it is missing or older, said with how to get it.
      try {
        const trouble = await gitTrouble();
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
        `${status.keyWait ? KEY_WAIT : status.starting ? STILL_STARTING : STOPPED_STARTING} If it does not start, run pompom doctor to see why. Its log: ${status.log}`,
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
  if (record) await askDefaultApp(own, shell, out);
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

/**
 * The first question (docs/markdown-reader-step3-plan.md, "The first question"): once Pompom runs
 * and can be the default app, asked once whether Pompom opens Markdown files on a double-click.
 * Return alone means no: Pompom never makes itself the default unasked. The answer is recorded so
 * it is never asked again; with no one at the terminal nothing is asked or recorded. On Linux and
 * Windows (step 4, parts 4 and 5) only at the computer's own screen, never over SSH, where no file
 * manager is double-clicked; on Windows a yes opens Settings, where alone the choice is made.
 */
async function askDefaultApp(own: Context, shell: ShellPowers, out: Output) {
  const system = platform().system;
  if (!shell.ask) return;
  if (system !== "darwin" && !platform().hasDesktop(process.env)) return;
  if ((own.options.features ?? featuresAtStart())["opened-files"] !== true) return;
  if (readDefaultApp().asked) return;
  const apps =
    own.options.defaultApps ??
    (system === "linux" ? await linuxApps() : system === "win32" ? await windowsApps() : undefined);
  if (!apps) return;
  const names = namesFor(hereOf(system));
  const yes = await askYes(
    shell,
    `Open Markdown files with Pompom when you double-click them in ${names.fileManager}?`,
    "no",
  );
  if (yes === null) return;
  recordAsked();
  if (!yes) return;
  if (apps.settings) {
    const asked = await apps.settings();
    out.said.push(
      `${asked ? openingWindowsSettings("Pompom") : NO_WINDOWS_SETTINGS} Pompom's own Settings, under Markdown files, can open it again.`,
    );
    return;
  }
  try {
    const r = await setDefaultApp(apps);
    out.said.push(
      r.failed.length === 0
        ? `Pompom now opens Markdown files from ${names.fileManager}. Settings, under Markdown files, puts back the app before.`
        : system === "darwin"
          ? "macOS did not make Pompom the app for every Markdown file. Settings, under Markdown files, can try again."
          : "Pompom could not be made the app for every Markdown file. Settings, under Markdown files, can try again.",
    );
  } catch (error) {
    out.said.push(
      `Pompom could not be made the app for Markdown files (${diagnostic(error)}). Settings, under Markdown files, can try again.`,
    );
  }
}

/** Windows' default app for the first question, its launcher and file type written first. */
async function windowsApps(): Promise<DefaultApps | undefined> {
  if (process.env.VITEST) return undefined;
  await refreshWindowsHere();
  return openParts().defaultApps;
}

/**
 * Linux's default app for the first question: the server writes Pompom's desktop entry as it
 * starts, but not before init asks, so it is written here first where it is missing (the same
 * writer, atomic, only where absent or Pompom's own; nothing in a development copy).
 */
async function linuxApps(): Promise<DefaultApps | undefined> {
  if (process.env.VITEST) return undefined;
  const found = linuxDefaultAppsHere();
  if (found) return found;
  await refreshLinuxDesktop();
  return linuxDefaultAppsHere();
}

const NOT_HERE = "Starting at login is not ready on this system yet.";

/** Make the vault's folders, its guidelines note and its marker. Returns what was made. */
function makeVault(root: string): string[] {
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
  const created: string[] = [];
  for (const f of FOLDERS) {
    mkdirSync(join(root, f));
    created.push(`${f}/`);
  }
  createFile(
    join(root, "AGENTS.md"),
    `---\nid: ${noteId()}\ncreated_by: pompom\n---\n\n${GUIDELINES}`,
  );
  created.push("AGENTS.md");
  // Claude Code reads AGENTS.md only when it finds no CLAUDE.md there or above, so a new vault has
  // one that says only to read the Guidelines. In a hidden folder, where Claude Code also looks: not
  // a note, so never in Files, search or the index (12 and 13 December 2026).
  mkdirSync(join(root, ".claude"));
  createFile(join(root, ".claude", "CLAUDE.md"), "@../AGENTS.md\n");
  created.push(".claude/CLAUDE.md");
  createFile(
    join(root, VAULT_MARKER),
    `# Pompom vault settings. This file marks the folder as a Pompom vault.\nversion: 1\n# This vault's id, so backups find their vault wherever it moves. Do not change it.\nid: ${vaultId()}\n`,
  );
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
