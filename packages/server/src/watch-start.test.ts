// The watcher's first seconds, through the server (docs/watcher-start-plan.md, step 2): a note changed
// after the first full check has passed it, while the stream still hears nothing, is in search and in
// history once the stream proves itself live. Without the probe it would wait for the next full check.

import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  type watch as fsWatch,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { search } from "@pompom/core";
import { afterAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { type RunningServer, startServer } from "./server.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-watch-start-test-"));

async function until(check: () => boolean, ms: number, what: string) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A server on a vault of one note, its recursive watch deaf until the test lets it hear. */
async function deafServer(name: string, probeMs: { bound: number; cap?: number }) {
  const vault = join(work, name);
  mkdirSync(vault, { recursive: true });
  writeFileSync(join(vault, "Watched.md"), "# Watched\n\nOld words here.\n");
  let live = false;
  let tell: ((event: string, name: string | null) => void) | undefined;
  const watch = ((_p: string, _o: unknown, on: (event: string, name: string | null) => void) => {
    tell = on;
    return Object.assign(new EventEmitter(), { close: () => {} });
  }) as unknown as typeof fsWatch;
  const states: string[] = [];
  const s = await startServer({
    keychain: memoryKeychain(),
    vault,
    cacheDir: join(work, `${name}-cache`),
    port: 0,
    watchOptions: {
      watch,
      eachFolder: false,
      probe: true,
      probeMs,
      onProbe: (x) => states.push(x),
    },
  });
  servers.push(s);
  const found = (word: string) => search(s.host.reader, word).some((r) => r.path === "Watched.md");
  /** What history holds for the note: each commit's words, newest first. */
  const history = () =>
    spawnSync("git", ["log", "-p", "--format=%an|%s", "main", "--", "Watched.md"], {
      cwd: vault,
      encoding: "utf8",
    }).stdout;
  const log = () =>
    spawnSync("git", ["log", "--format=%an|%s", "main"], { cwd: vault, encoding: "utf8" }).stdout;
  return {
    server: s,
    vault,
    states,
    found,
    history,
    log,
    say: (n: string) => {
      if (live) tell?.("rename", n);
    },
    goLive: () => {
      live = true;
    },
  };
}

/** The note changed after the first check and history's catch-up, while the watch hears nothing. */
async function changeUnseen(d: Awaited<ReturnType<typeof deafServer>>) {
  await until(() => d.found("Old"), 20_000, "the first check");
  // History's own catch-up at start has ended, so a commit after this is the watcher's.
  await d.server.historyReady;
  expect(d.log()).toContain("Started history");
  writeFileSync(join(d.vault, "Watched.md"), "# Watched\n\nZebracorn words here.\n");
  d.say("Watched.md");
  await new Promise((r) => setTimeout(r, 3000));
  // Neither search nor history has it: nothing told them (a commit here would be history's own
  // catch-up, and the test would prove nothing, so it fails instead).
  expect(d.found("Zebracorn")).toBe(false);
  expect(d.history()).not.toContain("Zebracorn");
}

const servers: RunningServer[] = [];
afterAll(async () => {
  for (const s of servers) await closeAndWait(s);
  rmSync(work, { recursive: true, force: true });
});

test("a note changed before the watch is live reaches search and history once the watch proves itself", async () => {
  const d = await deafServer("vault", { bound: 60_000 });
  await changeUnseen(d);
  // The stream goes live: the probe's own (hidden) event proves it.
  d.goLive();
  const probe = readdirSync(d.vault).find((n) => n.startsWith(".pompom-watch-probe-"));
  d.say(probe ?? ".pompom-watch-probe-none");
  await until(() => d.found("Zebracorn"), 10_000, "the change in search");
  // Changes made outside Pompom are gathered for 2 seconds, then checkpointed.
  await until(() => d.history().includes("+Zebracorn"), 30_000, "the change in history");
  expect(d.log()).toMatch(/Another app\|.*Watched/);
  expect(readdirSync(d.vault).filter((n) => n.startsWith(".pompom-watch-probe-"))).toEqual([]);
  expect(d.states).toEqual(["live"]);
}, 90_000);

test("a stream that proves itself only after the bound still brings the change in", async () => {
  // The bound comes while the first check and history start; the change is made after it.
  const d = await deafServer("vault-bound", { bound: 1000, cap: 600_000 });
  // The bound's own check, and history's gathering of what it found, are over before the change.
  await until(() => d.states.includes("bound"), 20_000, "the bound");
  await new Promise((r) => setTimeout(r, 4000));
  // Waited for, not timed: on slow Windows runners search had the change before the stream was live
  // (23 runs); the likeliest reader is the bound's own check, still running after 4 seconds.
  await d.server.changes?.idle();
  await changeUnseen(d);
  expect(d.states).toEqual(["bound"]);
  d.goLive();
  // The probe's own (hidden) event, never the note's: only the check its proof brings can find it.
  const probe = readdirSync(d.vault).find((n) => n.startsWith(".pompom-watch-probe-"));
  d.say(probe ?? ".pompom-watch-probe-none");
  await until(() => d.found("Zebracorn"), 10_000, "the change in search");
  await until(() => d.history().includes("+Zebracorn"), 30_000, "the change in history");
  expect(d.states).toEqual(["bound", "live"]);
}, 90_000);
