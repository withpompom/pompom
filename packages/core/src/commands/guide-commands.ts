import { z } from "zod";
import { featuresAtStart } from "../features.ts";
import { guideData, guideSchema, helpData, helpSchema } from "../guide/generate.ts";
import { clientRights } from "../privacy/clients.ts";
import { readSettings } from "../vault/settings.ts";
import { defineCommand, PlainError } from "./registry.ts";

export const guide = defineCommand({
  name: "guide",
  summary: "How agents work in Pompom, with its tools and terminal commands",
  input: z.object({}),
  output: guideSchema,
  effects: { vault: "none", cache: "none" },
  clients: ["cli"],
  forAgents: "use",
  guest: "read",
  needsVault: false,
  noNoteData: true,
  localWhen: () => true,
  async run(ctx) {
    const { commandsOn } = await import("./all.ts");
    // The pieces this process runs with, as the server's own routes are made from them.
    const on = commandsOn(ctx.options.features ?? featuresAtStart());
    if (ctx.options.client !== "guest") return guideData(on);
    // An outside client: its rights as its record says now, on the server's own registry and
    // switches, so the tools listed are exactly those the guest wrapper lets it call. The wrapper
    // has refused a client with no approved record before this runs, and refuses the answer if the
    // rights change before it is handed over.
    const id = ctx.options.guest?.id;
    const vaultId = readSettings(ctx.vault()).settings.id;
    const rights = id && vaultId ? clientRights(vaultId, id) : null;
    if (!rights)
      throw new PlainError(
        "refused",
        "This client may not do that. Ask for it in Pompom's settings.",
      );
    return guideData(on, { rights: { scope: rights.scope, private: rights.private } });
  },
  format: (o) => o.markdown,
});

export const help = defineCommand({
  name: "help",
  summary: "The terminal commands, their arguments and results as data",
  input: z.object({}),
  output: helpSchema,
  effects: { vault: "none", cache: "none" },
  clients: ["cli"],
  forAgents: "use",
  needsVault: false,
  noNoteData: true,
  localWhen: () => true,
  async run() {
    const { commandsOn } = await import("./all.ts");
    return helpData(commandsOn());
  },
  // Plain help stays in the CLI; other registry callers can still format its data.
  format: (o) => JSON.stringify(o, null, 2),
});

export const GUIDE_COMMANDS = [guide, help];
