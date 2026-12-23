import type { z } from "zod";
import type { Piece } from "../features.ts";
import type { ScopedContext } from "../privacy/scope.ts";
import type { Vault } from "../vault/vault.ts";
import type { Context } from "./context.ts";

export type Shell = "cli" | "http" | "mcp";

/**
 * Who is asking. "cli": you, in a terminal. "browser": you, in Pompom's own pages, signed in.
 * "guest": an outside client with a token of its own, within its scope (Phase 1b). "control": a
 * program on the control socket asking the server to show or open something (the terminal's
 * `pompom open`, or Open from Finder; docs/markdown-reader-step3-plan.md), answered only an
 * acknowledgement and fixed errors.
 */
export type Client = "cli" | "browser" | "guest" | "control";

/**
 * Bytes handed to a command inside the server's own process (docs/dock-steps4-6-plan.md, 4.3): a
 * file dropped on the Dock app, taken from its staging folder and proved by its digest. Only the
 * server's `runInternal` sets it, holding the window copy's mark; no shell, route or socket request
 * can, and its route is set there, never an input field.
 */
export interface Attachment {
  /**
   * "dock": a file dropped on the Dock app; "screen": a picture Pompom Capture took of the screen,
   * from its key or the Dock menu (docs/capture-step5-plan.md, C.2).
   */
  route: "dock" | "screen";
  bytes: Uint8Array;
  /** The file's name, a hint for the card only: never a path. */
  name: string;
  /**
   * Where the dropped file lies (the path as dropped, and the device and inode of the file the copy
   * read), for the command to judge whether its place is private (`privateSource`). Absent, the
   * capture counts as private: fail closed.
   */
  source?: AttachmentSource;
}

/** Where a file handed over inside the server lies: judged by core, never opened by the server. */
export interface AttachmentSource {
  /** The path as dropped. */
  path: string;
  /** The descriptor's own path, as the system gave it at the open (links resolved). */
  held: string;
  dev: number;
  ino: number;
}

/** Whether a command takes this attachment inside the server: it says so, and runs in the server. */
export function mayAttach(command: Command, attachment: Pick<Attachment, "route">): boolean {
  return command.attachable?.includes(attachment.route) === true && runsInServer(command);
}

/** Errors every shell reports the same way: a stable code, a plain message, and a CLI exit code. */
export class CommandError extends Error {
  readonly code: ErrorCode;
  /** Plain facts that let a screen offer the next step, such as a free name to use instead. */
  readonly data: Record<string, string> | undefined;

  constructor(code: ErrorCode, message: string, data?: Record<string, string>) {
    super(message);
    this.name = "CommandError";
    this.code = code;
    this.data = data;
  }
}

/**
 * A command error whose message is fixed text Pompom wrote, holding nothing from any note: it may
 * reach the terminal without the grant as it is.
 */
export class PlainError extends CommandError {}

export const EXIT_CODES = {
  usage: 2,
  not_found: 3,
  refused: 4,
  /** The file changed since it was read: read it again rather than overwrite. */
  conflict: 5,
  /** A move would make a note public or private: run it again accepting that (`--privacy accept`). */
  privacy_change: 6,
  /** A move would take a daily note out of Daily: run it again accepting that (`--daily accept`). */
  daily_change: 7,
  /** The name is taken where the note would go; the error's data names the next free one. */
  name_taken: 8,
  /** A link's note is in the trash and nothing live answers to it; the data lists each (`--unless-trashed`). */
  in_trash: 9,
  /** The AGENTS note stays at the top, where AI tools look for it: move and rename refuse it. */
  guidelines_fixed: 10,
  /** Trashing the AGENTS note asks first: run it again accepting that (`--guidelines accept`). */
  guidelines_trash: 11,
  /**
   * The server ends because a restart was asked (the move to HTTPS on Windows): not a clean stop,
   * so the login service starts it again, and not a crash, so neither the log nor doctor calls it one.
   */
  restart: 75,
  failed: 1,
} as const;
export type ErrorCode = keyof typeof EXIT_CODES;

export interface Command<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  name: string;
  /** One line, plain words, for help text. */
  summary: string;
  input: I;
  output: O;
  /** Input fields that the CLI takes as positional arguments, in order. */
  positional?: string[];
  /** Repeated terminal options collected into array inputs, e.g. --cell 1=x --cell 2=y. */
  repeated?: Record<string, string>;
  /**
   * With the boolean input field `when` set, the CLI takes every positional word as one item of
   * the list field `field` instead (`open --launched <path>…`, as a file manager passes several
   * files): never joined, never split.
   */
  variadic?: { field: string; when: string };
  /**
   * With this boolean input field set, every error the CLI ends with is said in the system's own
   * dialog too, since no terminal is there to read it (`open --launched`, from a file manager);
   * the terminal's error stream then gets the error's code alone, never its words.
   */
  dialogWhen?: string;
  /**
   * What the command touches. A command that writes the index (`cache: "write"`) never runs inside
   * the server: the server's own worker is the one writer of the index.
   */
  effects: {
    vault: "none" | "read" | "write";
    cache: "none" | "read" | "write";
    /**
     * The capture queue (docs/capture-step2-plan.md section 5), outside the vault and the cache:
     * treated as a write like the vault's by the server's lock and the read-only modes.
     */
    queue?: "write";
    /**
     * Pompom's store of words read from PDFs and pictures, its own database in the cache and not
     * the index. The server runs these, since its job and its open store are the ones to tell, and
     * counts them as a write when it looks for a quiet moment.
     */
    pdfStore?: "write";
    /**
     * False for a queue write that changes no capture's count (`capture seen`, a picture's
     * preview): the server tells Pompom's pages the count only after the others.
     */
    count?: false;
  };
  /**
   * Options the terminal alone takes, parsed by the CLI only and never part of the HTTP or MCP
   * schema (`capture submit --from <path>`): `prepare` turns them into the command's own input in
   * the terminal's process, before the command is routed to the server or run headless.
   */
  cliOnly?: z.ZodObject;
  prepare?(
    cliOnly: Record<string, unknown>,
    input: Record<string, unknown>,
    cwd: string,
    /** The vault this run would use, found when asked; it throws as the command would. */
    here?: { vault: () => Vault },
  ): Promise<Record<string, unknown>>;
  /**
   * What the terminal does with the output, in its own process, before showing it (`capture
   * picture --out <file>` writes the picture there): never run by the server or another shell.
   */
  deliver?(cliOnly: Record<string, unknown>, output: unknown, cwd: string): unknown;
  /**
   * Input fields an outside client is never shown, in its tool's schema, its example or the guide,
   * and a call naming one is refused for it before `run` (`capture submit`'s `said`: the user's
   * word on where a pasted answer came from, never a program's).
   */
  ownerOnly?: readonly string[];
  /** Who may run it. Every shell applies this one list. */
  clients: Client[];
  /**
   * The routes whose attachment it takes when the server runs it for itself (`runInternal`, 4.3):
   * `capture submit` for a file dropped on the Dock app. No shell offers this.
   */
  attachable?: readonly Attachment["route"][];
  /** Terminal advice, chosen for every CLI command: "use" freely, or "ask" only when the user asks.
   * Every write and sensitive operation is "ask"; effects alone do not decide this. */
  forAgents?: "use" | "ask";
  /**
   * For outside clients (step 14), the scope a client needs: "read" or "append", or "connect" for
   * the one command a program may run before it is approved. Core runs nothing else for a client.
   */
  guest?: "connect" | "read" | "append";
  /**
   * An outside client without Private access runs `scoped`, never `run`: for a command whose `run`
   * reads everything and does not check the client's rights itself.
   */
  guestScoped?: true;
  /**
   * Runs in the CLI's own process, never inside the server: it creates a vault, builds the index,
   * starts the server or signs the browser in. For the `control` client, if it is one of `clients`,
   * the server runs it.
   */
  local?: boolean;
  /** Runs in the CLI's own process for this input only (`doctor --fix`); the server refuses it. */
  localWhen?: (input: unknown) => boolean;
  /** Whether it needs an existing vault. `init` does not. */
  needsVault: boolean;
  /** Told when the vault it needs is not there, before the error goes on (`serve`, update plan 2.1). */
  noVault?: () => void;
  /**
   * The optional piece it belongs to (features.ts): while the piece is off the command is in no
   * shell, the CLI, HTTP and MCP alike (rule 3).
   */
  feature?: Piece;
  run(ctx: Context, input: z.infer<I>): Promise<z.infer<O>> | z.infer<O>;
  /**
   * The command for an audience that may not see private notes (the CLI without a grant): given only
   * reads that leave hidden notes out, never raw storage. Without it, such an audience is refused.
   */
  scoped?(ctx: ScopedContext, input: z.infer<I>): Promise<z.infer<O>> | z.infer<O>;
  /**
   * The command never holds note content (status, settings, counts of its own), so it runs as it is
   * for every audience.
   */
  noNoteData?: true;
  /**
   * With `noNoteData`: what it gives the terminal depends on the terminal's Private grant (`settings
   * show` and the private tags' names). It reads the grant itself; if the grant changed between the
   * start and the answer, nothing is sent.
   */
  byGrant?: true;
  /** Text for people, when `--json` is not given. */
  format(output: z.infer<O>): string;
  /**
   * Lines the terminal writes to its error stream beside the result, `--json` or not, so the
   * result itself stays exactly what it is (`handover`'s private line). Empty: nothing.
   */
  notice?(output: z.infer<O>): string;
}

export function defineCommand<I extends z.ZodType, O extends z.ZodType>(
  command: Command<I, O>,
): Command<I, O> {
  return command;
}

/** Whether the server may run this command, for anyone: it is not local and leaves the index alone. */
export function runsInServer(command: Command): boolean {
  return !command.local && command.effects.cache !== "write";
}

/**
 * Whether the server may run this command for this client. A command that must run in the CLI's
 * own process is never run by the server, whoever asks.
 */
export function allows(command: Command, client: Client): boolean {
  if (client === "guest") return command.guest !== undefined && runsInServer(command);
  // A command offered to the control socket runs in the server for it, even one the terminal runs
  // in its own process (`open`): the server is the one that shows (docs/markdown-reader-step3-plan.md).
  if (client === "control")
    return command.clients.includes("control") && command.effects.cache !== "write";
  return command.clients.includes(client) && runsInServer(command);
}

/** An approved outside client's rights, as its record says now (privacy/clients.ts). */
export interface GuestRights {
  scope: "read" | "append";
  private: boolean;
}

/**
 * Whether an approved outside client with these rights may run this command: the one check behind
 * both the guest wrapper's refusals (privacy/egress.ts) and the tools `guide` lists for that client,
 * so what an agent is shown is exactly what it may call. Asking to connect is not a tool.
 */
export function guestMayRun(command: Command, rights: GuestRights): boolean {
  if (!allows(command, "guest")) return false;
  if (command.guest !== "read" && command.guest !== "append") return false;
  if (command.guest === "append" && rights.scope !== "append") return false;
  // Without Private access, a command whose `run` reads everything runs only through `scoped`.
  if (command.guestScoped && !command.scoped && !rights.private) return false;
  return true;
}
