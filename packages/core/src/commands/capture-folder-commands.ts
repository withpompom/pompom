// Captures from a phone (docs/drop-folder-plan.md, section 4): choosing the drop folder. Every
// `capture folder` command is the owner's alone: Pompom's own page and the terminal, never MCP or
// another program, so no agent can move the folder or switch watching off. Over HTTP a folder is
// named only by a found place's id or the system's own picker, never by a path.
import { resolve } from "node:path";
import { z } from "zod";
import {
  type ChooseOptions,
  chooseFolder,
  DropRefused,
  type DropSetting,
  dropFolderOff,
  dropFolderState,
  type FoundPlace,
  foundPlaces,
  useFoundPlace,
} from "../capture/drop-folder.ts";
import { PanelBusy } from "../opened/choose.ts";
import { ownPlaces, vaultIdOf } from "../opened/open.ts";
import { placeEnv } from "../opened/places.ts";
import { platform } from "../platform/platform.ts";
import { NoDialog } from "../platform/types.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";

// After 0.1, with the phone's app: off by default (features.ts, "drop-folder").
const PIECE = "drop-folder" as const;

/**
 * Where no folder window can be shown: the drop folder's own ways in from a terminal, never
 * `pompom open`, whose grant would then stand in the drop folder's way.
 */
function noFolderWindow(): string {
  const words =
    "Pompom cannot show a folder window here. In a terminal: pompom capture folder set <path to an empty folder>, or pompom capture folder use <place> to make Pompom Inbox in a service it found (pompom capture folder places lists them).";
  // A typed path in ~/Library, where the cloud drives are, is refused on a Mac (guarded).
  return placeEnv().system === "darwin"
    ? `${words} On a Mac, a folder in a cloud drive is reached with use: macOS guards a typed path there.`
    : words;
}
const OWNER = ["cli", "browser"] as const;

const SERVICES = ["iCloud Drive", "Google Drive", "Dropbox", "OneDrive", "Syncthing"] as const;

const folderOut = z.object({
  state: z.enum(["off", "ready", "gone", "changed", "another", "unreadable"]),
  /** The folder's path: the owner's own screen and terminal only. */
  path: z.string().optional(),
  service: z.enum(SERVICES).optional(),
  /** When it was chosen: only files made after are taken. */
  since: z.number().optional(),
  /** Why it cannot be read, in words for the user. */
  message: z.string().optional(),
});

const placeOut = z.object({
  id: z.string(),
  service: z.enum(SERVICES),
  account: z.string().optional(),
});

function placesHere(ctx: Context): FoundPlace[] {
  const own = ownPlaces(ctx);
  const env = placeEnv();
  return foundPlaces(own.home, platform().system, {
    windowsOneDrive: env.windows?.().oneDrive ?? [],
  });
}

function options(ctx: Context): ChooseOptions {
  return {
    own: ownPlaces(ctx),
    vaultId: vaultIdOf(ctx),
    found: placesHere(ctx),
    ...(ctx.now !== undefined ? { now: ctx.now } : {}),
  };
}

/** Choosing, with a refusal turned into the command's own error. */
function refusedAsError<T>(f: () => T): T {
  try {
    return f();
  } catch (error) {
    if (error instanceof DropRefused)
      throw new CommandError("refused", error.message, { reason: error.reason });
    throw error;
  }
}

function shown(s: DropSetting) {
  return { path: s.path, ...(s.service ? { service: s.service } : {}), since: s.at };
}

const STATE_WORDS: Record<z.infer<typeof folderOut>["state"], string> = {
  off: "No folder is set for your phone. Choose one in Settings, Capture, From your phone.",
  ready: "Ready. Taken while Pompom is running.",
  gone: "The folder is gone. Choose again in Settings.",
  changed: "The folder changed. Choose again in Settings.",
  another: "Another computer's Pompom uses this folder.",
  unreadable: "Pompom could not read this folder.",
};

export const captureFolder = defineCommand({
  name: "capture folder",
  feature: PIECE,
  noNoteData: true,
  summary: "Show the folder your phone saves into and whether Pompom can read it",
  input: z.object({}).strict(),
  output: folderOut,
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: [...OWNER],
  needsVault: true,
  run(ctx) {
    const s = dropFolderState(undefined, vaultIdOf(ctx));
    if (s.state === "off") return { state: "off" as const };
    return {
      state: s.state,
      ...shown(s.setting),
      ...(s.state === "unreadable" ? { message: s.message } : {}),
    };
  },
  format: (o) =>
    [
      o.path ? `${o.path}${o.service ? ` (${o.service})` : ""}` : undefined,
      o.message ?? STATE_WORDS[o.state],
    ]
      .filter(Boolean)
      .join("\n"),
});

export const captureFolderPlaces = defineCommand({
  name: "capture folder places",
  feature: PIECE,
  noNoteData: true,
  summary: "List the sync services on this computer where Pompom can make Pompom Inbox",
  input: z.object({}).strict(),
  output: z.object({ places: z.array(placeOut) }),
  effects: { vault: "none", cache: "none" },
  forAgents: "use",
  clients: [...OWNER],
  needsVault: true,
  run(ctx) {
    return {
      places: placesHere(ctx).map((p) => ({
        id: p.id,
        service: p.service,
        ...(p.account ? { account: p.account } : {}),
      })),
    };
  },
  format: (o) =>
    o.places.length === 0
      ? "No sync service found on this computer. Choose a folder your phone syncs instead."
      : o.places
          .map((p) => `${p.id}  ${p.service}${p.account ? ` (${p.account})` : ""}`)
          .join("\n"),
});

export const captureFolderUse = defineCommand({
  name: "capture folder use",
  feature: PIECE,
  noNoteData: true,
  summary: "Make a new Pompom Inbox in a sync service found on this computer, for your phone",
  input: z
    .object({ place: z.string().max(200).describe("A place's id from capture folder places") })
    .strict(),
  positional: ["place"],
  output: folderOut,
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: [...OWNER],
  needsVault: true,
  run(ctx, { place }) {
    const o = options(ctx);
    const found = (o.found ?? []).find((p) => p.id === place);
    if (!found)
      throw new CommandError("not_found", "That service is not on this computer any more.");
    const s = refusedAsError(() => useFoundPlace(found, o));
    return { state: "ready" as const, ...shown(s) };
  },
  format: (o) => `Your phone saves into ${o.path}.`,
});

export const captureFolderSet = defineCommand({
  name: "capture folder set",
  feature: PIECE,
  noNoteData: true,
  summary: "Choose an empty folder your phone syncs, by its path (the terminal only)",
  input: z.object({ path: z.string().max(4096).describe("The folder's path") }).strict(),
  positional: ["path"],
  output: folderOut,
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  // A path only from the terminal: Pompom's page names a folder by a found place or the picker.
  clients: ["cli"],
  needsVault: true,
  run(ctx, { path }) {
    if (ctx.options.client === "browser")
      throw new CommandError("refused", "Choose the folder with Choose a folder.");
    const asked = resolve(ctx.options.cwd ?? process.cwd(), path);
    const s = refusedAsError(() => chooseFolder(asked, "cli", options(ctx)));
    return { state: "ready" as const, ...shown(s) };
  },
  format: (o) => `Your phone saves into ${o.path}.`,
});

export const captureFolderChoose = defineCommand({
  name: "capture folder choose",
  feature: PIECE,
  noNoteData: true,
  summary: "Choose an empty folder your phone syncs, in the system's own folder window",
  input: z.object({}).strict(),
  output: folderOut.extend({ chosen: z.boolean() }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: [...OWNER],
  needsVault: true,
  async run(ctx) {
    const own = ctx.options.client === "browser";
    const chooser = ctx.options.chooser;
    if (!chooser) throw new CommandError("refused", noFolderWindow(), { reason: "no-dialog" });
    // Another program asking through the terminal keeps to the limits on panels it may raise.
    const LIMIT_KEY = "the terminal's panel";
    if (!own && !(ctx.options.panelLimits?.take(LIMIT_KEY) ?? false))
      throw new CommandError(
        "refused",
        "Not shown: past the limits on windows other programs ask for. Try again later.",
      );
    const pageLimits = own ? ctx.options.pageLimits : undefined;
    if (pageLimits && !pageLimits.takePanel())
      throw new CommandError(
        "refused",
        "Not shown: an open window is showing already, or too many were asked for in a minute.",
      );
    let chosen: string | undefined;
    try {
      chosen = await chooser({
        message: own
          ? "Choose an empty folder your phone saves into"
          : "A program asked Pompom to choose the folder your phone saves into. Choose one to allow.",
        kind: "folder",
        ifFree: true,
      });
    } catch (error) {
      if (error instanceof NoDialog)
        throw new CommandError("refused", noFolderWindow(), { reason: "no-dialog" });
      if (error instanceof PanelBusy) {
        pageLimits?.panelNotShown();
        throw new CommandError("refused", "An open window is showing already: choose in it first.");
      }
      throw new CommandError("failed", "The folder window could not be shown.");
    } finally {
      pageLimits?.panelDone();
    }
    if (chosen === undefined) {
      if (!own) ctx.options.panelLimits?.cancelled(LIMIT_KEY);
      return { chosen: false, ...currentShown(vaultIdOf(ctx)) };
    }
    const picked = chosen;
    const s = refusedAsError(() => chooseFolder(picked, "panel", options(ctx)));
    return { chosen: true, state: "ready" as const, ...shown(s) };
  },
  format: (o) => (o.chosen ? `Your phone saves into ${o.path}.` : "Nothing was chosen."),
});

function currentShown(vaultId: string): z.infer<typeof folderOut> {
  const s = dropFolderState(undefined, vaultId);
  if (s.state === "off") return { state: "off" };
  return { state: s.state, ...shown(s.setting) };
}

export const captureFolderOff = defineCommand({
  name: "capture folder off",
  feature: PIECE,
  noNoteData: true,
  summary: "Stop taking captures from your phone's folder (the folder and its files stay)",
  input: z.object({}).strict(),
  output: z.object({ stopped: z.boolean() }),
  effects: { vault: "none", cache: "none" },
  forAgents: "ask",
  clients: [...OWNER],
  needsVault: true,
  run() {
    return { stopped: dropFolderOff() };
  },
  format: (o) =>
    o.stopped
      ? "Pompom no longer takes from your phone's folder. The folder and its files are as they were."
      : "No folder was set for your phone.",
});

export const CAPTURE_FOLDER_COMMANDS = [
  captureFolder,
  captureFolderPlaces,
  captureFolderUse,
  captureFolderSet,
  captureFolderChoose,
  captureFolderOff,
];
