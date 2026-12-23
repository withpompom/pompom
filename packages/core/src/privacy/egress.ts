// How a command's result reaches the client that asked, for the browser and the CLI (decision 11).
// The browser, and a CLI with a grant, get the command as it is; the grant is checked again by its
// exact revision before the result goes. A CLI without a grant gets the command's scoped version,
// which can only read what it may see, or is refused if the command has none. One function, used by
// the server and the CLI alike.

import { OpenRecord } from "../athand/record.ts";
import { lastAuthors, lastSave, remembering } from "../athand/sources.ts";
import { listCaptures, showCapture } from "../capture/lifecycle.ts";
import { openQueue } from "../capture/place.ts";
import type { CaptureQueue } from "../capture/queue.ts";
import { followUpsOn, listed } from "../commands/ask-commands.ts";
import { AUTHOR } from "../commands/author.ts";
import { machineDir } from "../commands/config.ts";
import type { Context } from "../commands/context.ts";
import {
  type Command,
  CommandError,
  guestMayRun,
  mayAttach,
  PlainError,
} from "../commands/registry.ts";
import { addPin, movePin, removePin } from "../files/pin-writes.ts";
import { AskChanged, answerCheck, ask, saveAnswer } from "../models/ask.ts";
import { checkChain, routeFor } from "../models/ask-chain.ts";
import { askInThread } from "../models/ask-thread.ts";
import { contextBundle } from "../models/context.ts";
import { buildHandover } from "../models/handover.ts";
import { outboundCallRows } from "../outbound/log.ts";
import { missedKeys } from "../tasks/reminders.ts";
import {
  addTask,
  changeRepeat,
  moveTask,
  moveTasks,
  skipTask,
  stopRepeat,
  tickTask,
} from "../tasks/task-writes.ts";
import { readSettings } from "../vault/settings.ts";
import { VaultHeldError } from "../write/writer.ts";
import { readPolicy } from "./classify.ts";
import { clientRights, rightsUnchanged } from "./clients.ts";
import { readGrant, withGrantLock } from "./grants.ts";
import { Scope, type ScopedContext } from "./scope.ts";

export interface Ran {
  output: unknown;
  /** Something was left out because it is private: the CLI says so once. */
  leftOut: boolean;
}

export const LEFT_OUT_NOTICE =
  "Some notes were left out because they are private. To let the terminal see them, switch it on in Pompom's settings.";

/** What an error says to the terminal without the grant: fixed text for each kind. */
const FIXED_ERRORS: Partial<Record<string, string>> = {
  conflict: "The note changed while this ran. Run it again.",
  refused: "That was refused.",
  failed: "Something went wrong.",
};

const ACCESS_CHANGED = "This client's access changed while this ran. Try again.";

/** Errors from a scoped command, as the terminal without the grant may have them. */
function fixedError(error: unknown): unknown {
  if (!(error instanceof CommandError) || error instanceof PlainError) return error;
  // A server waiting to start holds the vault: fixed words saying so, and what to run (D's upgrade
  // pass, finding 2), never "That was refused." with no way out.
  if (error instanceof VaultHeldError && error.plain) return error;
  // "No note called …" and a mistyped query mostly repeat what was typed. One can depend on what a
  // note holds ("This pattern finds too much"), so a guest is told it only after the rights and
  // hand-over checks (runForGuest).
  if (error.code === "not_found" || error.code === "usage") return error;
  return new CommandError(error.code, FIXED_ERRORS[error.code] ?? "That did not work.");
}

/**
 * Whether the terminal refuses this command until it may see Private notes: it reads note data and
 * has no form that leaves private notes out. The agents' guide marks commands by it; the refusal
 * in runForCli checks it too (with `!scoped`, which it implies there, for the type), and a test
 * holds the two equal.
 */
export function terminalNeedsPrivate(
  command: Pick<Command, "needsVault" | "noNoteData" | "scoped">,
): boolean {
  return Boolean(command.needsVault) && !command.noNoteData && !command.scoped;
}

/**
 * Run a command for its client. `emit`, when given, receives the checked output and writes it: for a
 * terminal holding the grant it runs under the grant lock, so a revocation cannot fall between the
 * last check and the write.
 */
export async function runForClient(
  command: Command,
  ctx: Context,
  input: unknown,
  emit?: (output: unknown) => void,
  /** Write out an error, under the same last check as an answer; then it is thrown as well. */
  emitError?: (error: unknown) => void,
): Promise<Ran> {
  const client = ctx.options.client ?? "cli";
  if (client === "guest") return runForGuest(command, ctx, input, emit, emitError);
  if (client === "control") return runForControl(command, ctx, input, emit);
  if (client !== "cli") {
    const output = await command.run(ctx, input);
    emit?.(output);
    return { output, leftOut: false };
  }
  // Only the fields the command declares reach the terminal, whatever else a run returned.
  const declared = (output: unknown) => command.output.parse(output);
  const ran = await runForCli(
    command,
    ctx,
    input,
    (output) => {
      const out = declared(output);
      emit?.(out);
      return out;
    },
    emitError,
  );
  return ran;
}

async function runForCli(
  command: Command,
  ctx: Context,
  input: unknown,
  deliver: (output: unknown) => unknown,
  emitError?: (error: unknown) => void,
): Promise<Ran> {
  let vaultId: string | undefined;
  try {
    vaultId = command.needsVault ? readSettings(ctx.vault()).settings.id : undefined;
  } catch (error) {
    // Only the vault not there (Context.vault), never any fault met while opening it (ultrareview).
    if (error instanceof CommandError && error.code === "not_found") command.noVault?.();
    throw error;
  }
  const grant = readGrant(vaultId, "cli");

  if (command.noNoteData || !command.needsVault) {
    try {
      const output = await command.run(ctx, input);
      if (command.effects.vault === "write") await ctx.options.settle?.();
      // A command whose answer depends on the grant (`settings show`, the private tags' names):
      // granted, revoked or given again meanwhile, it is not told, as with the commands below.
      if (command.byGrant && vaultId)
        return withGrantLock(vaultId, () => {
          const now = readGrant(vaultId, "cli");
          // Plain: fixed words naming no note, so a terminal without the grant is told them too.
          if (now.granted !== grant.granted || now.revision !== grant.revision)
            throw new PlainError(
              "refused",
              "The terminal's access to Private notes changed while this ran. Run it again.",
            );
          return { output: deliver(output), leftOut: false };
        });
      return { output: deliver(output), leftOut: false };
    } catch (error) {
      // Without the grant, even these give only fixed error text: an error can name a note.
      throw grant.granted ? error : fixedError(error);
    }
  }

  if (grant.granted && vaultId) {
    // Revoked, or revoked and given again, while it ran: nothing is sent, neither its answer nor
    // its error, which can name a note. Checked and written in one step, under the grant lock.
    const stillGranted = () => {
      const now = readGrant(vaultId, "cli");
      if (now.granted !== grant.granted || now.revision !== grant.revision)
        throw new CommandError(
          "refused",
          "The terminal's access to Private notes changed while this ran. Run it again.",
        );
    };
    let output: unknown;
    try {
      output = await command.run(ctx, input);
      if (command.effects.vault === "write") await ctx.options.settle?.();
    } catch (error) {
      return withGrantLock(vaultId, () => {
        stillGranted();
        // Written out here, inside the lock, as an answer is: nothing is told after the check.
        emitError?.(error);
        throw error;
      });
    }
    return withGrantLock(vaultId, () => {
      stillGranted();
      for (const check of ctx.beforeWrite) check();
      return { output: deliver(output), leftOut: false };
    });
  }

  const scoped = command.scoped;
  if (terminalNeedsPrivate(command) || !scoped)
    throw new CommandError(
      "refused",
      `"${command.name}" can show Private notes and does not leave them out yet. To use it from the terminal, let the terminal see Private notes in Pompom's settings.`,
    );

  const index = ctx.index();
  // Ask runs once for this command, however often it is retried: no second model call or save.
  let asked: { key: string; result: ReturnType<NonNullable<ScopedContext["ask"]>> } | undefined;
  const askOnce: NonNullable<ScopedContext["ask"]> = (o) => {
    const key = JSON.stringify([
      o.question,
      o.save,
      o.follow ?? null,
      o.withModelKnowledge ?? false,
    ]);
    if (asked?.key === key) return asked.result;
    const result = (async () => {
      // Model calls happen only in the server (step 15).
      if (!ctx.options.transport)
        throw new PlainError(
          "refused",
          "Ask Pompom from the terminal needs Pompom running. Start it with pompom serve, or keep it running with pompom start.",
        );
      const common = {
        question: o.question,
        vault: ctx.vault(),
        index,
        keychain: ctx.keychain(),
        transport: ctx.transport(),
        records: ctx.writer().records,
        ...(ctx.now !== undefined ? { now: ctx.now } : {}),
        // The terminal gone: the wait for the check ends and nothing is sent (Codex review).
        signal: ctx.options.signal,
      };
      // Follow-ups switched off: one never quietly becomes a fresh question.
      if (!followUpsOn(ctx) && (o.follow || o.withModelKnowledge))
        throw new PlainError("refused", "Follow-up questions are switched off in this Pompom.");
      const answer = followUpsOn(ctx)
        ? await askInThread({
            ...common,
            threads: ctx.writer().records.threads,
            owner: { vault: ctx.vault().root, client: "terminal" },
            ...(o.follow ? { thread: o.follow } : {}),
            ...(o.withModelKnowledge ? { withModelKnowledge: true } : {}),
          })
        : await ask(common);
      const sources = answerCheck(ctx.vault(), index, answer.id);
      // A follow-up's answer was made from earlier turns too: every one must still be public when
      // the answer is written out, or it is withheld.
      const owner = { vault: ctx.vault().root, client: "terminal" as const };
      const check = () => {
        sources();
        if (!answer.thread) return;
        const t = ctx.writer().records.threads.get(answer.thread, owner, ctx.now ?? Date.now());
        if (!t || routeFor(checkChain(ctx.vault(), index, t.turns, "setting")) !== "cloud")
          throw new AskChanged();
      };
      // Checked before anything is saved, as well as just before the answer is written out.
      if (o.save) check();
      const path = o.save
        ? saveAnswer({
            id: answer.id,
            vault: ctx.vault(),
            index,
            writer: ctx.writer(),
            ...(ctx.now !== undefined ? { now: ctx.now } : {}),
          }).path
        : undefined;
      return { answer, check, ...(path ? { path } : {}) };
    })();
    asked = { key, result };
    return result;
  };
  // Task writes, each done once for this command however often it is retried.
  const done = new Map<string, unknown>();
  const once = <T>(key: string, fn: () => T): T => {
    if (!done.has(key)) done.set(key, fn());
    return done.get(key) as T;
  };
  const taskDeps = {
    vault: ctx.vault(),
    index,
    writer: ctx.writer(),
    restricted: true,
    ...(ctx.now !== undefined ? { now: ctx.now } : {}),
  };
  const taskWrites: NonNullable<ScopedContext["taskWrites"]> = {
    add: (o) => once(`add${JSON.stringify(o)}`, () => addTask(taskDeps, o)),
    tick: (o) => once(`tick${JSON.stringify(o)}`, () => tickTask(taskDeps, o)),
    move: (o) => once(`move${JSON.stringify(o)}`, () => moveTask(taskDeps, o)),
    moveAll: (o) => once(`moveAll${JSON.stringify(o)}`, () => moveTasks(taskDeps, o)),
    skip: (o) => once(`skip${JSON.stringify(o)}`, () => skipTask(taskDeps, o)),
    stopRepeat: (o) => once(`stopRepeat${JSON.stringify(o)}`, () => stopRepeat(taskDeps, o)),
    changeRepeat: (o) => once(`changeRepeat${JSON.stringify(o)}`, () => changeRepeat(taskDeps, o)),
  };
  const pinDeps = {
    index,
    writer: ctx.writer(),
    author: AUTHOR,
    restricted: true,
  };
  const pinWrites: NonNullable<ScopedContext["pinWrites"]> = {
    add: (o) => once(`pinAdd${JSON.stringify(o)}`, () => addPin(pinDeps, o)),
    remove: (o) => once(`pinRemove${JSON.stringify(o)}`, () => removePin(pinDeps, o)),
    move: (o) => once(`pinMove${JSON.stringify(o)}`, () => movePin(pinDeps, o)),
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = readPolicy(ctx.vault()).revision;
    // The index must have classified its notes under the private tags in force now.
    if (index.policyRevision() !== before)
      throw new CommandError(
        "failed",
        "Pompom is catching up with a change to the private tags. Try again in a moment.",
      );
    const scope = new Scope(index, ctx.vault());
    const checks: (() => void)[] = [];
    let output: unknown;
    try {
      output = await scoped.call(
        command,
        {
          scope,
          caller: "terminal",
          ...(ctx.now !== undefined ? { now: ctx.now } : {}),
          ...(ctx.options.signal ? { signal: ctx.options.signal } : {}),
          ...(ctx.options.settle ? { settle: ctx.options.settle } : {}),
          // Without the grant, no call's notes: whether a note sent then may be shown now cannot
          // be established safely after moves, deletions and reused paths.
          calls: (limit) =>
            ctx
              .writer()
              .records.calls(limit)
              .map(({ receipt: _receipt, ...rest }) => rest),
          outbound: () => outboundCallRows(ctx.cacheDir(), machineDir(), true),
          bundle: (r) => {
            scope.noteHidden();
            return contextBundle({
              ...r,
              vault: ctx.vault(),
              index,
              vaultId: vaultId as string,
              granted: false,
            });
          },
          // Public notes only, and nothing said of private ones: not even that some were left out.
          handover: (r) =>
            buildHandover(
              {
                vault: ctx.vault(),
                index,
                mode: "terminal",
                now: ctx.now ?? Date.now(),
                findNote: (name) => scope.findNote(name).path,
              },
              r,
            ),
          ask: askOnce,
          askThreads: {
            list: () =>
              followUpsOn(ctx)
                ? ctx
                    .writer()
                    .records.threads.list(
                      { vault: ctx.vault().root, client: "terminal" },
                      ctx.now ?? Date.now(),
                    )
                    .map((t) => listed(ctx, t, true))
                : [],
          },
          taskWrites,
          pinWrites,
          atHand: {
            opens: () => {
              const record = OpenRecord.ifExists(ctx.cacheDir(), ctx.vault().root);
              try {
                return record?.all(ctx.now ?? Date.now()) ?? [];
              } finally {
                record?.close();
              }
            },
            remembering: () => remembering(ctx.vault()),
            lastSave: (since, accept) => lastSave(ctx.writer().records.db, since, accept),
            authors: (paths) => lastAuthors(ctx.writer().records.db, paths),
          },
          missedKeys: () => missedKeys(ctx.writer().records),
          quiet: () =>
            new Set(
              readSettings(ctx.vault())
                .settings.migrations.filter((m) => !m.undone)
                .flatMap((m) => m.quiet ?? []),
            ),
          notifications: () => readSettings(ctx.vault()).settings.notifications,
          openReminders: () => ctx.writer().records.openReminders(),
          focus: () => ctx.writer().records.focusAt(ctx.now ?? Date.now()),
          reminderStates: () =>
            new Map([...ctx.writer().records.reminderStates()].map(([k, v]) => [k, v.state])),
          beforeWrite: (check) => checks.push(check),
          captures: {
            list: () =>
              scopedQueue(ctx, vaultId, (q) =>
                listCaptures(q, { scoped: true, now: ctx.now ?? Date.now() }),
              ),
            show: (id, full) =>
              scopedQueue(ctx, vaultId, (q) =>
                showCapture(q, id, {
                  scoped: true,
                  now: ctx.now ?? Date.now(),
                  ...(full ? { full: true } : {}),
                }),
              ),
          },
        },
        input,
      );
    } catch (error) {
      throw fixedError(error);
    }
    // The private tags did not change while it ran: what it read was judged by the right ones.
    // A command that wrote hands over its output once the index has its changes; the last checks
    // come after that wait, so nothing changes between them and the hand-over.
    if (command.effects.vault === "write") await ctx.options.settle?.();
    if (readPolicy(ctx.vault()).revision === before) {
      // The command's own last checks, in the same step as the write.
      try {
        for (const check of checks) check();
      } catch (error) {
        throw fixedError(error);
      }
      return { output: deliver(output), leftOut: scope.leftOut };
    }
  }
  throw new CommandError("failed", "The private tags kept changing while this ran. Try again.");
}

/** The vault's capture queue, opened only to read (no recovery), for the scoped terminal. */
function scopedQueue<T>(ctx: Context, vaultId: string | undefined, fn: (q: CaptureQueue) => T): T {
  if (!vaultId) throw new PlainError("refused", "Open this vault in Pompom first.");
  const { queue } = openQueue(ctx.vault().root, vaultId);
  try {
    return fn(queue);
  } finally {
    queue.close();
  }
}

/** What an outside client hears when it may not do something: the same whatever the reason. */
const NOT_ALLOWED = "This client may not do that. Ask for it in Pompom's settings.";

/**
 * An outside client (step 14). Default deny: only commands the registry marks for clients, at or
 * below the client's approved scope as its record says now. Its identity is the id the server found
 * from its token. The command reads and writes through the strong boundary with that identity; at
 * hand-over, under the grant lock, the client's rights must be exactly as they were.
 */
async function runForGuest(
  command: Command,
  ctx: Context,
  input: unknown,
  emit?: (output: unknown) => void,
  emitError?: (error: unknown) => void,
): Promise<Ran> {
  const declared = (output: unknown) => command.output.parse(output);
  if (!command.guest) throw new PlainError("refused", NOT_ALLOWED);
  // Asking to connect needs no rights: it only makes a request a person approves.
  if (command.guest === "connect") {
    try {
      const out = declared(await command.run(ctx, input));
      emit?.(out);
      return { output: out, leftOut: false };
    } catch (error) {
      throw fixedError(error);
    }
  }
  const id = ctx.options.guest?.id;
  const vaultId = readSettings(ctx.vault()).settings.id;
  const rights = id && vaultId ? clientRights(vaultId, id) : null;
  if (!id || !vaultId || !rights) throw new PlainError("refused", NOT_ALLOWED);
  // The same check `guide` lists this client's tools by.
  if (!guestMayRun(command, rights)) throw new PlainError("refused", NOT_ALLOWED);
  // A field for the user alone (`ownerOnly`), never a program's to give, whatever the command.
  if (
    command.ownerOnly?.some(
      (f) =>
        typeof input === "object" &&
        input !== null &&
        f in input &&
        (input as Record<string, unknown>)[f] !== undefined,
    )
  )
    throw new PlainError("refused", NOT_ALLOWED);
  let output: unknown;
  // Without Private access, a command that reads everything in `run` is given only what may be seen.
  const scoped = !rights.private && command.guestScoped ? command.scoped : undefined;
  if (scoped) {
    // As for the terminal without the grant: the index must have classified its notes under the
    // private tags in force now, and they must not change before the hand-over (Codex, 17 November
    // 2026). Fixed words, naming no note. A conflict (409), where the terminal says "failed": a
    // program reads it as "try again", and the terminal retries the tags' change itself.
    const policy = readPolicy(ctx.vault()).revision;
    if (ctx.index().policyRevision() !== policy)
      throw new PlainError(
        "conflict",
        "Pompom is catching up with a change to the private tags. Try again in a moment.",
      );
    ctx.beforeWrite.push(() => {
      if (readPolicy(ctx.vault()).revision !== policy)
        throw new PlainError("conflict", "The private tags changed while this ran. Try again.");
    });
  }
  try {
    output = scoped
      ? await scoped.call(
          command,
          {
            scope: new Scope(ctx.index(), ctx.vault()),
            caller: `guest:${id}`,
            ...(ctx.now !== undefined ? { now: ctx.now } : {}),
            ...(ctx.options.signal ? { signal: ctx.options.signal } : {}),
            // A scoped command's own last checks run at the hand-over, under the grant lock.
            beforeWrite: (check) => ctx.beforeWrite.push(check),
          },
          input,
        )
      : await command.run(ctx, input);
    if (command.effects.vault === "write") await ctx.options.settle?.();
  } catch (error) {
    // An error can depend on what a note holds ("This pattern finds too much"), so it is told only
    // to a client whose rights still stand, as an answer is below (Codex, via Stream A, 17 November
    // 2026).
    // The hand-over checks run too: a note read before the error may have been made private since.
    // Written out here, inside the lock, as the terminal's error is: nothing is told after the check.
    throw withGrantLock(vaultId, () => {
      let told: unknown;
      if (!rightsUnchanged(vaultId, id, rights)) told = new PlainError("refused", ACCESS_CHANGED);
      else {
        try {
          for (const check of ctx.beforeWrite) check();
          told = fixedError(error);
        } catch (checkError) {
          told = fixedError(checkError);
        }
      }
      emitError?.(told);
      return told;
    });
  }
  // Said whenever the vault holds notes this client cannot see, never only when one matched.
  // An answer with no note data says nothing of them: it must not tell whether hidden notes exist.
  let leftOut = false;
  if (!rights.private && !command.noNoteData) {
    const scope = new Scope(ctx.index(), ctx.vault());
    scope.noteHidden();
    leftOut = scope.leftOut;
  }
  return withGrantLock(vaultId, () => {
    if (!rightsUnchanged(vaultId, id, rights)) throw new PlainError("refused", ACCESS_CHANGED);
    try {
      for (const check of ctx.beforeWrite) check();
    } catch (error) {
      throw fixedError(error);
    }
    const out = declared(output);
    emit?.(out);
    return { output: out, leftOut };
  });
}

/**
 * What the control socket is answered (docs/markdown-reader-step3-plan.md): any program running as
 * the user can reach it, so it is told only that it was done, how it was shown, and counts. Never a note's
 * path, a grant's place or anything a Private note holds: what was opened is shown only on Pompom's
 * signed-in screens.
 */
export interface ControlAnswer {
  ok: true;
  shown?: "tab" | "new tab" | false;
  /** Why it was not shown, in fixed words. */
  reason?: "request" | "busy" | "screen" | "failed";
  /** How many were opened, and how many refused. */
  opened?: number;
  refused?: number;
  /** Pompom installed as an app: its own window was raised (for the terminal's words, 11 November 2026). */
  app?: true;
  /** Pompom's window came forward without the place: its page had not connected (dock-step3, 3.1). */
  placed?: false;
}

const SHOWN = new Set<unknown>(["tab", "new tab", false]);
const REASONS = new Set<unknown>(["request", "busy", "screen", "failed"]);
const count = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 10_000;

/** A command's output as the control client may have it: the fields above, nothing else. */
export function controlAnswer(output: unknown): ControlAnswer {
  const o = (typeof output === "object" && output !== null ? output : {}) as Record<
    string,
    unknown
  >;
  return {
    ok: true,
    ...(SHOWN.has(o.shown) ? { shown: o.shown as NonNullable<ControlAnswer["shown"]> } : {}),
    ...(REASONS.has(o.reason) ? { reason: o.reason as NonNullable<ControlAnswer["reason"]> } : {}),
    ...(count(o.opened) ? { opened: o.opened as number } : {}),
    ...(count(o.refused) ? { refused: o.refused as number } : {}),
    // Exactly true or nothing: a flag, never a value carried through.
    ...(o.app === true ? { app: true as const } : {}),
    ...(o.placed === false ? { placed: false as const } : {}),
  };
}

/** What an error says to the control client: fixed words for each kind, Pompom's own fixed text. */
const CONTROL_ERRORS: Record<string, string> = {
  not_found: "Nothing was found to open.",
  usage: "That is not a request Pompom takes.",
  refused: "That was refused.",
  conflict: "That changed while it ran. Try again.",
  failed: "Something went wrong.",
};
function controlError(error: unknown): unknown {
  if (error instanceof PlainError) return error;
  const code = error instanceof CommandError ? error.code : "failed";
  return new PlainError(code, CONTROL_ERRORS[code] ?? "That did not work.");
}

/**
 * A command run for the server itself with a file attached (the Dock app's drop, docs/dock-steps4-6-
 * plan.md, 4.3): only a command that takes the attachment's route, never with inputs, and its answer
 * kept whole for the server's own use (it never leaves to a client as is). The server runs commands
 * only through core (no-other-way-out.test.ts): this is that way for an attachment.
 */
export async function runAttached(command: Command, ctx: Context): Promise<unknown> {
  const attachment = ctx.options.attachment;
  if (!attachment || !mayAttach(command, attachment))
    throw new CommandError("not_found", "No such command");
  return command.run(ctx, {} as never);
}

async function runForControl(
  command: Command,
  ctx: Context,
  input: unknown,
  emit?: (output: unknown) => void,
): Promise<Ran> {
  let output: ControlAnswer;
  try {
    output = controlAnswer(await command.run(ctx, input));
  } catch (error) {
    throw controlError(error);
  }
  emit?.(output);
  return { output, leftOut: false };
}

/** The listener a request came in on: the signed-in browser's, or the CLI's Unix socket. */
export type Listener = "browser" | "cli";

/**
 * The server's status, as each listener may have it. The browser sees everything. The CLI's socket
 * gets only what it needs to route commands: which vault, and which server.
 */
export function statusFor(
  listener: Listener,
  status: { vault: string; instance: string; protocol: number; version: string } & Record<
    string,
    unknown
  >,
): Record<string, unknown> {
  return listener === "browser"
    ? status
    : {
        vault: status.vault,
        instance: status.instance,
        protocol: status.protocol,
        version: status.version,
      };
}

/**
 * Whether a file under `/file/` may be served on this listener. Only the browser's listener serves
 * files; the CLI reads notes through its commands, which leave out what it may not see.
 */
export const mayServeFile = (listener: Listener) => listener === "browser";

/** A live change event, as each listener may have it. Only the browser's listener has a feed. */
export function eventFor(listener: Listener, event: unknown): unknown | null {
  return listener === "browser" ? event : null;
}
