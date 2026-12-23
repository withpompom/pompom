// The window copy coming back after a restart (docs/dock-step2-plan.md, 2.6), with the stand-in copy:
// adopted over the control socket with its token, the token rotated, a second attach and a wrong
// token refused, and the server's wait when nothing comes back.

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COMMANDS, type Piece, readFeatures, socketPathFor } from "@pompom/core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { memoryKeychain } from "../../../test/memory-keychain.ts";
import { STAND_IN } from "../../../test/window-stand-in.ts";
import { type RunningServer, startServer } from "./server.ts";
import { AttachTokens, newCopyId } from "./window-attach.ts";
import { detachedSpawn } from "./window-copy.ts";

const SAMPLE = join(import.meta.dirname, "../../../fixtures/sample-vault");
const work = mkdtempSync(join(tmpdir(), "pompom-window-reattach-"));
const script = join(work, "stand-in.cjs");
const home = process.env.POMPOM_HOME as string;
const started: RunningServer[] = [];
const pids: number[] = [];

beforeAll(() => writeFileSync(script, STAND_IN));
afterEach(async () => {
  for (const s of started) await closeAndWait(s);
  started.splice(0);
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
});
afterAll(async () => {
  for (const s of started) await closeAndWait(s);
  rmSync(work, { recursive: true, force: true });
});

let n = 0;
/** A vault of its own, with its cache, log and socket, made the default vault. */
function place() {
  const label = `v${++n}`;
  const vault = join(work, label);
  cpSync(SAMPLE, vault, { recursive: true, verbatimSymlinks: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({ defaultVault: vault }));
  const log = join(work, `${label}.log`);
  writeFileSync(log, "");
  return {
    vault,
    cacheDir: join(work, `cache-${label}`),
    log,
    socket: socketPathFor(vault),
    read: () => readFileSync(log, "utf8"),
  };
}

async function serverAt(
  p: ReturnType<typeof place>,
  o: { peer?: () => Promise<boolean>; lines?: string[] } = {},
) {
  let spawned = 0;
  const s = await startServer({
    keychain: memoryKeychain(),
    vault: p.vault,
    cacheDir: p.cacheDir,
    port: 0,
    commands: COMMANDS,
    features: { ...readFeatures({}), "dock-app": true } as Record<Piece, boolean>,
    windowBuilt: true,
    windowCopy: {
      program: process.execPath,
      args: [script, p.log, "normal", join(work, "none.md"), p.socket],
      spawn: (program, args) => {
        spawned++;
        // Every copy started is ended after its test, not only those a test reads from the log: a
        // copy outlives its server by design and ran on (54 left after a day's runs, 17 November).
        const child = detachedSpawn(program, args);
        if (child.pid !== undefined) pids.push(child.pid);
        return child;
      },
    },
    peerCheck: o.peer ?? (async () => true),
    log: (line) => o.lines?.push(line),
  });
  started.push(s);
  return { s, spawned: () => spawned };
}

/** Waits for `ok`; on timing out, says what `seen` shows (the stand-in's log), so a rare failure keeps its evidence. */
const until = async (ok: () => boolean, ms = 30_000, seen?: () => string) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end)
      throw new Error(`Waited too long.${seen ? `\n--- seen ---\n${seen().slice(-4000)}` : ""}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
/** How long a close may take with a copy attached: a held one would wait far longer. */
const CLOSE_BOUND_MS = 15_000;
const count = (text: string, part: string) => text.split(part).length - 1;
const startedPids = (text: string) => {
  const found = [...text.matchAll(/started (\d+)/g)].map((m) => Number(m[1]));
  pids.push(...found);
  return found;
};
const tokens = (text: string) => [...text.matchAll(/^token (\S+)$/gm)].map((m) => m[1] as string);

/** An attach as a copy would ask it, on a connection of the test's own; the status it got. */
function attach(socket: string, token: string, pid = process.pid) {
  return new Promise<{ status: string; close: () => void }>((resolve, reject) => {
    const c = connect(socket);
    c.on("error", reject);
    let head = "";
    c.on("data", (d) => {
      head += d.toString("latin1");
      if (head.includes("\r\n\r\n"))
        resolve({ status: head.slice(9, 12), close: () => c.destroy() });
    });
    c.on("close", () => resolve({ status: head.slice(9, 12) || "closed", close: () => {} }));
    c.write(
      `POST /control/window/attach HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: pompom-window\r\nX-Pompom-Token: ${token}\r\nX-Pompom-Pid: ${pid}\r\nContent-Length: 0\r\n\r\n`,
    );
  });
}

test.skipIf(process.platform === "win32")(
  "after a restart the same copy comes back, is adopted, and its token rotates; the old token is refused after",
  async () => {
    const p = place();
    const lines: string[] = [];
    const a = await serverAt(p, { lines });
    await until(() => tokens(p.read()).length === 1);
    const [pid] = startedPids(p.read());
    // Acknowledged: the cache holds the one hash.
    await until(
      () =>
        (
          JSON.parse(readFileSync(join(p.cacheDir, "window-attach.json"), "utf8")) as {
            hashes: string[];
          }
        ).hashes.length === 1,
    );
    const first = tokens(p.read())[0] as string;
    const closing = Date.now();
    await closeAndWait(a.s);
    started.splice(started.indexOf(a.s), 1);
    expect(Date.now() - closing).toBeLessThan(CLOSE_BOUND_MS);
    const seen = () => `${p.read()}\n--- server ---\n${lines.join("\n")}`;
    await until(() => p.read().includes("stdin ended"), 30_000, seen);
    const b = await serverAt(p, { lines });
    await until(() => p.read().includes("attach 101"), 30_000, seen);
    // Rotated: a new token, over the adopted channel, and no new copy was started.
    await until(() => tokens(p.read()).length === 2);
    expect(b.spawned()).toBe(0);
    expect(startedPids(p.read())).toEqual([pid]);
    // The Dock menu's list goes to the copy once it is attached, after its token: waited for, not
    // read at once (missed on a busy Linux runner, 27 November 2026, main's nightly too).
    await until(() => count(p.read(), '"op":"menu-list"') === 2, 30_000, seen);
    expect(count(p.read(), '"op":"menu-list"')).toBe(2);
    // An adopted channel never carries a sign-in.
    expect(p.read()).not.toContain('"op":"sign-in"');
    // A replay of the old token, once the new one is acknowledged, is refused.
    await until(
      () =>
        (
          JSON.parse(readFileSync(join(p.cacheDir, "window-attach.json"), "utf8")) as {
            hashes: string[];
          }
        ).hashes.length === 1,
    );
    expect((await attach(p.socket, first)).status).not.toBe("101");
    // The tokens never reach the server's log.
    for (const t of tokens(p.read())) expect(lines.join("\n")).not.toContain(t);
    // Closing with a copy attached over the socket returns promptly.
    const t0 = Date.now();
    await closeAndWait(b.s);
    started.splice(started.indexOf(b.s), 1);
    // A held close waits on the copy for good (the token's hour); 15 seconds tells that apart
    // from a slow close on a loaded Mac, where 5 failed the old code as often as the new.
    expect(Date.now() - t0).toBeLessThan(CLOSE_BOUND_MS);
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "with no hash in the cache the server does not wait; with one nobody presents, it waits 10 seconds, clears it and starts a fresh copy",
  async () => {
    const fresh = place();
    const t0 = Date.now();
    const a = await serverAt(fresh);
    await until(() => a.spawned() === 1);
    // Under the 10 seconds a wait would take, with room for a loaded Mac.
    expect(Date.now() - t0).toBeLessThan(8_000);

    const p = place();
    const store = new AttachTokens(join(p.cacheDir, "window-attach.json"));
    mkdirSync(p.cacheDir, { recursive: true });
    const unused = store.issue(newCopyId(), 7);
    const begun = Date.now();
    const b = await serverAt(p);
    await new Promise((r) => setTimeout(r, 1_000));
    expect(b.spawned()).toBe(0);
    await until(() => b.spawned() === 1, 15_000);
    expect(Date.now() - begun).toBeGreaterThan(9_500);
    startedPids(p.read());
    // The old hash is gone, and the fresh copy counts on from the generation the cache named.
    await until(() => tokens(p.read()).length === 1);
    const held = JSON.parse(readFileSync(join(p.cacheDir, "window-attach.json"), "utf8")) as {
      generation: number;
    };
    expect(held.generation).toBe(8);
    expect(new AttachTokens(join(p.cacheDir, "window-attach.json")).redeem(unused)).toBeUndefined();
    // A copy coming back now is refused: the wait is over.
    expect((await attach(p.socket, unused)).status).toBe("403");
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "two attaches at once with the same token: one is adopted, the other is not; a wrong token and a counterfeit peer are refused",
  async () => {
    const p = place();
    mkdirSync(p.cacheDir, { recursive: true });
    const token = new AttachTokens(join(p.cacheDir, "window-attach.json")).issue(newCopyId(), 2);
    let checks = 0;
    // The first peer check says no (a counterfeit), the rest yes, each after a moment.
    await serverAt(p, {
      peer: async () => {
        await new Promise((r) => setTimeout(r, 200));
        return checks++ > 0;
      },
    });
    expect((await attach(p.socket, "x".repeat(43))).status).toBe("403");
    expect((await attach(p.socket, token)).status).toBe("403");
    // The counterfeit did not use the token up.
    const [one, two] = await Promise.all([attach(p.socket, token), attach(p.socket, token)]);
    const statuses = [one.status, two.status].sort();
    expect(statuses[0]).toBe("101");
    expect(statuses[1]).not.toBe("101");
    one.close();
    two.close();
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "an adopted copy that ends while the server lives clears its hash, and a fresh copy starts once it has gone",
  async () => {
    const p = place();
    const a = await serverAt(p);
    await until(() => tokens(p.read()).length === 1);
    await closeAndWait(a.s);
    started.splice(started.indexOf(a.s), 1);
    const b = await serverAt(p);
    await until(() => tokens(p.read()).length === 2);
    const [pid] = startedPids(p.read());
    process.kill(pid as number, "SIGKILL");
    await until(() => b.spawned() === 1, 15_000);
    await until(() => startedPids(p.read()).length === 2);
    // The fresh copy's token is the only one held; the adopted copy's is gone.
    await until(() => tokens(p.read()).length === 3);
    const last = tokens(p.read())[2] as string;
    const s = new AttachTokens(join(p.cacheDir, "window-attach.json"));
    expect(s.redeem(tokens(p.read())[1] as string)).toBeUndefined();
    expect(new AttachTokens(join(p.cacheDir, "window-attach.json")).redeem(last)).toBeDefined();
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "a refused upgrade held open by the other end is let go, and never holds a stop (Codex)",
  async () => {
    const p = place();
    const a = await serverAt(p);
    await until(() => a.spawned() === 1);
    startedPids(p.read());
    // Its own side kept open after the server's end, as a program holding on would.
    const held = connect({ path: p.socket, allowHalfOpen: true });
    let closed = false;
    held.on("close", () => {
      closed = true;
    });
    held.on("error", () => {});
    // Reading, so its end is seen; it never ends its own side.
    held.resume();
    held.write(
      "POST /control/elsewhere HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: pompom-window\r\n\r\n",
    );
    // The refusal is said (the server ends its side), and the connection goes within a second
    // though this end never closes: a write after that finds nobody there.
    let ended = false;
    held.on("end", () => {
      ended = true;
    });
    await until(() => ended, 5_000);
    await new Promise((r) => setTimeout(r, 1_500));
    held.write("still here");
    await until(() => closed, 5_000);
    // One more, held open while the server stops: the stop is not held by it.
    const second = connect(p.socket);
    second.on("error", () => {});
    second.write(
      "POST /control/window/attach HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: pompom-window\r\n\r\n",
    );
    await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    await closeAndWait(a.s);
    started.splice(started.indexOf(a.s), 1);
    expect(Date.now() - t0).toBeLessThan(CLOSE_BOUND_MS);
  },
  60_000,
);

// The whole of step 2 together (docs/dock-step2-plan.md, 2.8): the cases that cross steps.

test.skipIf(process.platform === "win32")(
  "a second vault's server on the same account starts no copy, and the default vault's copy's token is refused there (2.8)",
  async () => {
    const p = place();
    const a = await serverAt(p);
    await until(() => tokens(p.read()).length === 1);
    const [pid] = startedPids(p.read());
    const token = tokens(p.read())[0] as string;
    // A second vault, while the default stays the first.
    const q = place();
    writeFileSync(join(home, "config.json"), JSON.stringify({ defaultVault: p.vault }));
    const b = await serverAt(q);
    // The copy would have been started before the server's start settled.
    expect(b.spawned()).toBe(0);
    expect((await attach(q.socket, token)).status).not.toBe("101");
    // The default vault's copy goes on, attached to its own server only.
    expect(() => process.kill(pid as number, 0)).not.toThrow();
    expect(a.spawned()).toBe(1);
    expect(q.read()).toBe("");
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "a stop while the copy waits to re-attach: its hashes gone, the next server starts a fresh copy at once and the old one is refused and ends (2.8)",
  async () => {
    const p = place();
    const a = await serverAt(p);
    await until(() => tokens(p.read()).length === 1);
    const [old] = startedPids(p.read());
    await closeAndWait(a.s);
    started.splice(started.indexOf(a.s), 1);
    // The copy is waiting: its input ended, and it tries the socket every 100 ms.
    await until(() => p.read().includes("stdin ended"));
    // What pompom stop does once the service is removed, the server already gone (2.7).
    rmSync(join(p.cacheDir, "window-attach.json"), { force: true });
    const t0 = Date.now();
    const b = await serverAt(p);
    await until(() => b.spawned() === 1);
    // With no hash, no 10-second wait (room for a loaded Mac).
    expect(Date.now() - t0).toBeLessThan(8_000);
    // The old copy is refused and ends, so one copy runs.
    await until(() => /^attach 4\d\d$/m.test(p.read()));
    await until(() => {
      try {
        process.kill(old as number, 0);
        return false;
      } catch {
        return true;
      }
    }, 10_000);
    expect(p.read()).not.toContain("attach 101");
    // The fresh copy's start may reach the log a moment after the server counted it.
    await until(() => [...p.read().matchAll(/started (\d+)/g)].length === 2);
    const all = startedPids(p.read());
    expect(all).toHaveLength(2);
    expect(() => process.kill(all[1] as number, 0)).not.toThrow();
  },
  60_000,
);
