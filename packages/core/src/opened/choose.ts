// The open panel (docs/markdown-reader-step3-plan.md, "The open panel"): macOS's own window, shown
// by Open as the server's child for one job. The user's choice there is what makes a `panel` grant.
import { basename } from "node:path";
import { type JobRunner, runJob } from "../helper/job.ts";
import type { MarkdownChoice } from "../platform/types.ts";

/**
 * Show the panel, starting `at` a real path, with `message`; the path chosen, or undefined.
 * `ifFree`: shown only when no panel is open, else `PanelBusy` is thrown and nothing shown.
 */
export type Chooser = (o: {
  at?: string;
  message: string;
  /**
   * A file or a folder: the systems' dialogs off a Mac pick one kind (a file when not said); the
   * Mac's panel ignores it and offers both.
   */
  kind?: "file" | "folder";
  ifFree?: boolean;
  /**
   * A dropped file's name, with no `at`: Open asks Spotlight for files of exactly that name in the user's
   * home and, when there is just one, starts the panel in its folder (finding 4 of part 4's
   * session). Nothing found is said back: the panel only starts there.
   */
  find?: string;
  /**
   * With `at`, a folder: the name of a file in it, picked as the panel starts where macOS allows
   * (a file found On this Mac in a guarded place). The panel itself looks; Pompom does not.
   */
  pick?: string;
}) => Promise<string | undefined>;

/** A panel is open already: another program's request is refused rather than queued. */
export class PanelBusy extends Error {
  override name = "PanelBusy";
}

/** The user's own Cmd-O, and every panel Pompom shows for the user's own act. */
export const OWN_MESSAGE = "Open in Pompom";

/**
 * The message for a panel another program asked for: the server's fixed words, never the request's,
 * with the file's name made plain and short, so it is visibly not the user's own.
 */
export function otherProgramMessage(path: string): string {
  return `Another program asked Pompom to open “${plainName(path)}”. Choose it to allow.`;
}

/** A file's name made plain and short for a panel's message: no controls, no quotation marks. */
function plainName(path: string): string {
  let name = basename(path)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/[\u201c\u201d"]/g, "'");
  if ([...name].length > 60)
    name = `${[...name].slice(0, 28).join("")}…${[...name].slice(-28).join("")}`;
  return name;
}

/**
 * A file dropped on Pompom's page: the browser is never told where it was, so the panel asks for
 * it by name (the page's own drop, the user's act).
 */
export const droppedMessage = (name: string) => `Choose “${plainName(name)}” to open it in Pompom`;

/**
 * A file found On this Mac in a place macOS guards: the panel starts at it and says why it is asked
 * (26 November 2026: a file outside those places opens at once).
 */
export const foundGuardedMessage = (name: string, place: string) =>
  `macOS guards ${place}: press Open to let Pompom open “${plainName(name)}”`;

/**
 * A folder found On this Mac: the panel starts inside it, so Open with nothing picked chooses it
 * (markdown-reader-plan, Finding and choosing files, 1).
 */
export const foundFolderMessage = (name: string) =>
  `Press Open to open “${plainName(name)}” in Pompom`;

/**
 * Open's panel through its `--choose` job. One panel at a time, each asker answered only by its own:
 * the user's own panel waits for one open to close, then shows his; another program's (`ifFree`) is
 * refused while any is open. Open's own program, as the server finds it; `run` sends the job to the
 * Dock app's window copy when one is attached (JobRoute), a job copy otherwise.
 */
export function openChooser(program: string, run: JobRunner = runJob): Chooser {
  return serialPanels((o) =>
    run(
      program,
      ["--choose"],
      "choose-path",
      {
        message: o.message,
        ...(o.at !== undefined ? { at: o.at } : {}),
        ...(o.at === undefined && o.find !== undefined ? { find: findName(o.find) } : {}),
        ...(o.at !== undefined && o.pick !== undefined && pickName(o.pick) !== undefined
          ? { pick: o.pick }
          : {}),
      },
      // A person may take a while to choose; past an hour the panel is given up.
      { timeoutMs: 60 * 60 * 1000 },
    ).then((f) => (typeof f.path === "string" && f.path.startsWith("/") ? f.path : undefined)),
  );
}

/**
 * A file's name for the panel to pick, exactly as it is or not at all: rewritten, it could pick
 * another file of the cleaned name (Codex review r1, 2). One name, no controls, at most 255 bytes.
 */
export function pickName(name: string): string | undefined {
  if (name === "" || name === "." || name === ".." || name.includes("/")) return undefined;
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) || Buffer.byteLength(name) > 255) return undefined;
  return name;
}

/** A dropped name as Open searches for it: its last part only, no controls, at most 255 bytes. */
export function findName(name: string): string {
  const plain = basename(name).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
  return Buffer.byteLength(plain) > 255 ? "" : plain;
}

/** One panel at a time over `show`, each caller given the answer to its own panel only. */
export function serialPanels(show: Chooser): Chooser {
  let open = 0;
  let last: Promise<unknown> = Promise.resolve();
  return (o) => {
    if (o.ifFree && open > 0) return Promise.reject(new PanelBusy("A panel is open already."));
    open++;
    const mine = last.then(() => show(o));
    last = mine.catch(() => {});
    return mine.finally(() => {
      open--;
    });
  };
}

/** The message for a panel the terminal asked for, never the user's own words: any program can ask. */
export const TERMINAL_MESSAGE = "A program asked Pompom to open a file. Choose one to allow.";

/**
 * The limits on panels other programs ask for (Stream C): after Cancel, none again for that path
 * for 10 minutes, and at most three an hour in all, so a panel never becomes a window people learn
 * to click through.
 */
export class PanelLimits {
  readonly #cancelled = new Map<string, number>();
  readonly #shown: number[] = [];
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Whether a panel may be shown now for `path`; if so it is counted. */
  take(path: string): boolean {
    const now = this.#now();
    const at = this.#cancelled.get(path);
    if (at !== undefined && now - at < 10 * 60 * 1000) return false;
    while (this.#shown.length && now - (this.#shown[0] as number) >= 60 * 60 * 1000)
      this.#shown.shift();
    if (this.#shown.length >= 3) return false;
    this.#shown.push(now);
    return true;
  }

  /** The panel for `path` was cancelled. */
  cancelled(path: string) {
    this.#cancelled.set(path, this.#now());
  }
}

/**
 * Off a Mac, the system's own dialog through the platform layer, one at a time as the Mac's panel
 * is: a file unless a folder is asked for, starting where asked or at the home folder.
 */
export function systemChooser(choose: (o: MarkdownChoice) => Promise<string | undefined>): Chooser {
  return serialPanels((o) =>
    choose({
      kind: o.kind ?? "file",
      message: o.message,
      ...(o.at !== undefined ? { at: o.at } : {}),
    }),
  );
}
