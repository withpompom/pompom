// One job for a helper process started as a child (Open's `--choose` and `--set-default`): one
// request frame in, one answer frame out, then the process ends (docs/capture-plan.md, section 8).
import { spawn } from "node:child_process";
import {
  ChannelClosed,
  RequestAborted,
  RequestFailed,
  RequestTimedOut,
  RequestTooLarge,
  type WindowChannel,
} from "./channel.ts";
import { checkAnswer, encodeFrame, FRAME_VERSION, FrameReader, type Operation } from "./frames.ts";

/** How Open's jobs are run: `runJob`'s shape, so a caller may be given another way. */
export type JobRunner = (
  program: string,
  args: string[],
  op: Operation,
  fields: Record<string, unknown>,
  o?: { timeoutMs?: number },
) => Promise<Record<string, unknown>>;

let nextId = 1;

/**
 * Start `program` with `args`, send it `op` with `fields`, and settle with its answer's fields, or
 * reject: it ended without answering, answered out of protocol, failed, or took past `timeoutMs`.
 */
export function runJob(
  program: string,
  args: string[],
  op: Operation,
  fields: Record<string, unknown>,
  o: { timeoutMs?: number } = {},
): Promise<Record<string, unknown>> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    let done = false;
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "ignore"] });
    const settle = (error: Error | undefined, answer?: Record<string, unknown>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (child.exitCode === null) child.kill();
      if (error) reject(error);
      else resolve(answer ?? {});
    };
    const timer = setTimeout(
      () => settle(new Error("The helper did not answer in time.")),
      o.timeoutMs ?? 60_000,
    );
    const reader = new FrameReader();
    child.on("error", (e) => settle(e));
    child.on("close", () => settle(new Error("The helper ended without answering.")));
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      try {
        for (const frame of reader.push(chunk)) {
          const a = checkAnswer(frame);
          if (a.id !== id) continue;
          if (a.ok) settle(undefined, a.fields);
          else settle(new Error("The helper could not do it."));
        }
      } catch (error) {
        settle(error as Error);
      }
    });
    child.stdin.write(encodeFrame({ v: FRAME_VERSION, id, op, fields }));
  });
}

/**
 * Open's jobs sent to the Dock app's window copy while one is attached, else run as a job copy
 * (docs/dock-step2-plan.md, 2.3): the copy is already running, so no second copy starts for a panel.
 * Each job belongs to the channel it was sent on. A channel's requests have ids of their own and an
 * answer to an id that channel never issued is ignored, so a panel left from an earlier channel can
 * never settle a job on the next; when the channel closes, its jobs fail as a job copy's do when it
 * ends, and the copy closes their panels. A job past its time is cancelled in the copy. The server
 * holds one route for its copy; the CLI hands the same route to Open's parts.
 */
export class JobRoute {
  #channel: WindowChannel | undefined;
  #genuine: () => Promise<boolean> = async () => false;

  /**
   * The window copy's channel, once attached (found genuine); jobs go to it from now. `genuine`
   * asks the peer check again, before each answer is used: the user's choice in a panel makes a grant, so
   * an answer carries what an open the copy received carries, and is checked as one is.
   */
  attach(channel: WindowChannel, genuine: () => Promise<boolean>): void {
    this.#channel = channel;
    this.#genuine = genuine;
  }

  /** That channel ended: jobs go to job copies again. Another channel attached since is kept. */
  detach(channel: WindowChannel): void {
    if (this.#channel === channel) this.#channel = undefined;
  }

  /** Whether jobs go to the window copy now. */
  get attached(): boolean {
    return this.#channel?.open === true;
  }

  readonly run: JobRunner = (program, args, op, fields, o = {}) => {
    const channel = this.#channel;
    if (!channel?.open) return runJob(program, args, op, fields, o);
    const genuine = this.#genuine;
    return channel
      .request(op, fields, o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {})
      .then(async (answer) => {
        if (!(await genuine().catch(() => false))) throw new RequestFailed({});
        return answer;
      })
      .catch((error: unknown) => {
        // In a job copy's words, so a caller cannot tell the two apart.
        if (error instanceof ChannelClosed) throw new Error("The helper ended without answering.");
        if (error instanceof RequestTimedOut || error instanceof RequestAborted)
          throw new Error("The helper did not answer in time.");
        if (error instanceof RequestFailed || error instanceof RequestTooLarge)
          throw new Error("The helper could not do it.");
        throw error;
      });
  };
}
