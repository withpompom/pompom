// Pompom Read for Linux and Windows, the process (docs/picture-reader-plan.md, section 3, step 2):
// driven by the same `Reader` that drives the Mac's, so the frames, parts, limits, cancel and
// refusals are checked by the code that will check them in use; then the protocol's edges by hand.
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeFrame, FrameReader } from "../../../helper/frames.ts";
import { Reader, stageJob } from "../reader.ts";
import { type BytesRead, type Models, readBytes, Stopped } from "./pipeline.ts";
import {
  type Engine,
  MOST_LINE,
  ModelsNotLoaded,
  PADDLE_LANGUAGES,
  PADDLE_VERSION,
  serve,
  toBox,
} from "./serve.ts";

let dir: string;
let root: string;
let program: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-paddle-serve-"));
  root = join(dir, "root");
  mkdirSync(root);
  program = join(dir, "main.js");
  writeFileSync(program, "");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A still PNG as far as the checks look: its signature and header, and `tail` after them. */
const png = (tail = "x") => {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write("IHDR", 4, "latin1");
  ihdr.writeUInt32BE(20, 8);
  ihdr.writeUInt32BE(10, 12);
  ihdr[16] = 8;
  ihdr[17] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ihdr,
    Buffer.from(tail),
  ]);
};

/** An engine that reads by a function, counting reads and warms. */
function engine(read: Engine["read"], warm: Engine["warm"] = async () => {}) {
  const seen = { reads: 0, warms: 0 };
  const e: Engine = {
    read: (b, stop) => {
      seen.reads++;
      return read(b, stop);
    },
    warm: () => {
      seen.warms++;
      return warm();
    },
  };
  return { e, seen };
}

/** A stand-in for the child process: `serve` on two pipes, in this process. */
function inProcess(e: Engine, exits: number[]) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    pid: 4242,
    killed: false,
    kill() {
      child.killed = true;
      stdin.destroy();
      setImmediate(() => child.emit("close", null));
      return true;
    },
  });
  void serve({
    input: stdin,
    output: stdout,
    engine: e,
    exit: (code) => {
      exits.push(code);
      setImmediate(() => child.emit("close", code));
    },
  });
  return child;
}

function reader(e: Engine, limits = {}) {
  const exits: number[] = [];
  const children: ReturnType<typeof inProcess>[] = [];
  const r = new Reader({
    program,
    root,
    limits: { idleMs: 200, ...limits },
    walled: true,
    rss: async () => 0,
    start: () => {
      const c = inProcess(e, exits);
      children.push(c);
      return c as never;
    },
  });
  return { r, exits, children };
}

const line = (text: string, i: number, more: { raw?: string } = {}) => ({
  text,
  ...more,
  confidence: 0.9,
  left: 10,
  top: 20 * i,
  right: 110,
  bottom: 20 * i + 16,
});

const okRead = (over: Partial<Extract<BytesRead, { ok: true }>> = {}): BytesRead => ({
  ok: true,
  lines: [],
  codes: [],
  complete: true,
  width: 200,
  height: 100,
  frames: 1,
  ...over,
});

describe("the paddle reader's process, through Reader", () => {
  it("reads a staged picture: lines in order across parts within 64 KB, boxes as fractions", async () => {
    const many = Array.from({ length: 3000 }, (_, i) => line(`第${i}行 mixed English 文字`, i));
    let got: Buffer | undefined;
    const { e } = engine(async (b) => {
      got = b;
      return okRead({
        lines: many,
        codes: [{ text: "https://example.com", left: 0, top: 0, right: 20, bottom: 10 }],
        width: 200,
        height: 60_000,
        frames: 3,
      });
    });
    const { r, children } = reader(e);
    // Larger than a frame: it comes in pieces, whole and in order.
    const picture = png("the picture ".repeat(40_000));
    const name = stageJob(root, { bytes: picture });
    const read = await r.read(name);
    r.close();
    expect(got?.equals(picture)).toBe(true);
    // The file's own count of frames, not the reader's word (1 here, it said 3).
    expect(read).toMatchObject({ ok: true, width: 200, height: 60_000, frames: 1, complete: true });
    if (!read.ok) throw new Error();
    expect(read.lines.map((l) => l.text)).toEqual(many.map((l) => l.text));
    expect(read.lines[1]?.box).toEqual(toBox(many[1] as never, 200, 60_000));
    expect(read.codes).toEqual([
      { kind: "qr", text: "https://example.com", box: [0, 0, 0.1, 10 / 60_000] },
    ]);
    expect(children).toHaveLength(1);
  });

  it("says a reading that left something out is not whole", async () => {
    const { e } = engine(async () => okRead({ lines: [line("some", 0)], complete: false }));
    const { r } = reader(e);
    const read = await r.read(stageJob(root, { bytes: png() }));
    r.close();
    expect(read).toMatchObject({ ok: true, complete: false });
  });

  it("says models that would not load, so no picture is recorded as failed for it", async () => {
    const { e } = engine(async () => {
      throw new ModelsNotLoaded();
    });
    const { r } = reader(e);
    expect(await r.read(stageJob(root, { bytes: png() }))).toEqual({
      ok: false,
      reason: "no-reader",
    });
    r.close();
  });

  it("passes on the checks' refusals", async () => {
    const { e } = engine(async () => ({ ok: false, reason: "too-large" }));
    const { r } = reader(e);
    expect(await r.read(stageJob(root, { bytes: png() }))).toEqual({
      ok: false,
      reason: "too-large",
    });
    r.close();
  });

  it("stops a reading past its time at its next step, and the process reads the next picture", async () => {
    const { e, seen } = engine(async (_b, stop) => {
      for (;;) {
        await wait(5);
        if (stop()) throw new Stopped();
        if (seen.reads > 1) return okRead({ lines: [line("next", 0)] });
      }
    });
    const { r, children } = reader(e, { pictureMs: 80, cancelMs: 2_000 });
    expect(await r.read(stageJob(root, { bytes: png() }))).toEqual({
      ok: false,
      reason: "time",
    });
    const next = await r.read(stageJob(root, { bytes: png("y") }));
    r.close();
    expect(next).toMatchObject({ ok: true, lines: [{ text: "next" }] });
    // Stopped by its own answer to the cancel, not ended.
    expect(children).toHaveLength(1);
    expect(children[0]?.killed).toBe(false);
  });

  it("answers its status, loading the models only when asked to warm", async () => {
    const { e, seen } = engine(async () => okRead());
    const { r } = reader(e);
    expect(await r.status()).toEqual({ version: PADDLE_VERSION, languages: PADDLE_LANGUAGES });
    expect(seen.warms).toBe(0);
    expect(await r.status(true)).toEqual({
      version: PADDLE_VERSION,
      languages: PADDLE_LANGUAGES,
    });
    expect(seen.warms).toBe(1);
    r.close();
  });

  it("answers no status when its models cannot load", async () => {
    const { e } = engine(
      async () => okRead(),
      async () => {
        throw new Error("no models");
      },
    );
    const { r } = reader(e);
    expect(await r.status(true)).toBeNull();
    r.close();
  });

  it("a reader that throws leaves the picture not read", async () => {
    const { e } = engine(async () => {
      throw new Error("the model broke");
    });
    const { r } = reader(e);
    expect(await r.read(stageJob(root, { bytes: png() }))).toEqual({
      ok: false,
      reason: "failed",
    });
    r.close();
  });
});

/** Raw frames to `serve`, and its answers. */
function raw(e: Engine) {
  const input = new PassThrough();
  const output = new PassThrough();
  const exits: number[] = [];
  const answers: Record<string, unknown>[] = [];
  const frames = new FrameReader();
  output.on("data", (d: Buffer) => {
    for (const a of frames.push(d)) answers.push(a as Record<string, unknown>);
  });
  const done = serve({ input, output, root, engine: e, exit: (c) => exits.push(c) });
  const ask = (id: number, op: string, fields: Record<string, unknown>) =>
    input.write(encodeFrame({ v: 1, id, op: op as never, fields }));
  /** A picture as `Reader` sends one: its request, then its bytes. */
  const picture = (id: number, job: string, bytes: Buffer = png()) => {
    ask(id, "read-picture", { job, size: bytes.length });
    ask(id, "read-bytes", { job, at: 0, data: bytes.toString("base64") });
  };
  return { input, ask, picture, answers, exits, done };
}

const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await wait(5);
};

describe("the paddle reader's protocol", () => {
  it("names a picture kind it does not read", async () => {
    const { e } = engine(async () => ({ ok: false, reason: "not-a-picture", format: "heic" }));
    const s = raw(e);
    s.picture(1, "job-aaaaaaaa");
    await until(() => s.answers.length > 0);
    expect(s.answers[0]).toEqual({
      v: 1,
      id: 1,
      ok: false,
      fields: { reason: "not-a-picture", format: "heic" },
    });
  });

  it("sends the text as recognised beside a changed number, and cuts a line past its length", async () => {
    const long = "字".repeat(MOST_LINE + 10);
    const { e } = engine(async () =>
      okRead({ lines: [line("0.1", 0, { raw: "O.1" }), line(long, 1)] }),
    );
    const s = raw(e);
    s.picture(1, "job-aaaaaaaa");
    await until(() => s.answers.length >= 3);
    const parts = s.answers.filter((a) => (a.fields as { part?: number }).part !== undefined);
    const lines = parts.flatMap(
      (p) => (p.fields as { lines: { text: string; raw?: string }[] }).lines,
    );
    expect(lines[0]).toMatchObject({ text: "0.1", raw: "O.1" });
    expect(Array.from(lines[1]?.text ?? "")).toHaveLength(MOST_LINE);
    // A line cut short is not the whole reading: never reported whole.
    expect(s.answers.at(-1)?.fields).toMatchObject({
      done: true,
      parts: parts.length,
      complete: false,
    });
  });

  it("a part that cannot fit a frame ends the job with too-large, and nothing after it", async () => {
    // 8,192 four-byte characters as the text and again as the text recognised: over 64 KB.
    const wide = "𝒜".repeat(MOST_LINE);
    const { e } = engine(async () => okRead({ lines: [line(wide, 0, { raw: `${wide}x` })] }));
    const s = raw(e);
    s.picture(1, "job-aaaaaaaa");
    s.ask(2, "read-status", {});
    await until(() => s.answers.length >= 2);
    expect(s.answers[0]).toEqual({ v: 1, id: 1, ok: false, fields: { reason: "too-large" } });
    expect(s.answers[1]).toMatchObject({ id: 2, ok: true });
    expect(s.answers).toHaveLength(2);
  });

  it("a cancel for a job waiting stops it before it starts", async () => {
    let release = () => {};
    const first = new Promise<void>((r) => {
      release = r;
    });
    const { e, seen } = engine(async () => {
      await first;
      return okRead();
    });
    const s = raw(e);
    s.picture(1, "job-aaaaaaa1");
    s.picture(2, "job-aaaaaaa2");
    s.ask(3, "read-cancel", { job: "job-aaaaaaa2" });
    await until(() => s.answers.length >= 1);
    release();
    await until(() => s.answers.length >= 3);
    expect(s.answers[0]).toEqual({ v: 1, id: 3, ok: true, fields: {} });
    expect(s.answers.at(-1)).toEqual({ v: 1, id: 2, ok: false, fields: { reason: "cancelled" } });
    expect(seen.reads).toBe(1);
  });

  it("does not remember a cancel for a job it does not hold: a later job of that name reads", async () => {
    const { e, seen } = engine(async () => okRead({ lines: [line("read", 0)] }));
    const s = raw(e);
    s.ask(1, "read-cancel", { job: "job-aaaaaaaa" });
    s.picture(2, "job-aaaaaaaa");
    await until(() => s.answers.length >= 3);
    expect(s.answers[0]).toEqual({ v: 1, id: 1, ok: true, fields: {} });
    expect(s.answers.at(-1)?.fields).toMatchObject({ done: true, complete: true });
    expect(seen.reads).toBe(1);
  });

  it("reads nothing until the last byte, and a cancel while they arrive ends the job", async () => {
    const { e, seen } = engine(async () => okRead());
    const s = raw(e);
    const b = png();
    s.ask(1, "read-picture", { job: "job-aaaaaaaa", size: b.length });
    s.ask(1, "read-bytes", {
      job: "job-aaaaaaaa",
      at: 0,
      data: b.subarray(0, 8).toString("base64"),
    });
    await wait(20);
    expect(seen.reads).toBe(0);
    expect(s.answers).toEqual([]);
    s.ask(2, "read-cancel", { job: "job-aaaaaaaa" });
    await until(() => s.answers.length >= 2);
    expect(s.answers[0]).toEqual({ v: 1, id: 1, ok: false, fields: { reason: "cancelled" } });
    expect(s.answers[1]).toEqual({ v: 1, id: 2, ok: true, fields: {} });
    expect(seen.reads).toBe(0);
  });

  it("ends at once when its input closes", async () => {
    const s = raw(engine(async () => okRead()).e);
    s.input.end();
    await s.done;
    expect(s.exits).toEqual([0]);
  });

  it.each([
    ["an operation not its own", { v: 1, id: 1, op: "notify", fields: {} }],
    ["another version", { v: 2, id: 1, op: "read-status", fields: {} }],
    ["an id that is not a whole number", { v: 1, id: 1.5, op: "read-status", fields: {} }],
    ["fields that are not an object", { v: 1, id: 1, op: "read-status", fields: [] }],
    ["a cancel without a job's name", { v: 1, id: 1, op: "read-cancel", fields: { job: "../x" } }],
    [
      "a picture named by a file",
      { v: 1, id: 1, op: "read-picture", fields: { job: "job-aaaaaaaa", file: "a.png" } },
    ],
    [
      "a picture of no bytes",
      { v: 1, id: 1, op: "read-picture", fields: { job: "job-aaaaaaaa", size: 0 } },
    ],
    [
      "a picture past the limit",
      {
        v: 1,
        id: 1,
        op: "read-picture",
        fields: { job: "job-aaaaaaaa", size: 200 * 1024 * 1024 + 1 },
      },
    ],
    [
      "bytes for no picture",
      { v: 1, id: 1, op: "read-bytes", fields: { job: "job-aaaaaaaa", at: 0, data: "eA==" } },
    ],
  ])("ends on a frame out of protocol: %s", async (_why, frame) => {
    const s = raw(engine(async () => okRead()).e);
    s.input.write(encodeFrame(frame as never));
    await s.done;
    expect(s.exits).toEqual([2]);
  });

  it("ends on a frame past 64 KB or not JSON", async () => {
    const big = raw(engine(async () => okRead()).e);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(64 * 1024 + 1);
    big.input.write(head);
    await big.done;
    expect(big.exits).toEqual([2]);
    const bad = raw(engine(async () => okRead()).e);
    const body = Buffer.from("not json");
    const h2 = Buffer.alloc(4);
    h2.writeUInt32BE(body.length);
    bad.input.write(Buffer.concat([h2, body]));
    await bad.done;
    expect(bad.exits).toEqual([2]);
  });
});

describe("a picture's bytes", () => {
  it.each([
    ["out of order", 1, "eA=="],
    ["more than it said", 0, Buffer.alloc(9).toString("base64")],
    ["of nothing", 0, ""],
  ])("ends on bytes %s", async (_why, at, data) => {
    const s = raw(engine(async () => okRead()).e);
    s.ask(1, "read-picture", { job: "job-aaaaaaaa", size: 8 });
    s.ask(1, "read-bytes", { job: "job-aaaaaaaa", at, data });
    await s.done;
    expect(s.exits).toEqual([2]);
  });

  it("ends on a second picture while the first's bytes arrive", async () => {
    const s = raw(engine(async () => okRead()).e);
    s.ask(1, "read-picture", { job: "job-aaaaaaa1", size: 8 });
    s.ask(2, "read-picture", { job: "job-aaaaaaa2", size: 8 });
    await s.done;
    expect(s.exits).toEqual([2]);
  });
});

describe("a stopped reading", () => {
  const blank = (w: number, h: number) => {
    const g = createCanvas(w, h).getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, w, h);
    return g.canvas.toBuffer("image/png");
  };
  /** Stand-in models: the detector finds one wide line (or nothing), every run is recorded. */
  const stand = (runs: string[], line: boolean): Models => {
    const run =
      (name: string): Models["det"] =>
      async (_d, dims) => {
        runs.push(name);
        const [n = 1, , h = 1, w = 1] = dims;
        const data = new Float32Array(n * h * w);
        if (name === "det" && line)
          for (let y = 8; y < 24; y++) for (let x = 6; x < w - 6; x++) data[y * w + x] = 1;
        return { data, dims: [n, 1, h, w] };
      };
    return { det: run("det"), cls: run("cls"), rec: run("rec"), names: [] };
  };
  const kit = { createCanvas, loadImage };

  it("stops after the detector, before a line it found is cut out and classified", async () => {
    const reached: string[] = [];
    // Without a stop the line found goes on to the classifier: the stand-in does find one.
    await readBytes(blank(128, 32), stand(reached, true), kit).catch(() => {});
    expect(reached).toContain("cls");
    const runs: string[] = [];
    await expect(
      readBytes(blank(128, 32), stand(runs, true), kit, undefined, () => runs.length > 0),
    ).rejects.toBeInstanceOf(Stopped);
    expect(runs).toEqual(["det"]);
  });

  it("stops between the detector's tiles", async () => {
    const all: string[] = [];
    await readBytes(blank(4000, 400), stand(all, false), kit);
    expect(all.filter((r) => r === "det").length).toBeGreaterThan(1);
    const runs: string[] = [];
    await expect(
      readBytes(blank(4000, 400), stand(runs, false), kit, undefined, () => runs.length > 0),
    ).rejects.toBeInstanceOf(Stopped);
    expect(runs).toEqual(["det"]);
  });
});
