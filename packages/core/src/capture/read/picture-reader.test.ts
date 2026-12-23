// Supported and well, kept apart (docs/picture-reader-plan.md, step 5): a stand-in for the walled
// reader, started by the module the way the real one is.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMANDS } from "../../commands/all.ts";
import { Context } from "../../commands/context.ts";
import { readerInstall } from "./paddle/launch.ts";
import {
  cputimeMs,
  forgetPictureReaders,
  MAC_READER,
  macProcessorMs,
  noReaderWords,
  onPictureReaderChange,
  pictureReaderFacts,
  pictureReaderResting,
  pictureReaderUnwell,
  pictureReading,
  readerPlace,
  readerSeam,
  readsPicturesHere,
  resetPictureReaderForTests,
  walledLimits,
} from "./picture-reader.ts";

let dir: string;
let root: string;
let how: string;
const home = process.env.POMPOM_HOME;

const STUB = `
const send = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); process.stdout.write(Buffer.concat([h, b])); };
const how = process.env.HOW;
if (how === "nowall") process.exit(125);
if (how === "wallfailed") process.exit(126);
let held = Buffer.alloc(0);
process.stdin.on("end", () => process.exit(0));
process.stdin.on("data", (d) => {
  held = Buffer.concat([held, d]);
  while (held.length >= 4) {
    const n = held.readUInt32BE(0); if (held.length < 4 + n) return;
    const m = JSON.parse(held.subarray(4, 4 + n)); held = held.subarray(4 + n);
    if (m.op === "read-status") send({ v: 1, id: m.id, ok: true, fields: { version: 1, languages: [] } });
  }
});
`;

function install(system: "linux" | "win32" = "linux") {
  const reader = join(dir, "reader");
  mkdirSync(reader, { recursive: true });
  writeFileSync(join(reader, "pompom-wall"), "");
  writeFileSync(join(reader, "stub.js"), STUB);
  return readerInstall(dir, process.execPath, system);
}

function walled(system: "linux" | "win32" = "linux") {
  const i = install(system);
  readerSeam.place = () => ({ kind: "walled", install: i });
  readerSeam.scope = false;
  readerSeam.options = {
    limits: { statusMs: 3_000 },
    start: () =>
      spawn(process.execPath, [join(dir, "reader", "stub.js")], {
        stdio: ["pipe", "pipe", "ignore"],
        env: { HOW: how },
      }),
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-picture-reader-"));
  root = join(dir, "queue");
  mkdirSync(root);
  process.env.POMPOM_HOME = join(dir, "machine");
  how = "ok";
});

afterEach(() => {
  resetPictureReaderForTests();
  if (home === undefined) delete process.env.POMPOM_HOME;
  else process.env.POMPOM_HOME = home;
  rmSync(dir, { recursive: true, force: true });
});

it("says where pictures are not read yet, never as a copy with something missing (13 December 2026)", () => {
  expect(noReaderWords("win32")).toBe("reading them is not ready on Windows yet");
  expect(noReaderWords("linux")).toBe("reading them is not ready on Linux yet");
});

describe("Whether this computer reads pictures", () => {
  it("a package holding no reader reads none, and says so", async () => {
    readerSeam.place = () => null;
    expect(readsPicturesHere()).toBe(false);
    expect(pictureReading(root)).toBeNull();
    expect(await pictureReaderFacts(root, { check: true })).toMatchObject({
      supported: false,
      well: null,
      reader: null,
    });
  });

  it("under the test runner a package has no reader of its own", () => {
    if (process.platform === "darwin") return;
    expect(readerPlace()).toBeNull();
  });

  it("a package with a reader counts as reading before anything is known, so a picture holds", async () => {
    walled();
    expect(readsPicturesHere()).toBe(true);
    expect(pictureReaderUnwell()).toBe(false);
    expect(await pictureReaderFacts(root)).toMatchObject({
      supported: true,
      well: null,
      reader: "paddle",
    });
  });

  it("a reader that answers is well, and is remembered in the machine's folder", async () => {
    walled();
    expect(await pictureReaderFacts(root, { check: true })).toMatchObject({
      supported: true,
      well: true,
      why: null,
    });
    expect(existsSync(join(dir, "machine", "picture-reader.json"))).toBe(true);
  });

  it("a wall refused on a machine that never read makes it unsupported, and tells the server", async () => {
    walled();
    how = "nowall";
    const told = vi.fn();
    onPictureReaderChange(told);
    expect(await pictureReaderFacts(root, { check: true })).toMatchObject({
      supported: false,
      well: false,
    });
    expect(readsPicturesHere()).toBe(false);
    expect(pictureReading(root)).toBeNull();
    expect(told).toHaveBeenCalled();
  });

  it("a wall refused where it has read before leaves it supported and unwell: every hold stays", async () => {
    walled();
    await pictureReaderFacts(root, { check: true });
    // A new process, after the kernel changed.
    forgetPictureReaders();
    how = "nowall";
    const facts = await pictureReaderFacts(root, { check: true });
    expect(facts).toMatchObject({ supported: true, well: false });
    expect(facts.why).toBeTruthy();
    expect(readsPicturesHere()).toBe(true);
    expect(pictureReaderUnwell()).toBe(true);
    expect(pictureReading(root)).not.toBeNull();
  });

  it("gives Windows' first start the time an antivirus takes", () => {
    expect(walledLimits("win32").statusMs).toBeGreaterThan(36_000);
    // Both ways of asking: `picture reader --check` and the warm-up load the models too (Codex).
    expect(walledLimits("win32").warmMs).toBeGreaterThan(36_000);
    // A walled reader's own memory watch agrees with the wall's cap: 2 GB for a large picture.
    expect(walledLimits("linux").rssBytes).toBe(2 * 1024 * 1024 * 1024);
    expect(walledLimits("win32").rssBytes).toBe(2 * 1024 * 1024 * 1024);
  });

  it("a wall refused is tried by a new reader when the rest is over, and not before", async () => {
    walled();
    how = "wallfailed";
    expect(await pictureReaderFacts(root, { check: true })).toMatchObject({ well: false });
    how = "ok";
    expect(await pictureReaderFacts(root, { check: true })).toMatchObject({ well: false });
    const later = Date.now() + 61_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      expect(await pictureReaderFacts(root, { check: true })).toMatchObject({ well: true });
    } finally {
      now.mockRestore();
    }
  });

  it("Try again reads again what failed, once the new reader is well, and not before", async () => {
    const vault = join(dir, "vault");
    mkdirSync(vault);
    writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: a5kthr34dc0mm4nd\n");
    const readAgain = vi.fn(async () => true);
    const ctx = new Context({
      vault,
      cacheDir: join(dir, "cache"),
      client: "cli",
      pdfJob: { progress: () => ({ left: 0, privateLeft: 0 }), readAgain },
    });
    const again = COMMANDS.find((c) => c.name === "picture reader-again");
    if (!again) throw new Error("picture reader-again");
    walled();
    how = "wallfailed";
    expect(await again.run(ctx, {})).toMatchObject({ well: false });
    expect(readAgain).not.toHaveBeenCalled();
    how = "ok";
    expect(await again.run(ctx, {})).toMatchObject({ well: true });
    expect(readAgain).toHaveBeenCalledTimes(1);
    ctx.close();
  });

  it("Try again starts a new reader: a reader put right is well again", async () => {
    walled();
    how = "nowall";
    await pictureReaderFacts(root, { check: true });
    expect(readsPicturesHere()).toBe(false);
    how = "ok";
    expect(await pictureReaderFacts(root, { again: true })).toMatchObject({
      supported: true,
      well: true,
    });
    expect(pictureReaderUnwell()).toBe(false);
  });

  it("a step of the wall that failed (126) never makes a machine unsupported: the hold stays", async () => {
    walled();
    how = "wallfailed";
    expect(await pictureReaderFacts(root, { check: true })).toMatchObject({
      supported: true,
      well: false,
    });
    expect(readsPicturesHere()).toBe(true);
  });

  it("on Windows even 125 is a reader unwell: an AppContainer not made just now holds", async () => {
    walled("win32");
    how = "nowall";
    expect(await pictureReaderFacts(root, { check: true })).toMatchObject({
      supported: true,
      well: false,
    });
    expect(readsPicturesHere()).toBe(true);
  });

  it("an unwell reader rests the job and forgetting ends the rest", async () => {
    walled();
    how = "wallfailed";
    await pictureReaderFacts(root, { check: true });
    expect(pictureReaderResting()).toBe(true);
    expect(pictureReading(root)?.resting?.()).toBe(true);
    forgetPictureReaders();
    expect(pictureReaderResting()).toBe(false);
  });

  it("makes the queue's folder, which the Mac's reader needs before it will start", async () => {
    walled();
    const fresh = join(dir, "not-yet", "queue");
    await pictureReaderFacts(fresh, { check: true });
    expect(existsSync(join(fresh, "jobs"))).toBe(true);
  });

  // A Linux install made of real files: on a Windows host its temporary paths are not Linux's.
  it.skipIf(process.platform === "win32")(
    "a terminal command waits for the reader's answer, though the reader never holds it open",
    async () => {
      // Before, this exited 13 with no answer: an await nothing was keeping the process alive for.
      // Node alone, with its own type stripping: tsx's loader keeps a process open, which hid this.
      const script = join(dir, "ask.mts");
      const module = join(import.meta.dirname, "picture-reader.ts");
      install();
      writeFileSync(
        script,
        `import { pictureReaderFacts, readerSeam } from ${JSON.stringify(module)};
import { readerInstall } from ${JSON.stringify(join(import.meta.dirname, "paddle/launch.ts"))};
import { spawn as run } from "node:child_process";
const dir = ${JSON.stringify(dir)};
readerSeam.place = () => ({ kind: "walled", install: readerInstall(dir, process.execPath, "linux") });
readerSeam.scope = false;
readerSeam.options = { start: () => run(process.execPath, [dir + "/reader/stub.js"], { stdio: ["pipe", "pipe", "ignore"], env: { HOW: "ok" } }) };
const r = await pictureReaderFacts(${JSON.stringify(root)}, { check: true });
console.log(JSON.stringify(r));
`,
      );
      const out = execFileSync(process.execPath, ["--no-warnings", "--conditions=source", script], {
        cwd: import.meta.dirname,
        encoding: "utf8",
        env: { ...process.env, POMPOM_HOME: join(dir, "m2") },
      });
      expect(JSON.parse(out)).toMatchObject({ supported: true, well: true });
    },
    30_000,
  );

  it("asking without --check starts nothing", async () => {
    walled();
    const start = vi.fn();
    readerSeam.options = { start };
    await pictureReaderFacts(root);
    expect(start).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === "win32")(
    "says which part is missing when the reader cannot start",
    async () => {
      walled();
      readerSeam.options = {
        start: () => {
          throw new Error("no");
        },
      };
      const facts = await pictureReaderFacts(root, { check: true });
      expect(facts).toMatchObject({ supported: true, well: false });
      expect(facts.why).toMatch(/second part/);
    },
  );
});

describe("The Mac reader's processor watch (docs/capture-fixes-plan.md, D)", () => {
  it("reads ps's processor time, minutes or hours, and nothing else", () => {
    expect(cputimeMs("  0:00.05\n")).toBe(50);
    expect(cputimeMs("126:08.68")).toBe(7_568_680);
    expect(cputimeMs("1:02:03.45")).toBe(3_723_450);
    for (const t of ["", "-", "abc", "1-02:03:04"]) expect(cputimeMs(t)).toBeNull();
  });

  it.skipIf(process.platform !== "darwin")(
    "reads a real process's processor time with ps",
    async () => {
      const ms = await macProcessorMs(process.pid);
      expect(ms).not.toBeNull();
      expect(ms).toBeGreaterThan(0);
      expect(await macProcessorMs(2 ** 22 + 12_345)).toBeNull();
    },
  );

  it("is how the Mac's reader is built: watched once a second", () => {
    expect(MAC_READER.cpu).toBe(macProcessorMs);
    expect(MAC_READER.limits?.cpuWatchMs).toBe(1_000);
  });

  // The production path: the Mac reader as pictureReading builds it, with ps watching a reader
  // that sleeps (a starved one uses no processor), comes back later where it used to be time.
  it.skipIf(process.platform !== "darwin")(
    "a Mac reader that sleeps past the clock is starved, not hard: later",
    async () => {
      const program = join(dir, "sleepy-reader");
      writeFileSync(
        program,
        `#!${process.execPath}
const send = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); process.stdout.write(Buffer.concat([h, b])); };
let held = Buffer.alloc(0); let job = 0;
process.stdin.on("end", () => process.exit(0));
process.stdin.on("data", (d) => {
  held = Buffer.concat([held, d]);
  while (held.length >= 4) {
    const n = held.readUInt32BE(0); if (held.length < 4 + n) return;
    const m = JSON.parse(held.subarray(4, 4 + n)); held = held.subarray(4 + n);
    if (m.op === "read-status") send({ v: 1, id: m.id, ok: true, fields: { version: 1, languages: [] } });
    else if (m.op === "read-picture") job = m.id;
    else if (m.op === "read-cancel") { send({ v: 1, id: m.id, ok: true, fields: {} }); send({ v: 1, id: job, ok: false, fields: { reason: "cancelled" } }); }
  }
});
`,
      );
      chmodSync(program, 0o755);
      // Shorter clocks than the reader's own; the watch itself is the Mac's (ps), as built.
      readerSeam.options = { limits: { pictureMs: 2_500, pictureWallMs: 4_000, cpuWatchMs: 250 } };
      const reading = pictureReading(root, program);
      if (!reading) throw new Error("no Mac reading");
      const name = reading.stageBytes?.(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ?? "";
      expect(await reading.read(name)).toEqual({ ok: false, reason: "later" });
    },
    20_000,
  );
});
