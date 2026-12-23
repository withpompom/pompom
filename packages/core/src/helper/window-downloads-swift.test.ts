// The window's downloads (3.7): names, place and marks, with files only under this test's temporary
// folder. Built once on a Mac with Apple's command-line tools; no app, registry command or web view
// is started.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const canBuild = process.platform === "darwin" && existsSync("/usr/bin/swiftc");
const OPEN = join(import.meta.dirname, "../../../../apps/open");
const DRIVER = String.raw`
let args = CommandLine.arguments
let input = FileHandle.standardInput.readDataToEndOfFile()
let fields = try JSONSerialization.jsonObject(with: input) as! [String: Any]
var answer: Any
switch args[1] {
case "name":
  answer = downloadName(suggested: fields["name"] as! String)
case "unique":
  let taken = Set(fields["taken"] as! [String])
  var asked: [String] = []
  let name = uniqueName(fields["name"] as! String) {
    asked.append($0)
    return taken.contains($0)
  }
  answer = ["name": name, "asked": asked]
case "provenance":
  answer = provenanceAddress(URL(string: fields["url"] as! String)!)
case "destination":
  do {
    let url = try downloadDestination(
      suggested: fields["name"] as! String,
      directory: URL(fileURLWithPath: fields["directory"] as! String, isDirectory: true))
    answer = ["path": url.path]
  } catch { answer = ["error": true] }
case "marks":
  let file = URL(fileURLWithPath: fields["path"] as! String)
  do {
    try markDownload(file, source: URL(string: fields["url"] as! String)!)
    let values = try file.resourceValues(forKeys: [.quarantinePropertiesKey])
    let q = values.quarantineProperties ?? [:]
    answer = [
      "agent": q[kLSQuarantineAgentNameKey as String] as? String ?? "",
      "type": q[kLSQuarantineTypeKey as String] as? String ?? "",
      "data": (q[kLSQuarantineDataURLKey as String] as? URL)?.absoluteString ?? "",
      "origin": (q[kLSQuarantineOriginURLKey as String] as? URL)?.absoluteString ?? "",
    ]
  } catch { answer = ["error": true] }
case "remove":
  let file = URL(fileURLWithPath: fields["path"] as! String)
  answer = ["gone": unmarkedDownloadRemoved(file)]
default:
  fatalError("Unknown test case")
}
let output = try JSONSerialization.data(withJSONObject: answer, options: [.fragmentsAllowed])
FileHandle.standardOutput.write(output)
`;

let dir: string;
let program: string;
beforeAll(() => {
  if (!canBuild) return;
  dir = mkdtempSync(join(tmpdir(), "pompom-window-downloads-swift-"));
  const main = readFileSync(join(OPEN, "main.swift"), "utf8");
  const from = main.indexOf("// MARK: - Download files");
  const to = main.indexOf("// MARK: - End download files");
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  const source = join(dir, "main.swift");
  writeFileSync(
    source,
    "import AppKit\nimport CoreServices\nimport Darwin\nimport Foundation\nimport WebKit\n" +
      main.slice(from, to) +
      DRIVER,
  );
  program = join(dir, "driver");
  execFileSync(
    "/usr/bin/swiftc",
    [
      "-O",
      "-module-cache-path",
      join(dir, "modules"),
      "-o",
      program,
      source,
      join(OPEN, "rules.swift"),
    ],
    { stdio: "pipe" },
  );
}, 300_000);
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function run(kind: string, fields: Record<string, unknown>) {
  return JSON.parse(
    execFileSync(program, [kind], { input: JSON.stringify(fields), encoding: "utf8" }),
  );
}

describe.skipIf(!canBuild)("the window's download names (3.7)", () => {
  test.each([
    ["notes.md", "notes.md"],
    ["/outside/folder/notes.md", "notes.md"],
    ["../../notes.md", "notes.md"],
    [String.raw`C:\outside\folder\notes.md`, "notes.md"],
    [String.raw`../outside\folder/notes.md`, "notes.md"],
    ["..", "Download"],
    ["folder/..", "Download"],
    ["one..two.md", "onetwo.md"],
    ["a\0b\u0001c\n\t\u007f\u0085.md", "abc.md"],
    ["\u202esecret.md", "secret.md"],
    [".zshrc", "zshrc"],
    ["...hidden.md", "hidden.md"],
    ["....", "Download"],
    ["\0\n\t", "Download"],
    ["", "Download"],
    ["folder/", "Download"],
    ["中文笔记.md", "中文笔记.md"],
    ["我的 notes 你好.txt", "我的 notes 你好.txt"],
    ["a".repeat(300), "a".repeat(255)],
    [`${"a".repeat(300)}.md`, `${"a".repeat(252)}.md`],
    [`${"a".repeat(300)}.tar.gz`, `${"a".repeat(248)}.tar.gz`],
    ["中".repeat(100), "中".repeat(85)],
    [`${"中".repeat(100)}.md`, `${"中".repeat(84)}.md`],
    [`a.${"x".repeat(300)}`, `a.${"x".repeat(253)}`],
  ])("cleans %j to its last, visible component", (name, expected) => {
    const actual = run("name", { name });
    expect(actual).toBe(expected);
    expect(Buffer.byteLength(actual)).toBeLessThanOrEqual(255);
    expect(run("name", { name: actual })).toBe(actual);
  });

  test.each<[string, string[]]>([
    ["name.md", ["name.md", "name 2.md", "name 3.md"]],
    ["name", ["name", "name 2", "name 3"]],
    ["archive.tar.gz", ["archive.tar.gz", "archive 2.tar.gz", "archive 3.tar.gz"]],
    ["archive.tar.bz2", ["archive.tar.bz2", "archive 2.tar.bz2", "archive 3.tar.bz2"]],
    ["archive.tar.xz", ["archive.tar.xz", "archive 2.tar.xz", "archive 3.tar.xz"]],
    ["archive.TAR.ZST", ["archive.TAR.ZST", "archive 2.TAR.ZST", "archive 3.TAR.ZST"]],
    ["my.notes.md", ["my.notes.md", "my.notes 2.md", "my.notes 3.md"]],
    ["中文.md", ["中文.md", "中文 2.md", "中文 3.md"]],
  ])("numbers %s before its extension", (name, sequence) => {
    for (let i = 0; i < sequence.length; i++) {
      const result = run("unique", { name, taken: sequence.slice(0, i) });
      expect(result).toEqual({ name: sequence[i], asked: sequence.slice(0, i + 1) });
    }
  });

  test("shortens an overlong extension only as needed to fit its collision number", () => {
    const name = `a.${"x".repeat(253)}`;
    expect(run("unique", { name, taken: [name] })).toEqual({
      name: `a 2.${"x".repeat(251)}`,
      asked: [name, `a 2.${"x".repeat(251)}`],
    });
  });

  test("leaves room for the number, including its tenth candidate, in a full-length name", () => {
    for (const [stem, extension] of [
      ["a", ""],
      ["a", ".md"],
      ["中", ".tar.gz"],
    ]) {
      const name = run("name", { name: stem.repeat(300) + extension });
      const taken: string[] = [];
      for (let n = 1; n <= 10; n++) {
        const result = run("unique", { name, taken });
        expect(Buffer.byteLength(result.name)).toBeLessThanOrEqual(255);
        const suffix = (n === 1 ? "" : ` ${n}`) + extension;
        expect(result.name.endsWith(suffix)).toBe(true);
        const base = suffix ? result.name.slice(0, -suffix.length) : result.name;
        expect(base).toMatch(new RegExp(`^${stem}+$`));
        expect(result.asked).toEqual([...taken, result.name]);
        taken.push(result.name);
      }
    }
  });
});

describe.skipIf(!canBuild)("download provenance and saved files (3.7)", () => {
  test.each([
    [
      "https://pompom.localhost:4747/file/one?k=secret#part",
      "https://pompom.localhost:4747/file/one",
    ],
    [
      "https://user:password@pompom.localhost:4747/file/one?k=secret#part",
      "https://pompom.localhost:4747/file/one",
    ],
    ["https://user@pompom.localhost:4747/a%20b", "https://pompom.localhost:4747/a%20b"],
    ["https://pompom.localhost:4747/file/one", "https://pompom.localhost:4747/file/one"],
    ["https://pompom.localhost:4747/?k=secret", "https://pompom.localhost:4747/"],
  ])("removes credentials, query and fragment from %s", (url, expected) => {
    expect(run("provenance", { url })).toBe(expected);
  });

  test("chooses only a cleaned, unused name in the folder passed in, counting directories and links", () => {
    const directory = join(dir, "downloads");
    mkdirSync(directory);
    writeFileSync(join(directory, "notes.md"), "keep these bytes");
    mkdirSync(join(directory, "notes 2.md"));
    symlinkSync(join(dir, "missing-target"), join(directory, "notes 3.md"));
    expect(run("destination", { directory, name: String.raw`../../outside\.notes.md` })).toEqual({
      path: join(directory, "notes 4.md"),
    });
    expect(readFileSync(join(directory, "notes.md"), "utf8")).toBe("keep these bytes");
    expect(existsSync(join(directory, "notes 4.md"))).toBe(false);
  });

  test("refuses a missing destination folder or a file in its place", () => {
    for (const directory of [join(dir, "absent"), program]) {
      expect(run("destination", { directory, name: "note.md" })).toEqual({ error: true });
    }
  });

  test("marks a saved file with quarantine and a binary where-froms plist, without its key", () => {
    const path = join(dir, "marked.md");
    writeFileSync(path, "saved words");
    const url = "https://user:password@pompom.localhost:4747/file/one?k=secret#private";
    const address = "https://pompom.localhost:4747/file/one";
    const marked = run("marks", { path, url });
    expect(marked).toMatchObject({ agent: "Pompom", type: "LSQuarantineTypeWebDownload" });
    // The data and origin addresses are kept by Launch Services in its own events store, written
    // after the call returns, so a fresh read may not see them yet: when it does, they are the
    // stripped address, never the key.
    for (const kept of [marked.data, marked.origin]) expect(["", address]).toContain(kept);
    const quarantine = execFileSync("/usr/bin/xattr", ["-p", "com.apple.quarantine", path], {
      encoding: "utf8",
    });
    // flags;time;agent;event: macOS may leave the agent field empty for a program outside an app
    // bundle (this driver), so the agent is checked through the properties above.
    expect(quarantine).toMatch(/^[0-9a-f]+;[0-9a-f]+;(Pompom)?;[0-9A-F-]+/i);
    expect(Number.parseInt(quarantine.split(";")[0], 16)).not.toBe(0);
    // Read as hex (-px): plain -p prints binary values with a newline after them.
    const hex = execFileSync(
      "/usr/bin/xattr",
      ["-px", "com.apple.metadata:kMDItemWhereFroms", path],
      {
        encoding: "utf8",
      },
    );
    const where = Buffer.from(hex.replace(/\s/g, ""), "hex");
    expect(where.subarray(0, 8).toString()).toBe("bplist00");
    const plist = join(dir, "where-froms.plist");
    writeFileSync(plist, where);
    expect(
      JSON.parse(
        execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist], {
          encoding: "utf8",
        }),
      ),
    ).toEqual([address]);
    const attributes = execFileSync("/usr/bin/xattr", [path], { encoding: "utf8" })
      .trim()
      .split("\n");
    for (const attribute of attributes) {
      const value = execFileSync("/usr/bin/xattr", ["-p", attribute, path]).toString();
      for (const secret of ["k=", "secret", "password", "private", "user@"])
        expect(value).not.toContain(secret);
    }
    expect(readFileSync(path, "utf8")).toBe("saved words");
  });

  test("reports a marking failure instead of claiming a missing file was marked", () => {
    expect(
      run("marks", {
        path: join(dir, "not-written.md"),
        url: "https://pompom.localhost:4747/file/one?k=secret",
      }),
    ).toEqual({ error: true });
  });
});

// Codex xhigh, finding 6: a file that could not be marked is removed, not left unmarked.
describe.skipIf(!canBuild)("a download that could not be marked (3.7)", () => {
  test("is removed, and one already gone counts as gone", () => {
    const folder = join(dir, "unmarked");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "payload.md");
    writeFileSync(file, "words");
    expect(run("remove", { path: file })).toEqual({ gone: true });
    expect(existsSync(file)).toBe(false);
    expect(run("remove", { path: file })).toEqual({ gone: true });
  });

  test("one that cannot be removed is said not gone, and made unreadable (Codex recheck, 6)", () => {
    const folder = join(dir, "kept");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "payload.md");
    writeFileSync(file, "words");
    chmodSync(folder, 0o555);
    try {
      expect(run("remove", { path: file })).toEqual({ gone: false });
      expect(statSync(file).mode & 0o777).toBe(0);
    } finally {
      chmodSync(folder, 0o755);
      chmodSync(file, 0o644);
    }
  });

  test("the window removes it when marking fails", () => {
    const main = readFileSync(join(OPEN, "main.swift"), "utf8");
    const finished = main.slice(main.indexOf("  func downloadDidFinish(_ download: WKDownload) {"));
    const body = finished.slice(0, finished.indexOf("\n  }\n"));
    const caught = body.slice(body.indexOf("} catch {"));
    expect(caught).toContain("unmarkedDownloadRemoved(destination)");
    expect(caught.indexOf("unmarkedDownloadRemoved")).toBeLessThan(
      caught.indexOf("finish(.failure"),
    );
  });
});
