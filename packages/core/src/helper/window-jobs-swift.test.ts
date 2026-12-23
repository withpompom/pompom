// Open's jobs answered by the window copy (docs/dock-step2-plan.md, 2.3): the Swift end (WindowJobs
// and the jobs it shares with a job copy, in apps/open/main.swift), built alone with a small driver
// and driven through the TypeScript channel and JobRoute. Only jobs that change nothing and show
// nothing: no panel is ever put on the Mac's screen by a test, and no default app is changed. On a
// Mac with Apple's command-line tools only.
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { RequestFailed, RequestTimedOut, WindowChannel } from "./channel.ts";
import { JobRoute } from "./job.ts";

const canBuild =
  process.platform === "darwin" && existsSync("/usr/bin/swiftc") && existsSync("/usr/bin/cc");
const MAIN = join(import.meta.dirname, "../../../../apps/open/main.swift");

const DRIVER = `
signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
// As a job copy and restoreFromRecord rely on: from top-level code, before the app finishes
// launching, \`wait\` sees a completion that hops back to the main queue.
wait { done in DispatchQueue.global().async { DispatchQueue.main.async { done() } } }
FileHandle.standardError.write("hop ok\\n".data(using: .utf8)!)
// The sign-in's checks (2.5), on certificates the test made: told on the error stream.
let env = ProcessInfo.processInfo.environment
if let der = env["PIN_DER"].flatMap({ FileManager.default.contents(atPath: $0) }) {
  let same = pinned(leaf: der, pemPath: env["PIN_SAME"]!)
  let other = pinned(leaf: der, pemPath: env["PIN_OTHER"]!)
  let missing = pinned(leaf: der, pemPath: env["PIN_SAME"]! + ".gone")
  let damaged = pinned(leaf: der, pemPath: env["PIN_DAMAGED"]!)
  FileHandle.standardError.write(
    "pin same=\\(same) other=\\(other) missing=\\(missing) damaged=\\(damaged)\\n".data(using: .utf8)!)
}
let request = signInRequest(URL(string: "https://pompom.localhost:4747")!, code: "abcdefghijklmnop_-")
FileHandle.standardError.write(
  "request \\(request.httpMethod!) \\(request.url!.absoluteString) origin=\\(request.value(forHTTPHeaderField: "Origin")!) body=\\(String(data: request.httpBody!, encoding: .utf8)!)\\n"
    .data(using: .utf8)!)
// A copy kept at a stop looks for the next server (2.8): the socket the test names, as the one there
// before (its own inode), as a new one (none before), and a path with no socket; told on the error
// stream, sending nothing.
if let next = env["NEXT_SERVER_SOCKET"] {
  let same = nextServerAnswers(socket: next, notInode: socketInode(next))
  let fresh = nextServerAnswers(socket: next, notInode: nil)
  let gone = nextServerAnswers(socket: next + ".gone", notInode: nil)
  FileHandle.standardError.write("next same=\\(same) fresh=\\(fresh) gone=\\(gone)\\n".data(using: .utf8)!)
  exit(0)
}
// Coming back after a restart (2.6): to the socket the test names, with its token; told on the
// error stream how it went, then answering on the socket as an adopted copy does.
if let back = env["COME_BACK_SOCKET"] {
  comeBack(socket: back, token: env["COME_BACK_TOKEN"]!) { fd in
    guard let fd else {
      FileHandle.standardError.write("refused\\n".data(using: .utf8)!)
      exit(0)
    }
    FileHandle.standardError.write("attached\\n".data(using: .utf8)!)
    let c = FrameChannel(input: fd, output: fd)
    let j = WindowJobs(channel: c)
    j.onToken = { FileHandle.standardError.write("token \\($0)\\n".data(using: .utf8)!) }
    c.onRequest = { id, op, fields in j.take(id, op, fields) }
    c.onClose = { _ in exit(0) }
    c.start()
    c.event("ready")
  }
  app.run()
}
let ch = FrameChannel(input: 0, output: 1)
let jobs = WindowJobs(channel: ch)
jobs.onStates = { states in
  FileHandle.standardError.write("states \\(states.count)\\n".data(using: .utf8)!)
}
jobs.onWindow = { slot, state in
  FileHandle.standardError.write("window \\(slot) \\(state?.zoom ?? 1)\\n".data(using: .utf8)!)
}
// The window stood in for: told what it was given, and signed in.
jobs.signIn = { code, address, _, done in
  FileHandle.standardError.write("signin \\(code) \\(address.absoluteString)\\n".data(using: .utf8)!)
  done(code.hasPrefix("refuse") ? "refused-403" : nil)
}
// Shown as a window would be (3.1): naming the tab the test gives, or, with none, not signed in.
jobs.show = { done in done(env["SHOW_TAB"].map { ["shown": true, "tab": $0] }) }
// A window's title from the server (3.3): told what was shown.
jobs.onTitle = { t in
  FileHandle.standardError.write("title \\(t.window) \\(t.revision) \\(t.title)\\n".data(using: .utf8)!)
}
ch.onRequest = { id, op, fields in jobs.take(id, op, fields) }
// The Dock menu (5.2): its list taken on the reader thread; the menu it builds told on the error
// stream, a separator as "-", each entry as kind:title.
let dockMenu = DockMenuList()
var lastMenu: NSMenu?
func sayMenu(_ why: String) {
  let m = dockMenu.menu()
  lastMenu = m
  let items = m.items.map { $0.isSeparatorItem ? "-" : (($0.representedObject as? [String: Any])?["kind"] as? String ?? "?") + ":" + $0.title }
  FileHandle.standardError.write("menu \\(why) \\(dockMenu.current.0) \\(items.joined(separator: "|"))\\n".data(using: .utf8)!)
}
ch.onReaderThread = { id, op, fields in
  guard op == "menu-list" else { return false }
  // The menu built from the list before, were it about to open now: stale (closed as it opens).
  let before = lastMenu
  dockMenu.take(id, fields, from: ch)
  if let before { FileHandle.standardError.write("stale \\(dockMenu.isStale(before))\\n".data(using: .utf8)!) }
  // Told from this thread, from the list alone; the menu itself is built on the main thread.
  let (n, entries) = dockMenu.current
  let said = entries.map { "\\($0.kind):\\($0.title)" }.joined(separator: "|")
  FileHandle.standardError.write("taken \\(n) \\(said)\\n".data(using: .utf8)!)
  DispatchQueue.main.async { sayMenu("built") }
  return true
}
// The main thread held for a while, as a busy window copy's may be.
if let hold = env["HOLD_MAIN"].flatMap(Double.init) {
  DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { Thread.sleep(forTimeInterval: hold) }
}
ch.onRetire = {}
ch.onClose = { _ in
  dockMenu.closed(ch)
  sayMenu("closed")
  jobs.dropAll()
  exit(0)
}
ch.start()
ch.event("ready")
app.run()
`;

let dir: string;
let program: string;
beforeAll(() => {
  if (!canBuild) return;
  dir = mkdtempSync(join(tmpdir(), "pompom-window-jobs-swift-"));
  const main = readFileSync(MAIN, "utf8");
  const from = main.indexOf("// MARK: - Jobs on frames");
  const to = main.indexOf("// MARK: - Start");
  const source = join(dir, "driver.swift");
  writeFileSync(
    source,
    "import AppKit\nimport CryptoKit\nimport Foundation\nimport UniformTypeIdentifiers\nimport os\n" +
      "let FRAME_VERSION = 1\nlet WINDOW_VERSION = 2\nlet MAX_FRAME = 64 * 1024\n" +
      `let OWN_BUNDLE = "local.pompom.test"\nlet machineDir = "${dir}"\n` +
      `let openLog = Logger(subsystem: "test", category: "test")\n` +
      main.slice(from, to) +
      readFileSync(join(MAIN, "../rules.swift"), "utf8") +
      DRIVER,
  );
  // Two certificates of the test's own, the first also as DER, and a damaged PEM.
  for (const n of ["a", "b"])
    execFileSync(
      "/usr/bin/openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "1",
        "-subj",
        `/CN=${n}.pompom.localhost`,
        "-keyout",
        join(dir, `${n}.key`),
        "-out",
        join(dir, `${n}.pem`),
      ],
      { stdio: "ignore" },
    );
  execFileSync("/usr/bin/openssl", [
    "x509",
    "-in",
    join(dir, "a.pem"),
    "-outform",
    "DER",
    "-out",
    join(dir, "a.der"),
  ]);
  writeFileSync(
    join(dir, "damaged.pem"),
    readFileSync(join(dir, "a.pem"), "utf8").replace(/\n[A-Za-z0-9+/]{8}/, "\n!!!!!!!!"),
  );
  program = join(dir, "driver");
  execFileSync("/usr/bin/swiftc", ["-O", "-o", program, source], { stdio: "ignore" });
}, 300_000);
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** The driver started, its channel attached and handed to a route. */
async function started(extra: Record<string, string> = {}) {
  const child = spawn(program, [], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...extra,
      ...process.env,
      PIN_DER: join(dir, "a.der"),
      PIN_SAME: join(dir, "a.pem"),
      PIN_OTHER: join(dir, "b.pem"),
      PIN_DAMAGED: join(dir, "damaged.pem"),
    },
  });
  let said = "";
  child.stderr.on("data", (d: Buffer) => {
    said += d.toString();
  });
  const channel = new WindowChannel({ input: child.stdout, output: child.stdin });
  await channel.ready;
  const route = new JobRoute();
  route.attach(channel, async () => true);
  return { child, channel, route, said: () => said };
}

describe.skipIf(!canBuild)("the window copy's jobs", () => {
  test("the default app's status is answered by the copy, as a job copy answers it", async () => {
    const { child, channel, route, said } = await started();
    // Written before its hello, on another stream: waited for, briefly.
    for (let t = 0; t < 50 && !said().includes("hop ok"); t++)
      await new Promise((r) => setTimeout(r, 20));
    expect(said()).toContain("hop ok");
    const f = await route.run("/nonexistent/Open", ["--default-status"], "default-app-status", {
      extensions: ["md", "markdown"],
    });
    expect(f.types).toEqual([
      expect.objectContaining({ ext: "md", type: expect.any(String) }),
      expect.objectContaining({ ext: "markdown", type: expect.any(String) }),
    ]);
    // Setting no types changes nothing and is answered at once, without waiting on the main thread.
    await expect(
      route.run("/nonexistent/Open", ["--set-default"], "set-default-app", { types: [] }),
    ).resolves.toEqual({ results: [] });
    // A restore with its fields missing is refused, and the channel stays open.
    await expect(
      route.run("/nonexistent/Open", ["--restore-default"], "restore-default-app", {}),
    ).rejects.toThrow("The helper could not do it.");
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
  }, 60_000);

  test("the window signs in only to the server's own HTTPS origin, with the code in a POST's body, pinned to its own certificate", async () => {
    const { child, channel, said } = await started();
    for (let t = 0; t < 50 && !said().includes("request "); t++)
      await new Promise((r) => setTimeout(r, 20));
    // The pin: the same certificate only; another, a missing file or a damaged one is refused.
    expect(said()).toContain("pin same=true other=false missing=false damaged=false");
    // The request: a POST to /signin, the code in a form body, the origin the server checks.
    expect(said()).toContain(
      "request POST https://pompom.localhost:4747/signin origin=https://pompom.localhost:4747 body=code=abcdefghijklmnop_-",
    );
    const code = "A".repeat(43);
    await expect(
      channel.request("sign-in", { code, address: "https://pompom.localhost:4747" }),
    ).resolves.toEqual({});
    expect(said()).toContain(`signin ${code} https://pompom.localhost:4747\n`);
    // A refusal is told in words.
    await expect(
      channel.request("sign-in", { code: `refuse${code}`, address: "https://127.0.0.1:4747/" }),
    ).rejects.toMatchObject({ fields: { reason: "refused-403" } });
    // Never plain HTTP, never anything but an origin, never a code that is not base64url: refused
    // before the window is asked.
    // The refused one's line is on another stream: waited for, so it is not counted late.
    for (let t = 0; t < 100 && !said().includes(`signin refuse${code}`); t++)
      await new Promise((r) => setTimeout(r, 20));
    const before = said().split("signin ").length;
    for (const bad of [
      { code, address: "http://pompom.localhost:4747" },
      { code, address: "https://pompom.localhost" },
      { code, address: "https://pompom.localhost:4747/today" },
      { code, address: "https://pompom.localhost:4747/?x=1" },
      { code, address: "https://me@pompom.localhost:4747" },
      { code: `${code}&next=x`, address: "https://pompom.localhost:4747" },
      { code: "short", address: "https://pompom.localhost:4747" },
      { code: 42, address: "https://pompom.localhost:4747" },
      { code },
    ])
      await expect(channel.request("sign-in", bad)).rejects.toMatchObject({
        fields: { reason: "bad-sign-in" },
      });
    expect(said().split("signin ").length).toBe(before);
    expect(channel.open).toBe(true);
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
  }, 60_000);

  test("a cancel of a job not waiting is never answered, and later jobs still are", async () => {
    const { child, channel } = await started();
    // With no window signed in, a show is refused in words, so the server signs one in (3.1).
    await expect(channel.request("show", {})).rejects.toMatchObject({
      fields: { reason: "not-signed-in" },
    });
    // A cancel of an id with no job waiting is dropped, unanswered.
    await expect(
      channel.request("cancel", { id: 12345 }, { timeoutMs: 300 }),
    ).rejects.toBeInstanceOf(RequestTimedOut);
    await expect(
      channel.request("default-app-status", { extensions: ["md"] }),
    ).resolves.toHaveProperty("types");
    expect(channel.open).toBe(true);
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
  }, 60_000);
});

describe.skipIf(!canBuild)("the Dock menu (dock-steps4-6-plan, 5.2)", () => {
  const id = (n: number) => `id${String(n).padStart(8, "0")}`;
  const list = (n: number, places: { kind: string; title: string }[] = []) => ({
    list: n,
    items: [
      { id: id(1), kind: "new-note", title: "New note" },
      { id: id(2), kind: "today", title: "Today" },
      ...places.map((p, i) => ({ id: id(i + 3), ...p })),
    ],
  });
  const until = async (ok: () => boolean) => {
    for (let t = 0; t < 250 && !ok(); t++) await new Promise((r) => setTimeout(r, 20));
  };

  test("the menu is built in order: New note and Today, a separator, the places; the channel's close leaves New note and Today", async () => {
    const { child, channel, said } = await started();
    await expect(
      channel.request(
        "menu-list",
        list(4, [
          { kind: "note", title: "Garden 花园" },
          { kind: "outside", title: "Reading list" },
        ]),
      ),
    ).resolves.toEqual({});
    await until(() => said().includes("menu built"));
    expect(said()).toContain(
      "menu built 4 new-note:New note|today:Today|-|note:Garden 花园|outside:Reading list\n",
    );
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
    expect(said()).toContain("menu closed 0 new-note:New note|today:Today\n");
  }, 60_000);

  test("a bad entry refuses the whole list, and the list before stays", async () => {
    const { child, channel, said } = await started();
    await expect(
      channel.request("menu-list", list(1, [{ kind: "note", title: "Kept" }])),
    ).resolves.toEqual({});
    const good = list(2, [{ kind: "note", title: "Fine" }]);
    for (const bad of [
      { ...good, items: [...good.items, { id: "Plans/A.md", kind: "note", title: "Path" }] },
      { ...good, items: [...good.items, { id: id(9), kind: "folder", title: "Folder" }] },
      { ...good, items: [...good.items, { id: id(9), kind: "note", title: "a\u0007b" }] },
      { ...good, items: [...good.items, { id: id(9), kind: "note", title: "x".repeat(121) }] },
      { ...good, items: [...good.items, { id: id(9), kind: "note", title: "" }] },
      { ...good, items: [...good.items, { id: id(9), kind: "note", title: "T", path: "/x" }] },
      {
        ...good,
        items: Array.from({ length: 11 }, (_, i) => ({ id: id(i), kind: "note", title: "N" })),
      },
      { ...good, list: 0 },
      { ...good, extra: true },
    ])
      await expect(channel.request("menu-list", bad)).rejects.toMatchObject({
        fields: { reason: "bad-list" },
      });
    // 120 characters is the limit, counted as the server counts them.
    await expect(
      channel.request("menu-list", list(3, [{ kind: "note", title: "字".repeat(120) }])),
    ).resolves.toEqual({});
    await until(() => said().includes("taken 3 "));
    expect(said()).not.toContain("taken 2 ");
    expect(said()).toContain("taken 1 new-note:New note|today:Today|note:Kept\n");
    expect(channel.open).toBe(true);
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
  }, 60_000);

  test("a menu built from the list before, opening after a new list is taken, is stale and closes as it opens", async () => {
    const { child, channel, said } = await started();
    await expect(
      channel.request("menu-list", list(1, [{ kind: "note", title: "Gone soon" }])),
    ).resolves.toEqual({});
    await until(() => said().includes("menu built 1"));
    await expect(channel.request("menu-list", list(2))).resolves.toEqual({});
    await until(() => said().includes("menu built 2"));
    expect(said()).toContain("stale true\n");
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
  }, 60_000);

  test("a list is taken and answered on the reader thread while the main thread is busy", async () => {
    const { child, channel, said } = await started({ HOLD_MAIN: "4" });
    // The main thread is held from 0.2 seconds for 4: a job on it waits; the list does not.
    await new Promise((r) => setTimeout(r, 500));
    const t0 = Date.now();
    await expect(
      channel.request("menu-list", list(5, [{ kind: "note", title: "Now" }]), { timeoutMs: 2000 }),
    ).resolves.toEqual({});
    expect(Date.now() - t0).toBeLessThan(1500);
    await until(() => said().includes("taken 5 "));
    expect(said()).toContain("taken 5 new-note:New note|today:Today|note:Now\n");
    // The menu itself is built once the main thread is free again.
    expect(said()).not.toContain("menu built 5");
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
  }, 60_000);
});

describe.skipIf(!canBuild)("the window shows Pompom (dock-step3-plan, 3.1)", () => {
  test("a show is answered once the window is forward, naming its page's tab; told there is no HTTPS, it says ok", async () => {
    const { child, channel } = await started({ SHOW_TAB: "abc_123-x" });
    await expect(channel.request("show", {})).resolves.toEqual({ shown: true, tab: "abc_123-x" });
    await expect(channel.request("browser-only", {})).resolves.toEqual({});
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
  }, 60_000);
});

describe.skipIf(!canBuild)("more windows and their titles (dock-step3-plan, 3.3)", () => {
  test("a title is acknowledged once shown; one out of order is refused and never shown", async () => {
    const { child, channel, said } = await started();
    await expect(
      channel.request("title", { window: 2, title: "Garden 中文", revision: 3 }),
    ).resolves.toEqual({});
    for (const bad of [
      { window: 0, title: "Zero", revision: 4 },
      { window: 2, title: "Two\nlines", revision: 5 },
      { window: 2, title: "", revision: 6 },
      { window: 2, title: "x".repeat(201), revision: 7 },
      { window: 2, title: "Old", revision: 0 },
      { window: 2, title: "Extra", revision: 8, path: "Private/A.md" },
      { window: true, title: "Bool", revision: 9 },
    ]) {
      const e = await channel.request("title", bad).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(RequestFailed);
      expect((e as RequestFailed).fields.reason).toBe("bad-title");
    }
    expect(said()).toContain("title 2 3 Garden 中文");
    for (const word of ["Zero", "Two", "Old", "Extra", "Bool"]) expect(said()).not.toContain(word);
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
  }, 60_000);
});

describe.skipIf(!canBuild)("the window copy comes back after a restart (2.6)", () => {
  const TOKEN = "T".repeat(43);
  /**
   * A server stand-in on a Unix socket in a folder of `mode`: each attach's head is kept, and
   * answered by `answer` (the status for that try); a 101 runs the channel on the connection.
   */
  let runs = 0;
  async function serverAt(mode: number, answer: (n: number) => number) {
    // A short name of fixed length: a socket's path must fit macOS's 104 bytes, and a random name
    // of 12 letters or more made it too long for the copy, which then waited for ever (one run in
    // eight hung its test, 18 November 2026).
    const folder = join(dir, `run-${++runs}`);
    mkdirSync(folder);
    chmodSync(folder, mode);
    const path = join(folder, "s.sock");
    expect(Buffer.byteLength(path)).toBeLessThan(104);
    const heads: string[] = [];
    let attached: ((c: WindowChannel) => void) | undefined;
    const channel = new Promise<WindowChannel>((r) => {
      attached = r;
    });
    const sockets: Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
      let head = "";
      const onData = (d: Buffer) => {
        head += d.toString("latin1");
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return;
        socket.off("data", onData);
        heads.push(head.slice(0, end + 2));
        const status = answer(heads.length);
        if (status !== 101) {
          socket.end(`HTTP/1.1 ${status} No\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
          return;
        }
        socket.write(
          "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: pompom-window\r\n\r\n",
        );
        attached?.(new WindowChannel({ input: socket, output: socket }));
      };
      socket.on("data", onData);
    });
    await new Promise<void>((r) => server.listen(path, r));
    return {
      folder,
      heads,
      channel,
      close: () => {
        for (const s of sockets) s.destroy();
        server.close();
      },
    };
  }
  function copy(path: string) {
    const child = spawn(program, [], {
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, COME_BACK_SOCKET: path, COME_BACK_TOKEN: TOKEN },
    });
    let said = "";
    child.stderr.on("data", (d: Buffer) => {
      said += d.toString();
    });
    return { child, said: () => said };
  }
  const until = async (ok: () => boolean, ms = 10_000) => {
    for (let t = 0; t < ms / 20 && !ok(); t++) await new Promise((r) => setTimeout(r, 20));
    expect(ok()).toBe(true);
  };

  test("it tries again while the server is busy, then attaches with its token and pid, and its adopted channel refuses a sign-in", async () => {
    const s = await serverAt(0o700, (n) => (n === 1 ? 503 : 101));
    const c = copy(join(s.folder, "s.sock"));
    try {
      const channel = await s.channel;
      await channel.ready;
      expect(s.heads).toHaveLength(2);
      const head = s.heads[1] as string;
      expect(head).toMatch(/^POST \/control\/window\/attach HTTP\/1\.1\r\n/);
      expect(head).toContain("\r\nUpgrade: pompom-window\r\n");
      expect(head).toContain(`\r\nX-Pompom-Token: ${TOKEN}\r\n`);
      expect(head).toContain(`\r\nX-Pompom-Pid: ${c.child.pid}\r\n`);
      await until(() => c.said().includes("attached"));
      // The token is kept, and the answer is its acknowledgement; a malformed one is refused.
      const next = "N".repeat(43);
      await expect(channel.request("attach-token", { token: next })).resolves.toEqual({});
      await until(() => c.said().includes(`token ${next}`));
      await expect(channel.request("attach-token", { token: "short" })).rejects.toMatchObject({
        fields: { reason: "bad-token" },
      });
      // An adopted channel never signs in.
      await expect(
        channel.request("sign-in", {
          code: "A".repeat(43),
          address: "https://pompom.localhost:4747",
        }),
      ).rejects.toMatchObject({ fields: { reason: "bad-sign-in" } });
      await expect(
        channel.request("default-app-status", { extensions: ["md"] }),
      ).resolves.toHaveProperty("types");
      channel.close("closed");
      await new Promise((r) => c.child.on("close", r));
    } finally {
      c.child.kill("SIGKILL");
      s.close();
    }
  }, 60_000);

  test("a socket in a folder not its own alone is told nothing until the folder is made private", async () => {
    const s = await serverAt(0o755, () => 101);
    const c = copy(join(s.folder, "s.sock"));
    try {
      await new Promise((r) => setTimeout(r, 1_500));
      expect(s.heads).toHaveLength(0);
      chmodSync(s.folder, 0o700);
      const channel = await s.channel;
      await channel.ready;
      expect(s.heads).toHaveLength(1);
      channel.close("closed");
    } finally {
      c.child.kill("SIGKILL");
      s.close();
    }
  }, 60_000);

  test("a copy kept at a stop knows the next server only by a socket that is new, its own and answering, and sends it nothing (Fable, 2.8)", async () => {
    const s = await serverAt(0o700, () => 101);
    try {
      const child = spawn(program, [], {
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...process.env, NEXT_SERVER_SOCKET: join(s.folder, "s.sock") },
      });
      let said = "";
      child.stderr.on("data", (d: Buffer) => {
        said += d.toString();
      });
      await new Promise((r) => child.on("close", r));
      expect(said).toContain("next same=false fresh=true gone=false");
      // Looked at, never asked anything: no head came.
      expect(s.heads).toHaveLength(0);
    } finally {
      s.close();
    }
  }, 60_000);

  test("a socket in a folder others may enter is never taken for the next server (2.8)", async () => {
    const s = await serverAt(0o755, () => 101);
    try {
      const child = spawn(program, [], {
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...process.env, NEXT_SERVER_SOCKET: join(s.folder, "s.sock") },
      });
      let said = "";
      child.stderr.on("data", (d: Buffer) => {
        said += d.toString();
      });
      await new Promise((r) => child.on("close", r));
      expect(said).toContain("next same=false fresh=false gone=false");
    } finally {
      s.close();
    }
  }, 60_000);

  test("refused, it says so and goes", async () => {
    const s = await serverAt(0o700, () => 403);
    const c = copy(join(s.folder, "s.sock"));
    try {
      await new Promise((r) => c.child.on("close", r));
      expect(c.said()).toContain("refused");
      expect(s.heads).toHaveLength(1);
    } finally {
      s.close();
    }
  }, 60_000);
});

describe.skipIf(!canBuild)("window state over the Swift channel (3.8)", () => {
  test("takes attach state and prepares a request's slot and zoom before signing in or showing", async () => {
    const { child, channel, said } = await started({ SHOW_TAB: "state-tab" });
    try {
      const state = { x: -900, y: 30, width: 800, height: 600, zoom: 1.5, screen: "left" };
      await expect(
        channel.request("window-state", { version: 1, slots: { 0: state, 2: state } }),
      ).resolves.toEqual({});
      await expect(
        channel.request("sign-in", {
          slot: 0,
          state,
          code: "A".repeat(43),
          address: "https://pompom.localhost:4747",
        }),
      ).resolves.toEqual({});
      await expect(
        channel.request("show", { slot: 2, state: { ...state, zoom: 2 } }),
      ).resolves.toEqual({ shown: true, tab: "state-tab" });
      for (let t = 0; t < 100 && !said().includes("window 2 2.0"); t++)
        await new Promise((r) => setTimeout(r, 20));
      expect(said()).toContain("states 2");
      expect(said().indexOf("window 0 1.5")).toBeGreaterThanOrEqual(0);
      // The line the stand-in prints at its sign-in, not the request line naming /signin.
      expect(said().indexOf("window 0 1.5")).toBeLessThan(said().indexOf("\nsignin "));
      expect(said()).toContain("window 2 2.0");
      for (const fields of [
        { slot: 3, state },
        { slot: true, state },
        { slot: 0, state: { ...state, extra: 1 } },
      ])
        await expect(channel.request("show", fields)).rejects.toMatchObject({
          fields: { reason: "bad-window-state" },
        });
      await expect(
        channel.request("window-state", { version: 1, slots: { 3: state } }),
      ).rejects.toMatchObject({ fields: { reason: "bad-window-state" } });
    } finally {
      channel.close("closed");
      await new Promise((r) => child.on("close", r));
    }
  }, 60_000);
});
