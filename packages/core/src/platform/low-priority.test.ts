import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { inBackgroundBand, TASKPOLICY } from "./low-priority.ts";

const how = { command: "/usr/bin/sandbox-exec", args: ["-p", "(version 1)", "/bin/echo", "hi"] };

describe("inBackgroundBand", () => {
  it("starts a Mac's command through taskpolicy -b, its own arguments untouched", () => {
    expect(inBackgroundBand(how, { system: "darwin", exists: () => true })).toEqual({
      command: TASKPOLICY,
      args: ["-b", "/usr/bin/sandbox-exec", "-p", "(version 1)", "/bin/echo", "hi"],
    });
  });

  it("starts it as it is without taskpolicy, and on Linux and Windows", () => {
    expect(inBackgroundBand(how, { system: "darwin", exists: () => false })).toBe(how);
    expect(inBackgroundBand(how, { system: "linux", exists: () => true })).toBe(how);
    expect(inBackgroundBand(how, { system: "win32", exists: () => true })).toBe(how);
  });

  it.runIf(process.platform === "darwin")("runs the program, its output and exit kept", () => {
    const c = inBackgroundBand({ command: "/bin/sh", args: ["-c", "echo $0; exit 3", "word"] });
    // The real taskpolicy is where Pompom looks for it, so this went through it.
    expect(c.command).toBe(TASKPOLICY);
    const r = spawnSync(c.command, c.args, { encoding: "utf8" });
    expect(r.stdout).toBe("word\n");
    expect(r.status).toBe(3);
  });
});
