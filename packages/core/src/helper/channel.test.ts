// The window copy's channel (docs/dock-step2-plan.md, 2.1), against a stand-in copy that writes
// raw frames: the hello both ways and retiring a copy of another version, what closes the channel,
// a late answer, and the same over a real socket pair.
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, test } from "vitest";
import {
  ChannelClosed,
  RequestAborted,
  RequestFailed,
  RequestTimedOut,
  RequestTooLarge,
  WindowChannel,
} from "./channel.ts";
import { encodeFrame, FrameReader, HELLO_MAX, MAX_FRAME, WINDOW_VERSION } from "./frames.ts";

const hello = (v = WINDOW_VERSION, extra: Record<string, unknown> = {}) => ({
  pompom: "hello",
  v,
  side: "window",
  retire: false,
  ...extra,
});

/** A raw frame, written as bytes, so a test can send what encodeFrame would refuse. */
const raw = (x: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(x), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
};

/** A channel over two in-memory streams, with what the server wrote read back as frames. */
function pair(o: { helloTimeoutMs?: number; requestTimeoutMs?: number; version?: number } = {}) {
  const toServer = new PassThrough();
  const toCopy = new PassThrough();
  const events: unknown[] = [];
  const channel = new WindowChannel({
    input: toServer,
    output: toCopy,
    onEvent: (e) => events.push(e),
    ...o,
  });
  const reader = new FrameReader();
  const got: unknown[] = [];
  toCopy.on("data", (c: Buffer) => got.push(...reader.push(c)));
  return { channel, copy: toServer, got, events, toCopy };
}

const tick = () => new Promise((r) => setImmediate(r));

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup) c();
  cleanup = [];
});

test("the copy's hello is answered with the server's, then requests are answered by id", async () => {
  const { channel, copy, got } = pair();
  copy.write(raw(hello()));
  await expect(channel.ready).resolves.toEqual({ kind: "attached", version: WINDOW_VERSION });
  expect(got[0]).toEqual({ pompom: "hello", v: WINDOW_VERSION, side: "server", retire: false });
  const a = channel.request("menu-list", { items: ["new-note", "today"] });
  const b = channel.request("show", { landing: "/today" });
  await tick();
  const [first, second] = got.slice(1) as { id: number }[];
  expect(second?.id).toBe((first?.id ?? 0) + 1);
  expect(got.slice(1)).toEqual([
    { v: 1, id: first?.id, op: "menu-list", fields: { items: ["new-note", "today"] } },
    { v: 1, id: second?.id, op: "show", fields: { landing: "/today" } },
  ]);
  // Answered out of order: each settles its own request.
  copy.write(raw({ v: 1, id: second?.id, ok: false, fields: { reason: "no-window" } }));
  copy.write(raw({ v: 1, id: first?.id, ok: true, fields: { shown: 2 } }));
  await expect(a).resolves.toEqual({ shown: 2 });
  await expect(b).rejects.toBeInstanceOf(RequestFailed);
  expect(channel.open).toBe(true);
});

test("events reach the server in order; a named event only", async () => {
  const { channel, copy, events } = pair();
  copy.write(raw(hello()));
  await channel.ready;
  copy.write(raw({ v: 1, ev: "ready", fields: {} }));
  copy.write(raw({ v: 1, ev: "window-closed", fields: { left: 0 } }));
  await tick();
  expect(events).toEqual([
    { v: 1, ev: "ready", fields: {} },
    { v: 1, ev: "window-closed", fields: { left: 0 } },
  ]);
  copy.write(raw({ v: 1, ev: "sign-me-in", fields: {} }));
  await expect(channel.closed).resolves.toBe("out-of-protocol");
  expect(events).toHaveLength(2);
});

test.each([
  ["older", WINDOW_VERSION - 1, WINDOW_VERSION],
  ["newer", WINDOW_VERSION + 1, WINDOW_VERSION],
])(
  "a hello from an %s copy is answered with retire, and the channel parts",
  async (_, copyV, ourV) => {
    const { channel, copy, got } = pair({ version: ourV });
    copy.write(raw(hello(copyV)));
    await expect(channel.ready).resolves.toEqual({ kind: "retired", version: copyV });
    await expect(channel.closed).resolves.toBe("retired");
    expect(got).toEqual([{ pompom: "hello", v: ourV, side: "server", retire: true }]);
    await expect(channel.request("show")).rejects.toBeInstanceOf(ChannelClosed);
  },
);

test("a retired copy over two pipes may still write what it queued: its side is read, then let go", async () => {
  // The copy writes its "ready" before it reads the retire; cutting its side at once failed that
  // write, and the copy parted as broken instead of retiring (channel-swift, cloud Mac, 19 November).
  const { channel, copy } = pair();
  copy.write(raw(hello(WINDOW_VERSION - 1)));
  await expect(channel.closed).resolves.toBe("retired");
  expect(copy.destroyed).toBe(false);
  let failed = false;
  copy.on("error", () => {
    failed = true;
  });
  copy.write(raw({ v: 1, ev: "ready", fields: {} }));
  await tick();
  expect(failed).toBe(false);
  expect(copy.readableFlowing).toBe(true);
  await new Promise((r) => setTimeout(r, 2_100));
  expect(copy.destroyed).toBe(true);
});

test.each([
  ["a hello with a field more", hello(1, { token: "x" })],
  ["a hello with a field less", { pompom: "hello", v: 1, side: "window" }],
  ["a hello with a wrong type", hello(1, { retire: "no" })],
  ["a hello from the server's side", hello(1, { side: "server" })],
  ["a hello of version 0", hello(0)],
  ["a hello past its size", hello(1, { side: `window${" ".repeat(HELLO_MAX)}` })],
  ["an answer before the hello", { v: 1, id: 1, ok: true, fields: {} }],
  ["an event before the hello", { v: 1, ev: "ready", fields: {} }],
])("%s closes the channel", async (_, frame) => {
  const { channel, copy, got } = pair();
  copy.write(raw(frame));
  await expect(channel.ready).rejects.toBeInstanceOf(ChannelClosed);
  expect(await channel.closed).toMatch(/bad-hello|out-of-protocol/);
  expect(got).toEqual([]);
});

test("padding inside the hello's frame counts toward its size", async () => {
  const { channel, copy } = pair();
  const body = Buffer.from(`${JSON.stringify(hello())}${" ".repeat(HELLO_MAX)}`, "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  copy.write(Buffer.concat([head, body]));
  await expect(channel.closed).resolves.toBe("bad-hello");
});

test("a second hello, a request from the copy, or a frame over 64 KB closes the channel", async () => {
  for (const [frame, reason] of [
    [raw(hello()), "second-hello"],
    [raw({ v: 1, id: 9, op: "show", fields: {} }), "out-of-protocol"],
    [raw({ v: 2, id: 1, ok: true, fields: {} }), "out-of-protocol"],
    [
      (() => {
        const h = Buffer.alloc(4);
        h.writeUInt32BE(MAX_FRAME + 1);
        return h;
      })(),
      "out-of-protocol",
    ],
  ] as const) {
    const { channel, copy } = pair();
    copy.write(raw(hello()));
    await channel.ready;
    const waiting = channel.request("show");
    copy.write(frame);
    await expect(channel.closed).resolves.toBe(reason);
    // Every request still waiting fails with the channel.
    await expect(waiting).rejects.toBeInstanceOf(ChannelClosed);
  }
});

test("no hello in time closes the channel", async () => {
  const { channel } = pair({ helloTimeoutMs: 20 });
  await expect(channel.ready).rejects.toBeInstanceOf(ChannelClosed);
  await expect(channel.closed).resolves.toBe("no-hello");
});

test("a late answer rejects only its own request, which is cancelled, and is then ignored", async () => {
  const { channel, copy, got } = pair();
  copy.write(raw(hello()));
  await channel.ready;
  const slow = channel.request("show", {}, { timeoutMs: 20 });
  const other = channel.request("menu-list", {}, { timeoutMs: 5_000 });
  await expect(slow).rejects.toBeInstanceOf(RequestTimedOut);
  const [s, o, cancel] = got.slice(1) as { id: number; op: string; fields: unknown }[];
  expect(cancel).toMatchObject({ op: "cancel", fields: { id: s?.id } });
  copy.write(raw({ v: 1, id: s?.id, ok: true, fields: { late: true } }));
  // Ids this channel never waited on are ignored too, never taken for another's: the cancel's own
  // answer, and one from nowhere.
  copy.write(raw({ v: 1, id: cancel?.id, ok: true, fields: {} }));
  copy.write(raw({ v: 1, id: (o?.id ?? 0) + 1000, ok: true, fields: {} }));
  copy.write(raw({ v: 1, id: o?.id, ok: true, fields: { mine: true } }));
  await expect(other).resolves.toEqual({ mine: true });
  expect(channel.open).toBe(true);
});

test("the copy's end, or a failed write, closes the channel and fails what waits", async () => {
  const a = pair();
  a.copy.write(raw(hello()));
  await a.channel.ready;
  const waiting = a.channel.request("show");
  a.copy.end();
  await expect(a.channel.closed).resolves.toBe("ended");
  await expect(waiting).rejects.toBeInstanceOf(ChannelClosed);

  const b = pair();
  b.copy.write(raw(hello()));
  await b.channel.ready;
  b.toCopy.destroy(new Error("EPIPE"));
  await expect(b.channel.closed).resolves.toBe("broken");
});

// A Unix socket at a path: Windows takes only named pipes there, and the window copy is a Mac's.
test.skipIf(process.platform === "win32")("the channel works over a socket pair", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pompom-channel-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "s.sock");
  const accepted = new Promise<Socket>((resolve) => {
    const server = createServer(resolve);
    server.listen(path);
    cleanup.push(() => server.close());
  });
  const copy = connect(path);
  const serverSide = await accepted;
  const events: unknown[] = [];
  const channel = new WindowChannel({
    input: serverSide,
    output: serverSide,
    onEvent: (e) => events.push(e),
  });
  // The stand-in copy: says hello, answers every request with what it was asked.
  const reader = new FrameReader();
  const seen: unknown[] = [];
  copy.on("data", (c: Buffer) => {
    for (const f of reader.push(c) as Record<string, unknown>[]) {
      seen.push(f);
      if ("op" in f)
        copy.write(encodeFrame({ v: 1, id: f.id as number, ok: true, fields: { op: f.op } }));
    }
  });
  copy.write(encodeFrame({ pompom: "hello", v: WINDOW_VERSION, side: "window", retire: false }));
  copy.write(encodeFrame({ v: 1, ev: "ready", fields: {} }));
  await expect(channel.ready).resolves.toEqual({ kind: "attached", version: WINDOW_VERSION });
  await expect(channel.request("show", { landing: "/today" })).resolves.toEqual({ op: "show" });
  expect(events).toEqual([{ v: 1, ev: "ready", fields: {} }]);
  expect(seen[0]).toEqual({ pompom: "hello", v: WINDOW_VERSION, side: "server", retire: false });
  const gone = new Promise((r) => copy.on("close", r));
  channel.close();
  await gone;
  await expect(channel.closed).resolves.toBe("closed");
});

// A Unix socket at a path: Windows takes only named pipes there, and the window copy is a Mac's.
test.skipIf(process.platform === "win32")(
  "a copy of another version over a socket reads its retire before the socket goes",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "pompom-channel-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "s.sock");
    const accepted = new Promise<Socket>((resolve) => {
      const server = createServer(resolve);
      server.listen(path);
      cleanup.push(() => server.close());
    });
    const copy = connect(path);
    const serverSide = await accepted;
    const channel = new WindowChannel({ input: serverSide, output: serverSide });
    const reader = new FrameReader();
    const seen: unknown[] = [];
    copy.on("data", (c: Buffer) => seen.push(...reader.push(c)));
    const ended = new Promise((r) => copy.on("end", r));
    copy.write(encodeFrame({ pompom: "hello", v: 7, side: "window", retire: false }));
    await expect(channel.ready).resolves.toEqual({ kind: "retired", version: 7 });
    await ended;
    expect(seen).toEqual([{ pompom: "hello", v: WINDOW_VERSION, side: "server", retire: true }]);
    copy.destroy();
  },
);

test("each channel's ids start at their own point, so an earlier channel's answer meets nothing", async () => {
  const firsts = new Set<number>();
  for (let i = 0; i < 20; i++) {
    const { channel, copy, got } = pair();
    copy.write(raw(hello()));
    await channel.ready;
    void channel.request("show").catch(() => {});
    await tick();
    firsts.add((got[1] as { id: number }).id);
    channel.close();
  }
  expect(firsts.size).toBeGreaterThan(15);
});

test("a request over 64 KB fails alone, and the channel goes on", async () => {
  const { channel, copy, got } = pair();
  copy.write(raw(hello()));
  await channel.ready;
  await expect(channel.request("menu-list", { x: "a".repeat(MAX_FRAME) })).rejects.toBeInstanceOf(
    RequestTooLarge,
  );
  expect(channel.open).toBe(true);
  const next = channel.request("show");
  await tick();
  const sent = got.at(-1) as { id: number; op: string };
  expect(sent.op).toBe("show");
  copy.write(raw({ v: 1, id: sent.id, ok: true, fields: {} }));
  await expect(next).resolves.toEqual({});
});

test("a request given up through its signal is cancelled in the copy", async () => {
  const { channel, copy, got } = pair();
  copy.write(raw(hello()));
  await channel.ready;
  const stop = new AbortController();
  const asked = channel.request("choose-path", {}, { signal: stop.signal });
  stop.abort();
  await expect(asked).rejects.toBeInstanceOf(RequestAborted);
  const [req, cancel] = got.slice(1) as { id: number; op: string; fields: unknown }[];
  expect(cancel).toMatchObject({ op: "cancel", fields: { id: req?.id } });
  expect(channel.open).toBe(true);
});

test("a handler that throws closes the channel, and nothing escapes the stream", async () => {
  const toServer = new PassThrough();
  const toCopy = new PassThrough();
  const channel = new WindowChannel({
    input: toServer,
    output: toCopy,
    onEvent: () => {
      throw new Error("a bug in the server's handler");
    },
  });
  toServer.write(Buffer.concat([raw(hello()), raw({ v: 1, ev: "ready", fields: {} })]));
  await expect(channel.ready).resolves.toMatchObject({ kind: "attached" });
  await expect(channel.closed).resolves.toBe("out-of-protocol");
});

test("events in the same chunk as the hello reach the handler given at construction", async () => {
  const { channel, copy, events } = pair();
  copy.write(Buffer.concat([raw(hello()), raw({ v: 1, ev: "ready", fields: {} })]));
  await channel.ready;
  expect(events).toEqual([{ v: 1, ev: "ready", fields: {} }]);
});

test("the output going on its own closes the channel, and what waits fails", async () => {
  const { channel, copy, toCopy } = pair();
  copy.write(raw(hello()));
  await channel.ready;
  const waiting = channel.request("show", {}, { timeoutMs: 5_000 });
  toCopy.destroy();
  await expect(channel.closed).resolves.toBe("broken");
  await expect(waiting).rejects.toBeInstanceOf(ChannelClosed);
  expect(channel.open).toBe(false);
});

test("a copy that stops reading is given up, so what is unsent stays bounded", async () => {
  const toServer = new PassThrough();
  // Nobody reads what the server writes.
  const toCopy = new PassThrough({ highWaterMark: 1024 });
  const channel = new WindowChannel({ input: toServer, output: toCopy, stallMs: 50 });
  toServer.write(raw(hello()));
  await channel.ready;
  for (let i = 0; i < 20; i++)
    channel.request("menu-list", { x: "a".repeat(10_000) }, { timeoutMs: 10 }).catch(() => {});
  await expect(channel.closed).resolves.toBe("broken");
  // Past the most unsent at once, it closes without waiting for the stall.
  const toServer2 = new PassThrough();
  const flood = new WindowChannel({
    input: toServer2,
    output: new PassThrough({ highWaterMark: 1024 }),
    stallMs: 60_000,
  });
  toServer2.write(raw(hello()));
  await flood.ready;
  for (let i = 0; i < 40; i++)
    flood.request("menu-list", { x: "a".repeat(60_000) }).catch(() => {});
  await expect(flood.closed).resolves.toBe("broken");
});

test("an event carrying a request's or an answer's marks, or bytes that are not UTF-8, closes it", async () => {
  for (const bad of [
    raw({ v: 1, ev: "ready", op: "sign-in", fields: {} }),
    raw({ v: 1, ev: "ready", ok: true, fields: {} }),
    (() => {
      const body = Buffer.concat([
        Buffer.from('{"v":1,"ev":"ready","fields":{"x":"'),
        Buffer.from([0xff]),
        Buffer.from('"}}'),
      ]);
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length);
      return Buffer.concat([head, body]);
    })(),
  ]) {
    const { channel, copy, events } = pair();
    copy.write(raw(hello()));
    await channel.ready;
    copy.write(bad);
    await expect(channel.closed).resolves.toBe("out-of-protocol");
    expect(events).toEqual([]);
  }
});

test("characters of several bytes split across chunks come through whole", async () => {
  const { channel, copy, events } = pair();
  copy.write(raw(hello()));
  await channel.ready;
  const all = raw({ v: 1, ev: "received", fields: { paths: ["/笔记/草稿 ✍️.md"] } });
  for (let i = 0; i < all.length; i++) copy.write(all.subarray(i, i + 1));
  await tick();
  expect(events).toEqual([{ v: 1, ev: "received", fields: { paths: ["/笔记/草稿 ✍️.md"] } }]);
});
