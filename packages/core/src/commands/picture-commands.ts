// `pompom picture reader` (docs/picture-reader-plan.md, step 5): whether this computer reads the
// words in pictures and whether its reader is well, for the capture card, Ask's line and the doctor.
import { z } from "zod";
import { queueRoot } from "../capture/place.ts";
import { pictureReaderFacts } from "../capture/read/picture-reader.ts";
import { vaultFor } from "./capture-commands.ts";
import { readFailedAgain } from "./pdf-commands.ts";
import { defineCommand } from "./registry.ts";

const answer = z.object({
  supported: z.boolean(),
  well: z.boolean().nullable(),
  reader: z.enum(["vision", "paddle"]).nullable(),
  why: z.string().nullable(),
});
type Answer = z.infer<typeof answer>;

const said = (o: Answer) => {
  if (!o.supported) return `Pompom does not read pictures here: ${o.why ?? "no reader"}.`;
  if (o.well === false) return `Pompom reads pictures here, but ${o.why ?? "its reader failed"}.`;
  return o.well === null
    ? "Pompom reads pictures here. Its reader has not been asked yet (--check)."
    : "Pompom reads pictures here, and its reader is well.";
};

export const pictureReader = defineCommand({
  name: "picture reader",
  noNoteData: true,
  summary: "Whether this computer reads the words in pictures, and whether its reader is well",
  input: z.object({
    check: z.boolean().optional().describe("Ask the reader now"),
  }),
  output: answer,
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run: (ctx, input) =>
    pictureReaderFacts(queueRoot(vaultFor(ctx)), input.check ? { check: true } : {}),
  format: said,
});

export const pictureReaderAgain = defineCommand({
  name: "picture reader-again",
  noNoteData: true,
  summary:
    "Start a new picture reader, after one failed, read again what failed, and say how it is",
  input: z.object({}),
  output: answer,
  effects: { vault: "read", cache: "read", pdfStore: "write" },
  // It ends every reading in hand.
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: true,
  run: async (ctx) => {
    const facts = await pictureReaderFacts(queueRoot(vaultFor(ctx)), { again: true });
    // What failed with the old reader was recorded as read, so only this brings it back (Codex).
    if (facts.well === true) await readFailedAgain(ctx);
    return facts;
  },
  format: said,
});

export const pictureCommands = [pictureReader, pictureReaderAgain];
