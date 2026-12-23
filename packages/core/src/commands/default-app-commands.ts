// `default-app status | set | restore` (docs/markdown-reader-step3-plan.md, "The default app"):
// Pompom made the app that opens Markdown files only when the user asks, with the old one able to go back.
import { z } from "zod";
import {
  type DefaultApps,
  defaultAppStatus,
  restoreDefaultApp,
  setDefaultApp,
} from "../opened/default-app.ts";
import {
  hereOf,
  NO_WINDOWS_SETTINGS,
  namesFor,
  openingWindowsSettings,
} from "../platform/names.ts";
import { platform } from "../platform/platform.ts";
import type { Context } from "./context.ts";
import { CommandError, defineCommand } from "./registry.ts";
import { setUpStep } from "./set-up-step.ts";

const RECORDS = { vault: "none", cache: "none" } as const;

/** Why Pompom cannot be the default app yet, and the step that sets it up. */
const notReadyLine = (ctx: Context) =>
  `${
    platform().system === "darwin"
      ? "Pompom's app for Finder is not set up on this Mac yet, so it cannot be the default app."
      : platform().system === "linux"
        ? "Pompom is not in this desktop's applications yet."
        : "Pompom's launcher for Markdown files is not set up here yet."
  } ${setUpStep(undefined, undefined, ctx.options.client === "browser" ? "page" : "terminal")}`;

/** How to choose an app by hand, in this system's words. */
const chooseLine = () => `To choose one, ${namesFor(hereOf(platform().system)).chooseApp}.`;

function appsFor(ctx: Context): DefaultApps {
  const apps = ctx.options.defaultApps;
  if (apps) return apps;
  throw new CommandError("refused", notReadyLine(ctx));
}

const typeState = z.object({
  ext: z.string(),
  type: z.string(),
  pompom: z.boolean(),
  app: z.string().optional(),
  before: z.string().optional(),
});

export const defaultAppStatusCommand = defineCommand({
  name: "default-app status",
  noNoteData: true,
  feature: "opened-files",
  summary: "Which app opens Markdown files when you double-click them",
  input: z.object({}),
  // Asking is never an error: with no Open to ask, the answer says why (Settings asks on every load).
  output: z.object({ types: z.array(typeState), notReady: z.string().optional() }),
  effects: RECORDS,
  forAgents: "use",
  clients: ["cli", "browser"],
  needsVault: false,
  async run(ctx) {
    const apps = ctx.options.defaultApps;
    if (!apps) return { types: [], notReady: notReadyLine(ctx) };
    return { types: await defaultAppStatus(apps) };
  },
  format: (o) =>
    o.notReady ??
    o.types.map((t) => `.${t.ext}  ${t.pompom ? "Pompom" : (t.app ?? "no app")}`).join("\n"),
});

export const defaultAppSet = defineCommand({
  name: "default-app set",
  noNoteData: true,
  feature: "opened-files",
  summary: "Open Markdown files with Pompom when you double-click them",
  input: z.object({}),
  output: z.object({
    set: z.array(z.string()),
    failed: z.array(z.string()),
    /** Windows: only its own Settings may choose, so it was asked to open them (step 4, part 4). */
    settings: z.literal(true).optional(),
  }),
  effects: RECORDS,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: false,
  async run(ctx) {
    const apps = appsFor(ctx);
    if (apps.settings) {
      if (!(await apps.settings())) throw new CommandError("refused", NO_WINDOWS_SETTINGS);
      return { set: [], failed: [], settings: true as const };
    }
    return setDefaultApp(apps);
  },
  format: (o) =>
    o.settings
      ? openingWindowsSettings("Pompom")
      : o.set.length === 0 && o.failed.length === 0
        ? "Pompom already opens Markdown files."
        : o.failed.length === 0
          ? "Pompom now opens Markdown files."
          : platform().system === "darwin"
            ? "Some Markdown files still open in another app: macOS did not change them."
            : "Some Markdown files still open in another app: Pompom could not change the desktop's list of default apps.",
});

export const defaultAppRestore = defineCommand({
  name: "default-app restore",
  noNoteData: true,
  feature: "opened-files",
  summary: "Use the app that opened Markdown files before Pompom again",
  input: z.object({}),
  output: z.object({
    types: z.array(
      z.object({
        type: z.string(),
        result: z.enum([
          "restored",
          "none recorded",
          "not installed",
          "changed since",
          "not asked",
        ]),
        app: z.string().optional(),
      }),
    ),
    settings: z.literal(true).optional(),
  }),
  effects: RECORDS,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: false,
  async run(ctx) {
    const apps = appsFor(ctx);
    if (apps.settings) {
      if (!(await apps.settings())) throw new CommandError("refused", NO_WINDOWS_SETTINGS);
      return { types: [], settings: true as const };
    }
    return { types: await restoreDefaultApp(apps) };
  },
  format: (o) =>
    o.settings
      ? openingWindowsSettings("another app")
      : o.types.length === 0
        ? "Pompom has not been made the default, so there is nothing to put back."
        : o.types
            .map((t) =>
              t.result === "restored"
                ? `${t.app} opens ${t.type} again.`
                : t.result === "changed since"
                  ? `${t.type}: you chose another app since, so it is left as it is.`
                  : t.result === "not asked"
                    ? `${t.type}: Markdown files are no longer this kind on this computer, so it is left as it is.`
                    : t.result === "none recorded"
                      ? `${t.type}: no app opened it before Pompom. ${chooseLine()}`
                      : `${t.type}: ${t.app} is not installed any more. ${chooseLine()}`,
            )
            .join("\n"),
});
