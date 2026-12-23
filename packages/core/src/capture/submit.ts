// Submitting a capture (docs/capture-plan.md section 7; docs/capture-step2-plan.md part B): exactly
// three shapes, text, a link or a file, for every client from one schema; anything else is refused.
// A link is stored as text, never fetched. An outside program needs the append right, sends at most
// 100 an hour, names each submission by an id of its own, and is answered only `{ received, id }`:
// the same id with the same content gives the same receipt, with other content "already used".
import { createHash } from "node:crypto";
import { z } from "zod";
import { CommandError } from "../commands/registry.ts";
import { PARTS_FILE } from "./check.ts";
import type { Part } from "./check-worker.ts";
import { type CaptureQueue, CONTENT_LIMIT, MARKED_FILE } from "./queue.ts";
import { SAID } from "./said.ts";

/** A program's submissions an hour. */
export const HOURLY = 100;
const HOUR = 60 * 60_000;

/** The submission's shape: `text`, `url` or `name` and `data`, by its kind, and nothing else. */
export const submitInput = z
  .object({
    id: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[\x21-\x7e]+$/, "printable ASCII, no spaces")
      .optional()
      .describe("Your own id for this submission, so sending it again is answered the same"),
    kind: z.enum(["text", "link", "file"]).describe("text, link or file"),
    text: z.string().optional().describe("The text (kind text)"),
    url: z.string().max(8192).optional().describe("The address (kind link): kept, never fetched"),
    name: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe("The file's name (kind file): a hint only"),
    data: z.string().optional().describe("The file's bytes as base64 (kind file)"),
    said: z
      .enum(SAID)
      .optional()
      .describe(
        "Keep as an answer: the chatbot a pasted answer came from (kind text; the person only)",
      ),
    private: z
      .literal(true)
      .optional()
      .describe(
        "Private whatever its check finds (the person's own routes only; a file from a private place in the vault is sent so)",
      ),
  })
  .strict()
  .superRefine((v, ctx) => {
    const want = { text: ["text"], link: ["url"], file: ["name", "data"] }[v.kind];
    for (const f of ["text", "url", "name", "data"] as const) {
      const has = v[f] !== undefined;
      if (has !== want.includes(f))
        ctx.addIssue({
          code: "custom",
          path: [f],
          message: has ? `not part of a ${v.kind} capture` : `a ${v.kind} capture needs it`,
        });
    }
    if (v.said !== undefined && v.kind !== "text")
      ctx.addIssue({ code: "custom", path: ["said"], message: "an answer is text" });
    if (v.url !== undefined && !/^https?:\/\/\S+$/i.test(v.url))
      ctx.addIssue({ code: "custom", path: ["url"], message: "an http or https address" });
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused
    if (v.name !== undefined && /[/\\\u0000-\u001f]/.test(v.name))
      ctx.addIssue({ code: "custom", path: ["name"], message: "a file's name, not a path" });
    if (v.data !== undefined && !/^[A-Za-z0-9+/]*={0,2}$/.test(v.data))
      ctx.addIssue({ code: "custom", path: ["data"], message: "base64" });
  });
export type SubmitInput = z.infer<typeof submitInput>;

/** The content's bytes, decoded, with the 25 MB limit checked first by length. */
export function contentOf(input: SubmitInput): Uint8Array {
  if (input.kind === "file") {
    const data = input.data ?? "";
    // Checked before decoding, so a huge body is never decoded only to be refused.
    const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    if (Math.floor((data.length * 3) / 4) - pad > CONTENT_LIMIT) throw tooLarge();
    return Buffer.from(data, "base64");
  }
  const text = input.kind === "text" ? (input.text ?? "") : (input.url ?? "");
  if (text.length > CONTENT_LIMIT) throw tooLarge();
  return Buffer.from(text, "utf8");
}

const tooLarge = () =>
  new CommandError("refused", "That is too large to capture: the limit is 25 MB.");

/** The canonical hash: sorted keys over the kind, the content's own hash and the name. */
export function canonicalHash(input: SubmitInput, content: Uint8Array): string {
  const canon = {
    content: createHash("sha256").update(content).digest("hex"),
    kind: input.kind,
    name: input.name ?? null,
  };
  return createHash("sha256").update(JSON.stringify(canon)).digest("hex");
}

/** A submission sent again with the same content: answered with the receipt it already has. */
class Repeat extends Error {
  readonly id: string;
  constructor(id: string) {
    super("repeat");
    this.id = id;
  }
}

export interface Submitter {
  route: "terminal" | "browser" | "program" | "dock" | "screen";
  /**
   * The file's bytes handed over inside the server (`runInternal`, the Dock app's file), in place of
   * the input's `data`, which every other caller must send.
   */
  bytes?: Uint8Array;
  /** A program's id and its name from its approved record, never from what it sent. */
  program?: { id: string; name: string };
  /** A program's capture is published under the grant lock, its right checked again (part A). */
  guarded?: (publish: () => void) => boolean;
  now?: () => number;
}

/** Stage a submission; the capture's id, to check next. */
export function submitCapture(
  q: CaptureQueue,
  input: SubmitInput,
  who: Submitter,
): { received: true; id: string } {
  const content = who.bytes ?? contentOf(input);
  if (content.length > CONTENT_LIMIT) throw tooLarge();
  const now = (who.now ?? Date.now)();
  const program = who.program;
  // A program's captures are named by its approval alone (`source_name`), never by what it says.
  if (program && (input.said !== undefined || input.private !== undefined))
    throw new CommandError("refused", "A program cannot say where a capture came from.");
  if (program && input.id === undefined)
    throw new CommandError("usage", "id: a program names each capture by an id of its own");
  const hash = canonicalHash(input, content);
  const file = input.kind === "text" ? "text.txt" : input.kind === "link" ? "link.txt" : "file";
  const parts: Part[] = [
    { file, as: input.kind, ...(input.name !== undefined ? { name: input.name } : {}) },
  ];
  const files = new Map<string, Uint8Array>([
    [file, content],
    [PARTS_FILE, Buffer.from(`${JSON.stringify(parts)}\n`)],
  ]);
  // Marked beside its files, so a check never clears it and a rebuilt queue still knows it.
  if (input.private) files.set(MARKED_FILE, new Uint8Array());
  const submitId = program ? input.id : undefined;
  try {
    const id = q.stage(
      {
        kind: input.kind,
        route: who.route,
        ...(program ? { sourceName: program.name, submitter: program.id } : {}),
        ...(!program && input.said !== undefined ? { said: input.said } : {}),
        ...(submitId !== undefined ? { submitId, submitHash: hash } : {}),
        files,
        contentBytes: content.length,
        received: now,
        admit: () => {
          if (!program || submitId === undefined) return;
          const r = q.receipt(program.id, submitId);
          if (r) {
            if (r.hash !== hash)
              throw new CommandError("refused", "That id was already used for another capture.");
            if (r.state === "pending")
              throw new CommandError(
                "conflict",
                "That capture is still being received. Try again.",
              );
            throw new Repeat(r.capture);
          }
          if (q.sentSince(program.id, now - HOUR) >= HOURLY)
            throw new CommandError(
              "refused",
              "This program has sent 100 captures in the last hour. Try again later.",
            );
        },
      },
      who.guarded,
    );
    return { received: true, id };
  } catch (e) {
    if (e instanceof Repeat) return { received: true, id: e.id };
    throw e;
  }
}
