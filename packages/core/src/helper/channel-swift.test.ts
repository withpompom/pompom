// The two ends of the window copy's channel read the frozen hello alike (docs/dock-step2-plan.md,
// 2.1; both reviews): the Swift end (FrameChannel in apps/open/main.swift), built alone with a small
// driver, is given the same raw hellos as checkHello, and each is taken or refused by both. Then the
// TypeScript end drives the Swift end through a request, an answer and an event. On a Mac with
// Apple's command-line tools only.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { WindowChannel } from "./channel.ts";
import { checkHello, FrameReader, HELLO_MAX, WINDOW_VERSION } from "./frames.ts";

const canBuild =
  process.platform === "darwin" && existsSync("/usr/bin/swiftc") && existsSync("/usr/bin/cc");
const MAIN = join(import.meta.dirname, "../../../../apps/open/main.swift");

const DRIVER = `
signal(SIGPIPE, SIG_IGN)
let ch = FrameChannel(input: 0, output: 1)
ch.onRequest = { id, op, fields in
  if op == "quit" { ch.answer(id, ok: true, [:]); ch.close("closed"); return }
  ch.answer(id, ok: true, ["op": op, "n": fields.count])
  ch.event("window-closed", ["left": 0])
}
ch.onRetire = { FileHandle.standardError.write("retired\\n".data(using: .utf8)!) }
ch.onClose = { r in FileHandle.standardError.write("closed \\(r)\\n".data(using: .utf8)!); exit(0) }
ch.start()
ch.event("ready")
RunLoop.main.run()
`;

let dir: string;
let program: string;
beforeAll(() => {
  if (!canBuild) return;
  dir = mkdtempSync(join(tmpdir(), "pompom-channel-swift-"));
  const main = readFileSync(MAIN, "utf8");
  const from = main.indexOf("// MARK: - The window copy's channel");
  const to = main.indexOf("// MARK: - The window copy's jobs");
  const source = join(dir, "driver.swift");
  writeFileSync(
    source,
    `import Foundation\nimport os\nlet FRAME_VERSION = 1\nlet WINDOW_VERSION = ${WINDOW_VERSION}\nlet MAX_FRAME = 64 * 1024\n` +
      `let openLog = Logger(subsystem: "test", category: "test")\n` +
      main.slice(from, to) +
      DRIVER,
  );
  program = join(dir, "driver");
  execFileSync("/usr/bin/swiftc", ["-O", "-o", program, source], { stdio: "ignore" });
}, 300_000);
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const frameOf = (body: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
};
const json = (x: unknown) => Buffer.from(JSON.stringify(x), "utf8");
const good = { pompom: "hello", v: WINDOW_VERSION, side: "server", retire: false };

/** Raw hellos from the server's side, as bytes: what each end must make of them. */
const HELLOS: [string, Buffer][] = [
  ["a good hello", json(good)],
  ["one telling it to retire", json({ ...good, retire: true })],
  ["one of another version", json({ ...good, v: WINDOW_VERSION + 1 })],
  ["one of the version before", json({ ...good, v: WINDOW_VERSION - 1 })],
  [
    "version 2.0",
    Buffer.from(`{"pompom":"hello","v":${WINDOW_VERSION}.0,"side":"server","retire":false}`),
  ],
  [
    "a decimal near 2",
    Buffer.from(
      `{"pompom":"hello","v":${WINDOW_VERSION - 1}.9999999999999999999,"side":"server","retire":false}`,
    ),
  ],
  ["version 0", json({ ...good, v: 0 })],
  ["version true", json({ ...good, v: true })],
  ["retire as 0", json({ ...good, retire: 0 })],
  ["a field more", json({ ...good, x: 1 })],
  ["a field less", json({ pompom: "hello", v: WINDOW_VERSION, side: "server" })],
  ["the window's side", json({ ...good, side: "window" })],
  ["past its size", Buffer.from(`${JSON.stringify(good)}${" ".repeat(HELLO_MAX)}`)],
  ["UTF-16", Buffer.from(JSON.stringify(good), "utf16le")],
  ["a NUL inside", Buffer.from(`${JSON.stringify(good).slice(0, -1)}\u0000}`)],
  ["a list", json([good])],
];

/** What TypeScript makes of a hello sent to it with the window's side: taken (and retiring) or not. */
function tsVerdict(body: Buffer): string {
  try {
    const [f] = new FrameReader().pushSized(frameOf(body));
    if (!f) return "refused";
    const h = checkHello(f.frame, f.bytes);
    return h.side === "server"
      ? h.retire || h.v !== WINDOW_VERSION
        ? "retired"
        : "taken"
      : "refused";
  } catch {
    return "refused";
  }
}

/** What the Swift end makes of it: retired, refused (bad hello), or taken (it answers a request). */
function swiftVerdict(body: Buffer): Promise<string> {
  return new Promise((resolve) => {
    const c = spawn(program, [], { stdio: ["pipe", "pipe", "pipe"] });
    let said = "";
    c.stderr.on("data", (d: Buffer) => {
      said += d.toString();
    });
    let answered = false;
    const reader = new FrameReader();
    c.stdout.on("data", (d: Buffer) => {
      for (const f of reader.push(d) as Record<string, unknown>[]) if ("ok" in f) answered = true;
      if (answered) c.stdin.end();
    });
    c.stdin.on("error", () => {});
    let timedOut = false;
    c.on("exit", () =>
      resolve(
        timedOut
          ? "timed out"
          : answered
            ? "taken"
            : said.includes("retired")
              ? "retired"
              : "refused",
      ),
    );
    c.stdin.write(frameOf(body));
    c.stdin.write(frameOf(json({ v: 1, id: 5, op: "show", fields: {} })));
    // Past the hello's own 10 seconds: a copy given nothing it can read gives up by then.
    setTimeout(() => {
      timedOut = true;
      c.kill();
    }, 30_000);
  });
}

test("the copy's own window version is the server's (Codex, 4.6)", () => {
  // The driver below is given WINDOW_VERSION from TypeScript; the copy's own constant is read here.
  const own = readFileSync(MAIN, "utf8").match(/^let WINDOW_VERSION = (\d+)$/m);
  expect(Number(own?.[1])).toBe(WINDOW_VERSION);
});

describe.skipIf(!canBuild)("the Swift end of the channel", () => {
  test.each(HELLOS)(
    "%s is read alike by both ends",
    async (_, body) => {
      expect(await swiftVerdict(body)).toBe(tsVerdict(body));
    },
    40_000,
  );

  test("the TypeScript end drives it: requests answered by id, events told, a last answer flushed", async () => {
    const c = spawn(program, [], { stdio: ["pipe", "pipe", "ignore"] });
    const events: string[] = [];
    const ch = new WindowChannel({
      input: c.stdout,
      output: c.stdin,
      onEvent: (e) => events.push(e.ev),
    });
    await expect(ch.ready).resolves.toEqual({ kind: "attached", version: WINDOW_VERSION });
    const shows = await Promise.all(
      Array.from({ length: 50 }, (_, i) => ch.request("show", { i })),
    );
    expect(shows).toHaveLength(50);
    await expect(ch.request("quit")).resolves.toEqual({});
    await ch.closed;
    expect(events[0]).toBe("ready");
    expect(events.filter((e) => e === "window-closed")).toHaveLength(50);
  });

  test("a copy that quits on its close still writes what it queued, read late", async () => {
    // Raw frames, read only after a pause: the copy's writes back up past the socket's buffer,
    // and quitting on the close must not cut off the answers still queued (Codex, 2.2).
    const c = spawn(program, [], { stdio: ["pipe", "pipe", "ignore"] });
    c.stdout.pause();
    const write = (x: unknown) => c.stdin.write(frameOf(json(x)));
    write(good);
    for (let i = 0; i < 1500; i++)
      write({ v: 1, id: i + 1, op: "show", fields: { pad: "x".repeat(200) } });
    write({ v: 1, id: 9999, op: "quit", fields: {} });
    await new Promise((r) => setTimeout(r, 1_000));
    const reader = new FrameReader();
    const frames: { id?: number }[] = [];
    c.stdout.on("data", (d: Buffer) => frames.push(...(reader.push(d) as { id?: number }[])));
    c.stdout.resume();
    await new Promise((r) => c.on("close", r));
    expect(frames.filter((f) => f.id !== undefined && f.id !== 9999)).toHaveLength(1500);
    expect(frames.some((f) => f.id === 9999)).toBe(true);
  }, 40_000);

  test("told by a server of another version, it retires", async () => {
    const c = spawn(program, [], { stdio: ["pipe", "pipe", "pipe"] });
    let said = "";
    c.stderr.on("data", (d: Buffer) => {
      said += d.toString();
    });
    const ch = new WindowChannel({
      input: c.stdout,
      output: c.stdin,
      version: WINDOW_VERSION + 1,
    });
    await expect(ch.ready).resolves.toEqual({ kind: "retired", version: WINDOW_VERSION });
    await new Promise((r) => c.on("exit", r));
    expect(said).toContain("retired");
  });
});
