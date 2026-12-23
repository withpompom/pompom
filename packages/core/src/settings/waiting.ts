// The strip, the terminal and the page's quiet signs share these kinds and words.
import { z } from "zod";
import { SETTING_NAMES } from "./names.ts";
import { PROBLEM_HIDDEN } from "./show.ts";

function kind<K extends string, W extends boolean, D extends z.ZodType>(
  name: K,
  waits: W,
  data: D,
  key: (data: z.infer<D>) => string,
  words: (data: z.infer<D>) => string,
) {
  return {
    key,
    waits,
    words,
    schema: z.object({
      key: z.string(),
      kind: z.literal(name),
      waits: z.literal(waits),
      words: z.string(),
      data,
    }),
    make: (data: z.infer<D>) => ({ key: key(data), kind: name, waits, words: words(data), data }),
  };
}

export const WAITING = {
  program: kind(
    "program",
    true,
    z.object({ id: z.string(), name: z.string(), scope: z.enum(["read", "append"]) }),
    (d) => `program:${d.id}`,
    (d) =>
      `${d.name} asks to ${d.scope === "read" ? "read your notes" : "read your notes and add notes of its own"}.`,
  ),
  "settings-file": kind(
    "settings-file",
    true,
    z.object({ setting: z.string().optional(), problems: z.array(z.string()) }),
    (d) =>
      d.problems.length === 1 && d.problems[0] === PROBLEM_HIDDEN
        ? "settings-file"
        : `settings-file:${d.setting && SETTING_NAMES.includes(d.setting) ? d.setting : "other"}`,
    () => "A setting in pompom.yaml has a mistake.",
  ),
  "agents:spelled": kind(
    "agents:spelled",
    true,
    z.object({ name: z.string() }),
    () => "agents:spelled",
    (d) => `Your Guidelines note is named ${d.name}, so AI tools cannot find it.`,
  ),
  "agents:missing": kind(
    "agents:missing",
    false,
    z.union([
      z.object({ state: z.literal("trash"), deletion: z.string() }),
      z.object({ state: z.literal("missing") }),
    ]),
    () => "agents:missing",
    () => "Your Guidelines note (AGENTS.md) is missing, so AI agents cannot see your instructions.",
  ),
  "safe-address": kind(
    "safe-address",
    false,
    z.object({ offer: z.enum(["offer", "finish", "by hand"]), today: z.boolean() }),
    () => "safe-address",
    () => "Pompom's address is not safe yet.",
  ),
};

export const waitingThing = z.discriminatedUnion("kind", [
  WAITING.program.schema,
  WAITING["settings-file"].schema,
  WAITING["agents:spelled"].schema,
  WAITING["agents:missing"].schema,
  WAITING["safe-address"].schema,
]);
export type WaitingThing = z.infer<typeof waitingThing>;
export const needsAnswer = z.object({
  things: z.array(waitingThing),
  safeAddress: z.literal("unknown").optional(),
});
export type NeedsAnswer = z.infer<typeof needsAnswer>;
export interface SafeAddress {
  offer?: "offer" | "finish" | "by hand" | undefined;
  today: boolean;
}

/** Only the files the answer reads. A nested project's AGENTS note is not this vault's. */
export function needsFilesChanged(event: {
  type?: string;
  all?: boolean;
  paths?: string[];
}): boolean {
  return (
    event.type === "changed" &&
    (event.all === true ||
      (event.paths?.some((p) => p === "pompom.yaml" || /^agents\.md$/i.test(p)) ?? false))
  );
}
