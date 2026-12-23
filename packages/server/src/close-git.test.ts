// No git Pompom started outlives its server (found by Stream C on Windows, 12 December 2026: a
// `git cat-file` still running after close held the vault's folder, so it could not be removed).
// Timing is not left to luck: the reads are real git, held by keeping their input open, as a slow
// or busy computer would hold them.

import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askServer } from "@pompom/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { setGrant } from "../../core/src/privacy/grants.ts";
import { type RunningServer, startServer } from "./server.ts";

const git = vi.hoisted(() => ({
  /** Every git child, with the git command it ran. */
  children: [] as { command: string; child: ChildProcess; closed: boolean }[],
  /** The git commands whose input is kept open from now on. */
  hold: new Set<string>(),
}));

vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const spawn = ((program: string, args: string[], o: object) => {
    const child = real.spawn(program, args, o);
    if (Array.isArray(args) && args.some((a) => a.startsWith("--attr-source="))) {
      const command = args.slice(args.findIndex((a) => a.startsWith("--attr-source=")) + 1);
      const one = { command: command.join(" "), child, closed: false };
      // Its pipes closed too: on Windows git may be a launcher, gone before the git it started.
      child.once("close", () => {
        one.closed = true;
      });
      git.children.push(one);
      if (git.hold.has(command[0] as string) && child.stdin) child.stdin.end = () => child.stdin;
    }
    return child;
  }) as typeof real.spawn;
  return { ...real, default: { ...real, spawn }, spawn };
});

/**
 * The whole close, not git's part of it alone. A read held open is stopped after its 2 s, and on a
 * busy Windows PC a worker still loading its native modules is waited for as well, up to 5 s by
 * design (worker-end.ts; about 70 closes in every Windows unit run): 8.9 to 11.2 s there
 * (15 December 2026).
 */
const CLOSE_MS = process.platform === "win32" ? 20_000 : 5_000;

const running = () => git.children.filter((c) => !c.closed);

let work: string;
let server: RunningServer;

beforeEach(async () => {
  git.children.length = 0;
  git.hold.clear();
  work = mkdtempSync(join(tmpdir(), "pompom-close-git-"));
  const vault = join(work, "vault");
  mkdirSync(vault);
  writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: c105eg1tw2k2zzzz\nprivate_tags: []\n");
  // History is asked for over the terminal's way in, which may see Private notes here.
  setGrant("c105eg1tw2k2zzzz", "cli", true);
  writeFileSync(join(vault, "Garden.md"), "# Garden\n\nBeans by the wall.\n");
  server = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, "cache"),
    port: 0,
    spawnBrowser: () => {},
    log: () => {},
  });
  await server.historyReady;
}, 60_000);

afterEach(async () => {
  for (const { child } of running()) child.kill("SIGKILL");
  await closeAndWait(server);
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}, 60_000);

describe("closing the server leaves no git running", () => {
  for (const [command, input] of [
    ["history/list", { note: "Garden.md", limit: 20 }],
    ["history/bursts", { note: "Garden.md", entry: "now" }],
  ] as const)
    test(`a read for ${command} still under way when the server closes is stopped`, async () => {
      git.hold.add("cat-file");
      // The page asking has gone before the server closes, as a closed tab or window does, so
      // nothing but the read itself is left.
      const gone = askServer(server.socket, "POST", `/api/${command}`, input, 1_500).then(
        () => "answered",
        () => "gone",
      );
      await vi.waitFor(
        () => expect(running().map((c) => c.command)).toContain("cat-file --batch"),
        {
          timeout: 10_000,
        },
      );
      expect(await gone).toBe("gone");
      const from = performance.now();
      await closeAndWait(server);
      const took = performance.now() - from;
      // At once, before anything else is waited for.
      expect(running().map((c) => c.command)).toEqual([]);
      expect(took).toBeLessThan(CLOSE_MS);
    }, 60_000);
});
