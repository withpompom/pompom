import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { linux } from "./linux.ts";
import { macos } from "./macos.ts";
import { platform, platformFor } from "./platform.ts";
import { windows } from "./windows.ts";

/** Another system's code, with POSIX paths or stand-ins, so not run on Windows itself (Windows CI 41877444024). */
const otherSystemsOnly = process.platform === "win32";

describe("the platform layer", () => {
  it.skipIf(otherSystemsOnly)(
    "names only the installed command and each app's own settings on every system",
    () => {
      expect(macos.appSettings("claude-desktop", "/Users/a", {})).toBe(
        "/Users/a/Library/Application Support/Claude/claude_desktop_config.json",
      );
      expect(linux.appSettings("claude-desktop", "/home/a", {})).toBeNull();
      expect(windows.appSettings("claude-desktop", "C:\\Users\\a", {})).toBe(
        "C:\\Users\\a\\AppData\\Roaming\\Claude\\claude_desktop_config.json",
      );
      expect(macos.appSettings("codex", "/Users/a", {})).toBe("/Users/a/.codex/config.toml");
      expect(linux.appSettings("antigravity", "/home/a", {})).toBe(
        "/home/a/.gemini/config/mcp_config.json",
      );
      expect(macos.installedMcpCommand("/Users/a", {})).toEqual([
        "/Users/a/Library/Application Support/Pompom/current/bin/pompom",
      ]);
      expect(linux.installedMcpCommand("/home/a", {})).toEqual([
        "/home/a/.local/share/pompom/current/bin/pompom",
      ]);
      expect(windows.installedMcpCommand("C:\\Users\\a", {})).toEqual([
        "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom\\current\\libexec\\node.exe",
        "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom\\current\\lib\\main.js",
      ]);
    },
  );

  it("picks the side for the system it runs on", () => {
    expect(platform().system).toBe(
      process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux",
    );
    expect(platformFor("darwin")).toBe(macos);
    expect(platformFor("win32")).toBe(windows);
    expect(platformFor("linux")).toBe(linux);
  });

  it.skipIf(otherSystemsOnly)("keeps the Mac's folders where they always were", () => {
    expect(macos.machineDir("/Users/a", { XDG_DATA_HOME: "/x" })).toBe(
      "/Users/a/Library/Application Support/Pompom",
    );
    expect(macos.socketPath("/m", "ab12")).toBe("/m/run/ab12.sock");
    expect(macos.git.nullFile).toBe("/dev/null");
    expect(macos.git.settings).toEqual([]);
  });

  it.skipIf(otherSystemsOnly)(
    "follows XDG_DATA_HOME on Linux only when it is an absolute path",
    () => {
      expect(linux.machineDir("/home/a", {})).toBe("/home/a/.local/share/pompom");
      expect(linux.machineDir("/home/a", { XDG_DATA_HOME: "/data" })).toBe("/data/pompom");
      expect(linux.machineDir("/home/a", { XDG_DATA_HOME: "rel" })).toBe(
        "/home/a/.local/share/pompom",
      );
    },
  );

  it("uses LOCALAPPDATA on Windows, a loopback way in, and git's settings for Windows", () => {
    expect(windows.machineDir("/h", { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" })).toMatch(
      /^C:\\Users\\a\\AppData\\Local[\\/]Pompom$/,
    );
    expect(windows.machineDir("/h", { LOCALAPPDATA: "relative" })).toMatch(/AppData.Local.Pompom$/);
    expect(windows.socketPath("C:\\x", "ab12")).toBe(join("C:\\x", "run", "ab12.key"));
    expect(windows.git.settings).toEqual([
      "core.symlinks=false",
      "core.autocrlf=false",
      "core.longpaths=true",
    ]);
  });

  it("never shows the Mac's own folder or file chooser under the test runner (1 November 2026)", async () => {
    await expect(macos.chooseSource({ kind: "folder", prompt: "p" })).rejects.toThrow(
      /never the system's/,
    );
  });

  it("has Windows' own parts, made freely and never the user's own under the test runner", async () => {
    await expect(windows.secrets().get("a")).rejects.toThrow(/never the person's credentials/);
    await expect(windows.service.status({ vault: "/v" })).rejects.toThrow(/never the real ones/);
    await expect(windows.notify("a", "b")).rejects.toThrow(/never the system's/);
    expect(windows.cliOverLoopback).toBe(true);
    expect(macos.cliOverLoopback).toBe(false);
    expect(windows.git.nullInCache).toBe(true);
  });

  it("has Linux's own parts, made freely and never the user's own under the test runner", async () => {
    await expect(linux.secrets().get("a")).rejects.toThrow(/never the person's keyring/);
    await expect(linux.service.status({ vault: "/v" })).rejects.toThrow(/never the real ones/);
  });

  it("is the only place in core, the server and the CLI that asks which system it is on", () => {
    const root = join(import.meta.dirname, "../../../..");
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "node_modules" && e.name !== "dist" && e.name !== "platform") walk(p);
        } else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) {
          if (
            /process\.platform|node:os"[^\n]*\bplatform\b|\bplatform\(\) === "/.test(
              readFileSync(p, "utf8"),
            )
          )
            found.push(p.slice(root.length + 1));
        }
      }
    };
    for (const d of ["packages/core/src", "packages/server/src", "packages/ai/src", "apps/cli/src"])
      walk(join(root, d));
    expect(found).toEqual([]);
  });
});

describe("the command an outside program is given on Windows (Codex)", () => {
  it("names the real folder of the version current.txt names, never the synthetic current", async () => {
    const { realCommand } = await import("./windows.ts");
    const root = "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom";
    expect(realCommand(root, () => "0.1.0-alpha.18\r\n")).toEqual([
      `${root}\\versions\\0.1.0-alpha.18\\libexec\\node.exe`,
      `${root}\\versions\\0.1.0-alpha.18\\lib\\main.js`,
    ]);
    // A pointer naming a path, or none, is never followed.
    expect(realCommand(root, () => "..\\x")[0]).toBe(`${root}\\current\\libexec\\node.exe`);
  });
});
