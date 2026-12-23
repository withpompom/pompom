import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Context } from "../commands/context.ts";
import type { BrowserFound } from "../platform/browsers.ts";
import {
  ADD_SCRIPT,
  addResultOf,
  checkLocalName,
  declinedFile,
  hostsAddresses,
  type LocalNameParts,
  localNameCommand,
  localNameFirst,
  localNameFix,
  localNameReport,
  needsSystemAnswer,
  windowCommand,
} from "./local-name.ts";

const OLD = "24.6.0";
const NEW = "25.5.0";
const LINE = "127.0.0.1 pompom.localhost # added by Pompom\n";

describe("what /etc/hosts gives the name", () => {
  it("reads only lines that are not commented out, with several names on a line", () => {
    expect(hostsAddresses("# 127.0.0.1 pompom.localhost\n")).toEqual([]);
    expect(hostsAddresses("127.0.0.1 other.test pompom.localhost x\n")).toEqual(["127.0.0.1"]);
    expect(hostsAddresses("127.0.0.1 pompom.localhost.example\n")).toEqual([]);
    expect(hostsAddresses("::1\tPompom.Localhost # mine\r\n")).toEqual(["::1"]);
    expect(hostsAddresses("127.0.0.1 x # pompom.localhost\n")).toEqual([]);
  });
});

describe("the check", () => {
  const check = (release: string, hosts: string | null) =>
    checkLocalName({
      release,
      hosts: () => {
        if (hosts === null) throw new Error("no");
        return hosts;
      },
    });

  it("answers each case, a line pointing elsewhere first", () => {
    expect(check(NEW, "")).toBe("works");
    expect(check(NEW, null)).toBe("works");
    expect(check(NEW, "10.0.0.1 pompom.localhost\n")).toBe("elsewhere");
    expect(check(OLD, "10.0.0.1 pompom.localhost\n")).toBe("elsewhere");
    expect(check(OLD, `${LINE}10.0.0.1 pompom.localhost\n`)).toBe("elsewhere");
    expect(check(OLD, LINE)).toBe("works");
    expect(check(OLD, "::1 pompom.localhost\n")).toBe("works");
    expect(check(OLD, "0:0:0:0:0:0:0:1 pompom.localhost\n")).toBe("works");
    expect(check(OLD, "127.0.0.1 localhost\n")).toBe("missing");
    expect(check(OLD, null)).toBe("unreadable");
  });

  it("knows which browsers answer the name themselves; one it cannot name does not", () => {
    expect(needsSystemAnswer("safari")).toBe(true);
    expect(needsSystemAnswer(undefined)).toBe(true);
    for (const b of ["chrome", "edge", "brave", "arc", "chromium", "firefox"] as const)
      expect(needsSystemAnswer(b)).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("the script that runs as root", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pompom-hosts-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** The real text, run against a file of our own with the cache commands stood in for. */
  const run = (start: string, times = 1) => {
    const file = join(dir, "hosts");
    writeFileSync(file, start);
    const swaps: [string, string][] = [
      ["f=/private/etc/hosts", `f=${file}`],
      ["/usr/bin/dscacheutil -flushcache", "true"],
      ["/usr/bin/killall -HUP mDNSResponder", "true"],
    ];
    let script = ADD_SCRIPT;
    for (const [a, b] of swaps) {
      expect(script, a).toContain(a);
      script = script.replace(a, b);
    }
    expect(script).not.toContain("/private/etc/hosts");
    for (let i = 0; i < times; i++) expect(spawnSync("/bin/sh", ["-c", script]).status).toBe(0);
    return readFileSync(file, "utf8");
  };
  const BOTH = `${LINE}::1 pompom.localhost # added by Pompom\n`;

  it("adds both addresses to an empty file, and adds nothing the second time", () => {
    expect(run("")).toBe(BOTH);
    expect(run("", 3)).toBe(BOTH);
  });
  it("starts a new line when the file has no last newline", () => {
    expect(run("127.0.0.1 localhost")).toBe(`127.0.0.1 localhost\n${BOTH}`);
  });
  it("adds only what is absent", () => {
    expect(run("127.0.0.1 a pompom.localhost b\n")).toBe(
      "127.0.0.1 a pompom.localhost b\n::1 pompom.localhost # added by Pompom\n",
    );
    expect(run(BOTH)).toBe(BOTH);
  });
  it("does not count a line that is commented out or names something longer", () => {
    expect(run("#127.0.0.1 pompom.localhost\n127.0.0.1 pompom.localhost.x\n")).toBe(
      `#127.0.0.1 pompom.localhost\n127.0.0.1 pompom.localhost.x\n${BOTH}`,
    );
  });
  it("refuses a link, another kind of file, or a missing one, and changes nothing", () => {
    const file = join(dir, "real");
    writeFileSync(file, "x\n");
    const link = join(dir, "link");
    symlinkSync(file, link);
    const script = (at: string) => ADD_SCRIPT.replace("f=/private/etc/hosts", `f=${at}`);
    expect(spawnSync("/bin/sh", ["-c", script(link)]).status).toBe(3);
    expect(spawnSync("/bin/sh", ["-c", script(dir)]).status).toBe(3);
    expect(spawnSync("/bin/sh", ["-c", script(join(dir, "absent"))]).status).toBe(3);
    expect(readFileSync(file, "utf8")).toBe("x\n");
  });
  it.skipIf(process.getuid?.() === 0)("refuses a file it does not own", () => {
    const script = ADD_SCRIPT.replace("f=/private/etc/hosts", "f=/etc/passwd");
    expect(spawnSync("/bin/sh", ["-c", script]).status).toBe(3);
  });
  it.skipIf(process.getuid?.() === 0)("an error reading the file is not 'not found'", () => {
    const file = join(dir, "locked");
    writeFileSync(file, "x\n");
    chmodSync(file, 0);
    const script = ADD_SCRIPT.replace("f=/private/etc/hosts", `f=${file}`);
    expect(spawnSync("/bin/sh", ["-c", script]).status).toBe(4);
    chmodSync(file, 0o600);
    expect(readFileSync(file, "utf8")).toBe("x\n");
  });
  it("is built only from the three constants named here", () => {
    const source = readFileSync(join(import.meta.dirname, "local-name.ts"), "utf8");
    const text = source.slice(
      source.indexOf("ADD_SCRIPT = `"),
      source.indexOf("`;\nconst WINDOW_WORDS"),
    );
    expect([...text.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]).sort()).toEqual([
      "HOST",
      "HOSTS_FILE",
      "MARKER",
    ]);
  });
  it("reaches the window as arguments, the script's text never in the AppleScript", () => {
    const [program, args] = windowCommand();
    expect(program).toBe("/usr/bin/osascript");
    expect(args[0]).toBe("-e");
    expect(args[1]).toContain("(item 1 of argv)");
    expect(args[1]).toContain("with administrator privileges");
    expect(args[1]).not.toContain("/etc/hosts");
    expect(args[2]).toBe(ADD_SCRIPT);
  });
});

describe("what the password window's ending means", () => {
  it("cancelled, added, or a failure in plain words that never prints the script", () => {
    expect(addResultOf(null, "")).toBe("added");
    expect(addResultOf(new Error("x"), "execution error: User canceled. (-128)")).toBe("cancelled");
    expect(addResultOf(new Error("x"), " nope \n")).toEqual({ failed: "nope" });
    const long = Object.assign(new Error(`Command failed: osascript ${ADD_SCRIPT}`), {
      killed: true,
    });
    expect(addResultOf(long, "")).toEqual({
      failed: "the password window was left open too long.",
    });
    expect(addResultOf(new Error(`Command failed: ${ADD_SCRIPT}`), "")).toEqual({
      failed: "the system refused.",
    });
  });
});

describe.skipIf(process.platform === "win32")("the check's reading of the file", () => {
  it("reads only a plain file", () => {
    const dir = mkdtempSync(join(tmpdir(), "pompom-hosts-"));
    expect(checkLocalName({ release: OLD, hostsFile: dir })).toBe("unreadable");
    const f = join(dir, "hosts");
    writeFileSync(f, LINE);
    expect(checkLocalName({ release: OLD, hostsFile: f })).toBe("works");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe.skipIf(process.platform !== "darwin")("before a browser opens", () => {
  let machine: string;
  const saved = process.env.POMPOM_HOME;
  beforeEach(() => {
    machine = mkdtempSync(join(tmpdir(), "pompom-machine-"));
    process.env.POMPOM_HOME = machine;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.POMPOM_HOME;
    else process.env.POMPOM_HOME = saved;
    rmSync(machine, { recursive: true, force: true });
  });

  const CHROME = { name: "chrome", label: "Chrome" } as BrowserFound;

  /** A context with the system stood in for; what was said and asked comes back with it. */
  function setup(o: {
    hosts?: string;
    release?: string;
    browser?: "safari" | "chrome" | undefined;
    answer?: string | null | (() => Promise<string | null>);
    add?: LocalNameParts["add"];
    atScreen?: boolean;
    noAsk?: boolean;
    found?: BrowserFound[];
  }) {
    const said: string[] = [];
    const asked: string[] = [];
    const added = { n: 0 };
    let hosts = o.hosts ?? "127.0.0.1 localhost\n";
    const parts: LocalNameParts = {
      release: o.release ?? OLD,
      hosts: () => hosts,
      defaultBrowser: async () => ("browser" in o ? o.browser : "safari"),
      browsers: () => o.found ?? [CHROME],
      askMs: 20,
      add:
        o.add ??
        (async () => {
          added.n++;
          hosts += LINE;
          return "added";
        }),
    };
    const answer = "answer" in o ? o.answer : "";
    const ask = async (q: string, _f: string, signal?: AbortSignal) => {
      asked.push(q);
      if (typeof answer === "function") {
        await answer();
        return signal?.aborted ? null : "";
      }
      return answer ?? null;
    };
    const ctx = {
      options: {
        https: { localName: parts, atScreen: o.atScreen ?? true },
        shell: o.noAsk ? {} : { ask },
      },
      progress: (l: string) => said.push(l),
    } as unknown as Context;
    return { ctx, said, asked, added };
  }

  it("asks, then adds, for Safari on a Mac that needs it", async () => {
    const t = setup({});
    await localNameFirst(t.ctx);
    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toContain("Safari on this Mac can't find");
    expect(t.added.n).toBe(1);
    expect(t.said).toEqual(["Added. Safari can find Pompom now."]);
  });

  it.each([
    ["macOS 26", { release: NEW }],
    ["the line is there", { hosts: LINE }],
    ["a browser that answers itself", { browser: "chrome" as const }],
    ["not at the screen", { atScreen: false }],
  ])("asks nothing when %s", async (_n, o) => {
    const t = setup(o);
    await localNameFirst(t.ctx);
    expect(t.asked).toEqual([]);
    expect(t.added.n).toBe(0);
    expect(t.said).toEqual([]);
  });

  it("asks for a browser it cannot name, in words that do not claim Safari", async () => {
    const t = setup({ browser: undefined });
    await localNameFirst(t.ctx);
    expect(t.asked[0]).toContain("Your browser may not find");
  });

  it("with --in chrome on a Safari Mac, asks nothing", async () => {
    const t = setup({});
    await localNameFirst(t.ctx, "chrome");
    expect(t.asked).toEqual([]);
  });

  it.each([
    ["no terminal", { answer: null }],
    ["--json", { noAsk: true }],
  ])("with %s, no window and no record, only the line", async (_n, o) => {
    const t = setup(o);
    await localNameFirst(t.ctx);
    expect(t.added.n).toBe(0);
    expect(existsSync(declinedFile())).toBe(false);
    expect(t.said).toHaveLength(1);
    expect(t.said[0]).toContain("pompom open --in chrome");
  });

  it("a question not answered in time counts as unanswered", async () => {
    const t = setup({ answer: () => new Promise((r) => setTimeout(() => r(""), 60)) });
    await localNameFirst(t.ctx);
    expect(t.added.n).toBe(0);
    expect(existsSync(declinedFile())).toBe(false);
    expect(t.said[0]).toContain("Safari can't find");
  });

  it("n is remembered: asked once, then only the line", async () => {
    const a = setup({ answer: "n" });
    await localNameFirst(a.ctx);
    expect(a.added.n).toBe(0);
    expect(existsSync(declinedFile())).toBe(true);
    const b = setup({});
    await localNameFirst(b.ctx);
    expect(b.asked).toEqual([]);
    expect(b.said[0]).toContain("Safari can't find");
    // Moved to Chrome since: no more line.
    const c = setup({ browser: "chrome" });
    await localNameFirst(c.ctx);
    expect(c.said).toEqual([]);
  });

  it("a cancelled window is remembered; another failure is not", async () => {
    const a = setup({ add: async () => "cancelled" });
    await localNameFirst(a.ctx);
    expect(existsSync(declinedFile())).toBe(true);
    rmSync(declinedFile());
    const b = setup({ add: async () => ({ failed: "boom" }) });
    await localNameFirst(b.ctx);
    expect(existsSync(declinedFile())).toBe(false);
    expect(b.said).toEqual(["Pompom could not add the line: boom"]);
  });

  it("never throws for a failing step", async () => {
    const t = setup({
      add: async () => {
        throw new Error("no");
      },
    });
    await expect(localNameFirst(t.ctx)).resolves.toBeUndefined();
    expect(t.said[0]).toContain("no");
  });

  it("says a line pointing elsewhere and changes nothing, whichever the browser", async () => {
    const t = setup({ hosts: "10.0.0.1 pompom.localhost\n", browser: "chrome" });
    await localNameFirst(t.ctx);
    expect(t.asked).toEqual([]);
    expect(t.said[0]).toContain("somewhere other than this computer");
  });

  it("names no other browser when none is installed", async () => {
    const t = setup({ answer: null, found: [] });
    await localNameFirst(t.ctx);
    expect(t.said[0]).toContain("Install Chrome or Firefox");
  });

  it("local-name: silent with nothing to do; after a no says how; n says nothing changed", async () => {
    const quiet = setup({ hosts: LINE });
    await localNameCommand(quiet.ctx);
    expect(quiet.said).toEqual([]);
    const no = setup({ answer: "n" });
    await localNameCommand(no.ctx);
    expect(no.said).toEqual(["Nothing was changed."]);
    const again = setup({});
    await localNameCommand(again.ctx);
    expect(again.asked).toEqual([]);
    expect(again.said[0]).toContain("pompom doctor --fix");
  });

  it("doctor --fix adds whichever the browser, ignores a no, and clears it", async () => {
    await localNameFirst(setup({ answer: "n" }).ctx);
    const t = setup({ browser: "chrome" });
    await localNameFix(t.ctx);
    expect(t.added.n).toBe(1);
    expect(existsSync(declinedFile())).toBe(false);
  });

  it("doctor --fix with nobody to answer shows no window", async () => {
    const t = setup({ answer: null });
    await localNameFix(t.ctx);
    expect(t.added.n).toBe(0);
    expect(t.said[0]).toContain("was not added");
  });

  it("doctor --fix forgets a no once the line is there by hand", async () => {
    await localNameFirst(setup({ answer: "n" }).ctx);
    await localNameFix(setup({ hosts: LINE }).ctx);
    expect(existsSync(declinedFile())).toBe(false);
  });

  it("local-name asks nothing for a browser that answers the name itself", async () => {
    const t = setup({ browser: "chrome" });
    await localNameCommand(t.ctx);
    expect(t.asked).toEqual([]);
  });

  it("doctor --fix remembers a no and a cancelled window, not an unanswered question", async () => {
    await localNameFix(setup({ answer: "n" }).ctx);
    expect(existsSync(declinedFile())).toBe(true);
    rmSync(declinedFile());
    await localNameFix(setup({ add: async () => "cancelled" }).ctx);
    expect(existsSync(declinedFile())).toBe(true);
    rmSync(declinedFile());
    await localNameFix(setup({ answer: null }).ctx);
    expect(existsSync(declinedFile())).toBe(false);
  });

  it("a test that gives no stand-in for the window never reaches it", async () => {
    const t = setup({});
    (t.ctx.options as { https: unknown }).https = {
      atScreen: true,
      localName: { release: OLD, hosts: () => "", defaultBrowser: async () => "safari" },
    };
    await localNameFirst(t.ctx);
    expect(t.said[0]).toContain("not under the test runner");
  });

  it("doctor --fix over SSH says to run it at the Mac, and shows no window", async () => {
    const t = setup({ atScreen: false });
    await localNameFix(t.ctx);
    expect(t.added.n).toBe(0);
    expect(t.said[0]).toContain("at the Mac itself");
  });

  it("doctor's report for each answer, changing nothing", async () => {
    await localNameFirst(setup({ answer: "n" }).ctx);
    const before = readFileSync(declinedFile(), "utf8");
    const report = async (o: Parameters<typeof setup>[0]) => localNameReport(setup(o).ctx);
    expect(await report({ hosts: LINE })).toMatchObject({ answer: "works", state: "ok" });
    expect(await report({ browser: "chrome" })).toMatchObject({ answer: "missing", state: "ok" });
    expect(await report({})).toMatchObject({ answer: "missing", state: "fail", declined: true });
    expect(await report({ hosts: "1.1.1.1 pompom.localhost" })).toMatchObject({
      answer: "elsewhere",
      state: "fail",
    });
    expect(readFileSync(declinedFile(), "utf8")).toBe(before);
  });
});
