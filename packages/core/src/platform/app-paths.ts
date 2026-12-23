import { lstatSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { ConnectedApp, SystemName } from "./types.ts";

/**
 * Claude Desktop's package on Windows (its MSIX install): Windows keeps a copy of that app's Roaming
 * folder inside the package's own. A file the app made there is the one it reads, so settings
 * written only to %APPDATA%\\Claude reach nothing (a friend's Windows 11, 30 October 2026: Connect
 * Claude Desktop changed nothing).
 */
export const CLAUDE_PACKAGE = "Claude_pzs8sxrjxfjjc";

/** What is at a path, never following a link: a file, a folder, or nothing to use. */
export type Kind = (p: string) => "file" | "folder" | null;
const kindOf: Kind = (p) => {
  try {
    const st = lstatSync(p);
    return st.isFile() ? "file" : st.isDirectory() ? "folder" : null;
  } catch {
    return null;
  }
};

/** Only these fixed locations, never a path supplied by a guest or by an app's settings. */
export function appSettingsFor(
  system: SystemName,
  app: ConnectedApp,
  home: string,
  env: NodeJS.ProcessEnv,
  kind: Kind = kindOf,
): string | null {
  const path = system === "win32" ? win32 : posix;
  if (app === "codex") return path.join(home, ".codex", "config.toml");
  // Antigravity's desktop app and its terminal program (agy) share one MCP settings file, in the
  // same place on every system (docs/conversations-and-assistant-plan.md, Connect Antigravity).
  if (app === "antigravity") return path.join(home, ".gemini", "config", "mcp_config.json");
  if (system === "linux") return null;
  if (system === "darwin")
    return path.join(
      home,
      "Library",
      "Application Support",
      "Claude",
      "claude_desktop_config.json",
    );
  const NAME = "claude_desktop_config.json";
  const local =
    env.LOCALAPPDATA && win32.isAbsolute(env.LOCALAPPDATA)
      ? env.LOCALAPPDATA
      : path.join(home, "AppData", "Local");
  const packaged = path.join(local, "Packages", CLAUDE_PACKAGE, "LocalCache", "Roaming", "Claude");
  const roaming = path.join(
    env.APPDATA && win32.isAbsolute(env.APPDATA)
      ? env.APPDATA
      : path.join(home, "AppData", "Roaming"),
    "Claude",
  );
  // The settings the app reads: the packaged app's own copy when it has one; else a file already in
  // AppData, which the packaged app keeps using (moved from the older installer, with other servers
  // in it); else the packaged app's folder once it has run; else AppData.
  if (kind(path.join(packaged, NAME)) === "file") return path.join(packaged, NAME);
  if (kind(path.join(roaming, NAME)) === "file") return path.join(roaming, NAME);
  if (kind(packaged) === "folder") return path.join(packaged, NAME);
  return path.join(roaming, NAME);
}
