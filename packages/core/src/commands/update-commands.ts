// Keeping Pompom up to date (docs/auto-update-plan.md): `pompom version`, `pompom update` (now, with
// --check or --back), and the setting, for the terminal and Pompom's own screens only: never a
// guest, an MCP tool or a vault file (section 7).
import { join } from "node:path";
import { z } from "zod";
import { MACHINE_MONTHS, readOutbound } from "../outbound/log.ts";
import { isBundle, pompomVersion } from "../platform/shipped.ts";
import { type Install, ownInstall, serverRunsFrom } from "../update/stage.ts";
import {
  activateStaged,
  checkForUpdate,
  goBack,
  lockStuckSaid,
  readConfig,
  readState,
  SETTING_DAMAGED,
  setUpdates,
  updateLine,
} from "../update/updater.ts";
import { checkThisVersion } from "../update/version-check.ts";
import { machineDir } from "./config.ts";
import { CommandError, defineCommand, PlainError } from "./registry.ts";

/** This program's install, when the install script made it; the repository never updates itself. */
export function installHere(): Install | undefined {
  // In the bundle this code is lib/main.js, so its version folder is one up.
  return isBundle ? ownInstall(join(import.meta.dirname, "..")) : undefined;
}

// Pompom's own fixed words, naming no note: a PlainError, so a terminal without the Private grant
// is told them too, never only "That was refused." (found with Homebrew on Day 0, 23 December 2026).
const NOT_OURS =
  "This Pompom was not installed by Pompom's install line, so it does not update itself: the way it was installed updates it.";

export const versionCommand = defineCommand({
  name: "version",
  noNoteData: true,
  summary: "Say which version of Pompom this is",
  input: z.object({
    check: z.boolean().default(false).describe("Also check this version can run on this computer"),
  }),
  output: z.object({
    version: z.string(),
    optional: z
      .array(
        z.object({
          name: z.string(),
          loaded: z.boolean(),
          why: z.string().optional(),
          via: z.literal("built-in").optional(),
        }),
      )
      .optional(),
  }),
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["cli"],
  local: true,
  needsVault: false,
  run: async (_ctx, input) => ({
    version: pompomVersion(),
    ...(input.check ? { optional: await checkThisVersion() } : {}),
  }),
  // The version alone on the first line, which is what an updater reads.
  format: (o) => {
    const missing = (o.optional ?? []).filter((p) => !p.loaded).map((p) => p.name);
    const builtIn = (o.optional ?? []).some((p) => p.loaded && p.via === "built-in");
    return [
      o.version,
      ...(missing.length
        ? [`Did not load here, and Pompom runs without them: ${missing.join(", ")}`]
        : []),
      ...(builtIn ? ["Search by meaning and Related run on the slower built-in engine here."] : []),
    ].join("\n");
  },
});

export const updateCommand = defineCommand({
  name: "update",
  noNoteData: true,
  summary: "Check for a new version of Pompom now and move to it once your notes are saved",
  input: z.object({
    check: z.boolean().default(false).describe("Only say whether a newer version exists"),
    back: z.boolean().default(false).describe("Go back to the version before the last update"),
  }),
  output: z.object({ state: z.string(), said: z.string(), version: z.string().optional() }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli"],
  local: true,
  needsVault: false,
  async run(_ctx, input) {
    const install = installHere();
    if (!install) throw new PlainError("refused", NOT_OURS);
    if (input.back) return goBack(install);
    // Asked for at the terminal: staged, then moved now; a running Pompom follows once its words
    // are saved (the server's own switch, which copies its records first).
    const r = await checkForUpdate({ install, checkOnly: input.check, byHand: true });
    if (r.state !== "staged") return r;
    // A running Pompom moves itself, after copying its records and finding nobody writing (Codex):
    // the terminal moves `current` only when none runs.
    if (await serverRunsFrom(install))
      return {
        ...r,
        said: `${r.version} is installed and ready; Pompom moves to it once nobody has written for half an hour.`,
      };
    const moved = await activateStaged(install);
    return moved.state === "moved"
      ? {
          ...moved,
          said: `Installed ${moved.version}. A running Pompom moves to it once your notes are saved.`,
        }
      : moved;
  },
  format: (o) => o.said,
});

const statusOut = z.object({
  updates: z.boolean(),
  own: z.boolean(),
  /** An install of ours whose setting cannot be read. */
  damaged: z.boolean().optional(),
  version: z.string(),
  host: z.string().optional(),
  said: z.string().optional(),
  checked: z.number().optional(),
  /**
   * The update checks and downloads this account's Pompom made, from the Call log's own file: with
   * no vault, `calls list` cannot run, so they show here (docs/outbound-log-plan.md). Newest first.
   */
  calls: z
    .array(
      z.object({
        what: z.enum(["update-check", "update-download"]),
        site: z.string(),
        at: z.number(),
        requests: z.number(),
      }),
    )
    .optional(),
  /** Some calls may be missing from that list. */
  callsIncomplete: z.boolean().optional(),
});

/** The last few are enough here; `calls list` has the rest. */
const STATUS_CALLS = 5;
const CALL_WHAT = { "update-check": "Update check", "update-download": "Update download" } as const;

function updateCalls() {
  const read = readOutbound(machineDir(), Date.now(), MACHINE_MONTHS);
  const calls = read.rows
    .filter((r) => r.kind === "update-check" || r.kind === "update-download")
    .slice(0, STATUS_CALLS)
    .map((r) => ({
      what: r.kind as keyof typeof CALL_WHAT,
      site: r.site,
      at: r.at,
      requests: r.requests,
    }));
  return { calls, ...(read.incomplete ? { callsIncomplete: true } : {}) };
}

export const updateStatus = defineCommand({
  name: "update status",
  noNoteData: true,
  summary: "Whether Pompom keeps itself up to date here, and what the last check found",
  input: z.object({}),
  output: statusOut,
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: ["cli", "browser"],
  // This computer's install: the terminal asks it here, needing no vault or server, and Settings
  // asks the server (a local command has no route, so Settings showed nothing).
  localWhen: () => true,
  needsVault: false,
  run() {
    const install = installHere();
    const config = install ? readConfig(install) : undefined;
    const state = install ? readState(install) : undefined;
    const said =
      install && !config
        ? SETTING_DAMAGED
        : ((install && config?.enabled ? lockStuckSaid(install) : undefined) ??
          (state ? updateLine(state, pompomVersion()) : undefined));
    return {
      updates: config?.enabled === true,
      own: install !== undefined,
      ...(install && !config ? { damaged: true } : {}),
      version: pompomVersion(),
      ...(config ? { host: new URL(config.base).host } : {}),
      ...(said ? { said } : {}),
      ...(state?.lastCheck ? { checked: state.lastCheck } : {}),
      ...updateCalls(),
    };
  },
  format: (o) =>
    !o.own
      ? NOT_OURS
      : o.damaged
        ? `Pompom ${o.version}: ${o.said} pompom update set --on does that.`
        : [
            o.updates
              ? `Pompom ${o.version} keeps itself up to date: it asks ${o.host} once a day.`
              : `Pompom ${o.version}: updates are switched off. pompom update set --on switches them on.`,
            o.said ?? "",
            ...(o.calls ?? []).map(
              (c) =>
                `${new Date(c.at).toISOString().slice(0, 16).replace("T", " ")} UTC  ${CALL_WHAT[c.what]}  ${c.site}  ${c.requests} ${c.requests === 1 ? "request" : "requests"}`,
            ),
            o.callsIncomplete ? "Some calls may be missing from this list." : "",
          ]
            .filter(Boolean)
            .join("\n"),
});

export const updateSet = defineCommand({
  name: "update set",
  noNoteData: true,
  summary: "Switch keeping Pompom up to date on or off on this computer",
  input: z.object({ on: z.boolean().describe("On, or off with --no-on") }),
  output: statusOut,
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: ["cli", "browser"],
  // This computer's install: the terminal asks it here, needing no vault or server, and Settings
  // asks the server (a local command has no route, so Settings showed nothing).
  localWhen: () => true,
  needsVault: false,
  async run(ctx, { on }) {
    const install = installHere();
    if (!install) throw new PlainError("refused", NOT_OURS);
    try {
      await setUpdates(install, on);
    } catch (error) {
      throw new CommandError("refused", (error as Error).message);
    }
    return updateStatus.run(ctx, {}) as z.infer<typeof statusOut>;
  },
  format: (o) => updateStatus.format?.(o) ?? "",
});

export const UPDATE_COMMANDS = [versionCommand, updateCommand, updateStatus, updateSet];
