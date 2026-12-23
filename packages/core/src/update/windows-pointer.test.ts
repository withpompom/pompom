// Windows installs name their running version in `current.txt`, not in a folder link Windows 11
// refuses (docs/windows-pointer-plan.md): reading and writing the pointer, the move, the zip's size
// counted before anything is unpacked, and the login keeper looking the version up each start.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keeperScript } from "../service/windows-run.ts";
import {
  currentName,
  decodeProcessList,
  FetchFailed,
  moveCurrent,
  readPointer,
  resolveStable,
  writePointer,
  zipUnpackedSize,
} from "./stage.ts";

let dir: string;
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
const onWindows = () => Object.defineProperty(process, "platform", { value: "win32" });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-pointer-"));
});
afterEach(() => {
  Object.defineProperty(process, "platform", realPlatform);
  rmSync(dir, { recursive: true, force: true });
});

/** A zip of stored entries, as small as a zip can be, with sizes the test chooses to declare. */
function zip(entries: { name: string; size: number; declared?: number }[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.alloc(e.size);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(e.size, 18);
    local.writeUInt32LE(e.size, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt32LE(e.size, 20);
    c.writeUInt32LE(e.declared ?? e.size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(at, 42);
    central.push(c, name);
    at += local.length + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, end]);
}

describe("the pointer", () => {
  it("is read only when it names a version, and written whole", () => {
    expect(readPointer(dir)).toBeNull();
    writePointer(dir, "0.1.0-alpha.18");
    expect(readPointer(dir)).toBe("0.1.0-alpha.18");
    expect(readFileSync(join(dir, "current.txt"), "utf8")).toBe("0.1.0-alpha.18\r\n");
    for (const bad of ["..\\x", "a/b", "", " ", "x y", "-a", "a\u0000b"]) {
      expect(() => writePointer(dir, bad)).toThrow(FetchFailed);
      writeFileSync(join(dir, "current.txt"), `${bad}\r\n`);
      expect(readPointer(dir)).toBeNull();
    }
  });

  it("stands for its version under `current`, on Windows only", () => {
    writePointer(dir, "0.2.0");
    const through = join(dir, "current", "libexec", "node.exe");
    Object.defineProperty(process, "platform", { value: "linux" });
    expect(resolveStable(through)).toBe(through);
    onWindows();
    expect(resolveStable(through)).toBe(join(dir, "versions", "0.2.0", "libexec", "node.exe"));
    expect(resolveStable(join(dir, "elsewhere", "x"))).toBe(join(dir, "elsewhere", "x"));
  });

  it("moves on Windows by writing it, taking away an older install's link", () => {
    mkdirSync(join(dir, "versions", "0.1.0"), { recursive: true });
    mkdirSync(join(dir, "versions", "0.2.0"), { recursive: true });
    symlinkSync(join("versions", "0.1.0"), join(dir, "current"), "dir");
    const install = { data: dir, running: join(dir, "versions", "0.1.0") };
    expect(currentName(install)).toBe("0.1.0");
    onWindows();
    moveCurrent(install, "0.2.0");
    expect(readPointer(dir)).toBe("0.2.0");
    expect(currentName(install)).toBe("0.2.0");
    expect(
      existsSync(join(dir, "current")) ||
        lstatSync(join(dir, "current"), { throwIfNoEntry: false }),
    ).toBeFalsy();
    expect(existsSync(join(dir, `.current-${process.pid}.txt`))).toBe(false);
  });

  it("is ignored on the other systems, which keep the link", () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    mkdirSync(join(dir, "versions", "0.1.0"), { recursive: true });
    symlinkSync(join("versions", "0.1.0"), join(dir, "current"), "dir");
    writePointer(dir, "9.9.9");
    expect(currentName({ data: dir, running: dir })).toBe("0.1.0");
  });
});

describe("a zip's size, counted from its central directory", () => {
  it("adds what the entries declare", () => {
    expect(
      zipUnpackedSize(
        zip([
          { name: "p/a", size: 10 },
          { name: "p/b", size: 5 },
        ]),
      ),
    ).toBe(15);
  });

  it("refuses one that declares more than allowed, none, garbage and zip64", () => {
    expect(() =>
      zipUnpackedSize(
        zip([
          { name: "p/a", size: 1, declared: 0x7fffffff },
          { name: "p/b", size: 1, declared: 0x7fffffff },
        ]),
      ),
    ).toThrow(/more than allowed/);
    expect(() => zipUnpackedSize(zip([{ name: "p/a", size: 1, declared: 0xffffffff }]))).toThrow(
      FetchFailed,
    );
    expect(() => zipUnpackedSize(zip([]))).toThrow(FetchFailed);
    expect(() =>
      zipUnpackedSize(Buffer.from("not a zip at all, but long enough to look at")),
    ).toThrow(FetchFailed);
    const bytes = zip([{ name: "p/a", size: 4 }]);
    bytes.writeUInt32LE(0, bytes.length - 22 + 16);
    expect(() => zipUnpackedSize(bytes)).toThrow(FetchFailed);
  });
});

describe("the zip's central directory, used whole (Codex)", () => {
  it("refuses a count that leaves entries out, which bsdtar would still unpack", () => {
    const bytes = zip([
      { name: "p/a", size: 10 },
      { name: "p/b", size: 4000 },
    ]);
    bytes.writeUInt16LE(1, bytes.length - 22 + 10);
    bytes.writeUInt16LE(1, bytes.length - 22 + 8);
    expect(() => zipUnpackedSize(bytes)).toThrow(/could not be read/);
  });

  it("refuses a directory that does not end where the end record begins", () => {
    const bytes = zip([{ name: "p/a", size: 10 }]);
    bytes.writeUInt32LE(bytes.readUInt32LE(bytes.length - 22 + 12) + 1, bytes.length - 22 + 12);
    expect(() => zipUnpackedSize(bytes)).toThrow(/could not be read/);
  });
});

describe("the list of processes (Codex)", () => {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

  it("is read from UTF-8 in base64, so paths with accents or Chinese stay whole", () => {
    const path = "C:\\Users\\José\\笔记\\versions\\1\\libexec\\node.exe";
    expect(decodeProcessList(`${b64(path)}\r\n${b64("x y")}\r\n`)).toBe(`${path}\nx y`);
  });

  it("counts an empty or unreadable answer as unknown, so nothing is removed on it", () => {
    expect(decodeProcessList(null)).toBeNull();
    expect(decodeProcessList("")).toBeNull();
    expect(decodeProcessList("  \r\n")).toBeNull();
    expect(decodeProcessList("C:\\Users\\Jos? \\node.exe")).toBeNull();
  });
});

describe("the login keeper, on a program through `current`", () => {
  const through = "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom\\current\\libexec\\node.exe";
  const keeper = (program: string[]) =>
    keeperScript({ name: "n", program, env: {}, log: "l", definition: "d" });

  it("looks up the version in current.txt at each start, and checks its name", () => {
    const text = keeper([
      through,
      "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom\\current\\lib\\main.js",
      "serve",
    ]);
    expect(text).toContain(
      'Const POINTER = "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom\\current.txt"',
    );
    expect(text).toContain(
      'Const VERSIONS = "C:\\Users\\a\\AppData\\Local\\Programs\\Pompom\\versions\\"',
    );
    expect(text).toContain('re.Pattern = "^[0-9A-Za-z][0-9A-Za-z.-]*$"');
    expect(text).toContain("sh.Run(Through(line, TrialDir(), True), 0, True)");
    expect(text).toContain("fso.FileExists(Through(program, VersionDir(), False))");
  });

  it("changes the command line by the folders written with their % kept, so a % in the install path works (Codex)", () => {
    const text = keeper([
      "C:\\Users\\a%b\\Programs\\Pompom\\current\\libexec\\node.exe",
      "C:\\Users\\a%b\\Programs\\Pompom\\current\\lib\\main.js",
    ]);
    expect(text).toContain("Through = Replace(text, Kept(STABLE), Kept(dir), 1, 2, 1)");
    expect(text).toContain('Kept = Replace(text, "%", "%POMPOM_PERCENT%")');
    expect(text).toContain("Through(line, TrialDir(), True)");
    // The line really holds the escaped path, which an unescaped STABLE would not find.
    expect(text).toContain("a%POMPOM_PERCENT%b");
  });

  it("leaves any other program as it is", () => {
    const text = keeper(["C:\\Program Files\\nodejs\\node.exe", "x.js"]);
    expect(text).not.toContain("POINTER");
    expect(text).toContain("sh.Run(line, 0, True)");
    expect(text).toContain("fso.FileExists(program)");
  });
});
