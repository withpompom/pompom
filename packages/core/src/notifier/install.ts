// Pompom Notifier (notifications plan): one of the helpers inside the Pompom app, which is built on
// this Mac from the sources Pompom ships, signed with this Mac's own identity and kept in Pompom's
// machine folder (macapp/app.ts). `Notifier/Pompom.app` is a link into that app, kept so the paths
// an older Pompom uses still work. Every program is run by its absolute path, with fixed arguments.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { machineDir } from "../commands/config.ts";
import { buildApp } from "../macapp/app.ts";
import { platform } from "../platform/platform.ts";

/** Where the notifier app is on this Mac (a link into the Pompom app). */
export const notifierApp = () => join(machineDir(), "Notifier", "Pompom.app");
/** Its program, which the server starts with --serve. */
export const notifierProgram = () => join(notifierApp(), "Contents", "MacOS", "PompomNotifier");

/** The build under way, if any: asked for again meanwhile, the same one is waited for. */
let building: Promise<{ app: string }> | undefined;

/**
 * Build the Pompom app, the notifier with it, and put it in place, replacing an older one. Runs
 * without blocking Pompom: each step is its own program with a time limit, and a second request
 * shares the first.
 */
export function installNotifier(): Promise<{ app: string }> {
  building ??= buildApp({ secrets: platform().secrets() })
    .then(() => ({ app: notifierApp() }))
    .finally(() => {
      building = undefined;
    });
  return building;
}

/** Open the app once by itself, so macOS asks whether Pompom may show notifications. */
export function askPermission(): void {
  execFileSync("/usr/bin/open", [notifierApp()], { stdio: "ignore" });
}

/** Open System Settings at Notifications: a fixed program with a fixed address, nothing else. */
export function openNotificationSettings(): void {
  execFileSync(
    "/usr/bin/open",
    ["x-apple.systempreferences:com.apple.Notifications-Settings.extension"],
    { stdio: "ignore" },
  );
}
