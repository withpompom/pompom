import { z } from "zod";
import { listClients } from "../privacy/clients.ts";
import { SETTING_NAMES } from "../settings/names.ts";
import { needsAnswer, type SafeAddress, WAITING, type WaitingThing } from "../settings/waiting.ts";
import type { Context } from "./context.ts";
import { settingsShow } from "./file-commands.ts";
import { defineCommand } from "./registry.ts";

export type WaitingProgram = { id: string; name: string; scope: "read" | "append" };
export function waitingPrograms(vaultId: string | undefined): WaitingProgram[] {
  return vaultId
    ? listClients(vaultId)
        .filter((c) => c.state === "waiting")
        .map(({ id, name, scope }) => ({ id, name, scope }))
        .sort((a, b) => a.id.localeCompare(b.id))
    : [];
}

/** Built only from settings show's filtered answer; never reads a problem or a deletion beside it. */
export async function readNeeds(
  ctx: Context,
  machine?: { programs: WaitingProgram[]; safeAddress: SafeAddress },
) {
  const shown = await settingsShow.run(ctx, {});
  const things: WaitingThing[] = (machine?.programs ?? waitingPrograms(shown.settings.id)).map(
    WAITING.program.make,
  );
  const problems = new Map<string, Extract<WaitingThing, { kind: "settings-file" }>>();
  for (const problem of shown.problems) {
    const name = /^"([^"]+)" makes no sense as written/.exec(problem)?.[1];
    const setting = name && SETTING_NAMES.includes(name) ? name : undefined;
    const thing = WAITING["settings-file"].make({
      ...(setting ? { setting } : {}),
      problems: [problem],
    });
    const previous = problems.get(thing.key);
    if (previous) previous.data.problems.push(problem);
    else problems.set(thing.key, thing);
  }
  things.push(...problems.values());
  const g = shown.guidelines;
  if (g !== "here")
    things.push(
      typeof g === "object" && "spelled" in g
        ? WAITING["agents:spelled"].make({ name: g.spelled })
        : WAITING["agents:missing"].make(
            typeof g === "object" ? { state: "trash", deletion: g.trash } : { state: "missing" },
          ),
    );
  const safe = machine?.safeAddress;
  if (safe?.offer)
    things.push(WAITING["safe-address"].make({ offer: safe.offer, today: safe.today }));
  return { things, ...(machine ? {} : { safeAddress: "unknown" as const }) };
}

export const settingsNeeds = defineCommand({
  name: "settings needs",
  summary: "Things in Settings that need you or are worth knowing",
  input: z.object({}),
  output: needsAnswer,
  effects: { vault: "read", cache: "read" },
  clients: ["cli", "browser"],
  // Read only, but in the settings family the agent guide asks about (guide/generate.test.ts).
  forAgents: "ask",
  noNoteData: true,
  byGrant: true,
  needsVault: true,
  run: (ctx) => (ctx.options.needs ? ctx.options.needs(ctx) : readNeeds(ctx)),
  format: (out) =>
    [
      ...out.things.map((t) => t.words),
      ...(out.safeAddress === "unknown"
        ? ["Safe address: unknown while Pompom is not running."]
        : []),
    ].join("\n"),
});
