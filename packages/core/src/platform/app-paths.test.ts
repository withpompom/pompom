import { win32 } from "node:path";
import { expect, it } from "vitest";
import { appSettingsFor, CLAUDE_PACKAGE } from "./app-paths.ts";

const home = "C:\\Users\\a";
const env = { APPDATA: `${home}\\AppData\\Roaming`, LOCALAPPDATA: `${home}\\AppData\\Local` };
const packaged = win32.join(
  env.LOCALAPPDATA,
  "Packages",
  CLAUDE_PACKAGE,
  "LocalCache",
  "Roaming",
  "Claude",
);

const roaming = `${home}\\AppData\\Roaming\\Claude`;
const name = "claude_desktop_config.json";
const at = (files: string[], folders: string[]) => (p: string) =>
  files.includes(p) ? "file" : folders.includes(p) ? "folder" : null;
const claude = (files: string[], folders: string[]) =>
  appSettingsFor("win32", "claude-desktop", home, env, at(files, folders));

it("finds the Claude Desktop settings its Windows package reads, never hiding a file already in AppData", () => {
  // A friend's Windows 11 (30 October 2026): the packaged app read its own copy, not AppData's.
  const own = win32.join(packaged, name);
  const old = win32.join(roaming, name);
  expect(claude([own, old], [packaged, roaming])).toBe(own);
  // Moved from the older installer: AppData's file, with other servers in it, is the one still read,
  // so Pompom never starts an empty copy that would hide it.
  expect(claude([old], [packaged, roaming])).toBe(old);
  // The packaged app has run but has no settings yet: its own folder.
  expect(claude([], [packaged, roaming])).toBe(own);
  // Not the packaged app: AppData, as before.
  expect(claude([], [roaming])).toBe(old);
  expect(claude([], [])).toBe(old);
});

it("looks in the package only for Claude Desktop on Windows", () => {
  expect(appSettingsFor("darwin", "claude-desktop", "/Users/a", {}, () => "folder")).toBe(
    "/Users/a/Library/Application Support/Claude/claude_desktop_config.json",
  );
  expect(appSettingsFor("win32", "codex", home, env, () => "folder")).toBe(
    `${home}\\.codex\\config.toml`,
  );
});
