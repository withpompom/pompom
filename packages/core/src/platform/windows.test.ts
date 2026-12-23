// The Windows side with stand-ins for PowerShell, reg.exe and the keyring module: Windows' own
// programs are never run here, and on this Mac they do not exist. What only Windows can confirm is
// listed in docs/windows-build.md.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CREDENTIALS_WORDS,
  CredentialManager,
  credentialBackend,
  MOST_BYTES,
} from "../secrets/credential-manager.ts";
import { KeyringError, NoSecretsStore, type SecretBackend } from "../secrets/secret-service.ts";
import { listsOpen } from "./private.ts";
import {
  ACL_BATCH,
  type Acl,
  aclReadOptions,
  aclsSettled,
  aclWho,
  CHOOSE_SCRIPT,
  chainOf,
  chooseMarkdownWindows,
  chooseWindows,
  ERROR_SCRIPT,
  findGitForWindows,
  GIT_INSTALL,
  gitDirs,
  gitEnv,
  NO_DIALOG,
  notifyWindows,
  parseRegValue,
  readAccessLists,
  showErrorWindows,
  TOAST_SCRIPT,
  useAclAnswer,
  useStandIns,
  windows,
  windowsAllowed,
  windowsFilter,
} from "./windows.ts";
import {
  powershell,
  powershellAnswer,
  powershellArgs,
  powershellEnv,
  powershellInput,
  powershellLineArgs,
  powershellPath,
  ranOutOfTime,
  windowsArg,
  windowsCommandLine,
  windowsDir,
} from "./windows-programs.ts";

let dir: string;
let bin: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-windows-"));
  bin = join(dir, "bin");
  mkdirSync(bin);
});
afterEach(() => {
  useStandIns({});
  rmSync(dir, { recursive: true, force: true });
});

/**
 * The stand-in PowerShell is a shell script, which Windows cannot run (Windows CI 41837708052:
 * spawn ENOENT); Windows itself runs the real PowerShell in the by-hand passes on the Windows 11 test machine.
 */
const standInsRun = process.platform !== "win32";

/**
 * A stand-in PowerShell: keeps each argument on its own line and its input, and answers with
 * `answer` as a script would (base64 of UTF-8 JSON), ending with `code`.
 */
function standInPowerShell(answer: unknown, code = 0): string {
  const file = join(bin, "powershell");
  const out = join(dir, "answer");
  writeFileSync(out, powershellInput(answer));
  writeFileSync(
    file,
    `#!/bin/sh\n: > "${dir}/args"\nfor a in "$@"; do printf '%s\\n' "$a" >> "${dir}/args"; done\ncat > "${dir}/input"\ncat "${out}"\nexit ${code}\n`,
  );
  chmodSync(file, 0o755);
  return file;
}
const argsGiven = () => readFileSync(join(dir, "args"), "utf8").split("\n").slice(0, -1);
const inputGiven = () =>
  JSON.parse(Buffer.from(readFileSync(join(dir, "input"), "utf8"), "base64").toString("utf8"));
const scriptGiven = () => {
  const a = argsGiven();
  return Buffer.from(a[a.indexOf("-EncodedCommand") + 1] as string, "base64").toString("utf16le");
};

const odd = '-- Buy milk; $(touch /tmp/x) "quoted" `id` %PATH% ^& <b>bold</b> 中文 é';

describe.skipIf(!standInsRun)("PowerShell, driven safely", () => {
  it("runs a fixed script encoded, with the data on its input and the answer as base64 JSON", async () => {
    const program = standInPowerShell({ path: "C:\\Notes 中文" });
    const r = await powershell("Out-Pompom $data", { said: odd }, { program });
    expect(r).toEqual({ answer: { path: "C:\\Notes 中文" }, code: 0 });
    expect(inputGiven()).toEqual({ said: odd });
    // Nothing of the data is on the command line, only the fixed script.
    expect(argsGiven().join(" ")).not.toContain("milk");
    expect(argsGiven().slice(0, 6)).toEqual([
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
    ]);
    expect(scriptGiven()).toContain("Out-Pompom $data");
    expect(scriptGiven()).toContain("[Convert]::FromBase64String");
  });

  it("asks for a single-threaded apartment for dialogs, and says when it could not run", async () => {
    expect(powershellArgs("x", { sta: true })).toContain("-STA");
    expect(powershellArgs("x")).not.toContain("-STA");
    await expect(powershell("x", null, { program: join(dir, "not-there") })).rejects.toThrow(
      "PowerShell could not be run.",
    );
    const missing = await powershell("x", null, { program: join(dir, "not-there") }).catch(
      (e) => e,
    );
    expect(ranOutOfTime(missing)).toBe(false);
    const slow = join(bin, "slow-powershell");
    writeFileSync(slow, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(slow, 0o755);
    const late = await powershell("x", null, { program: slow, timeoutMs: 200 }).catch((e) => e);
    expect(ranOutOfTime(late)).toBe(true);
    const failing = standInPowerShell(null, 3);
    expect((await powershell("x", null, { program: failing })).code).toBe(3);
    expect(powershellAnswer("")).toBeNull();
  });

  it("never runs the system's own PowerShell under the test runner", async () => {
    await expect(powershell("x", null)).rejects.toThrow(/never the system's/);
  });

  it("finds Windows' own programs in the Windows folder, never through a variable that points elsewhere", () => {
    expect(windowsDir({ SystemRoot: "D:\\Windows" })).toBe("D:\\Windows");
    expect(windowsDir({ SystemRoot: "C:\\Users\\a\\evil" })).toBe("C:\\Windows");
    expect(windowsDir({})).toBe("C:\\Windows");
    expect(windows.reveal("C:\\Notes\\a.md", false)).toEqual([
      "C:\\Windows\\explorer.exe",
      ["/select,", "C:\\Notes\\a.md"],
    ]);
  });
});

describe("every script of the prelude's", () => {
  it("imports the system's modules by their paths before a script names any command of theirs", () => {
    const a = powershellArgs("Get-Acl -LiteralPath $data");
    const script = Buffer.from(a.at(-1) as string, "base64").toString("utf16le");
    const imported = script.indexOf(
      'Import-Module "$PSHOME\\Modules\\Microsoft.PowerShell.$m\\Microsoft.PowerShell.$m.psd1"',
    );
    expect(script).toContain("foreach ($m in 'Management', 'Utility', 'Security')");
    expect(imported).toBeGreaterThan(-1);
    for (const command of ["ConvertFrom-Json", "Get-Acl"])
      expect(script.indexOf(command, imported)).toBeGreaterThan(imported);
    expect(script.slice(0, imported)).not.toContain("ConvertFrom-Json");
  });
});

// Windows PowerShell 5.1 itself, where it runs: its ConvertTo-Json gives no text for $null, so a
// script answering "none" failed until Out-Pompom wrote null itself (c-start-wait, the Windows Server test machine, 18 Nov).
describe.runIf(process.platform === "win32")("Windows PowerShell's own answers", () => {
  it("are read back as given, nothing included", async () => {
    const program = powershellPath();
    for (const v of [null, 0, 5, false, "中文 é", [], [1], { a: [1] }])
      expect(await powershell("Out-Pompom $data.v", { v }, { program })).toEqual({
        answer: v,
        code: 0,
      });
  }, 60_000);

  // Asked before the script names any command of theirs: for Management and Security only the import
  // can have loaded them (the prelude itself reads JSON, which would load Utility).
  it("has the system's modules loaded before a script names a command", async () => {
    const script = "Out-Pompom @((Get-Module).Name)";
    const r = await powershell(script, null, { program: powershellPath() });
    for (const m of ["Management", "Utility", "Security"])
      expect(r.answer).toContain(`Microsoft.PowerShell.${m}`);
  }, 60_000);

  // Found through the module path instead, a module earlier in it answers in the system's place: the
  // same search that took half a minute on a computer with many of them (17 December 2026). The path
  // is set inside the script, so it holds wherever Windows keeps this account's Documents.
  it("never takes a command of the system's from a module earlier in the module path", async () => {
    const modules = join(dir, "modules");
    mkdirSync(join(modules, "PompomFake"), { recursive: true });
    writeFileSync(
      join(modules, "PompomFake", "PompomFake.psm1"),
      "function Get-Acl { 'not the system''s' }\r\n",
    );
    const first = `$env:PSModulePath = '${modules.replaceAll("'", "''")};' + $env:PSModulePath\n`;
    // The control: with no prelude, the search does find that module. Without this the test could
    // pass while PowerShell never saw it.
    const plain = execFileSync(
      powershellPath(),
      powershellLineArgs(`${first}[Console]::Out.Write((Get-Command Get-Acl).ModuleName)`),
      { env: powershellEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    expect(plain).toBe("PompomFake");
    const script = `${first}Out-Pompom (Get-Command Get-Acl).ModuleName`;
    expect((await powershell(script, null, { program: powershellPath() })).answer).toBe(
      "Microsoft.PowerShell.Security",
    );
  }, 60_000);
});

describe("one argument on a Windows command line", () => {
  it("is read back whole by a program built with Microsoft's C runtime", () => {
    expect(windowsArg("plain")).toBe("plain");
    expect(windowsArg("")).toBe('""');
    expect(windowsArg("C:\\My Notes")).toBe('"C:\\My Notes"');
    // Backslashes before the closing quote, and before a quote, are doubled.
    expect(windowsArg("C:\\My Notes\\")).toBe('"C:\\My Notes\\\\"');
    expect(windowsArg('a "b"')).toBe('"a \\"b\\""');
    expect(windowsArg('a\\"b')).toBe('"a\\\\\\"b"');
    // % and ^ are nothing to the C runtime: no cmd.exe reads this line.
    expect(windowsArg("100%^&")).toBe("100%^&");
    expect(() => windowsArg("a\nb")).toThrow(/line break/);
    expect(windowsCommandLine(["C:\\Program Files\\x.exe", "--vault", "C:\\笔记 & 100%"])).toBe(
      '"C:\\Program Files\\x.exe" --vault "C:\\笔记 & 100%"',
    );
  });
});

describe.skipIf(!standInsRun)("notifications on Windows", () => {
  it("are a toast whose title and text go on PowerShell's input, as text nodes, never as XML or a command", async () => {
    useStandIns({ powershell: standInPowerShell(true) });
    await notifyWindows("--title?", odd);
    expect(inputGiven()).toEqual({ title: "--title?", body: odd });
    expect(argsGiven().join("\n")).not.toContain("milk");
    expect(TOAST_SCRIPT).toContain("CreateTextNode([string]$data.title)");
    expect(TOAST_SCRIPT).toContain("CreateTextNode([string]$data.body)");
    // The toast's XML is fixed text: nothing of the data is put into it as markup.
    expect(TOAST_SCRIPT).not.toMatch(/LoadXml\([^)]*\$data/);
  });

  it("say when one could not be shown", async () => {
    useStandIns({ powershell: standInPowerShell(null, 1) });
    await expect(notifyWindows("t", "b")).rejects.toThrow("The notification could not be shown.");
  });
});

describe.skipIf(!standInsRun)("choosing a notebook on Windows", () => {
  it("asks the system's dialog with the prompt as data, and gives the path chosen whole", async () => {
    useStandIns({ powershell: standInPowerShell("C:\\Users\\a\\Obsidian 笔记\\") });
    expect(await chooseWindows({ kind: "folder", prompt: odd }, {})).toBe(
      "C:\\Users\\a\\Obsidian 笔记",
    );
    expect(inputGiven()).toEqual({
      kind: "folder",
      prompt: odd,
      filter: "Zip files (*.zip)|*.zip",
    });
    expect(argsGiven()).toContain("-STA");
    expect(CHOOSE_SCRIPT).toContain("FolderBrowserDialog");
    expect(CHOOSE_SCRIPT).toContain("$d.Filter = [string]$data.filter");
    expect(
      windowsFilter({
        kind: "file",
        prompt: "p",
        label: "Documents",
        extensions: ["html", "epub"],
      }),
    ).toBe("Documents (*.html;*.epub)|*.html;*.epub");
  });

  it("keeps a drive's own folder as it is, and gives nothing when the user cancels", async () => {
    useStandIns({ powershell: standInPowerShell("D:\\") });
    expect(await chooseWindows({ kind: "folder", prompt: "p" }, {})).toBe("D:\\");
    useStandIns({ powershell: standInPowerShell(null) });
    expect(await chooseWindows({ kind: "zip", prompt: "p" }, {})).toBeNull();
  });

  it("says to give the path instead over SSH", async () => {
    useStandIns({ powershell: standInPowerShell("C:\\x") });
    await expect(
      chooseWindows({ kind: "folder", prompt: "p" }, { SSH_CONNECTION: "x" }),
    ).rejects.toThrow(NO_DIALOG);
  });
});

describe("Git for Windows", () => {
  const out = `
HKEY_LOCAL_MACHINE\\SOFTWARE\\GitForWindows
    CurrentVersion    REG_SZ    2.47.1
    InstallPath    REG_SZ    D:\\Tools\\Git
    LibexecPath    REG_SZ    D:\\Tools\\Git\\mingw64\\libexec\\git-core
`;

  it("reads where its installer put it", () => {
    expect(parseRegValue(out, "InstallPath")).toBe("D:\\Tools\\Git");
    expect(parseRegValue(out, "Nothing")).toBeNull();
    expect(parseRegValue(out.replace(/\n/g, "\r\n"), "CurrentVersion")).toBe("2.47.1");
  });

  it("is found by its registry entry first, then its usual folders, never from the PATH", () => {
    const there = new Set(["D:\\Tools\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\cmd\\git.exe"]);
    const exists = (p: string) => there.has(p);
    const reg = (key: string) => (key.startsWith("HKLM") ? "D:\\Tools\\Git" : null);
    expect(findGitForWindows({ reg, exists })).toBe("D:\\Tools\\Git\\cmd\\git.exe");
    // An entry naming a folder without git, or not a full path, is passed over.
    expect(findGitForWindows({ reg: () => "Tools\\Git", exists })).toBe(
      "C:\\Program Files\\Git\\cmd\\git.exe",
    );
    expect(findGitForWindows({ exists: () => false })).toBeNull();
    expect(gitDirs("C:\\Users\\a")).toEqual([
      "C:\\Program Files\\Git",
      "C:\\Users\\a\\AppData\\Local\\Programs\\Git",
    ]);
  });

  it("says the one command that installs it, and runs with Windows' folder and its own on the PATH", () => {
    useStandIns({ reg: join(dir, "no-reg"), gitDirs: [join(dir, "none")] });
    expect(() => windows.git.program()).toThrow(GIT_INSTALL);
    expect(windows.git.install).toBe("winget install --id Git.Git -e --source winget");
    const env = gitEnv("C:\\Program Files\\Git\\cmd\\git.exe", { SystemRoot: "C:\\Windows" });
    expect(env.SystemRoot).toBe("C:\\Windows");
    expect(env.PATH).toBe(
      "C:\\Program Files\\Git\\cmd;C:\\Program Files\\Git\\mingw64\\bin;C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32",
    );
  });

  it("never runs the system's own reg.exe under the test runner", () => {
    // No folders given: the registry is asked, and reg.exe is refused under the test runner.
    useStandIns({});
    expect(() => windows.git.program()).toThrow(/never the system's/);
  });
});

describe("access lists on Windows", () => {
  const me = "S-1-5-21-1-2-3-1001";
  const other = "S-1-5-21-1-2-3-1002";
  const FULL = 0x1f01ff;
  const READ = 0x1200a9;
  const acl = (owner: string, rules: Acl["rules"]): Acl => ({ owner, rules });

  it("lets nobody else into Pompom's own folders", () => {
    // LOCALAPPDATA as Windows makes it: you, the system and administrators.
    const own = acl(me, [
      [me, "Allow", FULL, 0],
      ["S-1-5-18", "Allow", FULL, 0],
      ["S-1-5-32-544", "Allow", FULL, 0],
    ]);
    expect(aclWho(own, me, false)).toBeNull();
    expect(aclWho(acl(me, [["S-1-1-0", "Allow", READ, 0]]), me, false)).toBe("everyone (Everyone)");
    // Denying gives nothing; an entry for nothing made later and not for the folder is nothing.
    expect(aclWho(acl(me, [[other, "Allow", FULL, 2, 0]]), me, false)).toBeNull();
    expect(aclWho(acl(me, [[other, "Deny", FULL, 0]]), me, false)).toBeNull();
    // Never a SID: words a person knows.
    expect(aclWho(acl(other, []), me, false)).toBe("its owner, another account on this computer");
  });

  it("lets in an app package's entry, which never lets in another person (a friend's AppData, 30 October 2026)", () => {
    // AppData as the friend's Windows 11 had it: a capability SID with full control, inherited.
    const capability =
      "S-1-15-3-1024-1065365936-1281604716-3511738428-1654721687-432734479-3232135806-4053264122";
    const allPackages = "S-1-15-2-1";
    const appData = acl(me, [
      [me, "Allow", FULL, 0, 3],
      ["S-1-5-18", "Allow", FULL, 0, 3],
      [capability, "Allow", FULL, 0, 3],
      [allPackages, "Allow", READ, 0, 3],
    ]);
    expect(aclWho(appData, me, false)).toBeNull();
    expect(aclWho(appData, me, true)).toBeNull();
    // Another person beside it is still found, and so is an owner that is an app package.
    expect(
      aclWho(
        acl(me, [
          [capability, "Allow", FULL, 0],
          [other, "Allow", FULL, 0],
        ]),
        me,
        true,
      ),
    ).toBe("another account on this computer");
    expect(aclWho(acl(capability, []), me, false)).toBe(
      "its owner, another account on this computer",
    );
    // Only the package and capability kinds: S-1-15-1 and S-1-15-30 are not them.
    expect(aclWho(acl(me, [["S-1-15-30-1", "Allow", FULL, 0]]), me, true)).toBe(
      "another account on this computer",
    );
  });

  it("counts what files and folders made inside later would take, in Pompom's own folders", () => {
    // Everyone may read "files only": the folder itself is closed, but the next key written in it
    // would be open (object inherit 1, inherit only 2).
    expect(aclWho(acl(me, [["S-1-1-0", "Allow", READ, 2, 1]]), me, false)).toBe(
      "everyone (Everyone)",
    );
    // Another account may change "subfolders only".
    expect(aclWho(acl(me, [[other, "Allow", FULL, 2, 2]]), me, false)).toBe(
      "another account on this computer",
    );
    // CREATOR OWNER is whoever makes something there: Pompom, in its own folders.
    expect(aclWho(acl(me, [["S-1-3-0", "Allow", FULL, 2, 3]]), me, false)).toBeNull();
    // For the folders above, what they pass on later is not theirs: their own list is read.
    expect(aclWho(acl(me, [["S-1-1-0", "Allow", FULL, 2, 3]]), me, true)).toBeNull();
  });

  it("refuses a folder above them that others can change, but not one they can only add to", () => {
    // C:\ as Windows 11 makes it: Users may add folders and Authenticated Users' Modify is only for
    // what is made inside; neither can replace C:\Users.
    const root = acl("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464", [
      ["S-1-5-32-544", "Allow", FULL, 0],
      ["S-1-5-18", "Allow", FULL, 0],
      ["S-1-5-32-545", "Allow", READ, 0],
      ["S-1-5-32-545", "Allow", 0x4, 0],
      ["S-1-5-32-545", "Allow", 0x2, 2],
      ["S-1-5-11", "Allow", 0x1301bf, 2],
      ["S-1-5-11", "Allow", 0x4 | 0x100000, 0],
    ]);
    expect(aclWho(root, me, true)).toBeNull();
    // A home shared to read changes nothing either.
    expect(aclWho(acl(me, [["S-1-1-0", "Allow", READ, 0]]), me, true)).toBeNull();
    // Deleting what is in it, changing its access, or everything, by anyone else: refused.
    expect(aclWho(acl(me, [["S-1-5-11", "Allow", 0x40, 0]]), me, true)).toBe(
      "every account that can sign in (Authenticated Users)",
    );
    expect(aclWho(acl(me, [[other, "Allow", 0x40000, 0]]), me, true)).toBe(
      "another account on this computer",
    );
    expect(aclWho(acl(me, [["S-1-1-0", "Allow", 0x10000000, 0]]), me, true)).toBe(
      "everyone (Everyone)",
    );
    expect(aclWho(acl(me, [["S-1-1-0", "Allow", FULL, 0]]), me, true)).toBe("everyone (Everyone)");
  });

  it.skipIf(!standInsRun)(
    "reads a folder's list with those above it in one call, waited for only the first time",
    async () => {
      const folder = join(dir, "Pompom");
      mkdirSync(folder);
      const lists = (rules: Acl["rules"]) =>
        chainOf(folder).map((path) => ({ path, owner: me, rules }));
      useStandIns({ powershell: standInPowerShell({ me, acls: lists([[me, "Allow", FULL, 0]]) }) });
      expect(windowsAllowed(folder, false)).toBeNull();
      expect(inputGiven().paths.length).toBeGreaterThan(1);
      rmSync(join(dir, "input"));
      // Unchanged: not read again.
      expect(windowsAllowed(folder, true)).toBeNull();
      expect(() => readFileSync(join(dir, "input"))).toThrow();
    },
  );

  it.skipIf(!standInsRun)(
    "reads a changed folder's list again in the background, never waiting for it",
    async () => {
      const folder = join(dir, "Pompom");
      mkdirSync(folder);
      const answer = (rules: Acl["rules"]) =>
        standInPowerShell({
          me,
          acls: chainOf(folder).map((path) => ({ path, owner: me, rules })),
        });
      useStandIns({ powershell: answer([[me, "Allow", FULL, 0]]), rereadMs: 0 });
      expect(windowsAllowed(folder, false)).toBeNull();
      // Opened to everyone meanwhile: the folder changes (its change time moves).
      answer([["S-1-1-0", "Allow", READ, 0]]);
      await new Promise((r) => setTimeout(r, 20));
      writeFileSync(join(folder, "new"), "x");
      rmSync(join(dir, "input"));
      // The answer comes at once from what was kept; the list is read again apart from it...
      expect(windowsAllowed(folder, false)).toBeNull();
      await aclsSettled();
      expect(inputGiven().paths).toEqual([folder]);
      // ...and what it found counts from then on.
      expect(windowsAllowed(folder, false)).toBe("everyone (Everyone)");
    },
  );

  it.skipIf(!standInsRun)("reads many lists in one call, after which each answer is ready", () => {
    const files = Array.from({ length: 30 }, (_, i) => join(dir, `${i}.jpg`));
    for (const f of files) writeFileSync(f, "x");
    const rules = (f: string): Acl["rules"] =>
      f === files[7] ? [["S-1-1-0", "Allow", READ, 0]] : [[me, "Allow", FULL, 0]];
    const acls = files.map((path) => ({ path, owner: me, rules: rules(path) }));
    useStandIns({ powershell: standInPowerShell({ me, acls }) });
    readAccessLists(files);
    expect(inputGiven().paths).toEqual(files);
    rmSync(join(dir, "input"));
    // Each file's own list still decides, with no other call.
    for (const f of files)
      expect(windowsAllowed(f, false)).toBe(f === files[7] ? "everyone (Everyone)" : null);
    expect(() => readFileSync(join(dir, "input"))).toThrow();
  });

  it.skipIf(!standInsRun)("starts PowerShell once for each batch, one that fails or not", () => {
    const files = Array.from({ length: ACL_BATCH * 2 + 1 }, (_, i) => join(dir, `${i}.jpg`));
    for (const f of files) writeFileSync(f, "x");
    for (const code of [0, 1]) {
      const program = standInPowerShell({ me, acls: [] }, code);
      const calls = join(dir, `calls-${code}`);
      writeFileSync(
        program,
        readFileSync(program, "utf8").replace(
          "\nexit",
          `\ncat "${dir}/input" >> "${calls}"; echo >> "${calls}"\nexit`,
        ),
      );
      useStandIns({ powershell: program });
      readAccessLists(files);
      const given = readFileSync(calls, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(Buffer.from(l, "base64").toString("utf8")).paths as string[]);
      expect(given.map((p) => p.length)).toEqual([ACL_BATCH, ACL_BATCH, 1]);
      expect(given.flat()).toEqual(files);
    }
  });

  it.skipIf(!standInsRun)(
    "reads a list again when another file took the name before the first ask",
    () => {
      const file = join(dir, "records.db");
      writeFileSync(file, "x");
      const list = (rules: Acl["rules"]) => ({ me, acls: [{ path: file, owner: me, rules }] });
      useStandIns({ powershell: standInPowerShell(list([[me, "Allow", FULL, 0]])) });
      readAccessLists([file]);
      writeFileSync(`${file}.new`, "y");
      renameSync(`${file}.new`, file);
      standInPowerShell(list([["S-1-1-0", "Allow", READ, 0]]));
      expect(windowsAllowed(file, false)).toBe("everyone (Everyone)");
    },
  );

  it.skipIf(!standInsRun)(
    "keeps no list read in a batch that failed, could not be read, or whose file changed meanwhile",
    () => {
      const [gone, open, changed] = ["gone", "open", "changed"].map((n) => join(dir, n)) as [
        string,
        string,
        string,
      ];
      for (const f of [open, changed]) writeFileSync(f, "x");
      const mine: Acl["rules"] = [[me, "Allow", FULL, 0]];
      const program = standInPowerShell({
        me,
        acls: [
          { path: gone, owner: me, rules: mine },
          { path: open, error: true },
          { path: changed, owner: me, rules: mine },
        ],
      });
      // Another file takes the name while the lists are read.
      writeFileSync(
        program,
        readFileSync(program, "utf8").replace(
          "\nexit",
          `\nprintf y > "${changed}.new"; mv "${changed}.new" "${changed}"\nexit`,
        ),
      );
      useStandIns({ powershell: program });
      readAccessLists([gone, open, changed]);
      // So each is read on its own when asked, and that answer is the one used.
      const all = { owner: me, rules: [["S-1-1-0", "Allow", READ, 0]] as Acl["rules"] };
      writeFileSync(gone, "x");
      for (const f of [gone, open, changed]) {
        standInPowerShell({ me, acls: [{ path: f, ...all }] });
        expect(windowsAllowed(f, false), f).toBe("everyone (Everyone)");
      }

      const late = join(dir, "late");
      writeFileSync(late, "x");
      useStandIns({
        powershell: standInPowerShell({ me, acls: [{ path: late, owner: me, rules: mine }] }, 1),
      });
      readAccessLists([late]);
      standInPowerShell({ me, acls: [{ path: late, ...all }] });
      expect(windowsAllowed(late, false)).toBe("everyone (Everyone)");
    },
  );

  it.skipIf(!standInsRun)("counts a list that could not be read as open", async () => {
    const folder = join(dir, "Pompom");
    mkdirSync(folder);
    useStandIns({ powershell: standInPowerShell({ me, acls: [{ path: folder, error: true }] }) });
    expect(windowsAllowed(folder, false)).toMatch(/could not be read/);
    // Not kept: the next ask reads it afresh, so one miss does not refuse it from then on (a
    // friend's Windows 11, 5 November 2026: the graph's -wal stayed refused).
    standInPowerShell({ me, acls: [{ path: folder, owner: me, rules: [[me, "Allow", FULL, 0]] }] });
    expect(windowsAllowed(folder, false)).toBeNull();
  });
});

describe("folders above Pompom's on Windows", () => {
  it("are refused from the nearest one whose list lets others change it, or that cannot be looked at", () => {
    const deep = join(dir, "a", "b");
    mkdirSync(deep, { recursive: true });
    expect(listsOpen(deep, () => null)).toBeNull();
    expect(listsOpen(deep, (at) => (at === dir ? "Everyone" : null))).toBe(dir);
    expect(listsOpen(join(deep, "missing"), () => null)).toBe(join(deep, "missing"));
  });
});

describe("secrets on Windows", () => {
  function fakeStore(): SecretBackend & { items: Map<string, string> } {
    const items = new Map<string, string>();
    return {
      items,
      get: async (a) => items.get(a) ?? null,
      set: async (a, v) => {
        items.set(a, v);
      },
      delete: async (a) => items.delete(a),
    };
  }

  it("keep text and bytes unchanged, base64 as elsewhere, by plain names only", async () => {
    const backend = fakeStore();
    const s = new CredentialManager({ backend });
    await s.set("provider.anthropic", "sk-ant-é 中文");
    expect(backend.items.get("provider.anthropic")).toBe(
      Buffer.from("sk-ant-é 中文").toString("base64"),
    );
    expect(await s.get("provider.anthropic")).toBe("sk-ant-é 中文");
    await s.set("backup-key.v", new Uint8Array([0, 255, 10, 13]));
    expect([...((await s.getBytes("backup-key.v")) as Buffer)]).toEqual([0, 255, 10, 13]);
    expect(await s.delete("backup-key.v")).toBe(true);
    expect(await s.get("none")).toBeNull();
    await expect(s.get("a b")).rejects.toThrow(/usable name/);
    await expect(s.set("big", Buffer.alloc(MOST_BYTES + 1))).rejects.toThrow(CREDENTIALS_WORDS.big);
  });

  it("say what went wrong in Pompom's words, never the system's", async () => {
    const failing = (e: Error): SecretBackend => ({
      get: () => Promise.reject(e),
      set: () => Promise.reject(e),
      delete: () => Promise.reject(e),
    });
    const late = new KeyringError("The keyring did not answer in time.");
    const said = await new CredentialManager({ backend: failing(late) }).get("a").catch((e) => e);
    expect([said.name, said.message]).toEqual(["CredentialsTimedOut", CREDENTIALS_WORDS.late]);
    const odd2 = new KeyringError("Platform secure storage failure: 0x80070005 C:\\Users\\a");
    const s2 = await new CredentialManager({ backend: failing(odd2) })
      .set("a", "b")
      .catch((e) => e);
    expect(s2.message).toBe("The Credential Manager could not keep the secret.");
    const none = await new CredentialManager({ backend: failing(new NoSecretsStore()) })
      .delete("a")
      .catch((e) => e);
    expect(none.name).toBe("CredentialsUnavailable");
  });

  it("go through the keyring's own thread, which never asks whether anything is locked", async () => {
    const module = join(dir, "keyring.cjs");
    writeFileSync(
      module,
      `class AsyncEntry {
  constructor(service, account) { this.service = service; this.account = account; }
  async getPassword() { return this.account === "none" ? null : Buffer.from(this.service).toString("base64"); }
  async setPassword() {}
  async deletePassword() { return true; }
}
module.exports = { AsyncEntry };
`,
    );
    const s = new CredentialManager({
      backend: credentialBackend({ modulePath: module, background: true }),
    });
    expect(await s.get("a")).toBe("Pompom");
    expect(await s.get("none")).toBeNull();
    await s.set("a", "b");
    expect(await s.delete("a")).toBe(true);
  });
});

describe("reading an access list", () => {
  it("takes the answer a test gives, with no PowerShell, kept no longer than it is given", () => {
    const folder = mkdtempSync(join(tmpdir(), "pompom-acl-answer-"));
    const me = "S-1-5-21-1-2-3-1001";
    const was = useAclAnswer(undefined);
    try {
      useAclAnswer((paths) => ({
        me,
        acls: paths.map((path) => ({
          path,
          owner: me,
          rules: [["S-1-1-0", "Allow", 0x1200a9, 0]],
        })),
      }));
      expect(windowsAllowed(folder, false)).toBe("everyone (Everyone)");
      useAclAnswer((paths) => ({
        me,
        acls: paths.map((path) => ({ path, owner: me, rules: [] })),
      }));
      expect(windowsAllowed(folder, false)).toBeNull();
      // The same answer leaving the folder out later counts as unreadable, never the one before.
      let first = true;
      useAclAnswer((paths) => {
        const acls = first ? paths.map((path) => ({ path, owner: me, rules: [] })) : [];
        first = false;
        return { me, acls };
      });
      expect(windowsAllowed(folder, false)).toBeNull();
      expect(windowsAllowed(folder, false)).toMatch(/could not be read/);
    } finally {
      useAclAnswer(was);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  // The one real read on Windows: the tests' own temporary folder, in the account's profile.
  it.runIf(process.platform === "win32")("reads a real list with Windows PowerShell", () => {
    const folder = mkdtempSync(join(tmpdir(), "pompom-acl-real-"));
    const was = useAclAnswer(undefined);
    try {
      useStandIns({});
      expect(windowsAllowed(folder, true)).toBeNull();
    } finally {
      useAclAnswer(was);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("uses a stand-in a test gives, else Windows PowerShell itself, which changes nothing", () => {
    useStandIns({ powershell: "C:\\stand-in\\powershell.exe" });
    expect(aclReadOptions()).toEqual({ program: "C:\\stand-in\\powershell.exe" });
    useStandIns({});
    // Named, so the test runner's guard (ownProgram) lets this read run for real on Windows.
    expect(aclReadOptions()).toEqual({ program: powershellPath() });
  });

  it.runIf(process.platform === "win32")(
    "reads 500 real lists with long Chinese names together, and finds the one file open to everyone",
    () => {
      const folder = mkdtempSync(join(tmpdir(), "pompom-acl-many-"));
      const was = useAclAnswer(undefined);
      try {
        useStandIns({});
        const files = Array.from({ length: 500 }, (_, i) =>
          join(folder, `é ${"会议记录的照片".repeat(12)} ${i}.jpg`),
        );
        for (const f of files) writeFileSync(f, "x");
        execFileSync("icacls", [files[437] as string, "/grant", "*S-1-1-0:R"]);
        readAccessLists([folder, ...files]);
        // Asked one start each, these would take minutes, far past this test's time.
        expect(windowsAllowed(folder, false)).toBeNull();
        for (const f of files)
          expect(windowsAllowed(f, false), f).toBe(f === files[437] ? "everyone (Everyone)" : null);
      } finally {
        useStandIns({});
        useAclAnswer(was);
        rmSync(folder, { recursive: true, force: true });
      }
    },
    60_000,
  );
});

describe("Windows PowerShell's environment", () => {
  it("leaves out PowerShell 7's module path, in any case, so Get-Acl is found", () => {
    const env = powershellEnv({
      PSModulePath: "C:\\pwsh\\Modules",
      Path: "C:\\x",
      psmodulepath: "y",
    });
    expect(env).toEqual({ Path: "C:\\x" });
  });
});

describe.skipIf(!standInsRun)(
  "the Markdown file dialog and the error box (step 4, part 2; Codex review)",
  () => {
    it("gives the dialog its data on input and reads one full path back", async () => {
      useStandIns({ powershell: standInPowerShell("C:\\Notes 中文\\a.md") });
      const chosen = await chooseMarkdownWindows(
        { kind: "file", message: "Open a\u202e Markdown file", at: "C:\\Notes 中文" },
        {},
      );
      expect(chosen).toBe("C:\\Notes 中文\\a.md");
      expect(inputGiven()).toEqual({
        kind: "file",
        prompt: "Open a Markdown file",
        filter: expect.any(String),
        at: "C:\\Notes 中文",
      });
      expect(scriptGiven()).toContain(CHOOSE_SCRIPT);
      expect(argsGiven()).toContain("-STA");
      // A folder's final backslash is dropped, a drive's root kept as it is.
      useStandIns({ powershell: standInPowerShell("C:\\Notes\\") });
      expect(await chooseMarkdownWindows({ kind: "folder", message: "Open a folder" }, {})).toBe(
        "C:\\Notes",
      );
      useStandIns({ powershell: standInPowerShell("D:\\") });
      expect(await chooseMarkdownWindows({ kind: "folder", message: "Open a folder" }, {})).toBe(
        "D:\\",
      );
    });

    it("takes a cancel as nothing, refuses an answer that is not one full path, and says a failure", async () => {
      useStandIns({ powershell: standInPowerShell(null) });
      expect(await chooseMarkdownWindows({ kind: "file", message: "x" }, {})).toBeUndefined();
      for (const answer of ["a.md", "C:\\a.md\nC:\\b.md"]) {
        useStandIns({ powershell: standInPowerShell(answer) });
        await expect(chooseMarkdownWindows({ kind: "file", message: "x" }, {})).rejects.toThrow(
          "The dialog's answer was not one full path.",
        );
      }
      useStandIns({ powershell: standInPowerShell(null, 2) });
      await expect(chooseMarkdownWindows({ kind: "file", message: "x" }, {})).rejects.toThrow(
        "The dialog could not be shown.",
      );
      // Over SSH no dialog would reach the user: nothing is run.
      await expect(
        chooseMarkdownWindows({ kind: "file", message: "x" }, { SSH_CONNECTION: "1 2 3 4" }),
      ).rejects.toThrow("Reached over SSH.");
    });

    it("shows the error box with the text made plain, as data on input", async () => {
      useStandIns({ powershell: standInPowerShell(null) });
      expect(await showErrorWindows("“a\u202eb.md” was not opened.\nSecond line", {})).toBe(true);
      expect(inputGiven()).toEqual({ text: "“a b.md” was not opened. Second line" });
      expect(scriptGiven()).toContain(ERROR_SCRIPT);
      expect(argsGiven().join(" ")).not.toContain("opened");
      useStandIns({ powershell: standInPowerShell(null, 1) });
      expect(await showErrorWindows("x", {})).toBe(false);
      expect(await showErrorWindows("x", { SSH_CLIENT: "1 2 3" })).toBe(false);
    });
  },
);
