// The Read process's Node side against a stand-in process that speaks the protocol, told by its
// first argument how to behave (docs/capture-step5-plan.md, A.1: limits, cancel, restart, checks).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropJob, jobsDir, type PictureRead, Reader, stageJob, sweepJobs } from "./reader.ts";

let dir: string;
let stub: string;
let started: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-read-"));
  started = 0;
  stub = join(dir, "stub.mjs");
  // The stand-in: reads frames, answers by the behaviour named in POMPOM_STUB.
  writeFileSync(
    stub,
    `
const how = process.env.POMPOM_STUB;
if (how === "wall125") process.exit(125);
if (how === "nostatus") process.stdin.resume();
if (how === "wall126") process.exit(126);
const send = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); process.stdout.write(Buffer.concat([h, b])); };
const fs = await import("node:fs");
if (how === "budget" || how === "noack") { globalThis.ctl = ""; let t = ""; fs.createReadStream(null, { fd: 3 }).on("data", (d) => { globalThis.ctl += d; t += d; for (let i = t.indexOf("\\n"); i >= 0; i = t.indexOf("\\n")) { const id = t.slice(0, i).split(" ")[2]; t = t.slice(i + 1); if (how === "budget") fs.writeSync(3, "ok " + id + "\\n"); } }); }
let held = Buffer.alloc(0);
process.stdin.on("end", () => (how === "linger" ? setTimeout(() => process.exit(0), 300) : process.exit(0)));
let pictures = 0;
process.stdin.on("data", (d) => {
  held = Buffer.concat([held, d]);
  while (held.length >= 4) {
    const n = held.readUInt32BE(0); if (held.length < 4 + n) return;
    const m = JSON.parse(held.subarray(4, 4 + n)); held = held.subarray(4 + n);
    if (m.op === "read-picture" && m.fields.size) { globalThis.size = m.fields.size; globalThis.got = 0; globalThis.pid_ = m.id; continue; }
    if (m.op === "read-bytes") { globalThis.got += Buffer.from(m.fields.data, "base64").length; if (globalThis.got < globalThis.size) continue; m.id = globalThis.pid_; m.op = "read-picture"; m.fields.file = "bytes"; }
    const ans = (ok, fields) => send({ v: 1, id: m.id, ok, fields });
    if (m.op === "read-status" && how === "nostatus") continue;
    if (m.op === "read-status" && how === "coldwarm") { ans(true, { version: 1, languages: [], warmed: false }); continue; }
    if (m.op === "read-status") { ans(true, { version: 1, languages: ["en-US"] }); continue; }
    if (m.op === "read-cancel") { if (how !== "deaf") { ans(true, {}); send({ v: 1, id: globalThis.job, ok: false, fields: { reason: "cancelled" } }); } continue; }
    globalThis.job = m.id;
    const line = (t, box = [0.1, 0.1, 0.5, 0.05]) => ({ text: t, box, confidence: 1 });
    pictures++;
    if (how === "linger") { if (pictures > 1) process.exit(1); setTimeout(() => { ans(true, { part: 0, lines: [line("late")], codes: [] }); ans(true, { done: true, width: 10, height: 10, parts: 1, frames: 1 }); }, 400); continue; }
    if (how === "pic125") process.exit(125);
    if (how === "job122") process.exit(122);
    if (how === "whole") { ans(true, { done: true, width: 10, height: 10, parts: 0, frames: 1, complete: true }); continue; }
    if (how === "job120") process.exit(120);
    if (how === "job121") process.exit(121);
    if (how === "late125") { ans(true, { part: 0, lines: [line("x")], codes: [] }); setTimeout(() => process.exit(125), 20); continue; }
    if (how === "budget") { setTimeout(() => { ans(true, { part: 0, lines: [line(globalThis.ctl ?? "")], codes: [] }); ans(true, { done: true, width: 10, height: 10, parts: 1, frames: 1 }); }, 50); continue; }
    if (how === "delay") { setTimeout(() => { ans(true, { part: 0, lines: [line("late")], codes: [] }); ans(true, { done: true, width: 10, height: 10, parts: 1, frames: 1 }); }, 100); continue; }
    if (how === "ok") { ans(true, { part: 0, lines: [line("Hello"), line("你好")], codes: [{ kind: "qr", text: "https://example.com", box: [0, 0, 0.1, 0.1] }] }); ans(true, { part: 1, lines: [line("again")], codes: [] }); ans(true, { done: true, width: 200, height: 100, parts: 2, frames: 1 }); }
    else if (how === "bigtext") { for (let i = 0; i < 3; i++) ans(true, { part: i, lines: [line("x".repeat(30000))], codes: [] }); ans(true, { done: true, width: 10, height: 10, parts: 3, frames: 1 }); }
    else if (how === "badbox") { ans(true, { part: 0, lines: [line("x", [0, 0, 2, 1])], codes: [] }); }
    else if (how === "partial") { ans(true, { part: 0, lines: [line("some")], codes: [] }); ans(true, { done: true, width: 10, height: 10, parts: 1, frames: 1, complete: false }); }
    else if (how === "badcomplete") { ans(true, { done: true, width: 10, height: 10, parts: 0, frames: 1, complete: "no" }); }
    else if (how === "badparts") { ans(true, { done: true, width: 10, height: 10, parts: 3, frames: 1 }); }
    else if (how === "byname") { if (!m.fields.file.startsWith("slow")) { ans(true, { part: 0, lines: [line(m.fields.file)], codes: [] }); ans(true, { done: true, width: 10, height: 10, parts: 1, frames: 1 }); } }
    else if (how === "crash") { process.exit(1); }
    else if (how === "slow" || how === "deaf") { /* never answers the picture */ }
    else if (how === "toolarge") { ans(false, { reason: "too-large" }); }
    else if (how === "models") { ans(false, { reason: "models" }); }
    else if (how === "raw") { ans(true, { part: 0, lines: [{ ...line("v0.1"), raw: "vO.1" }, line("plain")], codes: [] }); ans(true, { done: true, width: 10, height: 10, parts: 1, frames: 1 }); }
    else if (how === "badraw") { ans(true, { part: 0, lines: [{ ...line("x"), raw: 7 }], codes: [] }); }
  }
});
`,
  );
  mkdirSync(join(dir, "root"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A still PNG as far as the checks look; `acTL` makes it an animated one. */
function png(animated = false): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "latin1");
  ihdr.writeUInt32BE(20, 8);
  ihdr.writeUInt32BE(10, 12);
  ihdr[16] = 8;
  ihdr[17] = 6;
  const actl = Buffer.alloc(20);
  actl.writeUInt32BE(8, 0);
  actl.write("acTL", 4, "latin1");
  actl.writeUInt32BE(3, 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ihdr,
    ...(animated ? [actl] : []),
  ]);
}

function reader(
  how: string,
  limits = {},
  cpu?: (pid: number) => Promise<number | null>,
  walled = false,
) {
  return new Reader({
    program: stub,
    root: join(dir, "root"),
    limits: { idleMs: 200, ...limits },
    cpu,
    walled,
    start: (program, args) => {
      started++;
      return spawn(process.execPath, [program, ...args], {
        stdio: ["pipe", "pipe", "ignore"],
        env: { ...process.env, POMPOM_STUB: how },
      });
    },
  });
}

describe("Reader", () => {
  it("gives the lines and codes of every part, in order", async () => {
    const r = reader("ok");
    const got = await r.read("aaaaaaaa.png");
    r.close();
    expect(got).toMatchObject({ ok: true, width: 200, height: 100, frames: 1, complete: true });
    if (!got.ok) throw new Error();
    expect(got.lines.map((l) => l.text)).toEqual(["Hello", "你好", "again"]);
    expect(got.codes).toEqual([{ kind: "qr", text: "https://example.com", box: [0, 0, 0.1, 0.1] }]);
  });

  it("keeps one process for a burst, and ends it after the idle time", async () => {
    const r = reader("ok");
    await Promise.all([r.read("a1aaaaaa.png"), r.read("a2aaaaaa.png"), r.read("a3aaaaaa.png")]);
    expect(started).toBe(1);
    await new Promise((res) => setTimeout(res, 500));
    await r.read("a4aaaaaa.png");
    expect(started).toBe(2);
    r.close();
  });

  it("an idle process closing late never touches the next one's picture", async () => {
    // Ended for idleness, it lingers 300 ms; a picture asked meanwhile goes to a new process and
    // must be sent to it once (the stand-in exits if a second comes) and read.
    const r = reader("linger", { idleMs: 50 });
    expect(await r.read("e1eeeeee.png")).toMatchObject({ ok: true });
    await new Promise((res) => setTimeout(res, 120));
    expect(await r.read("e2eeeeee.png")).toMatchObject({ ok: true });
    expect(started).toBe(2);
    r.close();
  });

  it("a scanned page's picture gives way to a capture's: stopped, said yielded, the capture's read", async () => {
    const r = reader("byname", { pictureMs: 60_000 });
    const page = r.read("slowpage.png", { background: true });
    // The page is in hand; a capture's picture comes.
    await new Promise((res) => setTimeout(res, 100));
    const capture = r.read("capture1.png");
    expect(await page).toEqual({ ok: false, reason: "yielded" });
    const got = await capture;
    expect(got).toMatchObject({ ok: true });
    if (got.ok) expect(got.lines.map((l) => l.text)).toEqual(["capture1.png"]);
    r.close();
  });

  it("a capture's picture waits ahead of scanned pages already waiting", async () => {
    const r = reader("byname", { pictureMs: 60_000 });
    const order: string[] = [];
    const note = (name: string) => (x: PictureRead) => {
      if (x.ok) order.push(name);
    };
    const first = r.read("capture0.png").then(note("capture0"));
    const pages = [1, 2].map((i) =>
      r.read(`page${i}aa.png`, { background: true }).then(note(`page${i}`)),
    );
    const capture = r.read("capture1.png").then(note("capture1"));
    await Promise.all([first, ...pages, capture]);
    expect(order).toEqual(["capture0", "capture1", "page1", "page2"]);
    r.close();
  });

  it("refuses a fifth job waiting", async () => {
    const r = reader("slow", { pictureMs: 60_000 });
    const all = [1, 2, 3, 4, 5, 6].map((i) => r.read(`bbbbbbb${i}.png`));
    expect(await all[5]).toEqual({ ok: false, reason: "busy" });
    r.close();
    expect(await all[0]).toEqual({ ok: false, reason: "cancelled" });
  });

  it("stops at 1 MB of text and says the picture was not read in full", async () => {
    const r = reader("bigtext", { text: 70_000 });
    const got = await r.read("cccccccc.png");
    r.close();
    expect(got).toMatchObject({ ok: true, complete: false });
    if (got.ok) expect(got.lines).toHaveLength(2);
  });

  it("ends a process whose box is out of range, tries once more, then fails", async () => {
    const r = reader("badbox");
    expect(await r.read("dddddddd.png")).toEqual({ ok: false, reason: "failed" });
    expect(started).toBe(2);
    r.close();
  });

  it("passes on a reader's own word that the picture was not read whole (Linux, Windows)", async () => {
    const r = reader("partial");
    const got = await r.read("aaaaaaaa.png");
    r.close();
    expect(got).toMatchObject({ ok: true, complete: false });
  });

  it("refuses a last frame whose complete is not true or false", async () => {
    const r = reader("badcomplete");
    const got = await r.read("aaaaaaaa.png");
    r.close();
    expect(got).toEqual({ ok: false, reason: "failed" });
    expect(started).toBe(2);
  });

  it("refuses a last frame whose parts do not match", async () => {
    const r = reader("badparts");
    expect(await r.read("eeeeeeee.png")).toEqual({ ok: false, reason: "failed" });
    r.close();
  });

  it("tries a crashed job once more in a new process", async () => {
    const r = reader("crash");
    expect(await r.read("ffffffff.png")).toEqual({ ok: false, reason: "failed" });
    expect(started).toBe(2);
    r.close();
  });

  it("tells a caller's clock when a job leaves its hands as well as when its turn comes: a crashed job put back to wait for a new process is stopped, then started again (review round 4)", async () => {
    const r = reader("crash");
    const told: string[] = [];
    const got = await r.read("ffffffff.png", {
      onStart: () => told.push(`start ${started}`),
      onStop: () => told.push(`stop ${started}`),
    });
    expect(got).toEqual({ ok: false, reason: "failed" });
    // Started in the first process, stopped when it crashed (before the second was started),
    // started again in the second, stopped when it gave up.
    expect(told).toEqual(["start 1", "stop 1", "start 2", "stop 2"]);
    r.close();
  });

  it("cancels a job past its time, which then answers", async () => {
    const r = reader("slow", { pictureMs: 100 });
    expect(await r.read("gggggggg.png")).toEqual({ ok: false, reason: "time" });
    expect(started).toBe(1);
    r.close();
  });

  it("ends a process that does not answer the cancel, without trying again", async () => {
    const r = reader("deaf", { pictureMs: 100, cancelMs: 100 });
    expect(await r.read("hhhhhhhh.png")).toEqual({ ok: false, reason: "time" });
    expect(started).toBe(1);
    r.close();
  });

  it("ends a process past its memory", async () => {
    const r = new Reader({
      program: stub,
      root: join(dir, "root"),
      limits: { watchMs: 20, rssBytes: 10 },
      rss: async () => 1e9,
      start: (program, args) => {
        started++;
        return spawn(process.execPath, [program, ...args], {
          stdio: ["pipe", "pipe", "ignore"],
          env: { ...process.env, POMPOM_STUB: "slow" },
        });
      },
    });
    expect(await r.read("iiiiiiii.png")).toEqual({ ok: false, reason: "too-large" });
    expect(started).toBe(1);
    r.close();
  });

  it("ends a process past one picture's processor time, without trying again (Linux)", async () => {
    // The first reading is the picture's start; each next one is 30 s of processor time later.
    let ms = 1_000;
    const r = reader("slow", { cpuWatchMs: 20, pictureCpuMs: 20_000 }, async () => {
      const now = ms;
      ms += 30_000;
      return now;
    });
    expect(await r.read("cpucpucp.png")).toEqual({ ok: false, reason: "time" });
    expect(started).toBe(1);
    r.close();
  });

  it("a starved picture (wall clock out, processor time unspent) comes back later, not time (capture fixes D)", async () => {
    // Before, the 30 seconds judged alone: a reader starved by a busy computer was a hard picture.
    const r = reader(
      "slow",
      { pictureMs: 150, pictureWallMs: 400, cpuWatchMs: 20 },
      async () => 1_000,
    );
    const t = Date.now();
    expect(await r.read("starved1.png")).toEqual({ ok: false, reason: "later" });
    // The clock ran on to the longer wall before giving up, and the process was kept.
    expect(Date.now() - t).toBeGreaterThanOrEqual(350);
    expect(started).toBe(1);
    r.close();
  });

  it("a starved picture whose cancel the reader ignores stays later, never failed", async () => {
    const r = reader(
      "deaf",
      { pictureMs: 100, pictureWallMs: 200, cancelMs: 100, cpuWatchMs: 20 },
      async () => 1_000,
    );
    expect(await r.read("starved2.png")).toEqual({ ok: false, reason: "later" });
    expect(started).toBe(1);
    r.close();
  });

  it("no processor reading, or a stale one, is no watch: the 30 seconds judge, as before", async () => {
    const none = reader(
      "slow",
      { pictureMs: 150, pictureWallMs: 5_000, cpuWatchMs: 20 },
      async () => null,
    );
    expect(await none.read("nowatch1.png")).toEqual({ ok: false, reason: "time" });
    none.close();
    // One reading at the picture's start, then the watch hangs: stale by the time the clock runs out.
    let first = true;
    const stale = reader(
      "slow",
      { pictureMs: 200, pictureWallMs: 5_000, cpuWatchMs: 20, cpuStaleMs: 50 },
      (): Promise<number | null> => {
        if (!first) return new Promise(() => {});
        first = false;
        return Promise.resolve(1_000);
      },
    );
    expect(await stale.read("nowatch2.png")).toEqual({ ok: false, reason: "time" });
    stale.close();
  });

  it("keeps a picture within its processor time", async () => {
    const r = reader("delay", { cpuWatchMs: 5 }, async () => 1_000);
    expect(await r.read("cpuokcpu.png")).toMatchObject({ ok: true });
    r.close();
  });

  it("renews a process near the wall's lifetime ceiling, before the next picture", async () => {
    // A process that has used 590 s of its 600 is not given another picture. The stand-in reads
    // slowly enough (100 ms) for the processor time to be seen.
    const r = reader("delay", { cpuWatchMs: 5, idleMs: 60_000 }, async () => 590_000);
    expect(await r.read("life1111.png")).toMatchObject({ ok: true });
    expect(await r.read("life2222.png")).toMatchObject({ ok: true });
    expect(started).toBe(2);
    r.close();
  });

  it("keeps a process well within its lifetime for the next picture", async () => {
    const r = reader("delay", { cpuWatchMs: 5, idleMs: 60_000 }, async () => 100_000);
    expect(await r.read("life3333.png")).toMatchObject({ ok: true });
    expect(await r.read("life4444.png")).toMatchObject({ ok: true });
    expect(started).toBe(1);
    r.close();
  });

  for (const code of [125, 126]) {
    it(`reads nothing, now or later, when the wall cannot be built (exit ${code})`, async () => {
      const r = reader(`wall${code}`);
      const [a, b] = await Promise.all([r.read("wallaaaa.png"), r.read("wallbbbb.png")]);
      expect(a).toEqual({ ok: false, reason: "no-reader" });
      expect(b).toEqual({ ok: false, reason: "no-reader" });
      expect(r.refused).toMatch(/wall/);
      // Never started again, so never tried again without its wall.
      expect(await r.read("wallcccc.png")).toEqual({ ok: false, reason: "no-reader" });
      expect(started).toBe(1);
      r.close();
    });
  }

  it("a reader that crashes is not taken for one without a wall", async () => {
    const r = reader("crash");
    expect(await r.read("crashcra.png")).toEqual({ ok: false, reason: "failed" });
    expect(r.refused).toBeNull();
    r.close();
  });

  it("sends each picture's processor-time budget to the wall's helper (Windows)", async () => {
    const r = new Reader({
      program: stub,
      root: join(dir, "root"),
      limits: { pictureCpuMs: 12_345 },
      budgetPipe: true,
      start: (program, args) => {
        started++;
        return spawn(process.execPath, [program, ...args], {
          stdio: ["pipe", "pipe", "ignore", "pipe"],
          env: { ...process.env, POMPOM_STUB: "budget" },
        });
      },
    });
    const a = await r.read("budget11.png");
    const b = await r.read("budget22.png");
    r.close();
    if (!a.ok || !b.ok) throw new Error("not read");
    expect(a.lines[0]?.text).toMatch(/^budget 12345 \d+\n$/);
    // Each picture's limit, and the last one's ended after it.
    expect(b.lines[0]?.text).toMatch(/^budget 12345 \d+\nbudget 0 \d+\nbudget 12345 \d+\n$/);
    expect(started).toBe(1);
  });

  it("sends no picture until the helper says its budget is set (Windows)", async () => {
    const r = new Reader({
      program: stub,
      root: join(dir, "root"),
      limits: { pictureMs: 150, cancelMs: 50 },
      budgetPipe: true,
      start: (program, args) => {
        started++;
        return spawn(process.execPath, [program, ...args], {
          stdio: ["pipe", "pipe", "ignore", "pipe"],
          env: { ...process.env, POMPOM_STUB: "noack" },
        });
      },
    });
    expect(await r.read("noack111.png")).toEqual({ ok: false, reason: "time" });
    // That helper is ended, not given the next picture.
    expect(await r.read("noack222.png")).toEqual({ ok: false, reason: "time" });
    expect(started).toBe(2);
    r.close();
  });

  it("keeps a line's text as recognised beside it, and refuses one out of protocol", async () => {
    const r = reader("raw");
    const got = await r.read("rawrawra.png");
    r.close();
    if (!got.ok) throw new Error();
    expect(got.lines.map((l) => [l.text, l.raw])).toEqual([
      ["v0.1", "vO.1"],
      ["plain", undefined],
    ]);
    const bad = reader("badraw");
    expect(await bad.read("badrawba.png")).toEqual({ ok: false, reason: "failed" });
    bad.close();
  });

  describe("what it says of itself", () => {
    const watched = (how: string, limits = {}) => {
      const seen: boolean[] = [];
      const r = new Reader({
        program: stub,
        root: join(dir, "root"),
        limits: { idleMs: 200, ...limits },
        onHealth: (well) => seen.push(well),
        start: (program, args) =>
          spawn(process.execPath, [program, ...args], {
            stdio: ["pipe", "pipe", "ignore"],
            env: { ...process.env, POMPOM_STUB: how },
          }),
      });
      return { r, seen };
    };

    it("is not well when its recogniser would not load, though its status answered", async () => {
      const { r, seen } = watched("coldwarm");
      expect(await r.status(true)).toMatchObject({ warmed: false });
      expect(seen).toEqual([false]);
      r.close();
    });

    it("says nothing of itself from a picture refused before it was read", async () => {
      const { r, seen } = watched("toolarge");
      expect(await r.read("toolarge.png")).toEqual({ ok: false, reason: "too-large" });
      expect(seen).toEqual([]);
      r.close();
    });

    it("is well after a reading", async () => {
      const { r, seen } = watched("ok");
      await r.read("wellwell.png");
      r.close();
      expect(seen).toEqual([true]);
    });

    it("a picture's own trouble says nothing against it", async () => {
      const { r, seen } = watched("toolarge");
      await r.read("toolarge.png");
      r.close();
      expect(seen.every(Boolean)).toBe(true);
    });

    it("is unwell when lost twice, when its status is not answered, and when it cannot start", async () => {
      const crash = watched("crash");
      expect(await crash.r.read("crashcra.png")).toEqual({ ok: false, reason: "failed" });
      crash.r.close();
      expect(crash.seen).toContain(false);
      const silent = watched("nostatus", { statusMs: 50 });
      expect(await silent.r.status()).toBeNull();
      silent.r.close();
      expect(silent.seen).toEqual([false]);
      const none = new Reader({
        program: join(dir, "not-there"),
        root: join(dir, "root"),
        onHealth: (well) => none_seen.push(well),
      });
      const none_seen: boolean[] = [];
      expect(await none.read("nothings.png")).toEqual({ ok: false, reason: "no-reader" });
      none.close();
      expect(none_seen).toEqual([false]);
    });

    it("models that would not load are no reader, not a failed picture", async () => {
      const { r, seen } = watched("models");
      expect(await r.read("modelsmo.png")).toEqual({ ok: false, reason: "no-reader" });
      r.close();
      expect(seen).toEqual([false]);
    });
  });

  describe("a walled reader", () => {
    const stage = (bytes = png()) => stageJob(join(dir, "root"), { bytes });

    it("is sent no picture before it answers a status, and one that never does is ended", async () => {
      const r = reader("nostatus", { statusMs: 50 }, undefined, true);
      // No fault of the picture's: it is taken again once a reader starts.
      expect(await r.read(stage())).toEqual({ ok: false, reason: "no-reader" });
      expect(started).toBe(2);
      expect(r.refused).toBeNull();
      r.close();
    });

    it("takes an exit 125 before its status for no wall, and after it for a crash", async () => {
      const none = reader("wall125", {}, undefined, true);
      expect(await none.read(stage())).toEqual({ ok: false, reason: "no-reader" });
      expect(none.refused).toMatch(/wall/);
      none.close();
      started = 0;
      // A takeover during the first picture cannot say there is no wall here.
      const taken = reader("pic125", {}, undefined, true);
      expect(await taken.read(stage())).toEqual({ ok: false, reason: "failed" });
      expect(taken.refused).toBeNull();
      expect(started).toBe(2);
      taken.close();
    });

    it("says busy when the helper has no free room (exit 122), and is not refused", async () => {
      const r = reader("job122", {}, undefined, true);
      // Started, answered, then exits on the picture: a crash; the 122 path is before the status.
      expect((await r.read(stage())).ok).toBe(false);
      r.close();
      const full = new Reader({
        program: stub,
        root: join(dir, "root"),
        walled: true,
        start: (program, args) =>
          spawn(process.execPath, ["-e", "process.exit(122)", program, ...args], {
            stdio: ["pipe", "pipe", "ignore"],
          }),
      });
      expect(await full.read(stage())).toEqual({ ok: false, reason: "busy" });
      expect(full.refused).toBeNull();
      full.close();
    });

    it("must say whether a reading is whole", async () => {
      const said = reader("whole", {}, undefined, true);
      expect(await said.read(stage())).toMatchObject({ ok: true, complete: true });
      said.close();
      const silent = reader("delay", {}, undefined, true);
      expect(await silent.read(stage())).toEqual({ ok: false, reason: "failed" });
      silent.close();
    });

    it("judges a picture's frames itself: animated is never whole, whatever it says", async () => {
      const r = reader("whole", {}, undefined, true);
      expect(await r.read(stage(png(true)))).toMatchObject({
        ok: true,
        complete: false,
        frames: 3,
      });
      r.close();
    });

    it("sends what is not a picture to no one", async () => {
      const r = reader("whole", {}, undefined, true);
      expect(await r.read(stage(Buffer.from("plain words")))).toEqual({
        ok: false,
        reason: "not-a-picture",
      });
      expect(started).toBe(1); // started for the handshake; given nothing
      r.close();
    });

    it("names a kind of picture it does not read, so the card can say which", async () => {
      const r = reader("whole", {}, undefined, true);
      const heic = Buffer.concat([
        Buffer.from([0, 0, 0, 24]),
        Buffer.from("ftypheic"),
        Buffer.alloc(16),
      ]);
      expect(await r.read(stage(heic))).toEqual({
        ok: false,
        reason: "not-a-picture",
        format: "heic",
      });
      r.close();
    });

    it("gives another kind of picture a new process once it has read a private one", async () => {
      const r = reader("whole", { idleMs: 60_000 }, undefined, true);
      const open1 = await r.read(stage());
      const secret = await r.read(stage(), { privateSource: true });
      const secret2 = await r.read(stage(), { privateSource: true });
      expect(started).toBe(1);
      const open2 = await r.read(stage());
      expect(started).toBe(2);
      for (const a of [open1, secret, secret2, open2]) expect(a.ok).toBe(true);
      r.close();
    });

    it("renews a process from a fresh reading, however short its pictures are", async () => {
      // Each picture finishes before the 200 ms watch: only the reading at its start can see this.
      let used = 100_000;
      const r = reader("whole", { idleMs: 60_000 }, async () => (used += 300_000), true);
      for (let i = 0; i < 2; i++) expect((await r.read(stage())).ok).toBe(true);
      expect(started).toBe(2);
      r.close();
    });
  });

  it("a reader its Job ended past its budget or memory comes back so, not tried again (Windows)", async () => {
    const t = reader("job120");
    expect(await t.read("job12000.png")).toEqual({ ok: false, reason: "time" });
    expect(started).toBe(1);
    t.close();
    started = 0;
    const m = reader("job121");
    expect(await m.read("job12100.png")).toEqual({ ok: false, reason: "too-large" });
    expect(started).toBe(1);
    m.close();
  });

  it("a reader that answered and then exits 125 is a crash, not a missing wall", async () => {
    const r = reader("late125");
    expect(await r.read("late1250.png")).toEqual({ ok: false, reason: "failed" });
    expect(r.refused).toBeNull();
    expect(started).toBe(2);
    r.close();
  });

  it("passes on the process's own refusal", async () => {
    const r = reader("toolarge");
    expect(await r.read("jjjjjjjj.png")).toEqual({ ok: false, reason: "too-large" });
    r.close();
  });

  it("says there is no reader when the app holds none", async () => {
    const r = new Reader({ program: join(dir, "nothing"), root: dir });
    expect(await r.read("kkkkkkkk.png")).toEqual({ ok: false, reason: "no-reader" });
    expect(await r.status()).toBeNull();
  });

  it("answers its status", async () => {
    const r = reader("ok");
    expect(await r.status(true)).toEqual({ version: 1, languages: ["en-US"] });
    r.close();
  });
});

describe("job files", () => {
  it("stages a copy under jobs/ and drops it", () => {
    const root = join(dir, "root");
    const src = join(dir, "pic.png");
    writeFileSync(src, "png");
    const name = stageJob(root, { path: src });
    expect(name).toMatch(/^\d+-[0-9a-f]{16}\.png$/);
    expect(existsSync(join(jobsDir(root), name))).toBe(true);
    dropJob(root, name);
    expect(readdirSync(jobsDir(root))).toEqual([]);
  });

  it("sweeps files no live process claims, and keeps its own", () => {
    const root = join(dir, "root");
    const mine = stageJob(root, { bytes: new Uint8Array([1]) });
    writeFileSync(join(jobsDir(root), "999999-0000000000000000.png"), "x");
    writeFileSync(join(jobsDir(root), "stray"), "x");
    expect(sweepJobs(root)).toBe(2);
    expect(readdirSync(jobsDir(root))).toEqual([mine]);
  });
});

/** The real timer, kept before any test fakes the clocks. */
const realTimeout = globalThis.setTimeout;

/**
 * The answer of a "deaf" reader, which comes only once its real process has been ended: fake steps
 * move the clocks, then this waits in real time (up to ten seconds, for a slow Windows) for the
 * kill and exit to arrive (review nit 3). It polls on the real timer, so waiting never moves the
 * fake clock past the deadline the test set (vi.waitFor would advance it: Codex round 4 nit 2).
 */
async function settled(get: () => PictureRead | undefined): Promise<PictureRead | undefined> {
  const fakeAt = vi.isFakeTimers() ? vi.getMockedSystemTime()?.getTime() : undefined;
  // Ten seconds of real time, in steps of 5 ms (Date.now is fake here too).
  for (let step = 0; step < 2000 && get() === undefined; step++)
    await new Promise((r) => realTimeout(r, 5));
  if (fakeAt !== undefined) expect(vi.getMockedSystemTime()?.getTime()).toBe(fakeAt);
  return get();
}

describe("Part D processor watch regressions", () => {
  it.each(["null", "reject", "stale"])(
    "a successful watch followed by %s expires during extension",
    async (failure) => {
      let good = true;
      const r = reader(
        "deaf",
        { pictureMs: 30, pictureWallMs: 120, cpuWatchMs: 5, cpuStaleMs: 12, cancelMs: 1 },
        () =>
          good
            ? Promise.resolve(1000)
            : failure === "null"
              ? Promise.resolve(null)
              : failure === "reject"
                ? Promise.reject(new Error("sample failed"))
                : new Promise(() => {}),
      );
      await r.status();
      vi.useFakeTimers();
      try {
        let result: PictureRead | undefined;
        void r.read("watch.png").then((x) => {
          result = x;
        });
        await vi.advanceTimersByTimeAsync(35);
        expect(result).toBeUndefined();
        good = false;
        await vi.advanceTimersByTimeAsync(40);
        expect(await settled(() => result)).toEqual({ ok: false, reason: "time" });
      } finally {
        r.close();
        vi.useRealTimers();
      }
    },
  );

  it("a failed latest sample before the first wall cannot extend it", async () => {
    let n = 0;
    const r = reader(
      "deaf",
      { pictureMs: 30, pictureWallMs: 120, cpuWatchMs: 5, cancelMs: 1 },
      async () => (n++ === 0 ? 1000 : null),
    );
    await r.status();
    vi.useFakeTimers();
    try {
      let result: PictureRead | undefined;
      void r.read("watch.png").then((x) => {
        result = x;
      });
      await vi.advanceTimersByTimeAsync(32);
      expect(await settled(() => result)).toEqual({ ok: false, reason: "time" });
    } finally {
      r.close();
      vi.useRealTimers();
    }
  });

  it("the extended wall ends at the absolute deadline after a delayed first timer", async () => {
    const r = reader(
      "deaf",
      { pictureMs: 30, pictureWallMs: 120, cpuWatchMs: 5, cancelMs: 1 },
      async () => 1000,
    );
    await r.status();
    vi.useFakeTimers();
    try {
      let result: PictureRead | undefined;
      void r.read("watch.png").then((x) => {
        result = x;
      });
      await vi.advanceTimersByTimeAsync(20);
      vi.setSystemTime(Date.now() + 10);
      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(81);
      expect(await settled(() => result)).toEqual({ ok: false, reason: "later" });
    } finally {
      r.close();
      vi.useRealTimers();
    }
  });

  it.each(["null", "reject"])(
    "one missed sample (%s) during the extension is judged on the next, not as no watch (review nit 2)",
    async (failure) => {
      let n = 0;
      const r = reader(
        "deaf",
        { pictureMs: 30, pictureWallMs: 120, cpuWatchMs: 5, cpuStaleMs: 12, cancelMs: 1 },
        () => {
          // One sample, well into the extension, fails (a slow `ps` on a loaded Mac).
          if (++n === 9)
            return failure === "null"
              ? Promise.resolve(null)
              : Promise.reject(new Error("sample failed"));
          return Promise.resolve(1000);
        },
      );
      await r.status();
      vi.useFakeTimers();
      try {
        let result: PictureRead | undefined;
        void r.read("watch.png").then((x) => {
          result = x;
        });
        await vi.advanceTimersByTimeAsync(60);
        expect(n).toBeGreaterThan(9);
        expect(result).toBeUndefined();
        await vi.advanceTimersByTimeAsync(70);
        // Starved, not hard: the processor budget was never spent.
        expect(await settled(() => result)).toEqual({ ok: false, reason: "later" });
      } finally {
        r.close();
        vi.useRealTimers();
      }
    },
  );
});

it.each([false, true])(
  "cancelling a pending Reader job removes queued work or stops active work: background=%s",
  async (background) => {
    const r = reader("deaf", { pictureMs: 10000, cancelMs: 1 });
    await r.status();
    vi.useFakeTimers();
    try {
      if (background) void r.read("foreground.png");
      const stop = new AbortController();
      let result: PictureRead | undefined;
      void r
        .read("cancelled.png", { background, signal: stop.signal } as Parameters<Reader["read"]>[1])
        .then((x) => {
          result = x;
        });
      await vi.advanceTimersByTimeAsync(1);
      stop.abort();
      await vi.advanceTimersByTimeAsync(2);
      expect(result).toEqual({ ok: false, reason: "cancelled" });
    } finally {
      r.close();
      vi.useRealTimers();
    }
  },
);
