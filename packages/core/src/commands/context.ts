import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { CaptureStatus } from "../capture/screen/helper.ts";
import type { HeldKey } from "../capture/screen/key.ts";
import type { Piece } from "../features.ts";
import { VaultHistory } from "../history/history.ts";
import type { SetupWindow } from "../https/setup.ts";
import type { HttpsOptions } from "../https/terminal.ts";
import type { MeaningService } from "../meaning/service.ts";
import type { AskProgress } from "../models/ask.ts";
import type { ModelTransport } from "../models/call.ts";
import type { Chooser, PanelLimits } from "../opened/choose.ts";
import type { DefaultApps } from "../opened/default-app.ts";
import type { OnThisMac, PageLimits } from "../opened/find.ts";
import type { Show, Tell } from "../opened/show.ts";
import type { BrowserFound } from "../platform/browsers.ts";
import type { Spawner } from "../platform/open-sign-in.ts";
import { platform } from "../platform/platform.ts";
import type { SecretStore, ServiceOptions } from "../platform/types.ts";
import type { MakeEmbedder, RelatedService } from "../related/service.ts";
import { type CacheOptions, cacheDirFor, claimCache } from "../search/cache.ts";
import { SearchIndex } from "../search/store.ts";
import type { PortParts } from "../service/port.ts";
import type { NeedsAnswer } from "../settings/waiting.ts";
import { PhraseHolder } from "../spell/phrase-context.ts";
import { readSettings } from "../vault/settings.ts";
import { Vault } from "../vault/vault.ts";
import { VaultLock } from "../write/lock.ts";
import { VaultWriter } from "../write/writer.ts";
import { readMachineConfig } from "./config.ts";
import { type Attachment, type Client, CommandError } from "./registry.ts";
import { recordedServer } from "./server-file.ts";

/** The Dock app's window copy, as `pompom doctor` reports it (dock-steps4-6-plan 6.3). */
export interface DockAppState {
  /** Off: the window is not built or its gate not passed, so no copy is started. */
  copy: "running" | "quit" | "stopped" | "retiring" | "gaveUp" | "starting" | "off";
  /** A privacy change to its menu not yet answered by the copy (5.4). */
  menuPending: boolean;
}

/** The file that marks a folder as a Pompom vault, and will hold the vault's settings. */
export const VAULT_MARKER = "pompom.yaml";

export interface ContextOptions extends CacheOptions {
  /** The server keeps Needs you between changes; absent in a headless command. */
  needs?: (ctx: Context) => Promise<NeedsAnswer>;
  /** Vault folder given on the command line. */
  vault?: string;
  /** Where to start looking upward for a vault. */
  cwd?: string;
  /** The time "now" means, in ms, so tests repeat exactly. */
  now?: number;
  /** The preview's pieces this process runs with (features.ts); by default as they were at start. */
  features?: Record<Piece, boolean>;
  /** Progress messages for people; the CLI sends them to stderr. */
  progress?: (message: string) => void;
  /** An index that is already open and kept current elsewhere, as the server's is. Not closed here. */
  index?: SearchIndex;
  /** What only a shell can do, such as starting the server. The CLI supplies it. */
  shell?: ShellPowers;
  /** A writer that already holds the vault lock, as the server's does. Not closed here. */
  writer?: VaultWriter;
  /** Who is asking. The CLI in its own process when not set. */
  client?: Client;
  /** Aborted when the one asking has gone, as the server hears when a tab cancels a request. */
  signal?: AbortSignal;
  /** An outside client (step 14): the id the server found from its token, nothing it said. */
  guest?: { id: string };
  /**
   * The files among these that a tab of Pompom's has unsaved typing in, as the server hears from
   * its tabs: a write that must not interrupt writing waits for them. A terminal alone has none.
   */
  typingIn?: (paths: string[]) => string[];
  /**
   * The server's capture checker: a capture to check soon, beside the server's work. Without it the
   * command checks in its own process before answering (docs/capture-step2-plan.md part B).
   */
  checkCapture?: (id: string) => void;
  /**
   * The server's Pompom Capture (docs/capture-step5-plan.md, C.2), for `capture key`: the key held
   * again when it changes, and what Capture says of itself. Only on a Mac, for the terminal and
   * Pompom's own pages; without it the key is only written, for the server's next start.
   */
  screenCapture?: {
    setKey: (key: HeldKey | null) => Promise<boolean>;
    status: () => Promise<CaptureStatus | undefined>;
  };
  /**
   * The server's PDF text job (docs/capture-step4-1b-plan.md, section 3): how far it has got, and
   * Read again. Without it, the commands look at the index and the store themselves.
   */
  pdfJob?: {
    progress: () => { left: number; privateLeft: number } | undefined;
    readAgain: (path?: string) => Promise<boolean>;
  };
  /** Wait until the index has taken in every change seen so far, as the server's can. */
  settle?: () => Promise<void>;
  /** The vault's history, kept by the server. Otherwise opened here when first needed. */
  history?: VaultHistory;
  /** Where secrets are kept: the system's store (the Keychain on a Mac) unless a test gives another. */
  keychain?: SecretStore;
  /** A notifier was just installed: the server starts it; true when it did. */
  notifierInstalled?: () => boolean;
  /** Pompom Notifier's state as the server last heard it, and asking it to report again. */
  notifierState?: () => { state: string; installed: boolean };
  /** Tell the server's notifier that reminders were answered, so their notifications go. */
  retract?: (keys: string[]) => void;
  /** Tell the server a Focus session started or ended, so reminders are looked for again. */
  focusChanged?: () => void;
  /** A site's icon was kept: the server tells open tabs. */
  iconsChanged?: () => void;
  /** How a notification reaches the Mac and the browser (step 19): only the server has one. */
  notifier?: (a: { title: string; body: string; key?: string }) => Promise<void>;
  /** How model calls reach the model (step 15): the server supplies it from `packages/ai`. */
  transport?: ModelTransport;
  /** Related notes' reader, finder and download, when the server runs them (related-host.ts). */
  related?: RelatedService;
  /** Search by meaning's model, finder and download, when the server runs them (meaning-host.ts). */
  meaning?: MeaningService;
  /**
   * Completion's phrases, counted and held (docs/completion-plan.md, section 3): the server's,
   * counting in a worker and kept between calls. A terminal alone counts here, for one call.
   */
  phrases?: PhraseHolder;
  /** How a terminal makes the embedding model for `related build`: the CLI supplies it. */
  makeEmbedder?: MakeEmbedder;
  /** Search by meaning's model loaded in this process (the terminal with no server), when asked. */
  makeMeaningEmbedder?: () => ReturnType<MakeEmbedder>;
  /** Stand-ins for the login service's system parts (launchd on a Mac), for tests. */
  service?: Omit<ServiceOptions, "vault">;
  /**
   * The server runs under its login service (Windows' keeper), which starts it again: only such a
   * server offers "Give Pompom a safe address" (docs/windows-https-plan.md, section 4).
   */
  byService?: boolean;
  /** Stand-in for opening the safe address's window, for tests. */
  setupWindow?: Pick<SetupWindow, "start" | "alive" | "launcher">;
  /** Stand-ins for choosing Pompom's port (service/port.ts), for tests. */
  ports?: PortParts;
  /** Stand-ins for the system's trust and Pompom's name under HTTPS, for tests. */
  https?: HttpsOptions;
  /** The browsers `pompom open --in` may name; tests give their own, else the system is looked at. */
  browsers?: () => BrowserFound[];
  /** How the terminal starts a browser for an older server's link; tests give a stand-in. */
  spawnBrowser?: Spawner;
  /** Show a place in Pompom's tab (`show`, `open` from Open): only the server can. */
  show?: Show;
  /** Tell Pompom's tab something in a quiet line (`open` from Open): only the server can. */
  tell?: Tell;
  /**
   * Ask's progress to the page that asked, by the stream id it gave (part L): only the server
   * can, and only for Pompom's own page.
   */
  askProgress?: (stream: string, p: AskProgress) => void;
  /** macOS's open panel, through Open (`opened choose`); none where Open is not set up. */
  chooser?: Chooser;
  /** Open's default-app jobs (`default-app`); none where Open is not set up. */
  defaultApps?: DefaultApps;
  /**
   * The Dock app's window copy as the running server sees it, for `pompom doctor`
   * (dock-steps4-6-plan 6.3); none outside a server.
   */
  dockApp?: () => DockAppState;
  /** Pompom's entry in ~/Applications, for doctor; tests give a stand-in (6.3). */
  dockEntry?: () => "missing" | "current" | "stale" | "foreign";
  /** The server's limits on panels other programs ask for. */
  panelLimits?: PanelLimits;
  /**
   * The server's limits on what Pompom's page asks (panels and finds, markdown-reader-plan,
   * "Limits on the page"), for all tabs together.
   */
  pageLimits?: PageLimits;
  /** On this Mac's Spotlight finder and the rows' ids, held by the server for the page alone. */
  onThisMac?: OnThisMac;
  /** The signed-in page's session, which the rows' ids are bound to: set by the server for the page. */
  pageSession?: string;
  /** The peer check found the genuine Open sending this control request (`open --from finder`). */
  fromOpen?: boolean;
  /** A file handed over inside the server (`runInternal`, docs/dock-steps4-6-plan.md 4.3): only it sets this. */
  attachment?: Attachment;
  /** Where `pompom mcp` reads and writes the agent's messages: standard input and output unless a test gives streams. */
  stdio?: { input: Readable; output: Writable };
}

export interface ShellPowers {
  startServer(o: {
    vault: string;
    cacheDir: string;
    port: number;
    log: (m: string) => void;
  }): Promise<{
    url: string;
    /** The address people are given, when it differs from `url`. */
    shown?: string;
    /** Open a browser signed in by a new link, which never leaves the server (docs/signin-plan.md). */
    openSignIn(): Promise<{ opened: true } | { opened: false; why: string }>;
    close(): Promise<void>;
    lost: Promise<string>;
    /** Settles when the CLI asks the server to stop cleanly (Windows' login service). */
    stopAsked?: Promise<void>;
    /** Settles when the CLI asks the server to end for a restart (the move to HTTPS on Windows). */
    restartAsked?: Promise<void>;
  }>;
  /** How to start this same pompom program again, with absolute paths, as a launch agent does. */
  selfCommand(): string[];
  /**
   * The same program for a client outside Pompom (an MCP configuration), which must be able to run
   * it: real paths, where selfCommand may name a path only the login service resolves.
   */
  externalCommand?(): string[];
  untilStopped(): Promise<void>;
  /**
   * Ask the user at the terminal; Enter gives `fallback`. Null when no one can be asked: no
   * terminal, or output meant for a program.
   */
  ask?(question: string, fallback: string, signal?: AbortSignal): Promise<string | null>;
  /**
   * The first notebook on this computer has just been made and, where asked to, Pompom runs: the
   * terminal may greet. It changes nothing in the command's answer.
   */
  firstNotebook?(): void;
}

/**
 * Which vault a command works on: the `--vault` option, then `POMPOM_VAULT`, then the nearest vault
 * above the current folder, then the default remembered on this machine.
 */
export function findVault(options: ContextOptions): string | undefined {
  if (options.vault) return resolve(options.vault);
  if (process.env.POMPOM_VAULT) return resolve(process.env.POMPOM_VAULT);
  let dir = resolve(options.cwd ?? process.cwd());
  for (;;) {
    if (existsSync(join(dir, VAULT_MARKER))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return readMachineConfig().defaultVault;
}

/** What a command runs with. The vault and index are opened on first use. */
export class Context {
  readonly options: ContextOptions;
  /**
   * Checks a command registers to run in the same step as its output is handed over, such as a
   * bundle's check that every note in it still reads as it did. Each throws to withhold the output.
   */
  readonly beforeWrite: (() => void)[] = [];
  #vault: Vault | undefined;
  #index: SearchIndex | undefined;
  #phrases: PhraseHolder | undefined;
  #writer: VaultWriter | undefined;
  #claimed: string | undefined;
  #history: VaultHistory | undefined;
  #keychain: SecretStore | undefined;
  /** Checkpoints asked for by a command run without a server, made when it finishes. */
  #wanted: Array<{
    paths: string[];
    author: string;
    message: string;
    contents?: Map<string, Buffer | null>;
  }> = [];
  /** This process holds the vault lock through its writer for the whole command. */
  #holds = false;

  constructor(options: ContextOptions = {}) {
    this.options = options;
  }

  get now(): number {
    return this.options.now ?? Date.now();
  }

  progress(message: string) {
    this.options.progress?.(message);
  }

  vault(): Vault {
    if (!this.#vault && this.options.index) this.#vault = this.options.index.vault;
    if (!this.#vault) {
      const path = findVault(this.options);
      if (!path)
        throw new CommandError(
          "not_found",
          "No vault found. Pass --vault, set POMPOM_VAULT, or run pompom init.",
          { reason: "no-vault" },
        );
      if (!existsSync(path) || !statSync(path).isDirectory()) {
        const remembered =
          !this.options.vault &&
          !process.env.POMPOM_VAULT &&
          path === readMachineConfig().defaultVault;
        throw new CommandError(
          "not_found",
          remembered
            ? `The vault this computer remembers, ${path}, is not there. Pass --vault, or run pompom init <folder> to make or choose one.`
            : `No vault at ${path}.`,
        );
      }
      this.#vault = new Vault(path);
    }
    return this.#vault;
  }

  cacheDir(): string {
    const dir = cacheDirFor(this.vault().root, this.options);
    if (this.#claimed !== dir) {
      // A cache left by another vault at this same path is set aside before anything uses it.
      const aside = claimCache(dir, readSettings(this.vault()).settings.id, Date.now(), () => {
        // A server recorded in this cache still has it open, even if the vault folder it opened
        // was since replaced and so has another lock.
        if (recordedServer(dir)) return null;
        const held = VaultLock.tryAcquire(this.vault().root, "moving a cache aside");
        return held instanceof VaultLock ? () => held.release() : null;
      });
      if (aside)
        this.progress(
          `The cache belonged to another vault at this path; it was moved to ${aside}.`,
        );
      this.#claimed = dir;
    }
    return dir;
  }

  /** The search index, brought up to date with the vault before it is used. */
  /** Completion's phrases: the server's holder, or one for this call. */
  phrases(): PhraseHolder {
    this.#phrases ??= this.options.phrases ?? new PhraseHolder();
    return this.#phrases;
  }

  index(): SearchIndex {
    if (this.options.index) return this.options.index;
    if (!this.#index) {
      this.#index = new SearchIndex(this.vault(), this.cacheDir());
      this.#index.sync({
        // Fixed text, said once: a count would include notes the terminal may not see.
        onProgress: once(() => this.progress("Indexing the vault…")),
      });
    }
    return this.#index;
  }

  /** The one way to write to the vault: the server's writer, or one that locks for each write. */
  writer(): VaultWriter {
    if (this.options.writer) return this.options.writer;
    this.#writer ??= new VaultWriter(this.vault(), this.cacheDir());
    return this.#writer;
  }

  /** The system's secrets store (the Keychain on a Mac). */
  keychain(): SecretStore {
    this.#keychain ??= this.options.keychain ?? platform().secrets();
    return this.#keychain;
  }

  /** How model calls reach the model; only the server has one. */
  transport(): ModelTransport {
    if (!this.options.transport)
      throw new CommandError("refused", "Models are reached only through Pompom's server.");
    return this.options.transport;
  }

  /** The vault's git history: the server's, or one opened for this process. */
  history(): VaultHistory {
    if (this.options.history) return this.options.history;
    this.#history ??= new VaultHistory(this.vault().root, this.cacheDir(), this.writer().records);
    return this.#history;
  }

  /**
   * History opened and up to date, for commands that work on the whole of it, such as save points.
   * The server's is ready already; without a server, this process takes the vault lock for the
   * rest of the command.
   */
  async historyReady(): Promise<VaultHistory> {
    if (this.options.history) {
      // Every file as it is now, checkpointed, so nothing is planned on a stale picture.
      await this.options.history.catchUp();
      return this.options.history;
    }
    if (!this.#holds) {
      if (this.#writer)
        throw new CommandError("failed", "History was asked for after writing began.");
      this.#writer = new VaultWriter(this.vault(), this.cacheDir(), {
        hold: true,
        purpose: "a pompom command",
      });
      this.#holds = true;
    }
    const history = this.history();
    const state =
      history.state.state === "off" ? (await history.open()).state : history.state.state;
    if (state !== "ready")
      throw new CommandError(
        "refused",
        `History is not available: ${history.state.state === "ready" ? "" : history.state.reason}`,
      );
    await history.catchUp();
    return history;
  }

  /**
   * A checkpoint of these paths now, named for what was done, such as putting back a version. The
   * server's history makes it at once, and its id is returned; without a server it is made when
   * the command finishes.
   */
  async checkpoint(
    paths: string[],
    o: { author: string; message: string; contents?: Map<string, Buffer | null> },
  ): Promise<string | null | undefined> {
    if (this.options.history) return this.options.history.checkpoint(paths, o);
    this.#wanted.push({ paths, ...o });
    return undefined;
  }

  /**
   * History brought up to date for these paths now, before a write that must be a checkpoint of
   * its own: the editing session so far, and any other app's edit, are checkpoints before it. With
   * the server its history does it; without, this process does, headless.
   */
  async settleHistory(paths: string[]): Promise<void> {
    if (this.options.history) await this.options.history.flushDue({ paths });
    else await this.catchUpHistory();
  }

  /**
   * Every finished change in history now, such as a trash whose versions history commits after
   * the move (trash plan 4.12): for removing from the trash and emptying it, which must know
   * truly what history holds.
   */
  async changesInHistory(): Promise<void> {
    // Without the server: only a history that exists is brought up to date; none is started here.
    if (!this.options.history)
      return existsSync(join(this.vault().root, ".git")) ? this.catchUpHistory() : undefined;
    await this.options.history.flushChanges();
  }

  /**
   * Whether `commit` is surely the checkpoint a write made: the newest of `path`, holding exactly
   * `after`, over a checkpoint holding exactly `before` (null: the note was not there).
   */
  async checkpointHolds(
    path: string,
    commit: string,
    after: Buffer,
    before: Buffer | null,
  ): Promise<boolean> {
    const [made, prev] = await this.history().log(path, 2);
    if (!made || made.commit !== commit) return false;
    const now = await this.history().show(made.commit, path);
    const then = prev ? await this.history().show(prev.commit, path) : null;
    return !!now && now.equals(after) && (before === null ? then === null : !!then?.equals(before));
  }

  /**
   * After a command run in this process, without a server: checkpoint what it wrote, and anything
   * else that changed since the last checkpoint. A command is its own editing session.
   */
  async finish(): Promise<void> {
    if (this.options.history || !this.#writer) return;
    await this.catchUpHistory();
  }

  /**
   * Open history and bring it up to date, holding the vault lock so no other process stages at the
   * same time. If another process holds it, history catches up next time instead.
   */
  async catchUpHistory(): Promise<void> {
    if (this.#holds) {
      const history = this.history();
      for (const w of this.#wanted.splice(0))
        await history.checkpoint(w.paths, {
          author: w.author,
          message: w.message,
          ...(w.contents ? { contents: w.contents } : {}),
        });
      await history.catchUp();
      return;
    }
    const lock = VaultLock.tryAcquire(this.vault().root, "pompom history");
    if (!(lock instanceof VaultLock)) return;
    try {
      const history = this.history();
      if ((await history.open()).state !== "ready") return;
      for (const w of this.#wanted.splice(0))
        await history.checkpoint(w.paths, {
          author: w.author,
          message: w.message,
          ...(w.contents ? { contents: w.contents } : {}),
        });
      await history.catchUp();
    } finally {
      lock.release();
    }
  }

  close() {
    this.#index?.close();
    this.#writer?.close();
  }

  /**
   * Closes the search index so its files can be removed (Windows will not remove a file that is
   * open); the next command that asks for it opens it again.
   */
  releaseIndex() {
    this.#index?.close();
    this.#index = undefined;
  }
}

/** A callback that runs only the first time. */
function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (!done) fn();
    done = true;
  };
}
