// The screen's variables on Linux, read from the user manager: shared by the sign-in browser and
// the file dialog, with nothing else imported, so either can use it.
import { execFile, execFileSync } from "node:child_process";

/** The screen's variables a Linux desktop gives its user services. */
export const SCREEN_VARIABLES = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "XAUTHORITY",
] as const;

/** The user manager's environment, as `systemctl --user show-environment` prints it. */
export function userManagerEnv(): string {
  try {
    return execFileSync("/usr/bin/systemctl", ["--user", "show-environment"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

/** The user manager's environment as last read without waiting, and when. */
let manager: { at: number; text: string } | undefined;
let reading: Promise<void> | undefined;

/**
 * Read the user manager's environment again, without blocking the server (Codex recheck): at most
 * once in 10 seconds, one read at a time. Resolves once the read is done.
 */
export function refreshManagerEnv(now = Date.now()): Promise<void> {
  if (manager && now - manager.at < 10_000) return Promise.resolve();
  reading ??= new Promise<void>((resolve) => {
    execFile(
      "/usr/bin/systemctl",
      ["--user", "show-environment"],
      { encoding: "utf8", timeout: 3000 },
      (error, stdout) => {
        manager = { at: Date.now(), text: error ? (manager?.text ?? "") : String(stdout) };
        reading = undefined;
        resolve();
      },
    );
  });
  return reading;
}

/**
 * The environment the desktop's own settings see: a server started by its login service may have
 * started before the desktop, so the desktop's name and XDG folders are taken from the user
 * manager's environment as last read (refreshManagerEnv, never waited for here); at a terminal, its
 * own. Shared by the desktop entry's refresh and the default app, so both use the same folders
 * (Codex review).
 */
export function desktopEnv(
  own: NodeJS.ProcessEnv = process.env,
  read: () => string = () => {
    void refreshManagerEnv();
    return manager?.text ?? "";
  },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...own };
  if (own.INVOCATION_ID)
    for (const line of read().split("\n")) {
      const eq = line.indexOf("=");
      const key = line.slice(0, eq);
      if (eq > 0 && /^XDG_(CURRENT_DESKTOP|CONFIG_HOME|CONFIG_DIRS|DATA_HOME|DATA_DIRS)$/.test(key))
        env[key] = line.slice(eq + 1);
    }
  return env;
}
