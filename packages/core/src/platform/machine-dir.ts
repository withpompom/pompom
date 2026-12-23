import { join, win32 } from "node:path";
import { APP_ID, APP_NAME } from "./name.ts";

// Where each system keeps Pompom's machine folder, in one small module with nothing else in it: the
// systems' sides use these, and the test guard works out this computer's real folder from them, so
// a test's stand-in for the platform (a Linux side on a Mac, say) never changes which folder the
// guard protects (Codex's recheck, 4 December 2026).

/** macOS: ~/Library/Application Support/Pompom. */
export const macMachineDir = (home: string): string =>
  join(home, "Library", "Application Support", APP_NAME);

/** Linux: $XDG_DATA_HOME/pompom when it is absolute, else ~/.local/share/pompom. */
export const linuxMachineDir = (home: string, env: NodeJS.ProcessEnv): string =>
  join(
    env.XDG_DATA_HOME?.startsWith("/") ? env.XDG_DATA_HOME : join(home, ".local", "share"),
    APP_ID,
  );

/** Windows: %LOCALAPPDATA%\Pompom when it is a drive path, else ~\AppData\Local\Pompom. */
export const windowsMachineDir = (home: string, env: NodeJS.ProcessEnv): string =>
  join(
    env.LOCALAPPDATA && /^[A-Za-z]:\\/.test(env.LOCALAPPDATA)
      ? env.LOCALAPPDATA
      : join(home, "AppData", "Local"),
    APP_NAME,
  );

/** The machine folder on the system this process really runs on. */
export function hostMachineDir(home: string, env: NodeJS.ProcessEnv): string {
  return process.platform === "darwin"
    ? macMachineDir(home)
    : process.platform === "win32"
      ? windowsMachineDir(home, env)
      : linuxMachineDir(home, env);
}

/** Where Windows keeps APPDATA when it is unset: Claude Desktop's settings follow it there. */
export function hostDefaultSettingsDir(home: string): string {
  return win32.join(home, "AppData", "Roaming");
}
