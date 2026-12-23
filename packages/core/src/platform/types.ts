// What Pompom needs from the system it runs on (release plan, section 4). Everything in core and the
// server that differs between macOS, Linux and Windows goes through one `Platform`; nothing else asks
// which system it is on. Each system is one file beside this one.

import { CommandError } from "../commands/registry.ts";
import type { Keepers, RunKey, ServerControl } from "../service/windows-run.ts";
import type { BrowserFound } from "./browsers.ts";
import type { TrustStore } from "./trust.ts";

/** The systems Pompom knows, by Node's own names for them. */
export type SystemName = "darwin" | "linux" | "win32";

/** What an import asks the system's own dialog for: a folder, a .zip, or a file of the kinds named. */
export type SourceChoice =
  | { kind: "folder" | "zip"; prompt: string }
  | { kind: "file"; prompt: string; label: string; extensions: string[] };

/** A Markdown file or a folder to open, chosen in the system's own dialog off a Mac. */
export interface MarkdownChoice {
  kind: "file" | "folder";
  /** Where the dialog starts; the home folder without it. */
  at?: string;
  /** The dialog's title, Pompom's own fixed words with any name made plain. */
  message: string;
}

/** No file dialog can be shown here: no program for it, no screen, or reached over SSH. */
export class NoDialog extends Error {
  override name = "NoDialog";
}

/** Where secrets are kept (rule 10). A secret is always passed by input or a library call, never in a program's arguments. */
export interface SecretStore {
  /** A secret as text, or null when there is none of that name. */
  get(account: string): Promise<string | null>;
  /** A secret's bytes, or null. */
  getBytes(account: string): Promise<Buffer | null>;
  /**
   * What the store itself keeps under this name, with nothing filled in from elsewhere: null only
   * when the store answered that it holds none. Throws when there is no store to ask (Linux with no
   * keyring, D16), or it is locked or did not answer. Left out where `get` already says so (the
   * Mac's Keychain, Windows' Credential Manager).
   */
  lookup?(account: string): Promise<string | null>;
  /** Store a secret, replacing one of the same name. */
  set(account: string, secret: string | Uint8Array): Promise<void>;
  /** Remove a secret; true if there was one. */
  delete(account: string): Promise<boolean>;
  /**
   * Whether a store is running, where one may not be (Linux), whether it can keep anything, and
   * whether it is locked; and whether a provider key came from the environment for this run
   * (D16). Left out where the store is always there.
   */
  state?(): Promise<{
    running: boolean;
    canKeep: boolean;
    locked: boolean;
    providerKeyFromEnvironment: boolean;
  }>;
}

/**
 * Which vault a login service serves, and stand-ins for the system's own parts in tests. Each
 * system adds the stand-ins it needs, as the Mac's below.
 */
export interface ServiceOptions {
  /** The vault the service serves. */
  vault: string;
  /** macOS: where launch agents live; the user's own unless a test gives another. */
  agentsDir?: string;
  /** macOS: the launchctl program; tests give a stand-in. */
  launchctl?: string;
  /** macOS: the user whose session the agent runs in. */
  uid?: number;
  /** Linux: where systemd user units live; the user's own unless a test gives another. */
  unitsDir?: string;
  /** Linux: the systemctl program; tests give a stand-in. */
  systemctl?: string;
  /** Linux: where the kernel's /proc is; tests give a stand-in. */
  procDir?: string;
  /** Windows: the user's Run key; tests give one in memory. */
  runKey?: RunKey;
  /** Windows: the wscript program; tests give a stand-in. */
  wscript?: string;
  /** Windows: the vault's running server and how to stop it; tests give a stand-in. */
  serverControl?: ServerControl;
  /** Windows: the keepers running, and ending them; tests give a stand-in. */
  keepers?: Keepers;
}

export interface ServiceStatus {
  label: string;
  /** The service's definition (on a Mac, the launch agent's property list file; on Linux, the service unit). */
  definition: string;
  installed: boolean;
  running: boolean;
  pid?: number;
  log: string;
  /** Whether the system holds Pompom's port for the service. */
  holdsPort?: boolean;
  /** Whether the program the service starts is still there (false once Pompom is removed). */
  programFound?: boolean;
  /** Windows: whether the Run value starts this service's own keeper, as installed. */
  pointsHere?: boolean;
  /**
   * Windows: nothing recorded, and Windows could not say whether the keeper's server runs (a busy
   * computer): `running` is false, but it may be starting, so it is never taken as stopped.
   */
  unsure?: true;
}

/** Starting Pompom at login and keeping it running. */
export interface LoginService {
  status(o: ServiceOptions): Promise<ServiceStatus>;
  /**
   * Install and start it; installing again replaces it, so there is never more than one. With a
   * port, the system holds that port on both loopbacks for as long as the service is installed,
   * and hands them to the program.
   */
  install(
    o: ServiceOptions & { program: string[]; env?: Record<string, string>; port?: number },
  ): Promise<ServiceStatus>;
  /** Stop and remove it; true if there was one. */
  remove(o: ServiceOptions): Promise<boolean>;
  /** Start it now if it is installed and not running; true if it was asked to start. */
  start(o: ServiceOptions): Promise<boolean>;
  /** Restart it in place, keeping the port held; true if it was installed and restarted. */
  restart(o: ServiceOptions): Promise<boolean>;
  /** The vaults whose services are installed for this person, any vault given or not. */
  vaults(o: Omit<ServiceOptions, "vault">): Promise<string[]>;
  /** Write this vault's keeper again if the one there is from an older version; true if it was. */
  refreshKeeper?(o: ServiceOptions): boolean;
  /** The port the vault's installed service definition names, or null when none is installed. */
  definedPort?(o: ServiceOptions): Promise<number | null>;
  /** The program the installed service definition starts first, or null when none is installed. */
  definedProgram?(o: ServiceOptions): Promise<string | null>;
}

/** A folder under the home that a sync service keeps. */
export interface SyncedFolder {
  /** Relative to the home. A folder named so and then a space counts too ("OneDrive - Work"). */
  folder: string;
  /** Who keeps it, in words people know. */
  by: string;
  /** When it is kept only while a setting is on, that setting. */
  when?: string;
}

/** The apps Settings connects. Antigravity took Gemini CLI's place (24 November 2026). */
export type ConnectedApp = "claude-desktop" | "codex" | "antigravity";
/** An app a client was connected for: also Gemini CLI, whose connections made before may remain. */
export type ClientApp = ConnectedApp | "gemini-cli";

export interface Platform {
  /** The named app's own settings; null where it has no desktop app. */
  appSettings(app: ConnectedApp, home: string, env: NodeJS.ProcessEnv): string | null;
  /** Stable installed command for app connections, never the development checkout. */
  installedMcpCommand(home: string, env: NodeJS.ProcessEnv): string[];
  readonly system: SystemName;
  /**
   * Pompom's folder for this machine (settings of this machine, logs, the server's socket, locks,
   * caches under `vaults/`, grants under `grants/`), for the account whose home is given. `env` is
   * the environment to read, so callers that must not follow variables pass an empty one.
   */
  machineDir(home: string, env: NodeJS.ProcessEnv): string;
  /**
   * Where the CLI reaches a vault's server: a socket only this user can open, or, where the CLI
   * comes in over loopback, the owner-only file naming the port and the key for the proofs. `key`
   * is a hex name.
   */
  socketPath(machineDir: string, key: string): string;
  /**
   * Whether the CLI reaches the server over a loopback port with proofs both ways (Windows, where
   * a named pipe could be made first by another account and would let it act as the CLI), rather
   * than through a socket in an owner-only folder (docs/windows-build.md).
   */
  cliOverLoopback: boolean;
  /** Folders under the home that a sync service keeps, for warnings. */
  syncedFolders(): SyncedFolder[];
  /** Whether a browser opened here reaches the user: not over SSH, not on a machine with no screen. */
  hasDesktop(env: NodeJS.ProcessEnv): boolean;
  /**
   * The secrets store: the user's own, unless `forTests` names another (a keychain file on a
   * Mac). `background` (the server) never shows a prompt to unlock it, where that could happen.
   */
  secrets(forTests?: string, o?: { background?: boolean }): SecretStore;
  /** What the secrets store is called here, as a person knows it: "the Keychain", "the keyring". */
  secretsName: string;
  /** Starting at login. */
  service: LoginService;
  /** This user's trust in Pompom's own authority, for HTTPS (docs/https-plan.md); from the terminal only. */
  trust: TrustStore;
  /**
   * Installed, the command a login service names to start this Pompom again through its stable
   * path, from the bundle's own Node; null where the path the command was started by serves
   * (a Mac's and Linux's `bin/pompom`). On Windows, the install's `current` folder.
   */
  stableCommand(execPath: string): string[] | null;
  /** The program and arguments that show a file or folder in the system's file manager. */
  reveal(real: string, isDir: boolean): [string, string[]];
  /**
   * The program and arguments that open a local page in a browser: the one named, or else the
   * browser this computer opens web addresses in (on a Mac, asked of the system, since the app
   * that opens .html files can be another).
   */
  open(file: string, browser?: BrowserFound): [string, string[]];
  /** The browsers on this computer that `pompom open --in` can name. */
  browsers(): BrowserFound[];
  /**
   * Ask the user at this computer to choose a notebook to move in, in the system's own dialog: a
   * folder, or a zip file (a Notion export). The path chosen, or null if they cancelled. Opened by
   * the server, since a browser's file picker never gives a path.
   */
  chooseSource(o: SourceChoice): Promise<string | null>;
  /**
   * Off a Mac, say what went wrong in the system's own error dialog, for a launch from the file
   * manager that has no terminal (docs/markdown-reader-step4-plan.md, part 2). The text is made
   * plain first. False when no dialog could be shown here (no program for it, or no screen). A Mac
   * has none: Finder's launches go through the Open app, which tells Pompom's tab.
   */
  showError?(text: string): Promise<boolean>;
  /**
   * Off a Mac, the system's own file dialog for a Markdown file or a folder, for the user's own act
   * (Cmd-O, the command bar, a dropped file): the full path chosen, or undefined if cancelled.
   * Throws NoDialog where none can be shown. A Mac's panel is Open's (opened/choose.ts).
   */
  chooseMarkdown?(o: MarkdownChoice): Promise<string | undefined>;
  /**
   * Who else an access list lets into a file or folder beyond its mode, or null for no one. On a Mac
   * an access list can let others in whatever the mode says; on Linux a mode of 0700 closes one.
   */
  othersAllowed(path: string): string | null;
  /**
   * Windows only: read the access lists of many files and folders together, so that `othersAllowed`
   * asked of each has its answer ready. Decides nothing; a list it could not read, or whose file
   * changed meanwhile, is left for `othersAllowed` to read on its own.
   */
  readAccessLists?(paths: readonly string[]): void;
  /**
   * Who else an access list lets change a folder's entries (add, remove, rename or replace them,
   * or change the folder's own access), or null. Asked of the folders above Pompom's own, where
   * someone else reading or listing does no harm but changing could swap in a link.
   */
  othersMayChange(path: string): string | null;
  /**
   * Whether the vault is watched one folder at a time by Pompom itself, rather than by Node's
   * recursive watching. On Linux, Node's takes an inotify watch for every file as well as every
   * folder, which a large vault runs past the system's limit with (docs/linux-build.md).
   */
  watchEachFolder: boolean;
  /**
   * Whether a new recursive watch reports nothing for its first moments, so each start proves
   * itself live with a probe file before the vault is checked again (docs/watcher-start-plan.md).
   * FSEvents on macOS does; Windows is to be measured first.
   */
  watchStartsDeaf: boolean;
  /**
   * Whether a folder's own "change" event usually says nothing about what is in it. Windows sends
   * one when something in the folder is only read, so a full check, which reads everything, hears
   * one for every folder. (It also sends one when a folder's access changes, which does matter.)
   */
  folderChangeIsNoise: boolean;
  /** Whether files carry an executable bit (not on Windows, where history keeps the mode it has). */
  executableBits: boolean;
  /**
   * Whether a folder can be flushed so a rename in it survives a power cut. Windows cannot open a
   * folder to flush it; NTFS journals its names itself, so there a rename is taken as made.
   */
  flushesFolders: boolean;
  /**
   * The errors a rename or replace meets while another program holds the file open, which pass
   * once it lets go (Windows: an antivirus scan, the search indexer, an editor). Empty where a
   * file being open never stops a rename.
   */
  heldCodes: readonly string[];
  /** The most watches the system allows this user (inotify's `max_user_watches`), or null where none applies. */
  watchLimit(): number | null;
  /** A notification with a title and text, shown without a shell; what is shown has passed the boundary. */
  notify(title: string, body: string): Promise<void>;
  git: {
    /** The git program, found the system's way; never taken from a variable. */
    program(): string;
    /** A file that reads as empty, for git settings that must name one. */
    nullFile: string;
    /**
     * An empty file and an empty folder in the cache instead of `nullFile` (Windows: git joins a
     * hook's name onto `core.hooksPath`, and Git for Windows would read `/dev/null/<hook>` as a
     * folder on the current drive, which other accounts can make).
     */
    nullInCache: boolean;
    /** The variables git needs on this system beyond Pompom's own, given after them. */
    env(): Record<string, string>;
    /** The one command that installs a recent enough git, in plain words, or null. */
    install: string | null;
    /** Settings that differ on this system, given after Pompom's own so they win. */
    settings: string[];
  };
}

/** Thrown for what a system's side has not been built for yet. */
export class NotOnThisSystem extends CommandError {
  constructor(what: string, system: SystemName) {
    super("failed", `${what} is not available on ${systemTitle(system)} yet.`);
  }
}

/**
 * A restart in place was asked, but no new server proved itself serving HTTPS in time (Windows,
 * docs/windows-https-plan.md section 3). Its message says what to do.
 */
export class NotBack extends CommandError {
  constructor(seconds: number) {
    super(
      "failed",
      `Pompom did not start again on HTTPS within ${seconds} seconds. Run pompom open again in a minute; if it still does not open, pompom doctor says why.`,
    );
  }
}

/** Whether this terminal is reached over SSH, where a browser opened would open on the far side. */
export function overSsh(env: NodeJS.ProcessEnv): boolean {
  return !!(env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY);
}

/** A secrets store for a system whose side has none yet: made freely, every call refused. */
export function unavailableSecrets(system: SystemName): SecretStore {
  const no = () => Promise.reject(new NotOnThisSystem("Keeping secrets", system));
  return { get: no, getBytes: no, set: no, delete: no };
}

export function systemTitle(system: SystemName): string {
  return system === "darwin" ? "macOS" : system === "win32" ? "Windows" : "Linux";
}
