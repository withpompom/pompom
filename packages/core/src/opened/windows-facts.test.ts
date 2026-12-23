// Part 1's Windows half (docs/markdown-reader-step4-plan.md): the hidden and system attributes at
// every read, write and listing, and the writer's facts (an access list of its own; named streams,
// the internet mark). Stand-ins answer for Windows on every system; the last block runs on the
// Windows runner alone, against Windows itself.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listFolder } from "./files.ts";
import { makeGrant } from "./grants.ts";
import { type ReachGuard, reach } from "./reach.ts";
import {
  ATTR_HIDDEN,
  ATTR_SYSTEM,
  FACTS_CHUNK,
  type FactsAsk,
  FOLDER_KEEP_MS,
  factsSettled,
  readFactsAnswer,
  sddlDacl,
  sddlOwner,
  securityDiffers,
  useFactsRunner,
  type WinFacts,
  windowsFacts,
} from "./windows-facts.ts";
import { cannotWrite, hashOf, saveOpened, type WriteFacts } from "./writer.ts";

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT = "0123456789abcdef";
const ME = "S-1-5-21-1-2-3-1001";
const ADMINS = "S-1-5-32-544";
/** A plain file's writer facts: inherited entries only, owned by the user Pompom runs as. */
const plainDeep = {
  ownAcl: false,
  sddl: `O:${ME}G:${ME}D:AI(A;ID;FA;;;SY)(A;ID;FA;;;${ME})`,
  owner: ME,
  me: [ME],
};
let root: string;
const put = (rel: string, text = "x\n") => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-winfacts-")));
  process.env.POMPOM_GRANTS_DIR = join(root, "..", `${root.split(/[\\/]/).pop()}-grants`);
});
afterEach(() => {
  useFactsRunner(undefined);
  // Retried: a holder ended a moment ago may still be letting go of its file (Windows CI).
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  rmSync(process.env.POMPOM_GRANTS_DIR as string, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

const own = {
  home: "/nobody",
  vault: "/nobody/Pompom",
  cache: "/nobody/cache",
  machine: "/nobody/machine",
  backups: "/nobody/Pompom Backups",
  drop: "/nobody/drop",
};

describe("the hidden and system attributes, through a grant", () => {
  it("refuses a read, a write and a new file below a folder hidden by attribute", () => {
    put("docs/open/a.md");
    put("docs/secret/b.md");
    const grant = makeGrant(VAULT, { kind: "folder", path: join(root, "docs"), by: "cli" }).grant;
    const asked: string[][] = [];
    const guard: ReachGuard = {
      own,
      terminal: false,
      hidden: (paths) => {
        asked.push([...paths]);
        return paths.map((p) => p.endsWith("secret"));
      },
    };
    expect(reach(grant, "open/a.md", "read", guard)).toMatchObject({ ok: true });
    // Asked of each name below the grant's root, the file included, never of the root.
    expect(asked[0]).toEqual([join(root, "docs", "open"), join(root, "docs", "open", "a.md")]);
    for (const want of ["read", "write"] as const)
      expect(reach(grant, "secret/b.md", want, guard)).toMatchObject({
        ok: false,
        message: "Pompom does not open hidden files.",
      });
    expect(reach(grant, "secret/new.md", "create", guard)).toMatchObject({
      ok: false,
      message: "Pompom does not open hidden files.",
    });
    // A new file's own name is not asked (it is not there yet), only its folders.
    expect(asked.at(-1)).toEqual([join(root, "docs", "secret")]);
  });

  it("refuses a file hidden by attribute, and one whose attributes are not told", () => {
    put("docs/a.md");
    const grant = makeGrant(VAULT, { kind: "folder", path: join(root, "docs"), by: "cli" }).grant;
    const hidden: ReachGuard = { own, terminal: false, hidden: (ps) => ps.map(() => true) };
    expect(reach(grant, "a.md", "read", hidden)).toMatchObject({ ok: false, code: "refused" });
    const unknown: ReachGuard = { own, terminal: false, hidden: (ps) => ps.map(() => undefined) };
    expect(reach(grant, "a.md", "read", unknown)).toMatchObject({
      ok: false,
      message: "Pompom could not tell whether that file is hidden. Try again.",
    });
  });

  it("leaves hidden files and folders out of a listing, and says when it could not tell", () => {
    put("a.md");
    put("desktop/b.md");
    put("sys/c.md");
    put("open/d.md");
    put("unknown/e.md");
    const attrs = (paths: readonly string[]) =>
      paths.map((p) =>
        p.endsWith("b.md") || p.endsWith("sys") ? true : p.endsWith("unknown") ? undefined : false,
      );
    expect(listFolder(root, undefined, { attrs, mounts: () => ["/"] })).toEqual({
      files: ["a.md", "open/d.md"],
      capped: false,
      incomplete: true,
    });
    // The watcher's count (hidden: true) covers everything, attributes not asked.
    expect(listFolder(root, undefined, { hidden: true, attrs, mounts: () => ["/"] }).files).toEqual(
      ["a.md", "desktop/b.md", "open/d.md", "sys/c.md", "unknown/e.md"],
    );
  });
});

describe("Windows' names through a folder grant (opened new, opened write)", () => {
  it("refuses a new file or a write under a name Windows would read as another", () => {
    put("docs/a.md");
    const grant = makeGrant(VAULT, { kind: "folder", path: join(root, "docs"), by: "cli" }).grant;
    const win: ReachGuard = {
      own,
      terminal: false,
      system: "win32",
      hidden: (ps) => ps.map(() => false),
    };
    for (const rel of ["a.md.", "a.md ", "a.md:x.md", "CON.md", "sub /a.md", "nul/a.md"]) {
      for (const want of ["create", "write"] as const)
        expect(reach(grant, rel, want, win), `${want} ${rel}`).toMatchObject({
          ok: false,
          code: "refused",
        });
    }
    expect(reach(grant, "b.md", "create", win)).toMatchObject({ ok: true });
    expect(reach(grant, "a.md", "write", win)).toMatchObject({ ok: true });
  });
});

describe("Windows' facts, asked once per change", () => {
  it("asks only what is not known at its present status, in one call", () => {
    put("a.md");
    put("b.md");
    const calls: FactsAsk[][] = [];
    useFactsRunner((asks) => {
      calls.push(asks);
      return new Map(
        asks.map((a) => [a.p, a.deep ? { attrs: 0x20, ...plainDeep } : { attrs: 0x20 }]),
      );
    });
    const a = join(root, "a.md");
    const b = join(root, "b.md");
    windowsFacts([a, b]);
    expect(calls).toEqual([
      [
        { p: a, deep: false },
        { p: b, deep: false },
      ],
    ]);
    windowsFacts([a, b]);
    expect(calls).toHaveLength(1);
    // The writer's facts wanted: asked again, deep, for that one.
    windowsFacts([], [a]);
    expect(calls[1]).toEqual([{ p: a, deep: true }]);
    // Known deep now: not asked again.
    windowsFacts([], [a]);
    expect(calls).toHaveLength(2);
    // Changed on disk: asked again.
    writeFileSync(b, "longer text\n");
    windowsFacts([b]);
    expect(calls[2]).toEqual([{ p: b, deep: false }]);
    // Gone: not known, never asked.
    expect(windowsFacts([join(root, "gone.md")]).get(join(root, "gone.md"))).toBeNull();
    expect(calls).toHaveLength(3);
  });

  it("keeps a folder's answer by its identity for a while, as its files change", async () => {
    put("f/a.md");
    let n = 0;
    useFactsRunner((asks) => {
      n++;
      return new Map(asks.map((a) => [a.p, { attrs: 0x10 }]));
    });
    const f = join(root, "f");
    const t = Date.now();
    windowsFacts([f], [], t);
    // A save inside moves the folder's times: still known.
    writeFileSync(join(f, "b.md"), "new\n");
    windowsFacts([f], [], t + 1000);
    expect(n).toBe(1);
    // Older than that: the answer kept is used, and read again in the background.
    useFactsRunner(undefined);
    useFactsRunner((asks) => {
      n++;
      return new Map(asks.map((a) => [a.p, { attrs: n > 1 ? 0x12 : 0x10 }]));
    });
    n = 0;
    windowsFacts([f], [], t);
    expect(windowsFacts([f], [], t + FOLDER_KEEP_MS + 1).get(f)).toEqual({ attrs: 0x10 });
    await factsSettled();
    expect(n).toBe(2);
    expect(windowsFacts([f]).get(f)).toEqual({ attrs: 0x12 });
    expect(n).toBe(2);
  });

  it("asks many paths in calls of FACTS_CHUNK", () => {
    const names = Array.from({ length: FACTS_CHUNK * 2 + 1 }, (_, i) => `n${i}.md`);
    for (const n of names) put(n);
    const sizes: number[] = [];
    useFactsRunner((asks) => {
      sizes.push(asks.length);
      return new Map(asks.map((a) => [a.p, { attrs: 0x20 }]));
    });
    const got = windowsFacts(names.map((n) => join(root, n)));
    expect(sizes).toEqual([FACTS_CHUNK, FACTS_CHUNK, 1]);
    expect([...got.values()].every((f) => f?.attrs === 0x20)).toBe(true);
  });

  it("keeps nothing PowerShell could not read, and asks again next time", () => {
    put("a.md");
    let n = 0;
    useFactsRunner((asks) => {
      n++;
      return new Map(asks.map((a) => [a.p, null]));
    });
    const a = join(root, "a.md");
    expect(windowsFacts([a]).get(a)).toBeNull();
    expect(windowsFacts([a]).get(a)).toBeNull();
    expect(n).toBe(2);
  });

  it("reads only the script's own shape of answer", () => {
    const got = readFactsAnswer([
      { path: "C:\\a.md", attrs: ATTR_HIDDEN | ATTR_SYSTEM },
      { path: "C:\\b.md", attrs: 32, other: 1, ...plainDeep, ownAcl: true, me: [ME, 3] },
      { path: "C:\\c.md", error: true },
      { path: "C:\\d.md", attrs: "32" },
      { attrs: 1 },
      null,
    ]);
    expect(got.get("C:\\a.md")).toEqual({ attrs: 6 });
    // A list of who Pompom is with anything but SIDs in it is not taken.
    expect(got.get("C:\\b.md")).toEqual({
      attrs: 32,
      ownAcl: true,
      sddl: plainDeep.sddl,
      owner: ME,
    });
    expect(got.get("C:\\c.md")).toBeNull();
    expect(got.get("C:\\d.md")).toBeNull();
    expect(got.size).toBe(4);
    expect(readFactsAnswer({ not: "a list" }).size).toBe(0);
  });
});

describe("the writer on Windows: what a save by rename would lose", () => {
  const facts = (w: WinFacts | null): WriteFacts => ({
    system: "win32",
    attributes: () => [],
    groups: () => [],
    windows: () => w,
  });

  it("saves a plain file", () => {
    put("a.md");
    expect(cannotWrite(join(root, "a.md"), facts({ attrs: 32, ...plainDeep }))).toBeUndefined();
    // Made by an administrator's elevated process: owned by the group Windows gives what it makes.
    const byAdmins = { ...plainDeep, owner: ADMINS, me: [ME, ADMINS] };
    expect(cannotWrite(join(root, "a.md"), facts({ attrs: 32, ...byAdmins }))).toBeUndefined();
  });

  it("opens read only when the file belongs to someone else (Codex)", () => {
    put("a.md");
    const theirs = { attrs: 32, ...plainDeep, owner: "S-1-5-21-1-2-3-1002" };
    expect(cannotWrite(join(root, "a.md"), facts(theirs))).toBe(
      "This file belongs to someone else on this computer.",
    );
    // Owned by the user, while what Pompom makes is owned by Administrators (an elevated
    // process on Windows Server): its copy would change the owner (Claude review).
    const mine = { attrs: 32, ...plainDeep, me: [ME, ADMINS] };
    expect(cannotWrite(join(root, "a.md"), facts(mine))).toBe(
      "This file belongs to someone else on this computer.",
    );
    // Its owner not told: not known, read only.
    const { owner: _, ...unknown } = theirs;
    expect(cannotWrite(join(root, "a.md"), facts(unknown))).toMatch(/could not read/);
  });

  it("compares a copy's owner and access list with the original's, not how they were made (Codex)", () => {
    const inherited = `O:${ME}G:${ME}D:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;${ME})`;
    expect(sddlOwner(inherited)).toBe(ME);
    expect(sddlOwner("O:BAG:SYD:(A;;FA;;;SY)")).toBe("BA");
    expect(sddlDacl("O:BAG:SYD:P(A;;FA;;;SY)S:AI")).toBe("P(A;;FA;;;SY)");
    // The same entries: the same, whether or not the copy says it was auto-inherited.
    expect(securityDiffers(inherited, inherited.replace("D:AI", "D:"))).toBe(false);
    // Moved from a folder whose entries it kept: the copy inherits the present folder's.
    const moved = `${inherited}(A;ID;0x1200a9;;;WD)`;
    expect(securityDiffers(moved, inherited)).toBe(true);
    expect(securityDiffers(inherited.replace("D:AI", "D:PAI"), inherited)).toBe(true);
    expect(securityDiffers(inherited, inherited.replace(`O:${ME}`, "O:BA"))).toBe(true);
    expect(securityDiffers("", inherited)).toBe(true);
  });

  it("opens read only with an access list of its own, or when it could not be read", () => {
    put("a.md");
    const f = join(root, "a.md");
    expect(cannotWrite(f, facts({ attrs: 32, ...plainDeep, ownAcl: true }))).toMatch(
      /access list of its own/,
    );
    expect(cannotWrite(f, facts(null))).toMatch(/could not read/);
    expect(cannotWrite(f, facts({ attrs: 32 }))).toMatch(/could not read/);
  });

  it("opens read only with other hard links, as everywhere", () => {
    put("a.md");
    linkSync(join(root, "a.md"), join(root, "b.md"));
    expect(cannotWrite(join(root, "a.md"), facts({ attrs: 32, ...plainDeep }))).toMatch(
      /hard links/,
    );
  });
});

const onWindows = process.platform === "win32";
const run = (program: string, args: string[]) =>
  execFileSync(program, args, { stdio: "ignore", windowsHide: true });

/**
 * Another program holding `file` open with no sharing for `ms` (an editor, a virus check): started
 * at the moment asked, and waited for until it holds the file (its mark file appears).
 */
function holdFor(file: string, ms: number): ChildProcess {
  const mark = `${file}.held`;
  const script = `$h = [IO.File]::Open($env:HELD_FILE, 'Open', 'Read', 'None'); Set-Content -LiteralPath $env:HELD_MARK -Value x; Start-Sleep -Milliseconds ${ms}; $h.Close()`;
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, HELD_FILE: file, HELD_MARK: mark },
    // Never the folder the save is working in (the process is inside it then): Windows cannot
    // remove a folder another process has as its working folder (afterEach's EPERM, Windows CI).
    cwd: dirname(root),
    stdio: "ignore",
    windowsHide: true,
  });
  const until = Date.now() + 20_000;
  while (!existsSync(mark) && Date.now() < until)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  return child;
}

describe.runIf(onWindows)("on Windows itself", () => {
  // The writer takes a copy as made during this save by its birth time on Windows (writer.ts,
  // "made now"): CopyFileW gives the copy the original's change time, and a new birth time.
  it("gives a copy a birth time of its making", () => {
    put("orig.md", "x\n");
    const orig = join(root, "orig.md");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
    const before = Date.now();
    copyFileSync(orig, join(root, "copy.md"), constants.COPYFILE_EXCL);
    const o = statSync(orig);
    const c = statSync(join(root, "copy.md"));
    // The fact the writer relies on; the change time is said only, as Windows does not promise it.
    expect(
      c.birthtimeMs,
      `copy's change ${c.ctimeMs}, original's ${o.ctimeMs}`,
    ).toBeGreaterThanOrEqual(before - 50);
  });

  it("reads the hidden and system attributes, and a plain file's facts", () => {
    put("plain.md");
    put("hid/a.md");
    run("attrib.exe", ["+h", join(root, "hid")]);
    const plain = join(root, "plain.md");
    const got = windowsFacts([join(root, "hid"), plain], [plain]);
    expect(((got.get(join(root, "hid"))?.attrs ?? 0) & ATTR_HIDDEN) !== 0).toBe(true);
    expect(got.get(plain)).toMatchObject({ ownAcl: false });
    expect(listFolder(root).files).toEqual(["plain.md"]);
  });

  it("sees an access list of its own", () => {
    put("acl.md");
    run("icacls.exe", [join(root, "acl.md"), "/grant", "*S-1-1-0:(R)"]);
    expect(cannotWrite(join(root, "acl.md"))).toMatch(/access list of its own/);
  });

  it("keeps the internet mark and other named streams through a save", () => {
    put("web.md", "# From the web\n");
    const f = join(root, "web.md");
    writeFileSync(`${f}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
    writeFileSync(`${f}:extra`, "kept");
    expect(cannotWrite(f)).toBeUndefined();
    const earlier = { keep: () => {}, made: () => {} } as never;
    saveOpened(f, Buffer.from("# Saved\n"), hashOf(readFileSync(f)), { earlier });
    expect(readFileSync(f, "utf8")).toBe("# Saved\n");
    expect(readFileSync(`${f}:Zone.Identifier`, "utf8")).toMatch(/ZoneId=3/);
    expect(readFileSync(`${f}:extra`, "utf8")).toBe("kept");
  });

  it("refuses to save a file moved here with the entries it inherited elsewhere (Codex)", () => {
    put("here/keep.md");
    // Everyone may read what the shared folder holds; the file keeps that entry when moved.
    mkdirSync(join(root, "shared"));
    run("icacls.exe", [join(root, "shared"), "/grant", "*S-1-1-0:(OI)(R)"]);
    put("shared/b.md", "# Moved\n");
    const f = join(root, "here", "b.md");
    renameSync(join(root, "shared", "b.md"), f);
    expect(cannotWrite(f)).toBeUndefined();
    const earlier = { keep: () => {}, made: () => {} } as never;
    expect(() =>
      saveOpened(f, Buffer.from("# Saved\n"), hashOf(readFileSync(f)), { earlier }),
    ).toThrow(/change who may read this file/);
    expect(readFileSync(f, "utf8")).toBe("# Moved\n");
    // A file made here saves, and its next save compares nothing (known from the first).
    const k = join(root, "here", "keep.md");
    saveOpened(k, Buffer.from("one\n"), hashOf(readFileSync(k)), { earlier });
    expect(windowsFacts([], [k]).get(k)).toMatchObject({ verified: true });
    saveOpened(k, Buffer.from("two\n"), hashOf(readFileSync(k)), { earlier });
    expect(readFileSync(k, "utf8")).toBe("two\n");
  });

  it("waits out a file held open for a moment, and says so when it stays held", () => {
    const earlier = { keep: () => {}, made: () => {} } as never;
    put("short.md", "# One\n");
    const short = join(root, "short.md");
    // Held for 200 ms just before the rename: the waits (550 ms in all) outlast it.
    saveOpened(short, Buffer.from("# Two\n"), hashOf(readFileSync(short)), {
      earlier,
      beforeRename: () => void holdFor(short, 200),
    });
    expect(readFileSync(short, "utf8")).toBe("# Two\n");
    put("long.md", "# One\n");
    const long = join(root, "long.md");
    let holder: ChildProcess | undefined;
    expect(() =>
      saveOpened(long, Buffer.from("# Two\n"), hashOf(readFileSync(long)), {
        earlier,
        beforeRename: () => {
          holder = holdFor(long, 5000);
        },
      }),
    ).toThrow(/Another program has this file open/);
    holder?.kill();
    // Read once the holder has let go.
    let text: string | undefined;
    for (const until = Date.now() + 10_000; text === undefined && Date.now() < until; ) {
      try {
        text = readFileSync(long, "utf8");
      } catch {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
    expect(text).toBe("# One\n");
  });

  it("follows a junction out of a grant and refuses it as outside", () => {
    put("docs/a.md");
    put("elsewhere/secret.md");
    symlinkSync(join(root, "elsewhere"), join(root, "docs", "out"), "junction");
    const grant = makeGrant(VAULT, { kind: "folder", path: join(root, "docs"), by: "cli" }).grant;
    expect(existsSync(join(root, "docs", "out", "secret.md"))).toBe(true);
    expect(reach(grant, "out/secret.md", "read", { own, terminal: false })).toMatchObject({
      ok: false,
      code: "outside",
    });
    expect(reach(grant, "a.md", "read", { own, terminal: false })).toMatchObject({ ok: true });
  });
});
