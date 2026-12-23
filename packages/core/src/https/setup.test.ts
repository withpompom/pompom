// "Give Pompom a safe address" (docs/windows-https-plan.md, section 4): where the button shows, its
// limits (one window at a time, three a day, in the machine folder), and the window's own script.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MOST_A_DAY,
  NOT_NOW_RECORD,
  openSetupWindow,
  putSafeAddressAway,
  SETUP_ARGS,
  SETUP_SCRIPT,
  safeAddressNotNow,
  safeAddressOffer,
} from "./setup.ts";
import { type HttpsState, withHttpsLock, writeHttpsFile } from "./state.ts";

let machine: string;
beforeEach(() => {
  machine = mkdtempSync(join(tmpdir(), "pompom-setup-"));
});
afterEach(() => rmSync(machine, { recursive: true, force: true }));

const state = (s: HttpsState) =>
  writeHttpsFile(machine, { v: 1, state: s, host: "t.localhost", authorities: [] });

describe("where the button shows", () => {
  it("only on Windows, by a server its keeper starts, while nothing has moved or been blocked", () => {
    const at = (system: string, byService = true) =>
      safeAddressOffer({ system, machine, byService });
    expect(at("win32")).toBeUndefined(); // no file: a first setup moves at init
    state("plain");
    expect(at("win32")).toBe("offer");
    expect(at("darwin")).toBeUndefined();
    expect(at("win32", false)).toBe("by hand");
    state("keyed");
    expect(at("win32")).toBe("finish");
    state("trusted");
    expect(at("win32")).toBe("finish");
    state("moved");
    expect(at("win32")).toBeUndefined();
    state("blocked");
    expect(at("win32")).toBeUndefined();
  });

  it("puts Today's line away once, for every notebook, kept in the machine folder", () => {
    expect(safeAddressNotNow(machine)).toBe(false);
    putSafeAddressAway(machine);
    expect(safeAddressNotNow(machine)).toBe(true);
    // Kept across days.
    expect(safeAddressNotNow(machine, Date.now() + 3 * 86_400_000)).toBe(true);
    // A file of its own: the windows' record never writes over it, nor it over the record.
    expect(readdirSync(machine).sort()).toEqual([NOT_NOW_RECORD]);
  });
});

describe("the window", () => {
  const started: Array<{ program: string; args: string[]; env: Record<string, string> }> = [];
  let next = 100;
  const start = async (program: string, args: string[], env: Record<string, string>) => {
    started.push({ program, args, env });
    return next++;
  };
  beforeEach(() => {
    started.length = 0;
    next = 100;
  });
  const open = (o: { alive?: (pid: number) => boolean; now?: number; fail?: boolean } = {}) =>
    openSetupWindow({
      machine,
      vault: "C:\\Users\\p\\Notes",
      launcher: "C:\\Users\\p\\AppData\\Local\\Programs\\Pompom\\pompom.cmd",
      start: o.fail
        ? async () => {
            throw new Error("no");
          }
        : start,
      alive: o.alive ?? (() => false),
      env: { SystemRoot: "C:\\Windows" },
      ...(o.now !== undefined ? { now: o.now } : {}),
    });

  it("runs the fixed script through Windows PowerShell, the notebook and launcher in its environment only", async () => {
    expect(await open()).toEqual({ opened: true });
    expect(started[0]?.program).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(started[0]?.args).toEqual(SETUP_ARGS);
    expect(started[0]?.args).not.toContain("-NonInteractive");
    expect(started[0]?.env).toEqual({
      POMPOM_VAULT: "C:\\Users\\p\\Notes",
      POMPOM_LAUNCHER: "C:\\Users\\p\\AppData\\Local\\Programs\\Pompom\\pompom.cmd",
      POMPOM_HTTPS_FILE: win32.join(machine, "https.json"),
    });
    // Nothing of the notebook on the command line.
    expect(started[0]?.args.join(" ")).not.toContain("Notes");
  });

  it("opens one at a time, three a day, and counts nothing for a window that could not open", async () => {
    const now = Date.UTC(2026, 10, 4, 9);
    expect(await open({ now })).toEqual({ opened: true });
    expect(await open({ now, alive: (pid) => pid === 100 })).toMatchObject({
      opened: false,
      reason: "open already",
    });
    expect(await open({ now, fail: true })).toMatchObject({ opened: false, reason: "failed" });
    for (let i = 1; i < MOST_A_DAY; i++) expect(await open({ now })).toEqual({ opened: true });
    expect(await open({ now })).toMatchObject({ opened: false, reason: "too many" });
    // The next day counts afresh.
    expect(await open({ now: now + 86_400_000 })).toEqual({ opened: true });
  });

  it("takes a recorded window for open only for a while, since Windows reuses its number", async () => {
    const now = Date.UTC(2026, 10, 4, 9);
    expect(await open({ now })).toEqual({ opened: true });
    const stillThere = (pid: number) => pid === 100;
    expect(await open({ now: now + 60_000, alive: stillThere })).toMatchObject({
      reason: "open already",
    });
    // Hours later, a process with that number is another program's: the window opens again.
    expect(await open({ now: now + 3 * 60 * 60 * 1000, alive: stillThere })).toEqual({
      opened: true,
    });
  });

  it("opens no window while a move holds the HTTPS lock, and counts nothing", async () => {
    const now = Date.UTC(2026, 10, 4, 9);
    let inner: unknown;
    await withHttpsLock(machine, async () => {
      inner = await open({ now });
    });
    expect(inner).toMatchObject({ opened: false, reason: "open already" });
    for (let i = 0; i < MOST_A_DAY; i++) expect(await open({ now })).toEqual({ opened: true });
  });

  it("says Done and closes only once pompom open ended well and Pompom moved; otherwise waits with what to do", () => {
    expect(SETUP_SCRIPT).toContain("& $env:POMPOM_LAUNCHER open");
    expect(SETUP_SCRIPT).toMatch(/if \(\$ok -and \$moved\)/);
    expect(SETUP_SCRIPT).toContain("Done. Pompom is open at its safe address.");
    expect(SETUP_SCRIPT).toContain("Start-Sleep -Seconds 10");
    expect(SETUP_SCRIPT).toContain("Read-Host 'Press Return to close this window'");
    // It reads nothing from standard input, which is the window's own.
    expect(SETUP_SCRIPT).not.toMatch(/\[Console\]::In/);
  });
});
