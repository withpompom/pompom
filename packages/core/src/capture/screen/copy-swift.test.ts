// A copied capture pastes into Finder (7 December 2026: "yes, freeze build for the Finder copy"):
// Pompom Capture's copy carries the picture as a file too, kept in the machine folder's `copied`.
// The Swift part (apps/capture/main.swift, "Copied as a file") is built alone with a small driver,
// in temporary folders only, and copies onto pasteboards of its own names, never the user's
// clipboard. On a Mac with Apple's command-line tools only, as the window's Swift tests.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const canBuild =
  process.platform === "darwin" && existsSync("/usr/bin/swiftc") && existsSync("/usr/bin/cc");
const MAIN = join(import.meta.dirname, "../../../../../apps/capture/main.swift");
const FROM = "// MARK: - Copied as a file";
const TO = "// MARK: - Copying";

const DRIVER = `
let env = ProcessInfo.processInfo.environment
func say(_ s: String) { print(s) }
let dir = env["DIR"]!
let picture = Data([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
let at = Date(timeIntervalSince1970: 1_765_359_665)
func board() -> NSPasteboard { NSPasteboard(name: NSPasteboard.Name(env["BOARD"]!)) }
func items(_ pb: NSPasteboard) {
  let items = pb.pasteboardItems ?? []
  say("items \\(items.count)")
  guard let item = items.first else { return }
  say("types \\(item.types.map { $0.rawValue }.joined(separator: ","))")
  say("png \\(item.data(forType: .png) == picture)")
  say("url \\(item.string(forType: .fileURL) ?? "none")")
  say("id \\(item.string(forType: CAPTURE_TYPE) ?? "none")")
  say("text \\(item.string(forType: .string) ?? "none")")
  let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
  say("files \\(urls.map { $0.path }.joined(separator: ","))")
}
switch env["DO"]! {
case "name":
  say(copiedName(at))
case "stage":
  let s = stageCopied(picture, in: dir, at: at)
  say(s?.url.path ?? "none")
  s?.close()
case "empty":
  say(stageCopied(Data(), in: dir, at: at)?.url.path ?? "none")
case "excluded":
  let fd = open(dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
  say("excluded \\(backupExcluded(fd))")
case "prune":
  pruneCopied(in: dir, olderThan: Double(env["AGE"]!)!)
  say("pruned")
case "copy":
  // Twice, as two captures copied one after the other; then the second again with its id, reusing its file.
  let pb = board()
  defer { pb.releaseGlobally() }
  let first = copyCapture(picture, id: nil, at: at, expect: pb.changeCount, on: pb)
  say("first \\(first?.file?.url.path ?? "none") \\(first?.count == pb.changeCount)")
  let second = copyCapture(picture, id: nil, at: at, expect: pb.changeCount, on: pb)
  say("second \\(second?.file?.url.path ?? "none") \\(second?.count == pb.changeCount)")
  let again = copyCapture(picture, id: "cap_2", at: at, expect: second!.count, reuse: second!.file, on: pb)
  say("again \\(again?.file?.url.path ?? "none")")
  items(pb)
case "swapped":
  // The file put back as a link to something else before the same capture is copied again:
  // never reused, a fresh file staged instead.
  let pb = board()
  defer { pb.releaseGlobally() }
  let first = copyCapture(picture, id: nil, at: at, expect: pb.changeCount, on: pb)!
  unlink(first.file!.url.path)
  symlink(env["TARGET"]!, first.file!.url.path)
  let again = copyCapture(picture, id: "cap_4", at: at, expect: first.count, reuse: first.file, on: pb)
  say("first \\(first.file!.url.path)")
  say("again \\(again?.file?.url.path ?? "none")")
case "changed":
  // The user copies something while the file is written: their copy stays, and no file is left.
  let pb = board()
  defer { pb.releaseGlobally() }
  let made = copyCapture(picture, id: "cap_3", at: at, expect: pb.changeCount, on: pb) {
    // The user copies while the file is written: after staging, before the clipboard.
    pb.clearContents()
    pb.setString("mine", forType: .string)
  }
  say("made \\(made == nil ? "none" : "some")")
  items(pb)
case "paste":
  let pb = board()
  defer { pb.releaseGlobally() }
  let file = env["FILE"].map { URL(fileURLWithPath: $0) }
  say("count \\(copyToClipboard(picture, id: env["ID"], file: file, expect: pb.changeCount, on: pb) == pb.changeCount)")
  items(pb)
default:
  say("unknown")
}
`;

let dir = "";
let program = "";

beforeAll(() => {
  if (!canBuild) return;
  dir = mkdtempSync(join(tmpdir(), "pompom-capture-copy-swift-"));
  const main = readFileSync(MAIN, "utf8");
  const source = join(dir, "driver.swift");
  writeFileSync(
    source,
    "import AppKit\nimport Foundation\nimport Security\n" +
      // As main.swift has it, outside the part built here (checked in the source test below).
      `let CAPTURE_TYPE = NSPasteboard.PasteboardType("com.withpompom.capture")\n` +
      `let copiedDir = ProcessInfo.processInfo.environment["DIR"]!\n` +
      "func log(_ s: String) {}\n" +
      sliceOf(main, "/** A random name for a capture's file", FROM) +
      main.slice(main.indexOf(FROM), main.indexOf(TO)) +
      DRIVER,
  );
  program = join(dir, "driver");
  execFileSync("/usr/bin/swiftc", ["-O", "-o", program, source], { stdio: "ignore" });
}, 300_000);
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function sliceOf(text: string, from: string, before: string): string {
  const a = text.indexOf(from);
  const b = text.indexOf(before, a);
  if (a < 0 || b < 0) throw new Error(`no ${from}`);
  return text.slice(a, b);
}

function run(o: Record<string, string>): string {
  return execFileSync(program, [], { env: { ...process.env, ...o }, encoding: "utf8" }).trim();
}

const board = (what: string) => `pompom-test-${process.pid}-${Date.now()}-${what}`;
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const NAME = /\/[0-9a-f]{32}\/Screen capture 2025-12-10 at 09\.41\.05\.png$/;
const xattrs = (p: string) => execFileSync("/usr/bin/xattr", [p], { encoding: "utf8" });

describe.skipIf(!canBuild)("A copied capture kept as a file, so it pastes into Finder", () => {
  test("the source: both copies go through copyCapture, the sweep starts, and the driver's stand-ins are main.swift's", () => {
    const main = readFileSync(MAIN, "utf8");
    expect(main.indexOf(FROM)).toBeGreaterThan(0);
    expect(main.indexOf(FROM)).toBeLessThan(main.indexOf(TO));
    expect(main.match(/copyToClipboard\(/g)).toHaveLength(2); // made once, called once (in copyCapture)
    expect(main.match(/copyCapture\(/g)).toHaveLength(3); // made once, the key with Control, capture-copy
    expect(main).toContain("expect: atFinish)");
    expect(main).toContain("expect: k.count, reuse: k.file)");
    expect(main).toContain(
      'let CAPTURE_TYPE = NSPasteboard.PasteboardType("com.withpompom.capture")',
    );
    expect(main).toContain('let copiedDir = machine + "/copied"');
    expect(main.slice(main.indexOf("// MARK: - Start"))).toContain("startCopiedSweep()");
    // Nothing in the part removes by path or recursively.
    const part = main.slice(main.indexOf(FROM), main.indexOf(TO));
    expect(part).not.toMatch(/removeItem|rmdir\(|unlink\(/);
  });

  test("named as a screenshot is, in the Mac's own time", () => {
    expect(run({ DO: "name", DIR: dir, TZ: "UTC" })).toBe(
      "Screen capture 2025-12-10 at 09.41.05.png",
    );
    expect(run({ DO: "name", DIR: dir, TZ: "Asia/Shanghai" })).toBe(
      "Screen capture 2025-12-10 at 17.41.05.png",
    );
  });

  test("staged whole, owner-only and kept out of backups", () => {
    const copied = join(dir, "copied-stage");
    const file = run({ DO: "stage", DIR: copied, TZ: "UTC" });
    expect(file).toMatch(NAME);
    expect(readFileSync(file)).toEqual(PICTURE);
    expect(statSync(copied).mode & 0o777).toBe(0o700);
    expect(statSync(join(file, "..")).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o644);
    expect(xattrs(copied)).toContain("com.apple.metadata:com_apple_backup_excludeItem");
    expect(run({ DO: "empty", DIR: copied })).toBe("none");
  });

  test("never staged through a link, nor into what is not a folder", () => {
    const elsewhere = mkdtempSync(join(dir, "elsewhere-"));
    const linked = join(dir, "copied-link");
    symlinkSync(elsewhere, linked);
    expect(run({ DO: "stage", DIR: linked })).toBe("none");
    expect(readdirSync(elsewhere)).toEqual([]);
    const file = join(dir, "copied-file");
    writeFileSync(file, "x");
    expect(run({ DO: "stage", DIR: file })).toBe("none");
    expect(readFileSync(file, "utf8")).toBe("x");
  });

  test("a later copy removes the earlier; the same capture copied again with its id keeps its file", () => {
    const copied = join(dir, "copied-copy");
    const said = run({ DO: "copy", DIR: copied, TZ: "UTC", BOARD: board("copy") }).split("\n");
    const [first, firstCount] = said[0].replace(/^first /, "").split(/ (?=true|false)/);
    const [second, secondCount] = said[1].replace(/^second /, "").split(/ (?=true|false)/);
    expect(first).toMatch(NAME);
    expect(second).toMatch(NAME);
    expect(second).not.toBe(first);
    expect([firstCount, secondCount]).toEqual(["true", "true"]);
    expect(said[2]).toBe(`again ${second}`);
    expect(existsSync(first)).toBe(false);
    expect(readFileSync(second)).toEqual(PICTURE);
    expect(readdirSync(copied)).toEqual([second.split("/").at(-2)]);
    expect(said).toContain("items 1");
    expect(said).toContain(`url file://${encodeURI(second)}`);
    expect(said).toContain("id cap_2");
  });

  test("a reused file is checked to be the same plain file, never a link put in its place", () => {
    const copied = join(dir, "copied-swapped");
    const target = join(mkdtempSync(join(dir, "target-")), "mine.png");
    writeFileSync(target, "mine");
    const said = run({
      DO: "swapped",
      DIR: copied,
      TZ: "UTC",
      BOARD: board("swapped"),
      TARGET: target,
    }).split("\n");
    const first = said[0].replace(/^first /, "");
    const again = said[1].replace(/^again /, "");
    expect(again).toMatch(NAME);
    expect(again).not.toBe(first);
    expect(readFileSync(again)).toEqual(PICTURE);
    expect(readFileSync(target, "utf8")).toBe("mine");
  });

  test("an old or wrong backup mark is set right before anything is written", () => {
    const copied = join(dir, "copied-mark");
    mkdirSync(copied, { mode: 0o700 });
    execFileSync("/usr/bin/xattr", [
      "-w",
      "com.apple.metadata:com_apple_backup_excludeItem",
      "nonsense",
      copied,
    ]);
    expect(run({ DO: "excluded", DIR: copied })).toBe("excluded false");
    expect(run({ DO: "stage", DIR: copied, TZ: "UTC" })).toMatch(NAME);
    expect(run({ DO: "excluded", DIR: copied })).toBe("excluded true");
  });

  test("never over what the user copied while the file was written, and no file left", () => {
    const copied = join(dir, "copied-changed");
    const said = run({ DO: "changed", DIR: copied, BOARD: board("changed") }).split("\n");
    expect(said).toContain("made none");
    expect(said).toContain("text mine");
    expect(said).toContain("id none");
    expect(readdirSync(copied)).toEqual([]);
  });

  test("one item on the clipboard: the picture first, the picture as a file, and the capture's id", () => {
    const file = run({ DO: "stage", DIR: join(dir, "copied-paste"), TZ: "UTC" });
    const said = run({
      DO: "paste",
      DIR: dir,
      BOARD: board("paste"),
      FILE: file,
      ID: "cap_1",
    }).split("\n");
    expect(said).toContain("count true");
    expect(said).toContain("items 1");
    expect(said).toContain("types public.png,public.file-url,com.withpompom.capture");
    expect(said).toContain("png true");
    expect(said).toContain(`url file://${encodeURI(file)}`);
    expect(said).toContain("id cap_1");
    expect(said).toContain(`files ${file}`);
    // Without a file (it could not be written), the picture alone, as before.
    const alone = run({ DO: "paste", DIR: dir, BOARD: board("alone") }).split("\n");
    expect(alone).toContain("types public.png");
    expect(alone).toContain("url none");
  });

  test("removes only its own folders past their age, a link under its name as a link, and never through a linked folder", () => {
    const copied = join(dir, "copied-prune");
    mkdirSync(copied, { mode: 0o700 });
    const old = join(copied, "a".repeat(32));
    const young = join(copied, "b".repeat(32));
    const other = join(copied, "notes");
    for (const d of [old, young, other]) mkdirSync(d);
    writeFileSync(join(old, "Screen capture 2025-12-10 at 09.41.05.png"), PICTURE);
    // One the user renamed in place, in a folder of its own: never Capture's to remove.
    const renamed = join(copied, "f".repeat(32));
    mkdirSync(renamed);
    writeFileSync(join(renamed, "Screen capture notes.png"), PICTURE);
    utimesSync(renamed, Date.now() / 1000 - 3 * 24 * 60 * 60, Date.now() / 1000 - 3 * 24 * 60 * 60);
    writeFileSync(join(young, "Screen capture 2025-12-10 at 09.41.05.png"), PICTURE);
    const kept = mkdtempSync(join(dir, "kept-"));
    writeFileSync(join(kept, "mine.md"), "mine");
    symlinkSync(kept, join(copied, "c".repeat(32)));
    // In a third: a link under a capture's name, and a file Capture never writes. Neither is
    // followed or removed, so that folder stays.
    const odd = join(copied, "e".repeat(32));
    mkdirSync(odd);
    symlinkSync(join(kept, "mine.md"), join(odd, "Screen capture 2025-12-10 at 09.41.06.png"));
    writeFileSync(join(odd, "other.txt"), "other");
    const twoDaysAgo = Date.now() / 1000 - 2 * 24 * 60 * 60;
    utimesSync(old, twoDaysAgo, twoDaysAgo);
    expect(run({ DO: "prune", DIR: copied, AGE: String(24 * 60 * 60) })).toBe("pruned");
    expect(readdirSync(copied).sort()).toEqual([
      "b".repeat(32),
      "e".repeat(32),
      "f".repeat(32),
      "notes",
    ]);
    run({ DO: "prune", DIR: copied, AGE: "0" });
    expect(readdirSync(copied).sort()).toEqual(["e".repeat(32), "f".repeat(32), "notes"]);
    expect(readFileSync(join(renamed, "Screen capture notes.png"))).toEqual(PICTURE);
    expect(readdirSync(odd).sort()).toEqual([
      "Screen capture 2025-12-10 at 09.41.06.png",
      "other.txt",
    ]);
    expect(readFileSync(join(kept, "mine.md"), "utf8")).toBe("mine");
    expect(lstatSync(kept).isDirectory()).toBe(true);
    // The folder itself a link: nothing behind it is touched, however old.
    const behind = mkdtempSync(join(dir, "behind-"));
    const oldBehind = join(behind, "d".repeat(32));
    mkdirSync(oldBehind);
    writeFileSync(join(oldBehind, "Screen capture 2025-12-10 at 09.41.05.png"), PICTURE);
    utimesSync(oldBehind, twoDaysAgo, twoDaysAgo);
    const linkedRoot = join(dir, "copied-linked-root");
    symlinkSync(behind, linkedRoot);
    run({ DO: "prune", DIR: linkedRoot, AGE: "0" });
    expect(readFileSync(join(oldBehind, "Screen capture 2025-12-10 at 09.41.05.png"))).toEqual(
      PICTURE,
    );
  });
});
