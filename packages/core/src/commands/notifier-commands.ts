// Pompom Notifier (notifications plan): installing it, and whether it is there. From the terminal
// or Settings; never for outside programs. Run by the server when it is up, so it starts the new
// notifier at once.
import { existsSync } from "node:fs";
import { z } from "zod";
import {
  askPermission,
  installNotifier,
  notifierApp,
  openNotificationSettings,
} from "../notifier/install.ts";
import { CommandError, defineCommand } from "./registry.ts";

const LOCAL = { vault: "none", cache: "none" } as const;
const status = z.object({ installed: z.boolean(), app: z.string() });

export const notifierInstall = defineCommand({
  name: "notifier install",
  noNoteData: true,
  summary:
    "On a Mac: build Pompom's notifier, so reminders come as Pompom with Done, Snooze and Tomorrow",
  input: z.object({}),
  output: status.extend({ started: z.boolean() }),
  effects: LOCAL,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: false,
  async run(ctx) {
    try {
      const { app } = await installNotifier();
      // Started by a running Pompom straight away; it asks macOS itself. Otherwise opened once to ask.
      const started = ctx.options.notifierInstalled?.() === true;
      if (!started) askPermission();
      return { installed: true, app, started };
    } catch (error) {
      throw new CommandError(
        "failed",
        `The notifier could not be built: ${(error as Error).message}`,
      );
    }
  },
  format: (o) =>
    `Installed at ${o.app}.\nmacOS now asks whether Pompom may send notifications: choose Allow (with a Focus on, look in Notification Centre).${o.started ? "" : " Pompom uses it from its next start."}`,
});

export const notificationSettings = defineCommand({
  name: "notifications settings",
  noNoteData: true,
  summary: "On a Mac: open the notification settings, where Pompom is allowed or turned off",
  input: z.object({}),
  output: z.object({ opened: z.boolean() }),
  effects: LOCAL,
  forAgents: "ask",
  clients: ["cli", "browser"],
  needsVault: false,
  run() {
    try {
      openNotificationSettings();
      return { opened: true };
    } catch {
      throw new CommandError("failed", "System Settings could not be opened.");
    }
  },
  format: () => "System Settings is open at Notifications.",
});

export const notifierStatus = defineCommand({
  name: "notifier status",
  noNoteData: true,
  summary: "On a Mac: whether Pompom's notifier is installed",
  input: z.object({}),
  output: status,
  effects: LOCAL,
  forAgents: "use",
  clients: ["cli"],
  local: true,
  needsVault: false,
  run() {
    const app = notifierApp();
    return { installed: existsSync(app), app };
  },
  format: (o) =>
    o.installed ? `Installed at ${o.app}.` : "Not installed: pompom notifier install.",
});

export const NOTIFIER_COMMANDS = [notifierInstall, notifierStatus, notificationSettings];
