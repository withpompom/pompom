// A window copy retired at its hello (docs/dock-steps4-6-plan.md, 4.6): it keeps its windows until
// the user closes them, so no new copy starts beside it however long it stays, across a server
// restart too, and the new one starts once it has gone. The record names the copy by its process id
// and start time, so a reused id never holds a start back. The retiring copy here is a process of
// the test's own (`sleep`) that came back over a socket with a token and said hello as version 1.
// 6.2's copy from before an update (its own code hash in `ready`) is retired the same way, at the end.
// The 30-second look for a copy come back is shortened to 200 ms here, so a wait of 1.5 seconds
// shows the retiring copy is waited for with no cap.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WINDOW_VERSION } from "@pompom/core";
import { afterEach, expect, test } from "vitest";
import { STAND_IN } from "../../../test/window-stand-in.ts";
import { AttachTokens, newCopyId } from "./window-attach.ts";
import { WindowCopy } from "./window-copy.ts";
import {
  NO_START_TIME_CAP_MS,
  processStart,
  RetiringRecord,
  type StartTime,
} from "./window-retiring.ts";

let dir = "";
const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) {
    try {
      end();
    } catch {}
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

const until = async (ok: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("Waited too long.");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const frame = (x: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(x), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
};

/** A process standing for the old copy: running until the test ends it. */
function oldCopy(): ChildProcess {
  const child = spawn("/bin/sleep", ["120"], { stdio: "ignore" });
  ends.push(() => child.kill("SIGKILL"));
  return child;
}
const exited = (child: ChildProcess) => new Promise((r) => child.once("exit", r));

function place() {
  dir = mkdtempSync(join(tmpdir(), "pompom-window-retiring-"));
  const script = join(dir, "stand-in.cjs");
  writeFileSync(script, STAND_IN);
  const log = join(dir, "log");
  writeFileSync(log, "");
  return {
    script,
    log,
    tokensFile: join(dir, "window-attach.json"),
    recordFile: join(dir, "window-retiring.json"),
  };
}

/** A server's WindowCopy on the place, with the record; starts counted. */
function copyAt(
  p: ReturnType<typeof place>,
  o: {
    record?: RetiringRecord;
    mode?: string;
    logged?: string[];
    installedCode?: () => Promise<string | undefined>;
    appReady?: Promise<unknown>;
  } = {},
) {
  let starts = 0;
  const copy = new WindowCopy({
    machine: join(dir, "machine"),
    program: process.execPath,
    args: [p.script, p.log, o.mode ?? "normal"],
    peerCheck: async () => true,
    onEvent: () => {},
    log: (m) => o.logged?.push(m),
    tokens: new AttachTokens(p.tokensFile),
    retiring: o.record ?? new RetiringRecord(p.recordFile),
    retiringPollMs: 50,
    goneWaitMs: 200,
    // A copy from before an update is never let go after a grace (6.2): this one is short.
    retireGraceMs: 200,
    exitGraceMs: 200,
    ...(o.installedCode ? { installedCode: o.installedCode } : {}),
    ...(o.appReady ? { appReady: o.appReady } : {}),
    spawn: (program, args) => {
      starts++;
      const child = spawn(program, args, { detached: true, stdio: ["pipe", "pipe", "ignore"] });
      ends.push(() => child.kill("SIGKILL"));
      return child;
    },
  });
  ends.push(() => copy.stop());
  return { copy, starts: () => starts };
}

/** The old copy comes back with its token over a socket pair, and says hello as version 1. */
async function comeBackOld(copy: WindowCopy, token: string, pid: number) {
  const path = join(dir, "s.sock");
  const accepted = new Promise<Socket>((resolve) => {
    const server: Server = createServer(resolve);
    server.listen(path);
    ends.push(() => server.close());
  });
  const client = connect(path);
  ends.push(() => client.destroy());
  const serverSide = await accepted;
  const said: Buffer[] = [];
  client.on("data", (d: Buffer) => said.push(d));
  client.on("error", () => {});
  const refused = await copy.adopt(serverSide, { token, pid, accept: () => true });
  expect(refused).toBeUndefined();
  client.write(frame({ pompom: "hello", v: WINDOW_VERSION - 1, side: "window", retire: false }));
  await until(() => Buffer.concat(said).includes('"retire":true'));
}

test.skipIf(process.platform === "win32")(
  "a copy retired at its hello keeps any new copy from starting while it stays, with no cap, and the new one starts once it has gone",
  async () => {
    const p = place();
    const token = new AttachTokens(p.tokensFile).issue(newCopyId(), 2);
    const { copy, starts } = copyAt(p);
    copy.begin({ waitMs: 5_000 });
    const old = oldCopy();
    await comeBackOld(copy, token, old.pid as number);
    // Written before it was told: there as soon as the retire is read.
    const record = new RetiringRecord(p.recordFile).read();
    const start = await processStart(old.pid as number);
    expect(start.kind).toBe("found");
    expect(record).toMatchObject({
      pid: old.pid,
      started: start.kind === "found" ? start.started : "",
    });
    // It stays, past the look's shortened cap: nothing starts beside it, and a start is held.
    await pause(1_500);
    expect(copy.start()).toBe(false);
    expect(starts()).toBe(0);
    // As doctor says it (6.3): retiring, keeping its windows, not starting.
    expect(copy.state).toBe("retiring");
    old.kill("SIGKILL");
    await exited(old);
    await until(() => starts() === 1);
    await until(() => readFileSync(p.log, "utf8").includes("started"));
    expect(new RetiringRecord(p.recordFile).read()).toBeUndefined();
  },
);

test.skipIf(process.platform === "win32")(
  "the wait survives a restart: a new server starts no copy until the retiring one has gone",
  async () => {
    const p = place();
    const token = new AttachTokens(p.tokensFile).issue(newCopyId(), 2);
    const a = copyAt(p);
    a.copy.begin({ waitMs: 5_000 });
    const old = oldCopy();
    await comeBackOld(a.copy, token, old.pid as number);
    a.copy.stop();
    // The record is kept for the next server.
    expect(new RetiringRecord(p.recordFile).read()?.pid).toBe(old.pid);
    const b = copyAt(p);
    b.copy.begin({ waitMs: 0 });
    await pause(1_500);
    expect(b.starts()).toBe(0);
    expect(a.starts()).toBe(0);
    old.kill("SIGKILL");
    await exited(old);
    await until(() => b.starts() === 1);
    expect(new RetiringRecord(p.recordFile).read()).toBeUndefined();
  },
);

test.skipIf(process.platform === "win32")(
  "a record that cannot be written still holds starts back for this server's life (Claude review, Codex)",
  async () => {
    const p = place();
    // A folder where the record goes: writing it fails.
    mkdirSync(p.recordFile);
    const token = new AttachTokens(p.tokensFile).issue(newCopyId(), 2);
    const logged: string[] = [];
    const { copy, starts } = copyAt(p, { logged });
    copy.begin({ waitMs: 5_000 });
    const old = oldCopy();
    await comeBackOld(copy, token, old.pid as number);
    await until(() => logged.some((m) => m.includes("could not be noted")));
    await pause(1_000);
    expect(starts()).toBe(0);
    // The cache writable again: the record is written at the next look, for a restart to find.
    rmSync(p.recordFile, { recursive: true });
    await until(() => new RetiringRecord(p.recordFile).read()?.pid === old.pid);
    old.kill("SIGKILL");
    await exited(old);
    await until(() => starts() === 1);
  },
);

test.skipIf(process.platform === "win32")(
  "a copy started here and retired at its hello is not written down: it has no window to keep",
  async () => {
    const p = place();
    const { copy, starts } = copyAt(p, { mode: "old" });
    copy.begin({ waitMs: 0 });
    await until(() => readFileSync(p.log, "utf8").includes('"retire":true'));
    await until(() => starts() >= 2);
    expect(new RetiringRecord(p.recordFile).read()).toBeUndefined();
  },
);

test.skipIf(process.platform === "win32")(
  "a process id reused by another program does not count as the retiring copy",
  async () => {
    const p = place();
    const other = oldCopy();
    // The record names a live process id, but with another start time: the copy it named has gone.
    writeFileSync(
      p.recordFile,
      JSON.stringify({ pid: other.pid, started: "Mon Jan  1 00:00:00 2024", at: Date.now() }),
    );
    expect(await new RetiringRecord(p.recordFile).holds()).toBe(false);
    const { copy, starts } = copyAt(p);
    copy.begin({ waitMs: 0 });
    await until(() => starts() === 1);
    expect(new RetiringRecord(p.recordFile).read()).toBeUndefined();
  },
);

test.skipIf(process.platform === "win32")(
  "a start time that cannot be read just now holds, and is asked again (Claude review, Codex)",
  async () => {
    const p = place();
    const live = oldCopy();
    let answer: StartTime = { kind: "failed" };
    const record = new RetiringRecord(p.recordFile, { startOf: async () => answer });
    record.write({ pid: live.pid as number, started: "Sat Nov 21 15:00:00 2026" });
    expect(await record.holds()).toBe(true);
    answer = { kind: "found", started: "Sat Nov 21 15:00:00 2026" };
    expect(await record.holds()).toBe(true);
    answer = { kind: "found", started: "Sun Nov 22 09:00:00 2026" };
    expect(await record.holds()).toBe(false);
    answer = { kind: "none" };
    expect(await record.holds()).toBe(false);
  },
);

test.skipIf(process.platform === "win32")(
  "the start time reads alike whatever the server's language and time zone (Claude review)",
  async () => {
    const live = oldCopy();
    const before = { TZ: process.env.TZ, LANG: process.env.LANG };
    try {
      const a = await processStart(live.pid as number);
      process.env.TZ = "Asia/Shanghai";
      process.env.LANG = "zh_CN.UTF-8";
      const b = await processStart(live.pid as number);
      expect(a.kind).toBe("found");
      expect(b).toEqual(a);
    } finally {
      for (const [k, v] of Object.entries(before))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  },
);

test.skipIf(process.platform === "win32")(
  "with no start time found, a live process holds starts back for ten minutes at most",
  async () => {
    const p = place();
    const live = oldCopy();
    let now = 1_000_000;
    const record = new RetiringRecord(p.recordFile, {
      startOf: async () => ({ kind: "failed" }),
      now: () => now,
    });
    record.write({ pid: live.pid as number });
    expect(record.read()).toEqual({ pid: live.pid, at: now });
    expect(await record.holds()).toBe(true);
    now += NO_START_TIME_CAP_MS - 1;
    expect(await record.holds()).toBe(true);
    now += 1;
    expect(await record.holds()).toBe(false);
  },
);

test("a damaged or hand-written record holds nothing back", async () => {
  const p = place();
  const record = new RetiringRecord(p.recordFile);
  for (const text of [
    "",
    "{",
    "[]",
    JSON.stringify({ pid: process.pid, at: Date.now(), extra: 1 }),
    JSON.stringify({ pid: 1, at: Date.now() }),
    JSON.stringify({ pid: "12", at: Date.now() }),
    JSON.stringify({ pid: process.pid, at: Date.now(), started: 5 }),
  ]) {
    writeFileSync(p.recordFile, text);
    expect(record.read()).toBeUndefined();
    expect(await record.holds()).toBe(false);
  }
});

// The old copy's quiet replacement (docs/dock-steps4-6-plan.md, 6.2): a copy whose `ready` names
// another code hash than the installed Open's is from before an update. It is retired keeping its
// windows, through the same record, never let go after a grace, and the new copy starts only once it
// has gone. The stand-in says the hash written in <log>.code.
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const startedPids = (p: ReturnType<typeof place>) =>
  [...readFileSync(p.log, "utf8").matchAll(/^started (\d+)$/gm)].map((m) => Number(m[1]));

test.skipIf(process.platform === "win32")(
  "a copy from before an update keeps its windows, is never let go after a grace, and the new copy starts once it has gone",
  async () => {
    const p = place();
    writeFileSync(`${p.log}.code`, OLD);
    let asked = 0;
    const { copy, starts } = copyAt(p, {
      mode: "windows",
      installedCode: async () => (asked++ === 0 ? NEW : OLD),
    });
    copy.begin({ waitMs: 0 });
    await until(() => readFileSync(p.log, "utf8").includes("retire keep"));
    const [old] = startedPids(p);
    // Written down before it was told, by its process id and start time.
    const start = await processStart(old as number);
    expect(new RetiringRecord(p.recordFile).read()).toMatchObject({
      pid: old,
      started: start.kind === "found" ? start.started : "",
    });
    // Well past the 2.6 grace (200 ms here) and the look for a copy come back: still there, and
    // nothing starts beside it.
    await pause(1_500);
    await expect(processStart(old as number)).resolves.toMatchObject({ kind: "found" });
    expect(starts()).toBe(1);
    expect(copy.start()).toBe(false);
    expect(copy.state).toBe("retiring");
    // Its windows closed: it goes, and the new copy starts, once.
    writeFileSync(`${p.log}.closed`, "");
    await until(() => starts() === 2);
    await until(() => startedPids(p).length === 2);
    expect(new RetiringRecord(p.recordFile).read()).toBeUndefined();
    await pause(300);
    expect(starts()).toBe(2);
    expect(copy.state).toBe("running");
  },
);

test.skipIf(process.platform === "win32")(
  "a copy from before an update with no window open is replaced at once",
  async () => {
    const p = place();
    writeFileSync(`${p.log}.code`, OLD);
    let asked = 0;
    const { copy, starts } = copyAt(p, {
      installedCode: async () => (asked++ === 0 ? NEW : OLD),
    });
    copy.begin({ waitMs: 0 });
    await until(() => starts() === 2, 5_000);
    expect(readFileSync(p.log, "utf8").match(/retire keep/g)).toHaveLength(1);
    await until(() => new RetiringRecord(p.recordFile).read() === undefined);
  },
);

test.skipIf(process.platform === "win32")(
  "a copy of the installed code, or one whose hash cannot be read, is kept",
  async () => {
    for (const installed of [OLD, undefined]) {
      const p = place();
      writeFileSync(`${p.log}.code`, OLD);
      let asked = 0;
      const { copy, starts } = copyAt(p, {
        installedCode: async () => {
          asked++;
          return installed;
        },
      });
      copy.begin({ waitMs: 0 });
      await until(() => asked === 1);
      await pause(500);
      expect(readFileSync(p.log, "utf8")).not.toContain('"op":"retire"');
      expect(starts()).toBe(1);
      expect(copy.state).toBe("running");
      copy.stop();
      for (const end of ends.splice(0)) {
        try {
          end();
        } catch {}
      }
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "a copy that says no code hash is kept, and the installed hash is not read for it",
  async () => {
    const p = place();
    let asked = 0;
    const { copy, starts } = copyAt(p, {
      installedCode: async () => {
        asked++;
        return NEW;
      },
    });
    copy.begin({ waitMs: 0 });
    await until(() => readFileSync(p.log, "utf8").includes("started"));
    await pause(500);
    expect(asked).toBe(0);
    expect(readFileSync(p.log, "utf8")).not.toContain('"op":"retire"');
    expect(starts()).toBe(1);
    expect(copy.state).toBe("running");
  },
);

test.skipIf(process.platform === "win32")(
  "the installed hash is read only once the app's rebuild after an update is done",
  async () => {
    const p = place();
    writeFileSync(`${p.log}.code`, OLD);
    let asked = 0;
    let ready = () => {};
    const appReady = new Promise<void>((r) => {
      ready = r;
    });
    const { copy } = copyAt(p, {
      mode: "windows",
      appReady,
      installedCode: async () => {
        asked++;
        return NEW;
      },
    });
    // Come back from before the update (the rebuild holds a fresh start, not an adopted copy).
    const token = new AttachTokens(p.tokensFile).issue(newCopyId(), 2);
    copy.begin({ waitMs: 5_000 });
    const old = oldCopy();
    const said = await comeBackNew(copy, token, old.pid as number, OLD);
    await pause(500);
    expect(asked).toBe(0);
    ready();
    await until(() => asked === 1);
    await until(() => Buffer.concat(said).includes('"op":"retire"'));
    expect(Buffer.concat(said).includes('"keep":true')).toBe(true);
    expect(new RetiringRecord(p.recordFile).read()?.pid).toBe(old.pid);
  },
);

test.skipIf(process.platform === "win32")(
  "a copy come back from before an update holds starts until it has gone, with no cap",
  async () => {
    const p = place();
    const token = new AttachTokens(p.tokensFile).issue(newCopyId(), 2);
    const { copy, starts } = copyAt(p, { installedCode: async () => NEW });
    copy.begin({ waitMs: 5_000 });
    const old = oldCopy();
    const said = await comeBackNew(copy, token, old.pid as number, OLD);
    await until(() => Buffer.concat(said).includes('"keep":true'));
    await until(() => new RetiringRecord(p.recordFile).read()?.pid === old.pid);
    await pause(1_500);
    expect(starts()).toBe(0);
    expect(copy.state).toBe("retiring");
    old.kill("SIGKILL");
    await exited(old);
    await until(() => starts() === 1);
    expect(new RetiringRecord(p.recordFile).read()).toBeUndefined();
  },
);

test.skipIf(process.platform === "win32")(
  "a copy come back from before an update whose channel is lost as it is retired is still waited for (Codex)",
  async () => {
    const p = place();
    const token = new AttachTokens(p.tokensFile).issue(newCopyId(), 2);
    const { copy, starts } = copyAt(p, { installedCode: async () => NEW });
    copy.begin({ waitMs: 5_000 });
    const old = oldCopy();
    const said = await comeBackNew(copy, token, old.pid as number, OLD, { dropOnRetire: true });
    await until(() => Buffer.concat(said).includes('"keep":true'));
    await pause(1_500);
    expect(starts()).toBe(0);
    old.kill("SIGKILL");
    await exited(old);
    await until(() => starts() === 1);
  },
);

test.skipIf(process.platform === "win32")(
  "a copy come back keeps the start time read as it was adopted, though ps fails later (Codex)",
  async () => {
    const p = place();
    const old = oldCopy();
    const real = await processStart(old.pid as number);
    expect(real.kind).toBe("found");
    let reads = 0;
    const record = new RetiringRecord(p.recordFile, {
      startOf: async (pid) => (reads++ === 0 ? processStart(pid) : { kind: "failed" }),
    });
    const token = new AttachTokens(p.tokensFile).issue(newCopyId(), 2);
    const { copy } = copyAt(p, { record, installedCode: async () => NEW });
    copy.begin({ waitMs: 5_000 });
    await comeBackNew(copy, token, old.pid as number, OLD);
    await until(() => new RetiringRecord(p.recordFile).read()?.pid === old.pid);
    expect(new RetiringRecord(p.recordFile).read()?.started).toBe(
      real.kind === "found" ? real.started : "",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a record that cannot be written for a copy started here is written once the cache allows (Codex)",
  async () => {
    const p = place();
    mkdirSync(p.recordFile);
    writeFileSync(`${p.log}.code`, OLD);
    const logged: string[] = [];
    let asked = 0;
    const { copy, starts } = copyAt(p, {
      mode: "windows",
      logged,
      installedCode: async () => (asked++ === 0 ? NEW : OLD),
    });
    copy.begin({ waitMs: 0 });
    await until(() => readFileSync(p.log, "utf8").includes("retire keep"));
    await until(() => logged.some((m) => m.includes("could not be noted")));
    rmSync(p.recordFile, { recursive: true });
    const [old] = startedPids(p);
    await until(() => new RetiringRecord(p.recordFile).read()?.pid === old);
    expect(starts()).toBe(1);
    writeFileSync(`${p.log}.closed`, "");
    await until(() => starts() === 2);
    await until(() => new RetiringRecord(p.recordFile).read() === undefined);
  },
);

/**
 * A copy come back with its token over a socket pair at this window version, saying `ready` with
 * `code`; it answers every request ok, as the real copy does. What it is sent, for the test.
 */
async function comeBackNew(
  copy: WindowCopy,
  token: string,
  pid: number,
  code: string,
  o: { dropOnRetire?: boolean } = {},
) {
  const path = join(dir, "s.sock");
  const accepted = new Promise<Socket>((resolve) => {
    const server: Server = createServer(resolve);
    server.listen(path);
    ends.push(() => server.close());
  });
  const client = connect(path);
  ends.push(() => client.destroy());
  const serverSide = await accepted;
  const said: Buffer[] = [];
  let held = Buffer.alloc(0);
  client.on("data", (d: Buffer) => {
    said.push(d);
    held = Buffer.concat([held, d]);
    while (held.length >= 4 && held.length >= 4 + held.readUInt32BE(0)) {
      const f = JSON.parse(held.subarray(4, 4 + held.readUInt32BE(0)).toString());
      held = held.subarray(4 + held.readUInt32BE(0));
      // Its channel lost as the retire arrives, before it answers (Codex).
      if (f.op === "retire" && o.dropOnRetire) {
        client.destroy();
        return;
      }
      if (typeof f.op === "string") client.write(frame({ v: 1, id: f.id, ok: true, fields: {} }));
    }
  });
  client.on("error", () => {});
  const refused = await copy.adopt(serverSide, { token, pid, accept: () => true });
  expect(refused).toBeUndefined();
  client.write(frame({ pompom: "hello", v: WINDOW_VERSION, side: "window", retire: false }));
  client.write(frame({ v: 1, ev: "ready", fields: { code } }));
  return said;
}
