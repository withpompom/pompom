// Every test file gets its own folders for what Pompom keeps per machine and per vault, whatever the
// shell has set, so no test can touch the real ones in ~/Library/Application Support/Pompom.
import { spawnSync } from "node:child_process";
import fs, { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterAll, beforeEach, vi } from "vitest";
// First, before any test can move a variable: the guard notes the account's data folders as the
// runner found them (Codex's review, 3 December 2026).
import "../packages/core/src/platform/test-guard.ts";

// A test's child process that clears VITEST to act as a real one keeps the guard through this.
process.env.POMPOM_TEST_GUARD = "1";
const home = mkdtempSync(join(tmpdir(), "pompom-test-home-"));
const cache = mkdtempSync(join(tmpdir(), "pompom-test-cache-"));
process.env.POMPOM_HOME = home;
process.env.POMPOM_CACHE = cache;
// Grants follow the account, not POMPOM_HOME; only the test runner may move them.
process.env.POMPOM_GRANTS_DIR = join(home, "grants");
// A test that deleted one of these instead of putting it back would send the next test to this
// account's real folders: each test starts with them set again (3 December 2026). Core refuses
// the real folders under the test runner too (platform/test-guard.ts), for a test that deletes
// one and then reaches for it.
const throwaway = {
  POMPOM_HOME: home,
  POMPOM_CACHE: cache,
  POMPOM_GRANTS_DIR: join(home, "grants"),
} as const;
beforeEach(() => {
  for (const [name, value] of Object.entries(throwaway))
    if (process.env[name] === undefined) process.env[name] = value;
});
// No test shows a real system dialog (a folder or file chooser) on the Mac's screen.
process.env.POMPOM_NO_DIALOGS = "1";
// No test's new vault gets the example notes unless it asks (commands/init.ts, `examples`).
process.env.POMPOM_NO_EXAMPLES = "1";
// A run on another day (scripts/test-on-day.sh): the browsers' pages share the shifted clock.
if (process.env.POMPOM_TEST_NOW) await import("./clock-shift-pages.ts");
// On Windows, every folder's access list is its owner's alone, given with no PowerShell: a real
// read costs a second or more per new folder, which overran the suite's time (Windows CI). The
// tests of the lists themselves read them for real (platform/windows.test.ts).
await (await import("./worker-acl.ts")).testWorkerAcl();

// A worker has its own module state; Vitest's stand-ins do not cross the thread boundary.
// This constructor exists only in tests. Real Windows ACL tests keep their own explicit reset.
vi.mock("node:worker_threads", async (original) => {
  const real = await original<typeof import("node:worker_threads")>();
  class Worker extends real.Worker {
    constructor(file: string | URL, options: import("node:worker_threads").WorkerOptions = {}) {
      super(file, {
        ...options,
        execArgv: [
          // V8 flags are inherited by threads but Node refuses them in explicit execArgv.
          ...(options.execArgv ?? process.execArgv.filter((arg) => arg !== "--no-wasm-code-gc")),
          "--import",
          new URL("./worker-bootstrap.ts", import.meta.url).href,
        ],
      });
    }
  }
  return { ...real, Worker };
});

// On Windows an open file cannot be deleted, and the tests leave Pompom's SQLite databases open
// when they delete their folders (fine on a Mac, where an open file can go): on the Windows 11 test machine, 5 November
// 2026, 181 tests failed only in their clean-up, EPERM on index.db, trash.sqlite or queue.db. Each
// database opened is noted, and removing a folder first closes those inside it. Tests only.
const { open } = vi.hoisted(() => ({
  open: new Set<{ name: string; open: boolean; close(): unknown }>(),
}));
// The path core and the server import it by (the test folder has no better-sqlite3 of its own).
vi.mock("../packages/core/node_modules/better-sqlite3", async (original) => {
  const Real = ((await original()) as { default: new (...a: unknown[]) => object }).default;
  if (process.platform !== "win32") return { default: Real };
  class Noted extends (Real as unknown as new (
    ...a: unknown[]
  ) => { name: string; open: boolean; close(): unknown }) {
    constructor(...a: unknown[]) {
      super(...a);
      open.add(this);
    }
    close() {
      open.delete(this);
      return super.close();
    }
  }
  return { default: Noted };
});
if (process.platform === "win32") {
  const remove = fs.rmSync;
  fs.rmSync = ((path: fs.PathLike, options?: fs.RmOptions) => {
    const inside = resolve(String(path)).toLowerCase();
    for (const db of open)
      if (`${resolve(db.name).toLowerCase()}`.startsWith(inside + sep)) {
        open.delete(db);
        if (db.open) db.close();
      }
    try {
      return remove(path, { maxRetries: 10, retryDelay: 200, ...options });
    } catch (error) {
      // Still held after two seconds: name the programs whose command line or working folder
      // reaches into it, so a Windows-only EPERM says what held it (quotes-pdf, 21 November 2026).
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EBUSY") (error as Error).message += holders(inside);
      throw error;
    }
  }) as typeof fs.rmSync;
  syncBuiltinESMExports();
}

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
});

/** On Windows, the git and node programs still running, and any whose command line names `folder`. */
function holders(folder: string): string {
  const r = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.Name) $($_.CommandLine)" }',
    ],
    { encoding: "utf8", timeout: 15_000, windowsHide: true },
  );
  const lines = (r.stdout ?? "")
    .split(/\r?\n/)
    .filter((l) => l.toLowerCase().includes(folder) || /\b(git|node)\.exe\b/i.test(l));
  return `\nStill running (git, node, or naming the folder):\n${lines.slice(0, 40).join("\n")}`;
}
