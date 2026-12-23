// A file dropped on the Dock tile, handed over by the window copy (docs/dock-steps4-6-plan.md, 4.2):
// the Swift end (Stager, in apps/open/main.swift), built alone with a small driver and driven through
// the TypeScript channel standing in for the server. In temporary folders only. On a Mac with
// Apple's command-line tools only, as window-jobs-swift.test.ts.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { WindowChannel } from "./channel.ts";
import { type Event, STAGE_LIMIT } from "./frames.ts";

const canBuild =
  process.platform === "darwin" && existsSync("/usr/bin/swiftc") && existsSync("/usr/bin/cc");
const MAIN = join(import.meta.dirname, "../../../../apps/open/main.swift");

const DRIVER = `
signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
let env = ProcessInfo.processInfo.environment
func say(_ s: String) { FileHandle.standardError.write((s + "\\n").data(using: .utf8)!) }
if env["SORT"] != nil {
  for p in ["a.pdf", "b.PNG", "c.jpg", "d.heic", "e.txt", "j.webp", "k.tiff", "l.bmp", "m.gif",
            "f.md", "g.markdown", "h.mdown", "folder", "i.docx", "n.zip", "o.html", "p.MD"] {
    say("sort \\(p) \\(stagedKind(p))")
  }
  let reg = mode_t(S_IFREG), fifo = mode_t(S_IFIFO), dir = mode_t(S_IFDIR)
  say("check reg=\\(stageCheck(mode: reg, flags: 0, size: STAGE_LIMIT) ?? "ok")")
  say("check big=\\(stageCheck(mode: reg, flags: 0, size: STAGE_LIMIT + 1) ?? "ok")")
  say("check dataless=\\(stageCheck(mode: reg, flags: UInt32(SF_DATALESS), size: 1) ?? "ok")")
  say("check fifo=\\(stageCheck(mode: fifo, flags: 0, size: 0) ?? "ok")")
  say("check dir=\\(stageCheck(mode: dir, flags: 0, size: 0) ?? "ok")")
  say("name \\(stageName("/x/" + String(repeating: "é", count: 200)).utf8.count)")
  // Where it lies, sent whole or not at all: never a relative path, a NUL, or one too long.
  var st = stat()
  st.st_dev = 7
  st.st_ino = 42
  let both = stageSource("/x/a.pdf", "/y/a.pdf", st)
  say("source abs=\\(both["path"] as? String ?? "none") \\(both["held"] as? String ?? "none") \\(both["ino"] as? Int ?? -1)")
  say("source rel=\\(stageSource("x/a.pdf", "/y/a.pdf", st).isEmpty)")
  say("source nul=\\(stageSource("/x/a\\u{0}.pdf", "/y/a.pdf", st).isEmpty)")
  say("source long=\\(stageSource("/" + String(repeating: "a", count: STAGE_PATH_BYTES), "/y/a.pdf", st).isEmpty)")
  say("source noheld=\\(stageSource("/x/a.pdf", nil, st).isEmpty)")
  say("source heldrel=\\(stageSource("/x/a.pdf", "y/a.pdf", st).isEmpty)")
  st.st_ino = UInt64(1 << 53)
  say("source huge=\\(stageSource("/x/a.pdf", "/y/a.pdf", st).isEmpty)")
  let id = "0123456789abcdef0123456789abcdef"
  say("answer id=\\(stageIdAnswer(["ask": 3, "id": id])?.id ?? "nil")")
  say("answer refused=\\(stageIdAnswer(["ask": 3, "refused": "busy"])?.refused ?? "nil")")
  say("answer both=\\(stageIdAnswer(["ask": 3, "id": id, "refused": "busy"]) == nil)")
  say("answer upper=\\(stageIdAnswer(["ask": 3, "id": id.uppercased()]) == nil)")
  say("answer path=\\(stageIdAnswer(["ask": 3, "id": "../../../../tmp/x"]) == nil)")
  say("answer bool=\\(stageIdAnswer(["ask": true, "id": id]) == nil)")
  say("done ok=\\(stageDoneAnswer(["id": id])?.refused == nil && stageDoneAnswer(["id": id]) != nil)")
  say("done refused=\\(stageDoneAnswer(["id": id, "refused": "changed"])?.refused ?? "nil")")
  say("done odd=\\(stageDoneAnswer(["id": id, "refused": "Changed!"]) == nil)")
  // A drop's tally (4.4, 4.5): an event on a live channel, else the own line for no-server only.
  say("say live=\\(dropSay(["refused": "no-server"], live: true).rawValue)")
  say("say down=\\(dropSay(["refused": "no-server"], live: false).rawValue)")
  say("say other=\\(dropSay(["refused": "too-large"], live: false).rawValue)")
  say("say quiet=\\(dropSay([:], live: false).rawValue)")
  exit(0)
}
let ch = FrameChannel(input: 0, output: 1)
let stager = Stager(folder: env["FOLDER"]!)
let jobs = WindowJobs(channel: ch)
jobs.onStageId = { stager.answer($0) }
jobs.onStageDone = { stager.done($0) }
stager.onFolder = { path, _ in say("folder \\(path)") }
stager.onRefused = { name, reason in say("refused \\(name) \\(reason)") }
// The main thread's longest wait between ticks while files are handed over (rule 15).
var last = Date()
var gaps: [Double] = []
let ticker = Timer(timeInterval: 0.004, repeats: true) { _ in
  let now = Date()
  gaps.append(now.timeIntervalSince(last) * 1000)
  last = now
}
RunLoop.main.add(ticker, forMode: .common)
stager.onStaged = { id in
  let sorted = gaps.sorted()
  let p95 = sorted.isEmpty ? 0 : sorted[Int(Double(sorted.count - 1) * 0.95)]
  say("staged \\(id) p95=\\(Int(p95)) max=\\(Int(sorted.last ?? 0))")
}
ch.onRequest = { id, op, fields in jobs.take(id, op, fields) }
ch.onClose = { _ in exit(0) }
ch.start()
ch.event("ready")
// No channel yet when the files come (4.5): one at 1.5 s ("LATE"), or none at all ("NONE").
if env["LATE"] != nil {
  DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { stager.attach(ch) }
} else if env["NONE"] == nil {
  stager.attach(ch)
}
// A channel lost and found again, as across a restart: gone at 1 s, back at 1.5 s.
if env["REATTACH"] != nil {
  DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { stager.detach(ch) }
  DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { stager.attach(ch) }
}
let staged = (env["STAGE"] ?? "").split(separator: "\\n").map(String.init)
// One drop's tally (4.4): said once every file in it is answered.
let tally = DropTally(
  drop: 7, count: staged.count, opened: env["TALLY"] == "opened", windowOpen: true,
  tell: { f in
    say("dropped drop=\\(f["drop"]!) captured=\\(f["captured"]!) refused=\\(f["refused"] ?? "-") opened=\\(f["opened"]!) window=\\(f["windowOpen"]!)")
  })
// As the copy's own drop: one deadline for the whole drop ("DROP", 4.5), else file by file.
if env["DROP"] != nil {
  stager.stageAll(staged, drop: 7, done: tally.answered)
} else {
  for p in staged { stager.stage(p, done: env["TALLY"] != nil ? tally.answered : { _ in }) }
}
app.run()
`;

let dir: string;
let program: string;
beforeAll(() => {
  if (!canBuild) return;
  dir = mkdtempSync(join(tmpdir(), "pompom-window-staging-swift-"));
  const main = readFileSync(MAIN, "utf8");
  const from = main.indexOf("// MARK: - Jobs on frames");
  const to = main.indexOf("// MARK: - Start");
  const source = join(dir, "driver.swift");
  writeFileSync(
    source,
    "import AppKit\nimport CryptoKit\nimport Foundation\nimport UniformTypeIdentifiers\nimport os\n" +
      "let FRAME_VERSION = 1\nlet WINDOW_VERSION = 2\nlet MAX_FRAME = 64 * 1024\n" +
      // As main.swift has it, above the part built here (checked in the source test below).
      "let MOST_PATHS = 50\n" +
      `let OWN_BUNDLE = "local.pompom.test"\nlet machineDir = "${dir}"\n` +
      `let openLog = Logger(subsystem: "test", category: "test")\n` +
      main.slice(from, to) +
      readFileSync(join(MAIN, "../rules.swift"), "utf8") +
      DRIVER,
  );
  program = join(dir, "driver");
  execFileSync("/usr/bin/swiftc", ["-O", "-o", program, source], { stdio: "ignore" });
}, 300_000);
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const ID = "0123456789abcdef0123456789abcdef";

/**
 * The driver started with a fresh staging folder (0700) and the paths to hand over; `answer` plays
 * the server for each `stage-ask`, giving an id or a refusal.
 */
async function started(
  paths: string[],
  answer: (fields: Record<string, unknown>, n: number) => Record<string, unknown> | undefined,
  o: {
    folder?: string;
    env?: Record<string, string>;
    /** The server's word on a staged file: a refusal's reason, or nothing for taken. */
    done?: (fields: Record<string, unknown>) => string | undefined;
  } = {},
) {
  const folder = o.folder ?? mkdtempSync(join(dir, "staging-"));
  const events: Event[] = [];
  let said = "";
  const child = spawn(program, [], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...o.env, FOLDER: folder, STAGE: paths.join("\n") },
  });
  child.stderr.on("data", (d: Buffer) => {
    said += d.toString();
  });
  let asks = 0;
  const channel: WindowChannel = new WindowChannel({
    input: child.stdout,
    output: child.stdin,
    onEvent: (e) => {
      events.push(e);
      if (e.ev === "stage-ask") {
        const fields = answer(e.fields, ++asks);
        if (fields)
          void channel.request("stage-id", { ask: e.fields.ask, ...fields }).catch(() => {});
      }
      if (e.ev === "staged") {
        const refused = o.done?.(e.fields);
        void channel
          .request("stage-done", { id: e.fields.id, ...(refused ? { refused } : {}) })
          .catch(() => {});
      }
    },
  });
  await channel.ready;
  const until = async (what: string, ms = 20_000) => {
    for (let t = 0; t < ms / 20 && !said.includes(what); t++)
      await new Promise((r) => setTimeout(r, 20));
    return said;
  };
  const end = async () => {
    channel.close("closed");
    await new Promise((r) => child.on("close", r));
  };
  return { folder, events, until, end, said: () => said };
}

describe.skipIf(!canBuild)("the window copy hands a dropped file over", () => {
  test("PDFs, pictures and text are handed over; Markdown, folders and the rest open as before", () => {
    const said = execFileSync("/bin/sh", ["-c", `SORT=1 "${program}" 2>&1 || true`]).toString();
    for (const p of [
      "a.pdf",
      "b.PNG",
      "c.jpg",
      "d.heic",
      "e.txt",
      "j.webp",
      "k.tiff",
      "l.bmp",
      "m.gif",
    ])
      expect(said).toContain(`sort ${p} true`);
    for (const p of [
      "f.md",
      "g.markdown",
      "h.mdown",
      "folder",
      "i.docx",
      "n.zip",
      "o.html",
      "p.MD",
    ])
      expect(said).toContain(`sort ${p} false`);
    expect(said).toContain("check reg=ok");
    expect(said).toContain("check big=too-large");
    expect(said).toContain("check dataless=in-icloud");
    expect(said).toContain("check fifo=not-a-file");
    expect(said).toContain("check dir=not-a-file");
    // A long name is cut to 255 bytes on a character's edge.
    expect(said).toMatch(/name 25[45]\n/);
    expect(said).toContain("source abs=/x/a.pdf /y/a.pdf 42");
    for (const k of ["rel", "nul", "long", "noheld", "heldrel", "huge"])
      expect(said).toContain(`source ${k}=true`);
    expect(said).toContain(`answer id=${ID}`);
    expect(said).toContain("answer refused=busy");
    for (const k of ["both", "upper", "path", "bool"]) expect(said).toContain(`answer ${k}=true`);
    expect(said).toContain("done ok=true");
    expect(said).toContain("done refused=changed");
    expect(said).toContain("done odd=true");
    expect(said).toContain("say live=event");
    expect(said).toContain("say down=own-line");
    expect(said).toContain("say other=nothing");
    expect(said).toContain("say quiet=nothing");
  }, 30_000);

  test("a file is copied from its descriptor under the server's id, told by length and SHA-256 only", async () => {
    // Dropped through a linked folder, as through the temporary folder's /var: made here, since
    // the export check's temporary folder has no link in it.
    mkdirSync(join(dir, "behind"));
    symlinkSync(join(dir, "behind"), join(dir, "linked-drop"));
    const file = join(dir, "linked-drop", "page.pdf");
    const bytes = Buffer.from(`%PDF-1.7\n${"x".repeat(100_000)}`);
    writeFileSync(file, bytes);
    const run = await started([file], () => ({ id: ID }));
    await run.until(`staged ${ID}`);
    const ask = run.events.find((e) => e.ev === "stage-ask");
    // With its ask, where the file lies, for core to judge whether its place is private: the path
    // as dropped, the descriptor's own (a linked folder on the way resolved, as any link or
    // firmlink would be), and the device and inode of the very file the copy opened.
    const st = lstatSync(file);
    expect(realpathSync(file)).not.toBe(file);
    expect(ask?.fields).toEqual({
      ask: 1,
      size: bytes.length,
      name: "page.pdf",
      path: file,
      held: realpathSync(file),
      dev: st.dev,
      ino: st.ino,
    });
    const staged = run.events.find((e) => e.ev === "staged");
    expect(staged?.fields).toEqual({ id: ID, length: bytes.length, sha256: sha(bytes) });
    // The path crosses with the ask alone; the copy is this user's only.
    expect(JSON.stringify(run.events.filter((e) => e.ev !== "stage-ask"))).not.toContain(dir);
    const copy = join(run.folder, ID);
    expect(readFileSync(copy)).toEqual(bytes);
    expect(lstatSync(copy).mode & 0o777).toBe(0o600);
    await run.end();
  }, 60_000);

  test("nothing is written without an id: a refusal is the user's answer", async () => {
    const file = join(dir, "refused.png");
    writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const run = await started([file], () => ({ refused: "busy" }));
    expect(await run.until("refused refused.png busy")).toContain("refused refused.png busy");
    expect(readdirSync(run.folder)).toEqual([]);
    expect(run.events.some((e) => e.ev === "staged")).toBe(false);
    await run.end();
  }, 60_000);

  test("a link, a FIFO or a file over 25 MB is refused before any room is asked, without blocking", async () => {
    const target = join(dir, "real.pdf");
    writeFileSync(target, "%PDF");
    const link = join(dir, "link.pdf");
    symlinkSync(target, link);
    const fifo = join(dir, "pipe.pdf");
    execFileSync("mkfifo", [fifo]);
    const big = join(dir, "big.pdf");
    writeFileSync(big, "");
    truncateSync(big, STAGE_LIMIT + 1);
    const run = await started([link, fifo, big], () => ({ id: ID }));
    await run.until("refused big.pdf");
    expect(run.said()).toContain("refused link.pdf not-a-file");
    expect(run.said()).toContain("refused pipe.pdf not-a-file");
    expect(run.said()).toContain("refused big.pdf too-large");
    expect(run.events.some((e) => e.ev === "stage-ask")).toBe(false);
    await run.end();
  }, 60_000);

  test("a file that grew after it was measured is abandoned, removed and given up", async () => {
    const file = join(dir, "growing.txt");
    writeFileSync(file, "abc");
    const run = await started([file], () => {
      appendFileSync(file, "more");
      return { id: ID };
    });
    await run.until("refused growing.txt grew");
    expect(run.said()).toContain("refused growing.txt grew");
    expect(run.events.find((e) => e.ev === "stage-dropped")?.fields).toEqual({
      id: ID,
      reason: "grew",
    });
    expect(existsSync(join(run.folder, ID))).toBe(false);
    await run.end();
  }, 60_000);

  test("the file counts as handed over only when the server takes it; its refusal is the user's answer", async () => {
    const file = join(dir, "notes.txt");
    writeFileSync(file, "some words");
    const run = await started([file], () => ({ id: ID }), { done: () => "changed" });
    expect(await run.until("refused notes.txt changed")).toContain("refused notes.txt changed");
    expect(run.said()).not.toContain("staged ");
    await run.end();
  }, 60_000);

  test("a file written over in place after it was looked at is refused as changed", async () => {
    const file = join(dir, "same-size.txt");
    writeFileSync(file, "abc");
    const run = await started([file], () => {
      // The same size, written a moment later: only its time tells.
      const until = Date.now() + 20;
      while (Date.now() < until) {}
      writeFileSync(file, "xyz");
      return { id: ID };
    });
    expect(await run.until("refused same-size.txt changed")).toContain(
      "refused same-size.txt changed",
    );
    expect(run.events.find((e) => e.ev === "stage-dropped")?.fields).toEqual({
      id: ID,
      reason: "changed",
    });
    await run.end();
  }, 60_000);

  test("a folder named like a picture is opened as before, never staged", async () => {
    const folder = join(dir, "Pictures.jpg");
    mkdirSync(folder);
    const run = await started([folder], () => ({ id: ID }));
    expect(await run.until("folder ")).toContain(`folder ${folder}`);
    expect(run.events.some((e) => e.ev === "stage-ask")).toBe(false);
    await run.end();
  }, 60_000);

  test("one drop is told once, when its last file is answered: how many were taken and the first refusal", async () => {
    const a = join(dir, "tally-a.txt");
    const b = join(dir, "tally-b.txt");
    const c = join(dir, "Tally.jpg");
    writeFileSync(a, "first");
    writeFileSync(b, "two");
    mkdirSync(c, { recursive: true });
    // Each file its own room.
    const run = await started([a, b, c], (_f, n) => ({ id: `${ID.slice(0, 31)}${n}` }), {
      env: { TALLY: "1" },
      // The second file is refused by the server; the folder is opened as before.
      done: (f) => (f.length === 3 ? "kind" : undefined),
    });
    expect(await run.until("dropped ")).toContain(
      "dropped drop=7 captured=1 refused=kind opened=true window=true",
    );
    // Told once only.
    await new Promise((r) => setTimeout(r, 300));
    expect(run.said().match(/dropped /g)).toHaveLength(1);
    await run.end();
  }, 60_000);

  test("a drop with nothing taken and nothing refused tells nothing", async () => {
    const c = join(dir, "Only.png");
    mkdirSync(c, { recursive: true });
    const run = await started([c], () => ({ id: ID }), { env: { TALLY: "1" } });
    expect(await run.until("folder ")).toContain(`folder ${c}`);
    await new Promise((r) => setTimeout(r, 300));
    expect(run.said()).not.toContain("dropped ");
    await run.end();
  }, 60_000);

  test("a file dropped before any channel is held, and handed over once one comes (4.5)", async () => {
    const file = join(dir, "held.txt");
    writeFileSync(file, "held for the server");
    const run = await started([file], () => ({ id: ID }), { env: { LATE: "1", TALLY: "1" } });
    expect(await run.until("dropped ")).toContain(
      "dropped drop=7 captured=1 refused=- opened=false",
    );
    const asks = run.events.filter((e) => e.ev === "stage-ask");
    expect(asks).toHaveLength(1);
    await run.end();
  }, 60_000);

  test("with no channel in 30 seconds the drop is refused no-server, which the copy's own line says (4.5)", async () => {
    const file = join(dir, "never.txt");
    writeFileSync(file, "no server");
    const run = await started([file], () => ({ id: ID }), { env: { NONE: "1", TALLY: "1" } });
    expect(await run.until("dropped ", 45_000)).toContain(
      "dropped drop=7 captured=0 refused=no-server",
    );
    expect(run.events.some((e) => e.ev === "stage-ask")).toBe(false);
    await run.end();
  }, 60_000);

  test("with no channel, a drop of several files waits 30 seconds for the whole drop, never file after file (4.5, Claude's review)", async () => {
    const files = ["one.txt", "two.txt", "three.txt"].map((n) => {
      const f = join(dir, `drop-${n}`);
      writeFileSync(f, n);
      return f;
    });
    const began = Date.now();
    const run = await started(files, () => ({ id: ID }), {
      env: { NONE: "1", TALLY: "1", DROP: "1" },
    });
    expect(await run.until("dropped ", 80_000)).toContain(
      "dropped drop=7 captured=0 refused=no-server",
    );
    // One wait for the drop (30 s), where file after file took 90.
    expect(Date.now() - began).toBeLessThan(45_000);
    expect(run.said().match(/refused \S+ no-server/g)).toHaveLength(3);
    await run.end();
  }, 120_000);

  test("a channel lost while a file waits for room is waited for, and the file asked for again at once when it is back", async () => {
    const file = join(dir, "again.pdf");
    writeFileSync(file, "%PDF-1.7 again");
    const t0 = Date.now();
    // The first ask is never answered: the channel goes at 1 s and comes back at 1.5 s.
    const run = await started([file], (_, n) => (n === 1 ? undefined : { id: ID }), {
      env: { REATTACH: "1" },
    });
    await run.until(`staged ${ID}`);
    expect(run.said()).toContain(`staged ${ID}`);
    expect(run.events.filter((e) => e.ev === "stage-ask").map((e) => e.fields.ask)).toEqual([1, 2]);
    // Woken by the channel's return, not by the 30 seconds' timeout.
    expect(Date.now() - t0).toBeLessThan(15_000);
    await run.end();
  }, 60_000);

  test("a staging folder that is a link or open to others is refused", async () => {
    const file = join(dir, "a.txt");
    writeFileSync(file, "abc");
    const real = mkdtempSync(join(dir, "real-"));
    const linked = join(dir, "linked-staging");
    symlinkSync(real, linked);
    const run = await started([file], () => ({ id: ID }), { folder: linked });
    await run.until("refused a.txt staging-folder");
    expect(run.said()).toContain("refused a.txt staging-folder");
    expect(readdirSync(real)).toEqual([]);
    await run.end();
    const open = join(dir, "open-staging");
    mkdirSync(open, { mode: 0o755 });
    const again = await started([file], () => ({ id: ID }), { folder: open });
    await again.until("refused a.txt staging-folder");
    expect(again.said()).toContain("refused a.txt staging-folder");
    await again.end();
  }, 60_000);

  test("a 25 MB file is copied off the main thread, which keeps answering within a frame", async () => {
    const file = join(dir, "full.pdf");
    const bytes = Buffer.alloc(STAGE_LIMIT, 7);
    writeFileSync(file, bytes);
    const run = await started([file], () => ({ id: ID }));
    const said = await run.until(`staged ${ID}`, 40_000);
    const m = said.match(/staged \S+ p95=(\d+) max=(\d+)/);
    expect(m).not.toBeNull();
    // A 4 ms ticker on the main thread: its 95th percentile within one 60 Hz frame, never 100 ms.
    expect(Number(m?.[1])).toBeLessThanOrEqual(16);
    expect(Number(m?.[2])).toBeLessThan(100);
    expect(sha(readFileSync(join(run.folder, ID)))).toBe(sha(bytes));
    await run.end();
  }, 90_000);
});

// The wiring in the window copy's open handler, which this driver does not run: a capture only on
// the user's own act, sorted by extension on the main thread, never a file read there.
test("the copy hands over only on an own act, and every channel it gets once its hello is queued", () => {
  const source = readFileSync(MAIN, "utf8");
  expect(source).toContain("\nlet MOST_PATHS = 50\n");
  expect(source).toContain(
    "      if let stager, own {\n        let captures = paths.filter(stagedKind)",
  );
  // Every drop goes through one place, which stages at most `most` (4.4, 4.5).
  expect(source).toContain(
    "          drop = stageDrop(stager, captures, opened: !opens.isEmpty, most: MOST_PATHS)",
  );
  expect(source).toContain("    stager.stageAll(taken, drop: n, done: tally.answered)");
  // The tally's telling goes through the rule the driver checks.
  expect(source).toContain(
    "        switch dropSay(fields, live: w?.isOpen == true && self.channelTakesOpens()) {",
  );
  // Nothing on the channel asks the copy to read a file: only the user's drop does (4.5, Codex).
  expect(source).not.toContain('case "stage-paths"');
  // With no live channel, the user's captures are held for one, never sent to Open's socket (4.5).
  expect(source).toContain(
    "          _ = stageDrop(stager, captures, opened: !rest.isEmpty, most: MOST_HELD_DROPS)",
  );
  expect(source).toContain("        let captures = paths.filter(stagedKind)");
  expect(source).toContain(
    "    windowJobs.onStageId = { stager.answer($0) }\n    windowJobs.onStageDone = { stager.done($0) }",
  );
  // The channel is given to the stager only after its hello and ready are queued (Codex, 4.2).
  const attach = source.slice(
    source.indexOf("  func attach(_ channel: FrameChannel, adopted: Bool) {"),
  );
  const start = attach.indexOf('    channel.start()\n    channel.event("ready"');
  expect(start).toBeGreaterThan(0);
  expect(attach.indexOf("    stager.attach(channel)")).toBeGreaterThan(start);
  expect(source).toContain("      stager.detach(channel)");
});
