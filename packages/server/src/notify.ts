// Plain notifications go through the platform layer (on a Mac, a fixed AppleScript, decision 15);
// Pompom Notifier, the Mac's own helper app, is below.
import { type ChildProcess, spawn } from "node:child_process";
import { type AnswerAction, type NoticeLater, platform } from "@pompom/core";

export { osascriptArgs } from "@pompom/core";

/** Show a notification on this computer. Its output is never read or logged: it could echo the text. */
export function notifyMac(title: string, body: string): Promise<void> {
  return platform().notify(title, body);
}

/** Whether macOS lets the helper show notifications, as it last said. */
export type HelperState = "starting" | "allowed" | "denied" | "undecided" | "gone";

/** What became of one notice sent to the helper. */
export type ShowResult = "shown" | "failed" | "uncertain" | "unavailable";

/** How an answer from a notification turned out, told back to the helper. */
type Outcome = string;

/**
 * The answers a notification can give: the task's Done, In 10 minutes, In 1 hour, This evening and
 * Tomorrow (B2), a notice's Got it, In 1 hour and Tomorrow (A4). A typed time is the bell's only.
 */
const ANSWERS: AnswerAction[] = ["done", "snooze", "tomorrow", "gotit", "hour", "evening"];

/** Outcomes that were carried out: the notification goes. Any other puts it back and opens Pompom. */
export const CARRIED_OUT = ["done", "noted", "snoozed", "moved", "already"];

/**
 * Pompom Notifier, started as this server's own child and spoken to only through its standard
 * input and output, one JSON object a line: no socket, no port, so nothing else can reach it. It
 * shows only what the boundary approved, keyed by the reminder's key, with an opaque id for
 * answers; its answers come back here as Done, Snooze or Tomorrow for that id, and their outcome
 * goes back to it. Each notice is acknowledged by a request number.
 */
export class MacHelper {
  state: HelperState = "starting";
  #child: ChildProcess | undefined;
  #req = 0;
  #waiting = new Map<number, (r: ShowResult) => void>();
  #onReady: (() => void) | undefined;

  constructor(
    program: string,
    o: {
      onAnswer: (id: string, action: AnswerAction) => Outcome | undefined;
      onState?: (s: HelperState) => void;
      log: (m: string) => void;
      /** The address a failed answer opens Pompom at. */
      open: () => string;
    },
  ) {
    const child = spawn(program, ["--serve"], { stdio: ["pipe", "pipe", "ignore"] });
    this.#child = child;
    const gone = () => {
      this.#set("gone", o);
      // Notices waiting on a helper that is gone may or may not have been shown.
      for (const [, done] of this.#waiting) done("uncertain");
      this.#waiting.clear();
    };
    child.on("error", gone);
    child.on("exit", gone);
    // A pipe that breaks is the helper going away, not the server.
    child.stdin?.on("error", gone);
    let buf = "";
    child.stdout?.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        nl = buf.indexOf("\n");
        let msg: { ev?: string; auth?: string; id?: string; action?: string; req?: number };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.ev === "ready") {
          this.#set(
            msg.auth === "allowed" ? "allowed" : msg.auth === "denied" ? "denied" : "undecided",
            o,
          );
          if (this.state === "allowed") this.#onReady?.();
        } else if ((msg.ev === "shown" || msg.ev === "failed") && typeof msg.req === "number") {
          const done = this.#waiting.get(msg.req);
          this.#waiting.delete(msg.req);
          done?.(msg.ev);
          if (msg.ev === "failed") o.log("A notification could not be shown.");
        } else if (
          msg.ev === "answer" &&
          typeof msg.id === "string" &&
          /^[A-Za-z0-9_-]{8,64}$/.test(msg.id) &&
          ANSWERS.includes(msg.action as AnswerAction)
        ) {
          // Every answer gets its outcome: the notifier takes the notification away only on one
          // that was carried out, and puts it back and opens Pompom on any other.
          const outcome = o.onAnswer(msg.id, msg.action as AnswerAction) ?? "open in Pompom";
          this.#write({
            op: "outcome",
            id: msg.id,
            ok: CARRIED_OUT.includes(outcome),
            outcome,
            open: o.open(),
          });
        }
      }
    });
  }

  /** Told once the helper is allowed, after each start: to bring Notification Centre in line. */
  set onReady(f: () => void) {
    this.#onReady = f;
  }

  #set(s: HelperState, o: { onState?: (s: HelperState) => void }) {
    if (this.state === s) return;
    this.state = s;
    o.onState?.(s);
  }

  /** Write a line; a full pipe only queues it, which still counts as written. */
  #write(msg: unknown): boolean {
    const c = this.#child;
    if (!c?.stdin || c.stdin.destroyed || this.state === "gone") return false;
    c.stdin.write(`${JSON.stringify(msg)}\n`);
    return true;
  }

  /**
   * Show one notice and wait for the helper to say it was shown. "unavailable" when it is not
   * allowed or not there, so another way may be used; "uncertain" when no answer came in time, so
   * nothing else is tried and the notice is never shown twice.
   */
  show(n: {
    key: string;
    title: string;
    body: string;
    id?: string;
    /**
     * A notice before an event: Got it, and the snoozes in `later` that land before the event,
     * never Done, which would tick the task early (docs/reminders-review-plan.md, A4). On a task's
     * own reminder, `later` names its In 1 hour and This evening (B2).
     */
    before?: boolean;
    later?: NoticeLater[];
    open: string;
  }): Promise<ShowResult> {
    if (this.state !== "allowed") return Promise.resolve("unavailable");
    const req = ++this.#req;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(req);
        resolve("uncertain");
      }, 5000);
      timer.unref();
      this.#waiting.set(req, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      if (!this.#write({ op: "show", req, ...n })) {
        this.#waiting.delete(req);
        clearTimeout(timer);
        resolve("unavailable");
      }
    });
  }

  /** Ask the helper to say again whether macOS allows it: after you change it in System Settings. */
  status(): void {
    this.#write({ op: "status" });
  }

  retract(keys: string[]): void {
    if (keys.length && this.state === "allowed") this.#write({ op: "retract", keys });
  }

  /** Everything delivered but these leaves Notification Centre. */
  keep(keys: string[]): void {
    if (this.state === "allowed") this.#write({ op: "keep", keys });
  }

  close(): void {
    this.#child?.stdin?.end();
    this.#child?.kill();
  }
}
