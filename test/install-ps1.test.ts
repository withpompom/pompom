// The Windows install script (release/install.ps1). PowerShell does not run on this Mac, so the
// script is read here for its rules, in the order they must happen, and the build's copy is
// stamped; running it for real waits for a Windows machine (docs/windows-build.md lists what).
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIN_GIT } from "../packages/core/src/history/git.ts";
import { GIT_INSTALL, GIT_KEYS, gitDirs } from "../packages/core/src/platform/windows.ts";
import { copyShared } from "../scripts/bundle/shared.ts";
import {
  PUBLIC_WINDOWS_LINE,
  stampInstallScript,
  stampWindowsInstallScript,
} from "../scripts/install/stamp.ts";
import { linkIn } from "../scripts/release/sign-release.ts";

// Line ends as written here, whatever a Windows checkout made of them (Windows CI: CRLF).
const TEMPLATE = readFileSync(join(import.meta.dirname, "../release/install.ps1"), "utf8").replace(
  /\r\n/g,
  "\n",
);
const SUM = "a".repeat(64);
const LINK = "https://withpompom.com/preview/abc123";

/** Where a piece of the script is, so the order of steps can be checked. */
const at = (text: string, needle: string) => {
  const i = text.indexOf(needle);
  expect(i, needle).toBeGreaterThanOrEqual(0);
  return i;
};
/** The release's copy, as a build stamps it. */
const stamped = () =>
  stampWindowsInstallScript(TEMPLATE, { version: "0.1.0", source: LINK, sha256: SUM });
/** The main part, after the functions: what runs, in order. */
const main = TEMPLATE.slice(TEMPLATE.indexOf("# 1. Only you can change where Pompom goes"));

describe("the Windows install script", () => {
  it("asks about search by meaning's file on a first install only, Return meaning yes, before the notebook is set up (search by meaning plan, step 8)", () => {
    const q = main.slice(at(main, "# 6b. Search by meaning's file"), at(main, "# 7. A notebook"));
    expect(q).toContain("if ($First -and ($TestAnswer -or [Environment]::UserInteractive))");
    expect(q).toContain("Invoke-LauncherWithin $MeaningDeadline @('meaning', 'offer', '--json')");
    expect(q).toContain("if ($offer -and $offer.ask)");
    expect(q).toContain("$answer = AskKept ([string]$offer.question)");
    // Nothing kept for a question nobody could answer (Codex finding 4).
    expect(q).toContain(
      "$answerKept = Invoke-LauncherWithin $MeaningDeadline @('meaning', 'offer', '--answer', $answer)",
    );
    expect(q).toContain("if ($answer) {");
    // A yes says when the download comes, only once it was kept.
    expect(q).toContain(
      "if ($answer -eq 'yes' -and $null -ne $answerKept) { Say 'The download starts",
    );
    expect(q).not.toMatch(/& \$Launcher meaning/);
    // The git advice is the script's own, so init is told not to say it again.
    expect(main).toContain("$env:POMPOM_GIT_SAID = if ($GitSaid) { '1' } else { $null }");
    // A git that cannot start ends nothing: the install is done by then, and init says what it finds.
    expect(TEMPLATE).toContain("try { $v = & $git --version 2>$null } catch { return $false }");
    // A version folder that is gone is said with what brings it back, before Node is looked for.
    expect(at(main, "Pompom's program is missing here: run its install line again.")).toBeLessThan(
      at(main, 'libexec\\node.exe`" `"%~dp0versions'),
    );
  });

  it.runIf(process.platform === "win32")(
    "breaks a long line between words, and keeps a line to copy whole, in PowerShell 5.1 (Windows)",
    () => {
      const from = TEMPLATE.indexOf("function Wrap(");
      const wrap = TEMPLATE.slice(from, TEMPLATE.indexOf("\n}\n", from) + 3);
      const copy = "  irm https://example.com/install.ps1 | iex";
      const work = mkdtempSync(join(tmpdir(), "pompom-ps1-wrap-"));
      try {
        writeFileSync(
          join(work, "wrap.ps1"),
          `${wrap}
Wrap 'one two three four five six seven' 20
'--'
Wrap 'now you can run pompom open to see it' 20
'--'
Wrap '${copy}' 20
'--'
Wrap 'one two three four five six seven' 0
`,
        );
        const r = spawnSync(
          "powershell",
          ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(work, "wrap.ps1")],
          { encoding: "utf8", timeout: 60_000 },
        );
        expect(r.status, r.stderr).toBe(0);
        expect(r.stdout.replace(/\r\n/g, "\n").trimEnd().split("\n--\n")).toEqual([
          "one two three four\nfive six seven",
          "now you can run\npompom open to see\nit",
          copy,
          "one two three four five six seven",
        ]);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it.runIf(process.platform === "win32")(
    "the pompom command runs its version, and says what to do when that folder is gone (Windows)",
    () => {
      const work = mkdtempSync(join(tmpdir(), "pompom-cmd-a!b-"));
      try {
        const line = TEMPLATE.split("\n").find((l) => l.startsWith("$launcherText = ")) as string;
        writeFileSync(
          join(work, "write.ps1"),
          `${line}\n[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'pompom.cmd'), $launcherText, (New-Object Text.ASCIIEncoding))\n`,
        );
        const wrote = spawnSync(
          "powershell",
          ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(work, "write.ps1")],
          { encoding: "utf8", timeout: 60_000 },
        );
        expect(wrote.status, wrote.stderr).toBe(0);
        writeFileSync(join(work, "current.txt"), "0.1.0\r\n");
        // With delayed expansion on, as some computers have it: a "!" in the path is kept.
        const run = () =>
          spawnSync("cmd.exe", ["/v:on", "/d", "/c", "pompom.cmd", "hello"], {
            cwd: work,
            encoding: "utf8",
            timeout: 60_000,
          });
        const gone = run();
        expect(gone.stdout).toContain("program is missing here: run its install line again");
        expect(gone.status).toBe(1);
        const at010 = join(work, "versions", "0.1.0");
        mkdirSync(join(at010, "libexec"), { recursive: true });
        mkdirSync(join(at010, "lib"));
        copyFileSync(process.execPath, join(at010, "libexec", "node.exe"));
        writeFileSync(join(at010, "lib", "main.js"), "console.log('ran', process.argv[2]);");
        const there = run();
        expect(there.stdout, there.stderr).toContain("ran hello");
        expect(there.status).toBe(0);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
    120_000,
  );

  // The same functions run for real on Windows, in Windows PowerShell 5.1 and in PowerShell 7 when
  // it is there (Codex finding 10): -NonInteractive is not a no, Return is yes, and a launcher that
  // never answers is stopped, with its Node, by the deadline.
  it.runIf(process.platform === "win32")(
    "asks with three answers and stops a launcher that hangs, in PowerShell 5.1 and 7 (Windows)",
    () => {
      const from = TEMPLATE.indexOf("function AskKept");
      const to = TEMPLATE.indexOf("if ($Help)");
      const work = mkdtempSync(join(tmpdir(), "pompom-ps1-ask-"));
      try {
        const hang = join(work, "hang.cmd");
        writeFileSync(hang, "@echo off\r\nping -n 60 127.0.0.1 >nul\r\n");
        const quick = join(work, "quick.cmd");
        writeFileSync(quick, '@echo off\r\necho {"ask":true}\r\n');
        const script = `$TestAnswer = ''; $Interactive = $true
function Say([string]$t) { [Console]::Out.WriteLine($t) }
${TEMPLATE.slice(from, to)}
$a = AskKept 'Q?'
"asked=[$(if ($null -eq $a) { 'none' } else { $a })]"
$Launcher = '${quick}'
"quick=[$((Invoke-LauncherWithin 10 @('x')).Trim())]"
$Launcher = '${hang}'
$t = [Diagnostics.Stopwatch]::StartNew()
$r = Invoke-LauncherWithin 2 @('x')
"hang=[$($null -eq $r)] fast=[$($t.Elapsed.TotalSeconds -lt 15)]"
`;
        const file = join(work, "ask.ps1");
        writeFileSync(file, script);
        const shells = ["powershell", ...(spawnSync("pwsh", ["-v"]).status === 0 ? ["pwsh"] : [])];
        for (const shell of shells) {
          const r = spawnSync(
            shell,
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
            { encoding: "utf8", timeout: 60_000 },
          );
          expect(r.stdout.replace(/\r\n/g, "\n").trim(), `${shell}: ${r.stderr}`).toBe(
            'asked=[none]\nquick=[{"ask":true}]\nhang=[True] fast=[True]',
          );
          // Someone there: Return alone is yes, n is no.
          for (const [typed, answer] of [
            ["\r\n", "yes"],
            ["n\r\n", "no"],
          ] as const) {
            const asked = spawnSync(
              shell,
              [
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                `$TestAnswer = ''; $Interactive = $true; function Say([string]$t) {}; ${TEMPLATE.slice(from, to)}; "asked=[$(AskKept 'Q?')]"`,
              ],
              { encoding: "utf8", input: typed, timeout: 60_000 },
            );
            expect(asked.stdout, `${shell} ${answer}: ${asked.stderr}`).toContain(
              `asked=[${answer}]`,
            );
          }
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  );

  it("is a template that refuses to install until a build fills it in", () => {
    expect(TEMPLATE).toContain("$Version = '@POMPOM_VERSION@'");
    expect(TEMPLATE).toContain("$Sha256Win32X64 = '@POMPOM_SHA256_WIN32_X64@'");
    expect(TEMPLATE).toContain("this is the template, not a release");
  });

  it("tries a version with every variable the command clears cleared too (Gemini, 12 December 2026)", () => {
    const cleared = /for %%v in \(([^)]*)\) do set/.exec(TEMPLATE)?.[1]?.split(" ") ?? [];
    expect(cleared).toContain("NODE_OPTIONS");
    const runs = TEMPLATE.slice(
      at(TEMPLATE, "function Test-Runs"),
      at(TEMPLATE, "function Get-Https"),
    );
    for (const name of cleared) expect(runs, name).toContain(`'${name}'`);
    expect(runs).toContain("[Environment]::SetEnvironmentVariable($v, [NullString]::Value)");
    // Put back afterwards: the install line runs in the user's own window.
    expect(runs).toContain("[Environment]::SetEnvironmentVariable($v, $cleared[$v])");
  });

  it("is stamped the same from a CRLF checkout (Gemini, 12 December 2026)", () => {
    const s = { version: "0.1.0", source: LINK, sha256: SUM };
    expect(stampWindowsInstallScript(TEMPLATE.replaceAll("\n", "\r\n"), s)).toBe(
      stampWindowsInstallScript(TEMPLATE, s),
    );
  });

  it("is stamped with the version, the https:// link and the archive's SHA-256, with the test-only part taken out", () => {
    const text = stampWindowsInstallScript(TEMPLATE, {
      version: "0.1.0",
      source: LINK,
      sha256: SUM,
    });
    expect(text).toContain("$Version = '0.1.0'");
    expect(text).toContain(`$Source = '${LINK}'`);
    expect(text).toContain(`$Sha256Win32X64 = '${SUM}'`);
    expect(text).toContain(`irm ${LINK}/install.ps1 | iex`);
    expect(text).not.toMatch(/@POMPOM_|POMPOM_INSTALL_TEST_|test only|http:\/\//);
    // A test copy keeps its local source, and says so on every run.
    const test = stampWindowsInstallScript(TEMPLATE, {
      version: "0.1.0",
      source: LINK,
      test: true,
    });
    expect(test).toContain("TEST ONLY: installing from");
  });

  it("refuses a link that is not https://, a bad sum, and a build without its archive's sum", () => {
    const s = { version: "0.1.0", sha256: SUM };
    expect(() =>
      stampWindowsInstallScript(TEMPLATE, { ...s, source: "http://withpompom.com/p" }),
    ).toThrow(/https/);
    expect(() =>
      stampWindowsInstallScript(TEMPLATE, { ...s, source: "https://x.com/a b" }),
    ).toThrow(/https/);
    expect(() => stampWindowsInstallScript(TEMPLATE, { ...s, source: LINK, sha256: "0" })).toThrow(
      /SHA-256/,
    );
    expect(() => stampWindowsInstallScript(TEMPLATE, { version: "0.1.0", source: LINK })).toThrow(
      /SHA-256/,
    );
    expect(() => stampWindowsInstallScript(TEMPLATE, { ...s, source: LINK, version: "x" })).toThrow(
      /version/,
    );
  });

  it("fetches over HTTPS alone, every redirect too", () => {
    expect(TEMPLATE).toContain("$req.AllowAutoRedirect = $false");
    expect(TEMPLATE).toContain("if ($Url -notlike 'https://*') { Stop-Install");
    expect(TEMPLATE).toContain("if (-not $TestSource -and $Source -notlike 'https://*')");
  });

  it("checks the folders before fetching, the SHA-256 before unpacking, the entries before extracting, and that it runs before moving current", () => {
    const order = [
      "Assert-InstallFolders",
      'Get-Https "$Source/$Name" $Zip',
      "Get-FileHash -LiteralPath $Zip -Algorithm SHA256",
      "Assert-Entries $Zip $Top",
      "[IO.Compression.ZipFile]::ExtractToDirectory($Zip, $Unpacked)",
      "if (-not (Test-Runs $New)) {",
      "[IO.Directory]::Move($New, $Dest)",
      "Set-CurrentFolder $Version",
    ];
    // The install proper, after the branch that keeps a running version (which repairs current).
    const start = at(main, "if (-not $Keep) {");
    const places = order.map((n) =>
      n.startsWith("Assert-") ? at(main, n) : start + at(main.slice(start), n),
    );
    expect([...places].sort((a, b) => a - b)).toEqual(places);
  });

  it("never puts an older version over a newer one unasked: judged before anything is fetched or run, -Rollback does it on purpose (security review, area 6)", () => {
    const refuse = at(main, "Test-ReleaseBefore $Version $Have");
    expect(refuse).toBeGreaterThan(at(main, "if (-not $First) { $Before = Get-CurrentFolder }"));
    expect(refuse).toBeLessThan(at(main, 'Get-Https "$Source/$Name" $Zip'));
    expect(refuse).toBeLessThan(at(main, "if (-not (Test-Runs $New)) {"));
    expect(TEMPLATE).toContain("if ($Before -and -not $Rollback) {");
    expect(TEMPLATE).toContain(
      "Pompom $Have is installed, newer than this installer's $Version. Nothing was changed. To go back to $Version on purpose, run this installer again with -Rollback. If you pasted one line ending in | iex, paste this one instead: & ([scriptblock]::Create((irm $Line))) -Rollback",
    );
  });

  it.runIf(process.platform === "win32")(
    "orders releases as Pompom's updater does, in PowerShell 5.1 and 7 (Windows)",
    () => {
      const from = TEMPLATE.indexOf("function Test-ReleaseName");
      const to = TEMPLATE.indexOf("# The legacy link an older install made");
      const work = mkdtempSync(join(tmpdir(), "pompom-ps1-order-"));
      try {
        const pairs = [
          ["0.1.0-alpha.29", "0.1.0-alpha.30", "True"],
          ["0.1.0-alpha.30", "0.1.0-alpha.29", "False"],
          ["0.1.0-alpha.9", "0.1.0-alpha.10", "True"],
          ["0.1.0-alpha.30", "0.1.0", "True"],
          ["0.1.0", "0.1.0-alpha.30", "False"],
          ["0.1.0", "0.1.0", "False"],
          ["0.10.0", "0.9.0", "False"],
          ["1.0.0-alpha", "1.0.0-alpha.1", "True"],
          ["1.0.0-alpha.1", "1.0.0-beta", "True"],
        ];
        const script = `${TEMPLATE.slice(from, to)}
${pairs.map(([a, b]) => `"$(Test-ReleaseBefore '${a}' '${b}')"`).join("\n")}
"$(Test-ReleaseName 'dev')"
"$(Test-ReleaseName '0.1.0-alpha.31')"
`;
        const file = join(work, "order.ps1");
        writeFileSync(file, script);
        const shells = ["powershell", ...(spawnSync("pwsh", ["-v"]).status === 0 ? ["pwsh"] : [])];
        for (const shell of shells) {
          const r = spawnSync(
            shell,
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
            { encoding: "utf8", timeout: 60_000 },
          );
          expect(r.stdout.replace(/\r\n/g, "\n").trim(), `${shell}: ${r.stderr}`).toBe(
            [...pairs.map((p) => p[2]), "False", "True"].join("\n"),
          );
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  );

  it("opens the picture reader's wall to a version where it lands, and closes it before it goes", () => {
    const grant = TEMPLATE.indexOf("\n  Set-ReaderAccess $Dest '--grant'");
    expect(grant).toBeGreaterThan(TEMPLATE.indexOf("[IO.Directory]::Move($New, $Dest)"));
    expect(TEMPLATE.indexOf("Set-CurrentFolder $Version", grant)).toBeGreaterThan(grant);
    const uninstall = TEMPLATE.indexOf("Set-ReaderAccess $v.FullName '--remove'");
    expect(uninstall).toBeGreaterThan(0);
    expect(uninstall).toBeLessThan(TEMPLATE.indexOf("Remove-Part $v.FullName", uninstall));
    // A version moved aside holding notes leaves the versions: its grants go before it moves.
    const aside = TEMPLATE.indexOf("[IO.Directory]::Move($Dest, $Aside)");
    expect(TEMPLATE.lastIndexOf("Set-ReaderAccess $Dest '--revoke'", aside)).toBeGreaterThan(
      TEMPLATE.lastIndexOf("$Notes = Test-HoldsNotes $Dest", aside),
    );
    // A move Windows refuses leaves it there: its access is given back before the install stops.
    const refused = TEMPLATE.slice(aside, TEMPLATE.indexOf("Windows would not move", aside));
    expect(refused).toContain("if ($Notes) { Set-ReaderAccess $Dest '--grant' }");
  });

  it("asks to set up a notebook on a first install, Return meaning yes, in install.sh's words, and never with nobody to ask", () => {
    const ask = main.slice(at(main, "# 7. A notebook"), at(main, "if ($doInit)"));
    expect(ask).toContain(
      "$doInit = $Init -or ($First -and -not $NoInit -and (AskYes 'Set up your notebook now?'))",
    );
    const sh = readFileSync(join(import.meta.dirname, "../release/install.sh"), "utf8");
    expect(sh).toContain('ask_yes "Set up your notebook now?"');
    const yes = TEMPLATE.slice(
      at(TEMPLATE, "function AskYes"),
      at(TEMPLATE, "# For an answer that is kept"),
    );
    expect(yes).toContain(
      "if (-not $TestAnswer -and [Console]::IsInputRedirected) { return $false }",
    );
    // Removing records still needs a typed yes.
    expect(TEMPLATE).toMatch(/\(Ask "Also delete Pompom's records/);
  });

  it("refuses entries outside the bundle's folder and links, and runs as you, never as an administrator", () => {
    expect(TEMPLATE).toMatch(/StartsWith\("\$Top\/"\).*-contains '\.\.'/);
    expect(TEMPLATE).toContain("-band 0xF000) -eq 0xA000");
    expect(TEMPLATE).toContain("WindowsBuiltInRole]::Administrator");
  });

  it("keeps versions in their own folders under %LOCALAPPDATA%\\Programs\\Pompom, with a stable launcher through current", () => {
    expect(TEMPLATE).toContain("$Programs = Join-Path $Local 'Programs'");
    expect(TEMPLATE).toContain("$Root = Join-Path $Programs 'Pompom'");
    expect(TEMPLATE).toContain("$Versions = Join-Path $Root 'versions'");
    expect(TEMPLATE).toContain("%~dp0versions\\%V%\\libexec\\node.exe");
    // The version before is kept, and a version folder holding notes is never removed.
    expect(main).toContain("($Before -and $v.FullName -ieq $Before)) { continue }");
    expect(TEMPLATE).toMatch(
      /if \(\$item\.PSIsContainer -and \(Test-HoldsNotes \$Path\)\) \{ \$Kept\.Add/,
    );
  });

  it("never removes what a folder link leads to: current is unlinked, never deleted with what is in it", () => {
    expect(TEMPLATE).toContain("[IO.Directory]::Delete($Path, $false)");
    expect(TEMPLATE).not.toMatch(/Remove-Item[^\n]*\$Current/);
  });

  it("removes Pompom only after its login services are stopped, and nothing at all if one still runs", () => {
    const u = TEMPLATE.slice(TEMPLATE.indexOf("function Invoke-Uninstall"));
    const steps = [
      "stop --vault $vault",
      "Remove-ItemProperty",
      "Stop-Process",
      "nothing was removed",
      // Pompom's certificate and keys out while its program is still here (docs/windows-https-plan.md, section 8).
      "& $node $main https remove",
      "Remove-Junction $Current",
      "Remove-Part $v.FullName",
    ].map((n) => at(u, n));
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    // What the removal left is said, with where to remove it by hand.
    expect(at(u, "if ($httpsLeft)")).toBeGreaterThan(at(u, "https remove"));
    // Pompom's records only on a yes, each part by name.
    expect(u).toContain("(Ask \"Also delete Pompom's records");
    expect(u).not.toMatch(/Remove-Item -LiteralPath \$Records -Recurse/);
  });

  it("deletes every part of the records Pompom makes, so a yes leaves no records folder (the Windows 11 test machine: captures and port.json stayed)", () => {
    const u = TEMPLATE.slice(TEMPLATE.indexOf("function Invoke-Uninstall"));
    const list = u.match(/\$parts = @\(([^)]*)\)/)?.[1] ?? "";
    for (const part of [
      "vaults",
      "bin",
      "logs",
      "run",
      "locks",
      "grants",
      "captures",
      "port.json",
      "default-app.json",
      "update.json",
      "update-state.json",
      "config.json",
    ])
      expect(list).toContain(`'${part}'`);
    // The certificate's records stay when taking it out failed, as on the Mac and Linux.
    expect(u).toMatch(/if \(-not \$httpsLeft\) \{\s*\$parts \+= @\('https', 'https\.json'\)\s*\}/);
    expect(u).toContain("captures not yet kept");
    const sh = readFileSync(join(import.meta.dirname, "../release/install.sh"), "utf8");
    expect(sh).toContain('"$DATA"/port.json');
  });

  it("finds Git for Windows where Pompom does and says the one command that installs it", () => {
    expect(TEMPLATE).toContain(`$GitMinMajor = ${MIN_GIT[0]}; $GitMinMinor = ${MIN_GIT[1]}`);
    expect(TEMPLATE).toContain(`$GitInstall = '${GIT_INSTALL}'`);
    expect(GIT_KEYS.map((k) => k.replace(/^(HKLM|HKCU)\\/, "$1:\\"))).toEqual([
      "HKLM:\\SOFTWARE\\GitForWindows",
      "HKCU:\\Software\\GitForWindows",
    ]);
    for (const k of ["HKLM:\\SOFTWARE\\GitForWindows", "HKCU:\\Software\\GitForWindows"])
      expect(TEMPLATE).toContain(k);
    expect(gitDirs("C:\\Users\\a")[0]).toBe("C:\\Program Files\\Git");
    expect(TEMPLATE).toContain("'C:\\Program Files\\Git'");
  });

  it("after an update, opens the notebook set up here, starting it first only when it starts at sign-in", () => {
    const step = main.slice(main.indexOf("# 8. After an update"));
    expect(step).toContain("-not $doInit -and -not $First -and -not $NoOpen -and $registered");
    expect(step).toContain("(Join-Path $Records 'config.json')");
    // Open first; start only for exit 3 (not running) and a login service of this person's.
    expect(at(step, "& $Launcher open")).toBeLessThan(at(step, "-ArgumentList @('start')"));
    expect(step).toContain("if ($LASTEXITCODE -eq 3) {");
    // Only this notebook's login service: pompom start would set one up that was never chosen.
    expect(step).toContain("(Join-Path $Records 'bin') -Filter 'pompom-*.json'");
    expect(step).toContain(".vault -ieq $registered");
    // For that notebook whatever folder the line was pasted in, through POMPOM_VAULT, never on
    // the command line (cmd.exe in the launcher would expand a %NAME% in the path), and the
    // user's own POMPOM_VAULT put back.
    expect(step).toContain("$env:POMPOM_VAULT = $registered");
    expect(step).toContain("$env:POMPOM_VAULT = $vaultBefore");
    expect(step).not.toContain("--vault");
    // Bounded like 6a, and a refusal never ends the install or leaves its exit behind.
    expect(step).toContain("WaitForExit(90000)");
    expect(step).toContain("$PSNativeCommandUseErrorActionPreference = $false");
    expect(step).toContain("$ErrorActionPreference = 'Continue'");
    expect(step).toContain("$global:LASTEXITCODE = 0");
    expect(step).not.toMatch(/Stop-Install|throw/);
    expect(TEMPLATE).toContain("[switch]$NoOpen");
    expect(TEMPLATE).toContain("install.ps1 -NoOpen");
  });

  it("after an update, opens the browser only once the new version serves, so an older server's opener (Word, alpha.19) is not the one used", () => {
    const step = main.slice(main.indexOf("# 8. After an update"));
    const wait = main.slice(
      main.indexOf("function Wait-NewServer"),
      main.indexOf("# 8. After an update"),
    );
    // Waited for before anything is opened; not moved in time, said so and nothing opened.
    expect(at(step, "Wait-NewServer $registered")).toBeLessThan(at(step, "& $Launcher open"));
    expect(step).toContain("if ($moved -eq 'late') {");
    // Only the server the notebook's own login service keeps: its keeper runs that notebook's .vbs;
    // one started by hand never moves, another notebook's is not opened, an mcp never ends.
    expect(wait).toContain(".vault -ieq $vault) { $d.BaseName }");
    expect(wait).toContain('IndexOf("\\$_.vbs"');
    expect(wait).toContain("$keepers -contains $_.ParentProcessId");
    // The command itself is serve, read after main.js, never a word in a path.
    expect(wait).toContain(`-match '\\\\lib\\\\main\\.js"?\\s+"?serve"?(\\s|$)'`);
    expect(wait).toContain('StartsWith("$Dest\\"');
    expect(wait).toContain("AddSeconds(180)");
    expect(wait).toContain("Waiting for Pompom to move to $Version");
    // No keeper: no wait, so pompom open says so or the login service starts it.
    expect(wait).toContain("if ($keepers.Count -eq 0) { return 'none' }");
    // Ready: asked again while the new server is starting, never started a second time.
    const ready = step.slice(at(step, "} elseif ($moved -eq 'ready') {"), at(step, "} else {"));
    expect(ready).toContain("if ($code -ne 3 -or (Get-Date) -ge $until) { break }");
    expect(ready).not.toContain("@('start')");
    expect(wait).not.toMatch(/Stop-Install|throw/);
  });

  it("leaves the user's own PowerShell as it was: everything runs in a scope of its own", () => {
    for (const text of [TEMPLATE, stamped()]) {
      const body = text.slice(text.indexOf(")", text.indexOf("param(")) + 1);
      // The first thing after the parameters, comments aside, opens the scope; the script ends by
      // closing it; strict mode and the error setting are set inside it, never before.
      const code = body.replace(/^\s*#.*$/gm, "").trimStart();
      expect(code.startsWith("& {")).toBe(true);
      expect(text.trimEnd().endsWith("}")).toBe(true);
      expect(text.indexOf("Set-StrictMode")).toBeGreaterThan(text.indexOf("& {"));
      expect(text.indexOf("$ErrorActionPreference")).toBeGreaterThan(text.indexOf("& {"));
      // Braces balance, so the scope closes at the end and not before.
      const open = (code.match(/\{/g) ?? []).length;
      expect((code.match(/\}/g) ?? []).length).toBe(open);
    }
  });

  it("asks for Count only of a list it made itself, which strict mode in PowerShell 5.1 allows", () => {
    // A function's list of none comes back as nothing and of one as that one; neither has a Count
    // under Set-StrictMode 3. So every .Count is of @(...) or of a variable only ever set to one.
    for (const text of [TEMPLATE, stamped()]) {
      const counts = [...text.matchAll(/(\$\w+|\))\.Count\b/g)];
      expect(counts.length).toBeGreaterThan(0);
      for (const m of counts) {
        const before = text.slice(0, m.index);
        if (m[1] === ")") {
          // The bracket closes an @( list.
          let depth = 0;
          let i = before.length;
          for (; i >= 0; i--) {
            const c = text[i];
            if (c === ")") depth++;
            else if (c === "(" && --depth === 0) break;
          }
          expect(text[i - 1], `${m[0]} at ${m.index}`).toBe("@");
        } else {
          const sets = [...text.matchAll(new RegExp(`\\${m[1]} = (.)`, "g"))];
          expect(sets.length, m[1]).toBeGreaterThan(0);
          for (const set of sets) expect(set[1], `${m[1]} is set to a list`).toBe("@");
        }
      }
    }
  });

  it("asks a failed request for its answer only through a WebException, found inside what arrives", () => {
    expect(TEMPLATE).not.toContain("$_.Exception.Response");
    expect(TEMPLATE).not.toContain("catch [Net.WebException]");
    expect(TEMPLATE).toContain("if ($e -is [Net.WebException]) { $res = $e.Response }");
    expect(TEMPLATE).toContain("$e = $e.InnerException");
  });

  it("never replaces a version Pompom runs from, nor stops at one it cannot remove yet", () => {
    expect(main).toContain("$InUse = @(Get-VersionsInUse)");
    expect(main).toContain("if (-not $Keep) {");
    expect(at(main, "if (-not $Keep) {")).toBeLessThan(at(main, 'Get-Https "$Source/$Name" $Zip'));
    expect(main).toContain("Pompom still runs from it");
    expect(main).toMatch(/try \{ Remove-Part \$v\.FullName \} catch \{/);
    // The launcher and PATH are written whatever happened above.
    expect(at(main, "Remove-Part $v.FullName")).toBeLessThan(at(main, "$addedPath = Add-ToPath"));
  });

  it("asks again which versions run right before removing one, so a version started during the download is never removed half way", () => {
    const install = main.slice(at(main, "if (-not $Keep) {"));
    const recheck = at(install, "$InUse = @($InUse) + @(Get-VersionsInUse)");
    // Asked again after the download, and before the old copy or current is touched.
    expect(recheck).toBeGreaterThan(at(install, 'Get-Https "$Source/$Name" $Zip'));
    expect(recheck).toBeLessThan(at(install, "if (Test-Path -LiteralPath $Dest) {"));
    expect(recheck).toBeLessThan(at(install, "[IO.Directory]::Move($Dest, $Aside)"));
    expect(install).toContain("started running while this was downloading; nothing was changed");
    // And again before older versions are tidied away.
    const tidy = at(main, "foreach ($v in @(Get-ChildItem -LiteralPath $Versions -Force))");
    expect(main.lastIndexOf("$InUse = @($InUse) + @(Get-VersionsInUse)", tidy)).toBeGreaterThan(
      at(main, "[IO.Directory]::Move($New, $Dest)"),
    );
  });

  it("says what Windows is about to ask before it takes the certificate out (13 December 2026)", () => {
    const said = at(TEMPLATE, "Windows may now ask to delete Pompom's own certificate");
    expect(said).toBeLessThan(at(TEMPLATE, "& $node $main https remove"));
    expect(TEMPLATE.slice(said, said + 200)).toContain("choose Yes");
  });

  it("never removes the version current.txt names for a reinstall, even when no process runs it at that moment (Codex)", () => {
    const keep = main.slice(at(main, "$Keep = [bool]"), at(main, "if ($Keep) {"));
    expect(keep).toContain("$Before -ieq $Dest");
    expect(keep).toContain("libexec\\node.exe");
    expect(keep).toContain("$Keep = $true");
  });

  it("fetches the active version again when it cannot say its help, so the install line repairs a damaged one (12 December 2026)", () => {
    const keep = main.slice(at(main, "$Keep = [bool]"), at(main, "if ($Keep) {"));
    const line = keep.split("\n").find((l) => l.includes("{ $Keep = $true }")) ?? "";
    expect(line).toContain("(Test-Runs $Dest)) { $Keep = $true }");
    // Asked only of the version current.txt names, and only once its files are there.
    expect(line.indexOf("$Before -ieq $Dest")).toBeLessThan(line.indexOf("Test-Runs"));
    expect(line.indexOf("Test-Path")).toBeLessThan(line.indexOf("Test-Runs"));
  });

  it("never waits for good on a version that hangs, and never removes one from where current.txt names it (Codex, 12 December 2026)", () => {
    const runs = TEMPLATE.slice(
      at(TEMPLATE, "function Test-Runs"),
      at(TEMPLATE, "function Get-Https"),
    );
    expect(runs).toContain("[int]$Seconds = 120");
    expect(runs).toContain("$p.WaitForExit($Seconds * 1000)");
    expect(runs).toContain("$p.Kill()");
    // Nothing else in the install runs the version without a limit while the lock is held.
    expect(main).not.toContain("lib\\main.js') --help");
    // Moved aside whole, and back if the new one did not land.
    expect(main).not.toContain("Remove-Item -LiteralPath $Dest");
    expect(main).not.toMatch(/Move-Item -LiteralPath \$(New|Dest) /);
    const back = at(main, "[IO.Directory]::Move($Replaced, $Dest)");
    expect(back).toBeGreaterThan(at(main, "[IO.Directory]::Move($New, $Dest)"));
    expect(main.slice(back)).toContain("if (-not $Stuck) { Remove-Item -LiteralPath $Work");
  });

  it("clears only the trial's own files, never one of yours whose name begins the same way (12 December 2026)", () => {
    const pattern = /\$_\.Name -match '([^']+)'/.exec(
      TEMPLATE.slice(
        at(TEMPLATE, "function Clear-Trial"),
        at(TEMPLATE, "function Remove-LegacyCurrent"),
      ),
    )?.[1];
    // .NET's \\z is the very end, as $ is here with no m flag. -match ignores case.
    const ours = new RegExp((pattern ?? "").replace("\\z", "$"), "i");
    const id = "0123456789abcdef";
    for (const name of [
      `update-count-${id}-pompom-0123456789ab`,
      `update-back-${id}`,
      `update-proven-${id}`,
    ])
      expect(ours.test(name), name).toBe(true);
    for (const name of [
      `update-back-${id}.md`,
      `update-proven-${id}0`,
      `update-count-${id}`,
      `update-count-${id}-draft.md`,
      `update-count-${id}-pompom-0123456789ab.md`,
      "update-back-outline.md",
    ])
      expect(ours.test(name), name).toBe(false);
  });

  it("replaces an update setting it cannot read, and keeps one that says off (docs/update-resilience-plan.md, 1.6)", () => {
    const part = main.slice(at(main, "$Config = Join-Path"), at(main, "# Let go only of the lock"));
    expect(part).toContain("ConvertFrom-Json");
    expect(part.indexOf("Test-UpdateConfig)) {")).toBeLessThan(part.indexOf("WriteAllText"));
    expect(part).toContain("Remove-Item -LiteralPath $Config -Force");
    // Read as the updater reads it, case and all, and a folder of that name is never removed (Codex).
    expect(part).toContain("-e $rule $Config");
    expect(part).toContain("-ccontains $c.channel");
    expect(part).not.toContain("Remove-Item -LiteralPath $Config -Recurse");
    expect(part.indexOf("-PathType Container")).toBeLessThan(part.indexOf("Remove-Item"));
  });

  it("takes an install lock over only from a process that has gone, writes its own pid and lets go of its own lock alone (Codex)", () => {
    const lock = main.slice(at(main, "$LockDir = Join-Path"), at(main, "$First ="));
    expect(lock).toContain("Get-Process -Id");
    // One step, only a positive whole number names an owner, and no telling people to remove it.
    expect(lock).toContain('$guard = "$LockDir-taking"');
    expect(lock).toContain("New-Item -ItemType Directory -Path $guard -ErrorAction Stop");
    expect(lock).not.toContain("[IO.Directory]::Move($LockDir");
    expect(lock.indexOf("New-Item -ItemType Directory -Path $guard")).toBeLessThan(
      lock.indexOf("Remove-Item -LiteralPath $LockDir"),
    );
    expect(lock).toContain("'^[1-9]\\d{0,8}$'");
    // The guard names its taker; one whose taker has gone loses that file, then goes only while empty
    // (option b; Codex r3).
    expect(lock).toContain('Join-Path $guard "owner-$PID"');
    expect(lock).toContain("'^owner-([1-9]\\d{0,8})$'");
    expect(lock).toContain("if (Get-Process -Id $taker -ErrorAction SilentlyContinue) { return }");
    expect(lock).toContain("[IO.Directory]::Delete($Guard, $false)");
    expect(lock.indexOf("Clear-DeadGuard $guard")).toBeLessThan(
      lock.indexOf("New-Item -ItemType Directory -Path $guard"),
    );
    expect(lock).not.toMatch(/remove \$LockDir/);
    // Owner files made new on both sides, a guard shared with another taker left, the looks inside
    // one try, and a lock older than the computer's start dead (2.8 a, b).
    expect(lock).toContain("[IO.FileMode]::CreateNew");
    expect(lock).toContain("$owned = New-OwnerFile $LockPid ([string]$PID)");
    expect(lock).toContain("if (-not $owned) { Stop-Install $Busy }");
    expect(lock).toContain("(New-OwnerFile $mine '')");
    expect(lock).toContain(
      "@(Get-ChildItem -LiteralPath $guard -Force -ErrorAction Stop).Count -eq 1",
    );
    expect(lock).not.toContain("[IO.File]::WriteAllText($LockPid");
    expect(lock).toContain("PrefetchParameters' -Name BootId");
    expect(lock).toContain("$boot -ne $BootId");
    expect(lock).not.toContain("LastBootUpTime");
    const dead = lock.slice(at(lock, "function Test-LockDead"), at(lock, "function New-OwnerFile"));
    expect(dead).toMatch(/^function Test-LockDead\(\[string\]\$Dir\) \{\n {2}try \{/);
    // Only what is known is dead: a lock still there that cannot be read is busy (Codex).
    expect(dead).not.toContain("catch { return $true }");
    expect(dead.split("catch { return -not (Test-Path -LiteralPath $Dir) }").length).toBe(3);
    const take = lock.slice(at(lock, "# All of it inside one try"), at(lock, "$Busy ="));
    expect(take).toMatch(
      /^# All of it inside one try[^\n]*\ntry \{\n {2}if \(Test-Path -LiteralPath \$LockDir\)/,
    );
    const release = main.slice(main.lastIndexOf("# Let go only of the lock this run took."));
    expect(release).toContain("$held.Trim() -eq [string]$PID");
    expect(release.slice(0, release.indexOf("}\n}") + 3)).toContain(
      "Remove-Item -LiteralPath $LockDir",
    );
  });

  // Run for real (Codex): a boot file still empty, or one that cannot be read, is passed over and
  // the live number decides; only a lock gone, an earlier start's, or a number gone is dead.
  it.runIf(process.platform === "win32")(
    "tells a lock dead only when it knows, in PowerShell 5.1 and 7 (Windows)",
    () => {
      const from = TEMPLATE.indexOf("function Get-BootId");
      const to = TEMPLATE.indexOf("function New-OwnerFile");
      const work = mkdtempSync(join(tmpdir(), "pompom-ps1-lock-"));
      try {
        const script = `${TEMPLATE.slice(from, to)}
function Lock([string]$Name, [string]$Owner, [string]$Boot) {
  $d = Join-Path '${work}' $Name
  New-Item -ItemType Directory -Path $d | Out-Null
  [IO.File]::WriteAllText((Join-Path $d 'pid'), $Owner)
  [IO.File]::WriteAllText((Join-Path $d 'boot'), $Boot)
  return $d
}
"bootid=[$([bool]$BootId)]"
"empty-boot=[$(Test-LockDead (Lock 'a' ([string]$PID) ''))]"
$held = Lock 'b' ([string]$PID) $BootId
$f = [IO.File]::Open((Join-Path $held 'boot'), 'Open', 'ReadWrite', 'None')
"held-boot=[$(Test-LockDead $held)]"
$f.Close()
"other-start=[$(Test-LockDead (Lock 'c' ([string]$PID) 'earlier-start'))]"
"gone=[$(Test-LockDead (Join-Path '${work}' 'none'))]"
"live=[$(Test-LockDead (Lock 'd' ([string]$PID) $BootId))]"
`;
        const file = join(work, "lock.ps1");
        writeFileSync(file, script);
        const shells = ["powershell", ...(spawnSync("pwsh", ["-v"]).status === 0 ? ["pwsh"] : [])];
        for (const shell of shells) {
          rmSync(join(work, "a"), { recursive: true, force: true });
          for (const n of ["b", "c", "d"]) rmSync(join(work, n), { recursive: true, force: true });
          const r = spawnSync(
            shell,
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
            { encoding: "utf8", timeout: 60_000 },
          );
          // BootId is there on Windows 10 and 11 (checked on the Windows 11 test machine).
          expect(r.stdout.replace(/\r\n/g, "\n").trim(), `${shell}: ${r.stderr}`).toBe(
            "bootid=[True]\nempty-boot=[False]\nheld-boot=[False]\nother-start=[True]\ngone=[True]\nlive=[False]",
          );
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  );

  it("clears the trial when a version is installed again by hand, the kept one too (Codex)", () => {
    const keep = main.slice(at(main, "if ($Keep) {"), at(main, "if (-not $Keep) {"));
    expect(keep).toContain("{ Set-CurrentFolder $Version } else { Clear-Trial }");
    const set = TEMPLATE.slice(
      at(TEMPLATE, "function Set-CurrentFolder"),
      at(TEMPLATE, "function Clear-Trial"),
    );
    expect(set).toContain("Clear-Trial");
  });

  it("sets an earlier install's login service up again once current.txt stands in for the folder link (Codex)", () => {
    const migrate = main.slice(at(main, "# 6a."), at(main, "$addedPath = Add-ToPath"));
    expect(migrate).toContain("-notmatch 'current\\.txt'");
    // The notebook through POMPOM_VAULT, never on cmd.exe's command line, which expands %NAME%.
    expect(migrate).toContain("-ArgumentList @('start') -WindowStyle Hidden");
    expect(migrate).not.toContain("--vault");
    expect(migrate).toContain("$env:POMPOM_VAULT = [string]$def.vault");
    expect(migrate).toContain("finally { $env:POMPOM_VAULT = $vaultWas }");
    expect(migrate).toContain("WaitForExit(90000)");
    expect(at(main, "# 6a.")).toBeGreaterThan(at(main, "$launcherText ="));
    // The link goes only after that, and the service file is read as UTF-8 (Windows PowerShell reads ANSI).
    expect(migrate).toContain("-Encoding UTF8 | ConvertFrom-Json");
    expect(at(main, "\nRemove-LegacyCurrent\n")).toBeGreaterThan(at(main, "WaitForExit(90000)"));
  });

  it("reads every service file as UTF-8, as Windows PowerShell reads ANSI otherwise and a Chinese vault path is lost", () => {
    for (const m of main.matchAll(/Get-Content -LiteralPath [^\n]*ConvertFrom-Json/g))
      expect(m[0]).toContain("-Encoding UTF8");
    expect(main).toContain("ConvertFrom-Json");
  });

  it("repairs current.txt when the version kept because it runs is installed again", () => {
    const keep = main.slice(at(main, "if ($Keep) {"), at(main, "if (-not $Keep) {"));
    expect(keep).toContain("Set-CurrentFolder $Version");
  });

  it("names who else is let in in plain words, never a SID, and counts what new files would take", () => {
    expect(TEMPLATE).not.toMatch(/return \$sid\b|its owner, \$owner"/);
    expect(TEMPLATE).toContain("return (Get-Said $sid)");
    expect(TEMPLATE).toContain("'another account on this computer'");
    expect(TEMPLATE).toContain("$forNew = ([int]$r.InheritanceFlags -band 3) -ne 0");
  });

  // Windows' own PowerShell 5.1 there, which is what reads the install line; elsewhere 7, if it is here.
  const shell = process.platform === "win32" ? "powershell" : "pwsh";
  it.runIf(process.platform === "win32" || spawnSync("pwsh", ["-v"]).status === 0)(
    "is read by PowerShell itself without an error, the template and the release",
    () => {
      const work = mkdtempSync(join(tmpdir(), "pompom-ps1-"));
      try {
        for (const [name, text] of [
          ["template.ps1", TEMPLATE],
          ["release.ps1", stamped()],
        ] as const) {
          const file = join(work, name);
          writeFileSync(file, text);
          const r = spawnSync(
            shell,
            [
              "-NoProfile",
              "-Command",
              `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([IO.File]::ReadAllText('${file}'), [ref]$null, [ref]$e); $e | ForEach-Object { $_.Message }; exit @($e).Count`,
            ],
            { encoding: "utf8" },
          );
          expect(r.stdout + r.stderr, name).toBe("");
          expect(r.status).toBe(0);
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  );

  // The install lines in these build notes are checked wherever the notes are present.
  const docRoot = join(import.meta.dirname, "..");
  const places = [
    "docs/release-plan.md",
    "docs/friends-preview.md",
    "docs/windows-build.md",
  ].filter((file) => existsSync(join(docRoot, file)));
  it.skipIf(!places.length)("is the line the docs give, over HTTPS", () => {
    let lines = 0;
    for (const f of places)
      for (const m of readFileSync(join(docRoot, f), "utf8").matchAll(/irm (\S+) \| iex/g)) {
        lines++;
        expect(m[1], `${f}: ${m[0]}`).toMatch(/^https:\/\//);
      }
    expect(lines).toBeGreaterThanOrEqual(1);
  });

  it("never puts a ? or ! right after a variable inside a string: Windows PowerShell reads it as part of the name (found on Server 2025: uninstall threw)", () => {
    for (const [n, line] of TEMPLATE.split("\n").entries())
      expect(line, `line ${n + 1}`).not.toMatch(/"[^"]*\$[A-Za-z_]\w*[?!][^"]*"/);
  });

  it("keeps a notebook wherever it sits, counting the shipped packages' README files as nothing else (Codex)", () => {
    const f = TEMPLATE.slice(TEMPLATE.indexOf("function Test-HoldsNotes"));
    const body = f.slice(0, f.indexOf("\n}\n"));
    expect(body).toMatch(
      /\.Name -ieq 'pompom\.yaml' -or \$_\.Name -ieq '\.git' -or \(\$_\.Name -like '\*\.md' -and -not/,
    );
    expect(TEMPLATE).toMatch(/-not \$item\.PSIsContainer -and \(\$item\.Name -like '\*\.md'/);
  });

  it("finds no notes in the example notes a version ships, by the rule as it is written", () => {
    const body = TEMPLATE.slice(TEMPLATE.indexOf("function Test-HoldsNotes"));
    // The names the rule goes by, read from it: -ieq and -like both pass over case.
    const rule = body.slice(0, body.indexOf("\n}\n"));
    const whole = [...rule.matchAll(/\$_\.Name -ieq '([^']+)'/g)].map((m) => m[1]);
    const ends = [...rule.matchAll(/\$_\.Name -like '\*([^'*]+)'/g)].map((m) => m[1] as string);
    expect(whole).toEqual(["pompom.yaml", ".git"]);
    expect(ends).toEqual([".md"]);
    const laid = mkdtempSync(join(tmpdir(), "pompom-ps1-examples-"));
    try {
      copyShared(join(import.meta.dirname, ".."), laid, ["packages/core/examples"]);
      const names = readdirSync(laid, { recursive: true, encoding: "utf8" }).map((f) =>
        basename(f).toLowerCase(),
      );
      expect(names).toContain("start here.md.example");
      expect(names.filter((n) => whole.includes(n) || ends.some((e) => n.endsWith(e)))).toEqual([]);
    } finally {
      rmSync(laid, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform === "win32")(
    "finds no notes in the example notes a version ships, and finds one put beside them, in PowerShell 5.1 (Windows)",
    () => {
      const from = TEMPLATE.indexOf("function Test-HoldsNotes");
      const rule = TEMPLATE.slice(from, TEMPLATE.indexOf("\n}\n", from) + 3);
      const work = mkdtempSync(join(tmpdir(), "pompom-ps1-holds-"));
      try {
        const laid = join(work, "0.1.1");
        copyShared(join(import.meta.dirname, ".."), laid, ["packages/core/examples"]);
        const script = join(work, "holds.ps1");
        writeFileSync(script, `${rule}\nTest-HoldsNotes (Join-Path $PSScriptRoot '0.1.1')\n`);
        const holds = () => {
          const r = spawnSync(
            "powershell",
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script],
            { encoding: "utf8", timeout: 60_000 },
          );
          expect(r.status, r.stderr).toBe(0);
          return r.stdout.trim();
        };
        expect(holds()).toBe("False");
        writeFileSync(join(laid, "share/packages/core/examples/Examples/Mine.md"), "my words");
        expect(holds()).toBe("True");
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
    120_000,
  );

  it("copes with no Run key when removing (Codex), and tells the desktop about a changed PATH", () => {
    const get = TEMPLATE.slice(TEMPLATE.indexOf("function Get-SignInValues"));
    expect(get.slice(0, get.indexOf("\n}\n"))).toContain("-ErrorAction SilentlyContinue");
    const set = TEMPLATE.slice(TEMPLATE.indexOf("function Set-UserPath"));
    expect(set.slice(0, set.indexOf("\n}\n"))).toContain("SendMessageTimeout");
  });

  it("removes Open with's Pompom.Markdown with the type, or when no type of that name is left for you or the machine, and keeps it for a type made by hand or another install's (the Windows 11 test machine, Codex recheck)", () => {
    const f = TEMPLATE.slice(TEMPLATE.indexOf("function Remove-MarkdownFileType"));
    const body = f.slice(0, f.indexOf("\n}\n"));
    // Absent from the machine's classes too, which Windows merges with the user's (Codex recheck).
    expect(body).toContain("[Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($typeKey)");
    expect(body).toContain("$typeThere = [bool]$t -or [bool]$m");
    expect(body).toMatch(/if \(\$ours -or -not \$typeThere\) \{ foreach \(\$ext in/);
    // The type itself goes only while it is this install's.
    expect(body).toMatch(/if \(\$ours\) \{ \$cu\.DeleteSubKeyTree\(\$typeKey/);
    expect(at(body, "$typeThere = [bool]$t -or")).toBeLessThan(
      at(body, "DeleteSubKeyTree($typeKey"),
    );
  });

  it("lets an app package's or capability's entry pass, as core's aclWho does (a friend's AppData, 30 October 2026)", () => {
    const f = TEMPLATE.slice(TEMPLATE.indexOf("function Get-OthersWho"));
    const body = f.slice(0, f.indexOf("\n}\n"));
    expect(body).toContain("if ($sid -match '^S-1-15-[23]-') { continue }");
    // After the owner is judged: a package never stands in for the owner.
    expect(at(body, "its owner")).toBeLessThan(at(body, "S-1-15-[23]"));
  });

  // The same, run for real on Windows (Codex's nit): a folder with package and capability entries
  // passes in both modes; an ordinary entry beside them still refuses.
  it.runIf(process.platform === "win32")(
    "passes a folder with app package and capability entries, and still refuses everyone's, in both modes (Windows)",
    () => {
      const from = TEMPLATE.indexOf("$Trusted = @(");
      const to = TEMPLATE.indexOf("\n}\n", TEMPLATE.indexOf("function Get-OthersWho")) + 3;
      const work = mkdtempSync(join(tmpdir(), "pompom-ps1-acl-"));
      const dir = join(work, "f");
      try {
        const script = `$ErrorActionPreference = 'Stop'
$MySid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
${TEMPLATE.slice(from, to)}
$d = '${dir}'
New-Item -ItemType Directory $d | Out-Null
function Grant([string]$sid) {
  $a = Get-Acl -LiteralPath $d
  $id = New-Object Security.Principal.SecurityIdentifier $sid
  $a.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule $id, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
  Set-Acl -LiteralPath $d $a
}
foreach ($s in 'S-1-15-2-1', 'S-1-15-2-2', 'S-1-15-3-1024-1065365936-1281604716-3511738428-1654721687-432734479-3232135806-4053264122') { Grant $s }
"apps=[$(Get-OthersWho $d)] own=[$(Get-OthersWho $d -Own)]"
Grant 'S-1-1-0'
"everyone=[$(Get-OthersWho $d)] own=[$(Get-OthersWho $d -Own)]"
`;
        const file = join(work, "acl.ps1");
        writeFileSync(file, script);
        const r = spawnSync(
          "powershell",
          ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file],
          {
            encoding: "utf8",
          },
        );
        expect(r.stderr).toBe("");
        expect(r.stdout.replace(/\r\n/g, "\n").trim()).toBe(
          "apps=[] own=[]\neveryone=[everyone (Everyone)] own=[everyone (Everyone)]",
        );
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  );

  it("checks the folders before an uninstall removes anything, as an install does, versions\\ and the records too (Codex)", () => {
    const f = TEMPLATE.slice(TEMPLATE.indexOf("function Assert-InstallFolders"));
    const body = f.slice(0, f.indexOf("\n}\n"));
    // The install's folder and versions\ are yours alone, not only free of a link.
    expect(body).toMatch(/foreach \(\$d in @\(\$Root, \$Versions\)\)/);
    expect(body).toContain("Get-OthersWho $d -Own");
    expect(body).toContain("Assert-CurrentIsOurs");
    expect(body).toMatch(/\$Records, \(Join-Path \$Records 'bin'\)/);
    const un = TEMPLATE.slice(TEMPLATE.indexOf("if ($Uninstall) {\n"));
    expect(at(un, "Assert-InstallFolders")).toBeLessThan(at(un, "Invoke-Uninstall"));
    // The install keeps its own call (the folders exist by then), once, and nothing else checks them.
    expect(main.split("Assert-InstallFolders").length).toBe(2);
    expect(main).not.toContain("Assert-OnlyYou $Root");
  });
});

// A release's Windows script (the Windows release's cards, decided
// 5 December 2026): fetched from the repository's GitHub release, kept
// up to date from its latest release, and stamped through the alias the release workflow runs.
describe("the Windows install script for a release", () => {
  const REPO = "withpompom/pompom";
  const FRIENDS = `https://withpompom.com/preview/${"0123456789abcdef".repeat(2)}`;
  const ROOT = join(import.meta.dirname, "..");
  const release = (o: { repo?: string; test?: boolean } = {}) =>
    stampWindowsInstallScript(TEMPLATE, {
      version: "0.1.0",
      repo: o.repo ?? REPO,
      ...(o.test ? { test: true } : { sha256: SUM }),
    });
  /** Runs one of pnpm's scripts as the release workflow does. */
  const pnpm = (args: string[]) =>
    spawnSync("pnpm", ["-s", ...args], {
      cwd: ROOT,
      encoding: "utf8",
      shell: process.platform === "win32",
      timeout: 60_000,
    });

  it("fetches from the repository's GitHub release and names the short install line, with no friends' link", () => {
    const text = release();
    expect(text).toContain(`$Repo = '${REPO}'`);
    expect(text).toContain("$Source = ''");
    expect(text).toContain(`$Line = '${PUBLIC_WINDOWS_LINE}'`);
    expect(text).toContain(`irm ${PUBLIC_WINDOWS_LINE} | iex`);
    expect(text).toContain(
      'else { Get-Https "https://github.com/$Repo/releases/download/v$Version/$Name" $Zip }',
    );
    expect(text).toContain(
      '`"channel`": `"public`", `"base`": `"https://github.com/$Repo/releases/latest/download`"',
    );
    expect(text).not.toMatch(/@POMPOM_|POMPOM_INSTALL_TEST_|test only|http:\/\/|\/preview\//);
    // Neither stamped mode leaves the other's placeholder behind.
    const friends = stampWindowsInstallScript(TEMPLATE, {
      version: "0.1.0",
      source: FRIENDS,
      sha256: SUM,
    });
    expect(friends).toContain("$Repo = ''");
    expect(friends).toContain(`irm ${FRIENDS}/install.ps1 | iex`);
    expect(friends).not.toContain("@POMPOM_");
  });

  it("refuses a stamp with neither or both of repository and link, and a repository named . or ..", () => {
    const v = { version: "0.1.0", sha256: SUM };
    expect(() => stampWindowsInstallScript(TEMPLATE, v)).toThrow(/one of the two/);
    expect(() =>
      stampWindowsInstallScript(TEMPLATE, { ...v, repo: REPO, source: FRIENDS }),
    ).toThrow(/one of the two/);
    for (const repo of ["withpompom/..", "withpompom/.", "withpompom", "a/b/c", "a b/c"])
      expect(() => stampWindowsInstallScript(TEMPLATE, { ...v, repo }), repo).toThrow(/repository/);
    // install.sh's stamp keeps the same pattern.
    for (const repo of ["withpompom/..", "withpompom/."])
      expect(() =>
        stampInstallScript(readFileSync(join(ROOT, "release/install.sh"), "utf8"), {
          version: "0.1.0",
          repo,
          sums: { x64: SUM, arm64: SUM },
        }),
      ).toThrow(/repository/);
    // install.ps1 checks it again, with the same refusal of . and ..
    expect(TEMPLATE).toContain(
      "} elseif ($Repo -cnotmatch '\\A[A-Za-z0-9-]+/[A-Za-z0-9._-]+\\z' -or @('.', '..') -contains $Repo.Split('/')[1]) {",
    );
  });

  it("is a script the friends' signing refuses, while the friends' stamp still passes it (sign-release linkIn)", () => {
    expect(() => linkIn({ "install.ps1": release() })).toThrow(/no friends' link/);
    const friends = stampWindowsInstallScript(TEMPLATE, {
      version: "0.1.0",
      source: FRIENDS,
      sha256: SUM,
    });
    expect(linkIn({ "install.ps1": friends })).toBe(FRIENDS);
  });

  it("checks a release's archive against GitHub's attestation when gh is there and signed in, failing closed", () => {
    const check = main.slice(
      at(main, "# A release's archive, against GitHub's build attestation"),
      at(main, "# 4 and 5. Every entry checked"),
    );
    expect(check).toContain("if (-not $Source -and -not $TestSource -and -not $TestFetch) {");
    // Through Invoke-Quiet alone: gh writes progress to stderr, which Windows PowerShell 5.1 turns
    // into a fatal error under 'Stop' once redirected (the Opus review of draft 2, important 1).
    // github.com's active account alone: an expired second account or host never turns it off.
    expect(check).toContain(
      "$noToken = (Invoke-Quiet $ghExe @('auth', 'token', '--hostname', 'github.com')) -ne 0",
    );
    // Its status is asked only when there is no token: a gh too old to have the command.
    expect(check).toContain(
      "if ($noToken -and (Invoke-Quiet $ghExe @('auth', 'status', '--hostname', 'github.com')) -eq 0) {",
    );
    expect(check).toContain("$env:GH_HOST = 'github.com'");
    expect(check).toContain("} finally { $env:GH_HOST = $ghHost }");
    expect(check).toContain(
      "$verified = Invoke-Quiet $ghExe @('attestation', 'verify', $Zip, '--repo', $Repo, '--signer-workflow', \"$Repo/.github/workflows/release.yml\")",
    );
    expect(check).toContain("if ($verified -ne 0) { Stop-Install");
    expect(check).not.toMatch(/& \$ghExe/);
    const quiet = TEMPLATE.slice(
      at(TEMPLATE, "function Invoke-Quiet"),
      at(TEMPLATE, "function Get-Https"),
    );
    expect(quiet).toContain("$ErrorActionPreference = 'Continue'");
    expect(quiet).toContain("} catch { return 1 }");
    expect(at(main, "if ($sum -ne $Sha256Win32X64)")).toBeLessThan(
      at(main, "# A release's archive, against"),
    );
  });

  it("is stamped through the alias the release workflow runs, and the friends' through the same alias", () => {
    const out = mkdtempSync(join(tmpdir(), "pompom-ps1-stamp-"));
    try {
      const made = pnpm([
        "windows:install-script",
        "--version",
        "0.1.0",
        "--repo",
        REPO,
        "--test",
        "--out",
        out,
      ]);
      expect(made.status, made.stderr).toBe(0);
      expect(existsSync(join(out, "install.sh"))).toBe(false);
      const text = readFileSync(join(out, "install.ps1"), "utf8");
      expect(text).toContain(`$Repo = '${REPO}'`);
      expect(text).toContain("$Source = ''");
      // A Windows stamp names its repository or its link: no default repository under the alias.
      const neither = pnpm([
        "windows:install-script",
        "--version",
        "0.1.0",
        "--test",
        "--out",
        out,
      ]);
      expect(neither.status).not.toBe(0);
      expect(neither.stderr).toMatch(/one of the two/);
      // The link is the Windows script's alone.
      const crossed = pnpm([
        "linux:install-script",
        "--version",
        "0.1.0",
        "--source",
        FRIENDS,
        "--test",
        "--out",
        out,
      ]);
      expect(crossed.status).not.toBe(0);
      expect(crossed.stderr).toMatch(/--windows/);
      const friends = pnpm([
        "windows:install-script",
        "--version",
        "0.1.0",
        "--source",
        FRIENDS,
        "--test",
        "--out",
        out,
      ]);
      expect(friends.status, friends.stderr).toBe(0);
      expect(readFileSync(join(out, "install.ps1"), "utf8")).toContain(`$Source = '${FRIENDS}'`);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  // Run by PowerShell itself where it is (the Windows lane): the test fetch replaces only the
  // fetch, so the template guard, the repository check, the help and the update setting run as they
  // will for a real public install (plan review r2, important 1).
  const shells = [
    ...(process.platform === "win32" ? ["powershell"] : []),
    ...(spawnSync("pwsh", ["-v"]).status === 0 ? ["pwsh"] : []),
  ];
  it.runIf(shells.length > 0)(
    "passes the guard and the repository check, prints the short line, and writes the public update setting (PowerShell)",
    () => {
      const work = mkdtempSync(join(tmpdir(), "pompom-ps1-public-"));
      try {
        // To the first `to` after `from`: the template holds some of these lines more than once.
        const piece = (text: string, from: string, to: string) => {
          const start = at(text, from);
          const end = text.indexOf(to, start);
          expect(end, to).toBeGreaterThan(start);
          return text.slice(start, end);
        };
        const run = (
          name: string,
          script: string,
          env: Record<string, string> = {},
          using: string[] = shells,
        ) => {
          const file = join(work, name);
          writeFileSync(file, script);
          return using.map((shell) => {
            const r = spawnSync(
              shell,
              ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file],
              { encoding: "utf8", timeout: 60_000, env: { ...process.env, ...env } },
            );
            return `${r.stdout}${r.stderr}`.replace(/\r\n/g, "\n");
          });
        };
        const stubs = `function Say([string]$t) { [Console]::Out.WriteLine($t) }
function Stop-Install([string]$w) { [Console]::Out.WriteLine("STOP: $w"); exit 3 }
$TestSource = ''; $TestFetch = '${work}'
`;
        const checks = (text: string) =>
          `${stubs}${piece(text, "$Version = ", "\n# Where Pompom looks for Git")}
${piece(text, "if ($Version -like '@*'", "# 1. Only you can change where Pompom goes")}
'checks passed'
`;
        for (const out of run("ok.ps1", checks(release({ test: true }))))
          expect(out.trim()).toBe("checks passed");
        // Each as PowerShell assigns it; the last ends in a newline, which .NET's $ would let through.
        for (const bad of ["''", "'withpompom/..'", "'@POMPOM_REPO@'", '"withpompom/pompom`n"'])
          for (const out of run(
            "bad.ps1",
            checks(release({ test: true })).replace(`$Repo = '${REPO}'`, `$Repo = ${bad}`),
          ))
            expect(out, bad).toMatch(/^STOP: (not a repository|this is the template)/);

        // The help prints the short line.
        const help = `${stubs}${piece(release({ test: true }), "$Version = ", "\n# Where Pompom looks for Git")}
$Help = $true
${piece(release({ test: true }), "if ($Help) {", "if ($Uninstall) { $NotDone")}`;
        for (const out of run("help.ps1", help))
          expect(out).toContain(`  irm ${PUBLIC_WINDOWS_LINE} | iex`);

        // The update setting a public install leaves.
        const config = join(work, "update.json");
        const update = `${stubs}${piece(release({ test: true }), "$Version = ", "\n# Where Pompom looks for Git")}
$Config = '${config}'
function Test-UpdateConfig { $true }
${piece(release({ test: true }), "if (-not $TestSource -and (Test-Path -LiteralPath $Config -PathType Container))", "} finally {")}`;
        // One shell at a time, each with no file there yet, as on a first install.
        for (const shell of shells) {
          const [out] = run("update.ps1", update, {}, [shell]);
          expect(out, shell).toContain("it checks GitHub for a new version once a day");
          expect(readFileSync(config, "utf8")).toBe(
            `{"enabled": true, "channel": "public", "base": "https://github.com/${REPO}/releases/latest/download"}\n`,
          );
          rmSync(config);
        }

        // The attestation, with Invoke-Quiet standing in for gh: checked for github.com whatever
        // GH_HOST says, a failure stops the install, and only no sign-in there goes without.
        const gate = `$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3
${stubs}$Source = ''; $TestFetch = ''; $Repo = '${REPO}'; $Zip = 'x.zip'
function Get-Command { [pscustomobject]@{ Source = 'gh' } }
function Invoke-Quiet([string]$Exe, [string[]]$Arguments) {
  Say "$($Arguments[0]) $($Arguments[1]) $env:GH_HOST"
  if ($Arguments[1] -eq 'status') { return [int]$env:FAKE_STATUS }
  if ($Arguments[0] -eq 'auth') { return [int]$env:FAKE_TOKEN }
  return [int]$env:FAKE_VERIFY
}
${piece(TEMPLATE, "  # A release's archive, against GitHub's build attestation", "  # 4 and 5. Every entry checked")}
Say "went on $env:GH_HOST"
`;
        const env = { GH_HOST: "git.example", FAKE_TOKEN: "0", FAKE_STATUS: "1", FAKE_VERIFY: "0" };
        for (const out of run("gate.ps1", gate, env))
          expect(out).toBe(
            "auth token git.example\nattestation verify github.com\nChecked its SHA-256 and GitHub's build attestation.\nwent on git.example\n",
          );
        for (const out of run("gate.ps1", gate, { ...env, FAKE_VERIFY: "1" })) {
          expect(out).toContain("STOP: gh could not confirm GitHub's build attestation");
          expect(out).not.toContain("went on");
        }
        for (const out of run("gate.ps1", gate, { ...env, FAKE_TOKEN: "1" })) {
          expect(out).toContain("not signed in to github.com");
          expect(out).not.toContain("attestation verify");
        }
        // Signed in, with a gh too old to say its token: stopped, never let through (Codex).
        for (const out of run("gate.ps1", gate, { ...env, FAKE_TOKEN: "1", FAKE_STATUS: "0" })) {
          expect(out).toContain("STOP: this gh is too old");
          expect(out).not.toContain("went on");
        }

        // The version's own probe, with this Node standing in for the bundled one.
        const version = (name: string, source: string) => {
          const folder = join(work, name);
          mkdirSync(join(folder, "libexec"), { recursive: true });
          mkdirSync(join(folder, "lib"), { recursive: true });
          copyFileSync(process.execPath, join(folder, "libexec", "node.exe"));
          writeFileSync(join(folder, "lib", "main.js"), source);
          return folder;
        };
        if (process.platform === "win32") {
          const good = version("a good one", 'process.stdout.write("x".repeat(300000));');
          const cut = version("cut", "const a = {");
          const hung = version("hung", "setInterval(() => {}, 1000);");
          const probe = `Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
${piece(TEMPLATE, "function Test-Runs", "function Get-Https")}
"good=$(Test-Runs '${good}') cut=$(Test-Runs '${cut}') none=$(Test-Runs '${join(work, "none")}')"
$t = Get-Date
"hung=$(Test-Runs '${hung}' 2)"
if (((Get-Date) - $t).TotalSeconds -gt 30) { 'too slow' }
# Ended with its files let go: the folder can be moved at once.
[IO.Directory]::Move('${hung}', '${hung}-moved'); 'moved'
[IO.Directory]::Move('${hung}-moved', '${hung}')
`;
          for (const out of run("probe.ps1", probe))
            expect(out).toBe("good=True cut=False none=False\nhung=False\nmoved\n");
        }

        // The old copy moved aside and the new one into its place, by the script's own lines.
        const versions = join(work, "versions");
        const dest = join(versions, "0.1.0");
        const swap = `Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
$NotDone = 'Not installed'
function Say([string]$t) { [Console]::Out.WriteLine($t) }
function Stop-Install([string]$w) { throw "STOP: $w" }
function Set-ReaderAccess([string]$v, [string]$verb) { Say "reader $verb"; $script:ReaderAccessDone = $true }
function Set-CurrentFolder { }
function Test-HoldsNotes([string]$p) { Test-Path -LiteralPath (Join-Path $p 'pompom.yaml') }
$Root = '${work}'; $Version = '0.1.0'; $Dest = '${dest}'
$Work = '${join(work, ".install-x")}'; $New = Join-Path $Work 'new'
$Replaced = $null
try {
${piece(TEMPLATE, "  # Moved out of the way whole", "\n  Set-ReaderAccess $Dest '--grant'")}
${piece(TEMPLATE, "} finally {\n  # Stopped between the two moves", "\n}\n\n# The version before is kept")}
`;
        for (const shell of shells)
          for (const [how, notes] of [
            ["whole", false],
            ["whole", true],
            ["no new one", false],
            ["no new one", true],
          ] as const) {
            rmSync(versions, { recursive: true, force: true });
            mkdirSync(dest, { recursive: true });
            mkdirSync(join(work, ".install-x"));
            writeFileSync(join(dest, "old"), "");
            if (notes) writeFileSync(join(dest, "pompom.yaml"), "");
            if (how === "whole") {
              mkdirSync(join(work, ".install-x", "new"));
              writeFileSync(join(work, ".install-x", "new", "fresh"), "");
            }
            const [out] = run("swap.ps1", swap, {}, [shell]);
            const said = `${shell}, ${how}, notes ${notes}: ${out}`;
            const kept = readdirSync(work).filter((n) => n.startsWith("kept-"));
            expect(readdirSync(dest), said).toContain(how === "whole" ? "fresh" : "old");
            expect(kept, said).toHaveLength(how === "whole" && notes ? 1 : 0);
            expect(existsSync(join(work, ".install-x")), said).toBe(false);
            // Closed before a copy with notes moves, and opened again when that copy goes back.
            expect(out.match(/reader --\w+/g) ?? [], said).toEqual(
              notes
                ? how === "whole"
                  ? ["reader --revoke"]
                  : ["reader --revoke", "reader --grant"]
                : [],
            );
            for (const k of kept) rmSync(join(work, k), { recursive: true });
          }

        // A program that writes to stderr and succeeds is judged by its exit code alone, in
        // Windows PowerShell 5.1 too, under the script's own strict mode and 'Stop'.
        const quiet = `Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
${piece(TEMPLATE, "function Invoke-Quiet", "function Get-Https")}
${
  process.platform === "win32"
    ? `"ok=[$(Invoke-Quiet 'cmd.exe' @('/d', '/c', 'echo progress 1>&2'))]"
"failed=[$(Invoke-Quiet 'cmd.exe' @('/d', '/c', 'echo no 1>&2 & exit 3'))]"`
    : `"ok=[$(Invoke-Quiet '/bin/sh' @('-c', 'echo progress >&2'))]"
"failed=[$(Invoke-Quiet '/bin/sh' @('-c', 'echo no >&2; exit 3'))]"`
}
`;
        for (const out of run("quiet.ps1", quiet)) expect(out).toBe("ok=[0]\nfailed=[3]\n");

        // The notebook's question, with nobody at a keyboard: no, whatever its input says.
        const asked = (answer: string) => `Set-StrictMode -Version 3
$ErrorActionPreference = 'Stop'
function Say([string]$t) { [Console]::Out.WriteLine($t) }
$TestAnswer = '${answer}'; $Interactive = $true
${piece(TEMPLATE, "function AskYes", "# Runs the launcher for at most")}
"said=$(AskYes 'Now?')"
`;
        // Lines waiting in the input, as a bare Return would read: AskKept alone says yes to them.
        writeFileSync(join(work, "ask.ps1"), `${asked("")}"kept=$(AskKept 'Now?')"\n`);
        for (const shell of shells) {
          const r = spawnSync(
            shell,
            ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(work, "ask.ps1")],
            { encoding: "utf8", timeout: 60_000, input: "\r\n\r\n" },
          );
          expect(r.stdout, shell).toContain("said=False");
          expect(r.stdout, shell).toContain("kept=yes");
        }
        for (const out of run("ask.ps1", asked("yes")))
          expect(out).toBe("Now? [Y/n] yes\nsaid=True\n");
        for (const out of run("ask.ps1", asked("no")))
          expect(out).toBe("Now? [Y/n] no\nsaid=False\n");

        // Both test variables at once are refused.
        const block = piece(TEMPLATE, "# >>> test only", "# <<< test only");
        for (const out of run("both.ps1", `${block}\n'not refused'\n`, {
          POMPOM_INSTALL_TEST_SOURCE: work,
          POMPOM_INSTALL_TEST_FETCH: work,
        }))
          expect(out).toContain("not both");
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  );
});
