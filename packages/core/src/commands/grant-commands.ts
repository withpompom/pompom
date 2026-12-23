// Whether the CLI may see Private notes (decision 11). Anyone may ask; only the browser may give or
// take back the grant, so no program can grant itself: the server lets only its signed-in browser
// listener run these, and the CLI never lists them.
import { z } from "zod";
import { readGrant, setGrant } from "../privacy/grants.ts";
import { readSettings } from "../vault/settings.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";

const READS = { vault: "read", cache: "read" } as const;

const state = z.object({
  client: z.literal("cli"),
  granted: z.boolean(),
  revision: z.number(),
});

function vaultIdOf(ctx: Context): string {
  const id = readSettings(ctx.vault()).settings.id;
  if (!id) throw new CommandError("refused", "This vault has no id yet; open it in Pompom first.");
  return id;
}

export const grantStatus = defineCommand({
  name: "grant status",
  noNoteData: true,
  summary: "Whether the terminal may see Private notes",
  input: z.object({}),
  output: state,
  effects: READS,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: true,
  run(ctx) {
    const g = readGrant(readSettings(ctx.vault()).settings.id, "cli");
    return { client: "cli" as const, granted: g.granted, revision: g.revision };
  },
  format: (o) =>
    o.granted
      ? "The terminal may see Private notes. Take the grant back in Pompom's settings."
      : "The terminal leaves Private notes out. Grant it access in Pompom's settings.",
});

export const grantPrivate = defineCommand({
  name: "grant private",
  summary: "Let the terminal see Private notes (only from the browser)",
  input: z.object({ client: z.literal("cli").default("cli") }),
  output: state,
  effects: READS,
  clients: ["browser"],
  needsVault: true,
  run(ctx, { client }) {
    const g = setGrant(vaultIdOf(ctx), client, true, ctx.now);
    return { client, granted: g.granted, revision: g.revision };
  },
  format: () => "The terminal may now see Private notes.",
});

export const revokePrivate = defineCommand({
  name: "revoke private",
  summary: "Stop the terminal seeing Private notes (only from the browser)",
  input: z.object({ client: z.literal("cli").default("cli") }),
  output: state,
  effects: READS,
  clients: ["browser"],
  needsVault: true,
  run(ctx, { client }) {
    const g = setGrant(vaultIdOf(ctx), client, false, ctx.now);
    return { client, granted: g.granted, revision: g.revision };
  },
  format: () => "The terminal leaves Private notes out again.",
});

export const GRANT_COMMANDS = [grantStatus, grantPrivate, revokePrivate];
