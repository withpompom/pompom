// The picture comparison (scripts/screens-compare.ts), the kept runs (scripts/screens-history.ts)
// and screens:changes (scripts/screens-changes.ts), with small pictures made here and git and the
// screens run stood in for.
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { chooseSince, type Deps, pnpm, screensChanges } from "../scripts/screens-changes.ts";
import { compareAndReport, compareDirs, MIN_PIXELS } from "../scripts/screens-compare.ts";
import { keepRun, listRuns, runLabel } from "../scripts/screens-history.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-screens-compare-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A white picture with `changed` pixels of the first row (and on) painted black. */
function picture(width: number, height: number, changed = 0): Buffer {
  const png = new PNG({ width, height });
  png.data.fill(255);
  for (let i = 0; i < changed; i++) {
    png.data[i * 4] = 0;
    png.data[i * 4 + 1] = 0;
    png.data[i * 4 + 2] = 0;
  }
  return PNG.sync.write(png);
}

function folder(name: string, files: Record<string, Buffer>): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  for (const [f, b] of Object.entries(files)) writeFileSync(join(d, f), b);
  return d;
}

describe("comparing two folders", () => {
  test("identical pictures are the same, even when their bytes differ", () => {
    const same = picture(40, 30);
    // The same pixels written again as RGB without alpha: not equal bytes, equal pixels.
    const recoded = PNG.sync.write(PNG.sync.read(same), { colorType: 2 });
    expect(recoded.equals(same)).toBe(false);
    const r = compareDirs(
      folder("a", { "x.png": same, "y.png": same }),
      folder("b", { "x.png": same, "y.png": recoded }),
    );
    expect(r.counts).toEqual({ same: 2, changed: 0, new: 0, gone: 0 });
  });

  test("a change below the minimum count of pixels is the same, at the minimum it is changed", () => {
    const before = folder("a", { "below.png": picture(40, 30), "at.png": picture(40, 30) });
    const after = folder("b", {
      "below.png": picture(40, 30, MIN_PIXELS - 1),
      "at.png": picture(40, 30, MIN_PIXELS),
    });
    const r = compareDirs(before, after);
    expect(Object.fromEntries(r.entries.map((e) => [e.name, e.kind]))).toEqual({
      "below.png": "same",
      "at.png": "changed",
    });
    expect(r.entries.find((e) => e.name === "at.png")?.pixels).toBe(MIN_PIXELS);
  });

  test("the minimum and the colour threshold can be set", () => {
    const before = folder("a", { "x.png": picture(40, 30) });
    const after = folder("b", { "x.png": picture(40, 30, 50) });
    expect(compareDirs(before, after, { minPixels: 51 }).counts.same).toBe(1);
    expect(compareDirs(before, after, { minPixels: 50 }).counts.changed).toBe(1);
    // Black on white is about the largest difference there is: even a high threshold catches it.
    expect(compareDirs(before, after, { threshold: 0.9 }).counts.changed).toBe(1);
    const grey = new PNG({ width: 40, height: 30 });
    grey.data.fill(250);
    const faint = folder("c", { "x.png": PNG.sync.write(grey) });
    expect(compareDirs(before, faint).counts.same).toBe(1);
    expect(compareDirs(before, faint, { threshold: 0 }).counts.changed).toBe(1);
  });

  test("a picture whose size changed is changed, even with no pixel differing where both have one", () => {
    const before = folder("a", { "x.png": picture(40, 30) });
    // One row taller and white: transparent padding against white is the only difference.
    const after = folder("b", { "x.png": picture(40, 31) });
    const diffDir = join(dir, "diff");
    const r = compareDirs(before, after, { diffDir });
    expect(r.entries[0]).toMatchObject({ kind: "changed", size: "40×30 to 40×31" });
    const diff = PNG.sync.read(readFileSync(join(diffDir, "x.png")));
    expect([diff.width, diff.height]).toEqual([40, 31]);
    // Even a size change of one pixel that pixelmatch would count under the minimum.
    const thin = folder("c", { "x.png": picture(41, 30) });
    expect(compareDirs(before, thin, { minPixels: 1000 }).counts.changed).toBe(1);
  });

  test("antialiasing is ignored: a soft edge drawn with other shades is the same", () => {
    /** Black, two shades of grey softening the edge, then white. */
    const edge = (g: number) => {
      const png = new PNG({ width: 20, height: 20 });
      for (let y = 0; y < 20; y++)
        for (let x = 0; x < 20; x++) {
          const v = x < 9 ? 0 : x === 9 ? g : x === 10 ? 255 - g : 255;
          png.data.set([v, v, v, 255], (y * 20 + x) * 4);
        }
      return PNG.sync.write(png);
    };
    const r = compareDirs(folder("a", { "x.png": edge(80) }), folder("b", { "x.png": edge(170) }), {
      minPixels: 1,
    });
    expect(r.entries[0]).toMatchObject({ kind: "same", pixels: 0 });
  });

  test("new and gone pictures", () => {
    const r = compareDirs(
      folder("a", {
        "kept.png": picture(4, 4),
        "gone.png": picture(4, 4),
        "notes.txt": Buffer.from("x"),
      }),
      folder("b", { "kept.png": picture(4, 4), "new.png": picture(4, 4) }),
    );
    expect(r.counts).toEqual({ same: 1, changed: 0, new: 1, gone: 1 });
    expect(r.entries.map((e) => [e.name, e.kind])).toEqual([
      ["new.png", "new"],
      ["gone.png", "gone"],
      ["kept.png", "same"],
    ]);
  });

  test("only the names asked for, when a list is given", () => {
    const r = compareDirs(
      folder("a", { "base.png": picture(4, 4), "other.png": picture(4, 4) }),
      folder("b", { "base.png": picture(4, 4, 16), "other.png": picture(4, 4, 16) }),
      { names: ["base.png", "missing.png"], minPixels: 1 },
    );
    expect(r.entries.map((e) => e.name)).toEqual(["base.png"]);
  });
});

describe("the report", () => {
  test("shows only what is not the same, most changed first, then new and gone", () => {
    const before = folder("before", {
      "small.png": picture(10, 10),
      "large.png": picture(10, 10),
      "same.png": picture(10, 10),
      "b-gone.png": picture(10, 10),
    });
    const after = folder("after", {
      "small.png": picture(10, 10, 20),
      "large.png": picture(10, 10, 60),
      "same.png": picture(10, 10),
      "a-new.png": picture(10, 10),
    });
    const r = compareAndReport(before, after);
    // Inside the after folder, never beside it: the after folder's parent may be committed.
    expect(r.page).toBe(join(after, "compare", "compare.html"));
    expect(readdirSync(dir).sort()).toEqual(["after", "before"]);
    expect(r.entries.map((e) => e.name)).toEqual([
      "a-new.png",
      "b-gone.png",
      "large.png",
      "small.png",
      "same.png",
    ]);
    const html = readFileSync(r.page, "utf8");
    expect(html).toContain("1 same, 2 changed, 1 new, 1 gone");
    expect(html).not.toContain("same.png");
    expect(html).not.toMatch(/<script/i);
    const order = ["a-new.png", "b-gone.png", "large.png", "small.png"].map((n) =>
      html.indexOf(`<h2>${n}</h2>`),
    );
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(html).toContain("60.0% of pixels changed");
    expect(html).toContain("20.0% of pixels changed");
    // Before, after and the diff, each a file beside the page.
    expect(html).toContain('src="../../before/large.png"');
    expect(html).toContain('src="../large.png"');
    expect(html).toContain('src="compare-diff/large.png"');
    expect(readdirSync(join(after, "compare", "compare-diff")).sort()).toEqual([
      "large.png",
      "small.png",
    ]);
  });

  test("every name is escaped", () => {
    const name = process.platform === "win32" ? "a&c'.png" : `a<b>&"c'.png`;
    const r = compareAndReport(
      folder("before", { [name]: picture(4, 4) }),
      folder("after", { [name]: picture(4, 4, 16) }),
      { minPixels: 1 },
    );
    const html = readFileSync(r.page, "utf8");
    expect(html).not.toContain(name);
    expect(html).not.toContain("<b>");
    expect(html).toContain(
      process.platform === "win32"
        ? "<h2>a&amp;c&#39;.png</h2>"
        : "<h2>a&lt;b&gt;&amp;&quot;c&#39;.png</h2>",
    );
    // In an address, encoded first and then escaped.
    expect(html).toContain(`src="../${encodeURIComponent(name).replaceAll("'", "&#39;")}"`);
  });

  test("says when every picture is the same", () => {
    const r = compareAndReport(
      folder("before", { "x.png": picture(4, 4) }),
      folder("after", { "x.png": picture(4, 4) }),
    );
    expect(readFileSync(r.page, "utf8")).toContain("Every picture is the same.");
  });
});

describe("the kept runs", () => {
  const run = (label: string) => ({
    label,
    commit: label.replace("-dirty", ""),
    dirty: label.endsWith("-dirty"),
  });

  test("keeps the last 5 runs, newest first, and replaces a run of the same label", () => {
    const out = folder("out", { "x.png": picture(4, 4), "axe.json": Buffer.from("{}") });
    const history = join(dir, "history");
    for (let i = 1; i <= 7; i++) keepRun(history, out, run(`c${i}`), new Date(2026, 9, i));
    expect(listRuns(history).map((r) => r.label)).toEqual(["c7", "c6", "c5", "c4", "c3"]);
    expect(readdirSync(join(history, "c7")).sort()).toEqual(["run.json", "x.png"]);
    keepRun(history, out, run("c4"), new Date(2026, 9, 20));
    expect(listRuns(history).map((r) => r.label)).toEqual(["c4", "c7", "c6", "c5", "c3"]);
    // A folder without a record is not a run, and is left alone.
    mkdirSync(join(history, "compare-diff"));
    keepRun(history, out, run("c8"), new Date(2026, 9, 21));
    expect(listRuns(history).map((r) => r.label)).toEqual(["c8", "c4", "c7", "c6", "c5"]);
    expect(existsSync(join(history, "compare-diff"))).toBe(true);
  });

  test("a run whose record cannot be read is skipped and left alone", () => {
    const out = folder("out", { "x.png": picture(4, 4) });
    const history = join(dir, "history");
    keepRun(history, out, run("c1"), new Date(2026, 9, 1));
    mkdirSync(join(history, "cut"));
    writeFileSync(join(history, "cut", "run.json"), '{"commit": "c');
    mkdirSync(join(history, "odd"));
    writeFileSync(join(history, "odd", "run.json"), "null");
    expect(listRuns(history).map((r) => r.label)).toEqual(["c1"]);
    for (let i = 2; i <= 7; i++) keepRun(history, out, run(`c${i}`), new Date(2026, 9, i));
    expect(existsSync(join(history, "cut"))).toBe(true);
    expect(existsSync(join(history, "odd"))).toBe(true);
  });

  test("a run of a working tree with changes is marked dirty", () => {
    const repo = join(dir, "repo");
    mkdirSync(repo);
    const g = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    g("init", "-q");
    g(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "one",
    );
    const clean = runLabel(repo);
    expect(clean.dirty).toBe(false);
    expect(clean.label).toMatch(/^[0-9a-f]{12}$/);
    writeFileSync(join(repo, "changed.txt"), "x");
    expect(runLabel(repo)).toEqual({
      label: `${clean.commit}-dirty`,
      commit: clean.commit,
      dirty: true,
    });
    const history = join(dir, "history");
    keepRun(history, folder("out", { "x.png": picture(4, 4) }), runLabel(repo));
    expect(listRuns(history)[0]).toMatchObject({ label: `${clean.commit}-dirty`, dirty: true });
  });
});

describe("screens:changes", () => {
  const HEAD_PARENT = "a".repeat(40);
  const OTHER = "b".repeat(40);
  const HEAD = "c".repeat(40);
  /** git stood in for: HEAD, its parent, one other commit, and a record of every call. */
  function stub(over: Partial<Deps> = {}) {
    const calls: string[][] = [];
    const deps: Deps = {
      git(args) {
        calls.push(args);
        if (args[0] === "rev-parse" && args[1] === "--verify") {
          if (args[3] === "HEAD^1^{commit}") return HEAD_PARENT;
          if (args[3] === "other^{commit}") return OTHER;
          if (args[3] === "head^{commit}") return HEAD;
          throw new Error("unknown revision");
        }
        if (args[0] === "rev-parse")
          return (args[2] === "HEAD" ? HEAD : (args[2] as string)).slice(0, 12);
        return "";
      },
      run: async () => {},
      copy: () => {},
      tempDir: () => mkdtempSync(join(dir, "tmp-")),
      remove: (d) => rmSync(d, { recursive: true, force: true }),
      ...over,
    };
    return { deps, calls };
  }

  test("compares with the first parent of HEAD unless --since names another commit", () => {
    expect(chooseSince(stub().deps)).toEqual({ commit: HEAD_PARENT, label: "a".repeat(12) });
    expect(chooseSince(stub().deps, "other")).toEqual({ commit: OTHER, label: "b".repeat(12) });
    expect(() => chooseSince(stub().deps, "nowhere")).toThrow("There is no commit nowhere.");
  });

  test("uses a kept run of that commit and takes nothing", async () => {
    const history = join(dir, "history");
    keepRun(
      history,
      folder("old", { "x.png": picture(4, 4) }),
      { label: "a".repeat(12), commit: "a".repeat(12), dirty: false },
      new Date(2026, 9, 1),
    );
    keepRun(
      history,
      folder("new", { "x.png": picture(4, 4, 16) }),
      { label: "c".repeat(12), commit: "c".repeat(12), dirty: false },
      new Date(2026, 9, 2),
    );
    const { deps, calls } = stub({
      run: async () => {
        throw new Error("should not run");
      },
    });
    const r = await screensChanges(dir, history, { minPixels: 1 }, deps);
    expect(r.counts.changed).toBe(1);
    expect(r.page).toBe(join(history, "compare.html"));
    expect(calls.some((c) => c[0] === "worktree")).toBe(false);
  });

  test("takes the earlier run in a worktree with today's script, then compares", async () => {
    const history = join(dir, "history");
    keepRun(
      history,
      folder("new", { "x.png": picture(4, 4, 16) }),
      { label: "c".repeat(12), commit: "c".repeat(12), dirty: false },
      new Date(2026, 9, 2),
    );
    const ran: string[][] = [];
    const copied: string[] = [];
    const { deps, calls } = stub({
      copy: (_from, to) => void copied.push(to),
      run: async (_p, args, cwd) => {
        ran.push(args.filter((a) => a !== process.env.npm_execpath));
        // The screens run draws its pictures into the worktree's out folder.
        if (args.includes("scripts/screens.ts"))
          folder(join(cwd.slice(dir.length + 1), "design/screens/out"), { "x.png": picture(4, 4) });
      },
    });
    const r = await screensChanges(dir, history, { minPixels: 1 }, deps);
    const add = calls.find((c) => c[0] === "worktree" && c[1] === "add") as string[];
    expect(add.slice(2)).toEqual(["--detach", expect.any(String), HEAD_PARENT]);
    expect(copied.map((c) => c.slice(add[3]?.length))).toContain(
      join("/", "scripts", "screens.ts"),
    );
    expect(ran.map((a) => a.join(" "))).toEqual([
      "install --frozen-lockfile",
      "--filter @pompom/web build",
      "exec tsx --conditions=source scripts/screens.ts",
    ]);
    expect(calls.some((c) => c[0] === "worktree" && c[1] === "remove")).toBe(true);
    expect(r.counts.changed).toBe(1);
    // The taken run is kept, dated before the newest, so the newest stays newest.
    expect(listRuns(history).map((x) => x.label)).toEqual(["c".repeat(12), "a".repeat(12)]);
  });

  test("stops with a clear message when the earlier run cannot be taken, and compares nothing", async () => {
    const history = join(dir, "history");
    keepRun(
      history,
      folder("new", { "x.png": picture(4, 4) }),
      { label: "c".repeat(12), commit: "c".repeat(12), dirty: false },
      new Date(2026, 9, 2),
    );
    const { deps, calls } = stub({
      run: async (_p, args) => {
        if (args.includes("build")) throw new Error("vite: cannot find module");
      },
    });
    await expect(screensChanges(dir, history, {}, deps)).rejects.toThrow(
      `Could not take the screens run for ${"a".repeat(12)}: the step "build the web app" failed (vite: cannot find module). Nothing was compared.`,
    );
    expect(calls.some((c) => c[0] === "worktree" && c[1] === "remove")).toBe(true);
    expect(existsSync(join(history, "compare.html"))).toBe(false);
    expect(listRuns(history).map((x) => x.label)).toEqual(["c".repeat(12)]);
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp-"))).toEqual([]);
  });

  /** Only a newer run, of HEAD, so the run of HEAD's parent has to be taken. */
  function onlyHeadKept(): string {
    const history = join(dir, "history");
    keepRun(
      history,
      folder("new", { "x.png": picture(4, 4) }),
      { label: "c".repeat(12), commit: "c".repeat(12), dirty: false },
      new Date(2026, 9, 2),
    );
    return history;
  }

  test("on Ctrl-C the running step is stopped, the worktree removed and nothing compared", async () => {
    const history = onlyHeadKept();
    const before = process.listenerCount("SIGINT");
    let stopped = false;
    const { deps, calls } = stub({
      run: (_p, args, _cwd, signal) => {
        if (!args.includes("build")) return Promise.resolve();
        // Ctrl-C reaches this script, which stops the running step instead of exiting at once.
        expect(process.listenerCount("SIGINT")).toBe(before + 1);
        return new Promise((_done, fail) => {
          signal.addEventListener("abort", () => {
            stopped = true;
            fail(new Error("stopped by SIGTERM"));
          });
          (process.listeners("SIGINT").at(-1) as () => void)();
        });
      },
    });
    await expect(screensChanges(dir, history, {}, deps)).rejects.toThrow(
      `Stopped while taking the screens run for ${"a".repeat(12)}. Nothing was compared.`,
    );
    expect(stopped).toBe(true);
    expect(calls.some((c) => c[0] === "worktree" && c[1] === "remove")).toBe(true);
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp-"))).toEqual([]);
    expect(process.listenerCount("SIGINT")).toBe(before);
    expect(existsSync(join(history, "compare.html"))).toBe(false);
  });

  test("Ctrl-C between steps also stops before anything is compared", async () => {
    const history = onlyHeadKept();
    const { deps } = stub({
      copy: () => (process.listeners("SIGTERM").at(-1) as () => void)(),
    });
    await expect(screensChanges(dir, history, {}, deps)).rejects.toThrow(
      `Stopped while taking the screens run for ${"a".repeat(12)}. Nothing was compared.`,
    );
    expect(listRuns(history).map((x) => x.label)).toEqual(["c".repeat(12)]);
  });

  test("if git cannot remove the worktree, its folder is still removed and git forgets it", async () => {
    const history = onlyHeadKept();
    const before = process.listenerCount("SIGINT");
    const order: string[] = [];
    const base = stub().deps;
    const { deps } = stub({
      git(args) {
        if (args[0] === "worktree" && args[1] === "remove") throw new Error("locked");
        if (args[0] === "worktree" && args[1] === "prune") {
          order.push("prune");
          throw new Error("broken");
        }
        return base.git(args);
      },
      remove: (d) => {
        order.push("remove");
        rmSync(d, { recursive: true, force: true });
      },
      run: async (_p, args) => {
        if (args.includes("build")) throw new Error("vite: cannot find module");
      },
    });
    await expect(screensChanges(dir, history, {}, deps)).rejects.toThrow(
      '"build the web app" failed',
    );
    expect(order).toEqual(["remove", "prune"]);
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp-"))).toEqual([]);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  test("takes no run of a commit whose server would put grants in this Mac's own folder", async () => {
    const history = onlyHeadKept();
    const base = stub().deps;
    const { deps, calls } = stub({
      git(args) {
        if (args[0] === "grep") throw new Error("exit code 1");
        return base.git(args);
      },
    });
    await expect(screensChanges(dir, history, {}, deps)).rejects.toThrow(
      "its server comes from before 21 October 2026",
    );
    expect(calls.some((c) => c[0] === "worktree")).toBe(false);
    expect(existsSync(join(history, "compare.html"))).toBe(false);
  });

  test("refuses when the newest kept run is not of HEAD, or is the --since run itself", async () => {
    const history = join(dir, "history");
    keepRun(
      history,
      folder("old", { "x.png": picture(4, 4) }),
      { label: "a".repeat(12), commit: "a".repeat(12), dirty: false },
      new Date(2026, 9, 1),
    );
    // Screens ran on HEAD's parent, then a merge, and no new run.
    await expect(screensChanges(dir, history, {}, stub().deps)).rejects.toThrow(
      `The newest kept run is of ${"a".repeat(12)}, not of HEAD (${"c".repeat(12)}): run pnpm screens first.`,
    );
    keepRun(
      history,
      folder("new", { "x.png": picture(4, 4) }),
      { label: "c".repeat(12), commit: "c".repeat(12), dirty: false },
      new Date(2026, 9, 2),
    );
    await expect(screensChanges(dir, history, { since: "head" }, stub().deps)).rejects.toThrow(
      `The newest kept run is the run of ${"c".repeat(12)} itself`,
    );
    // A run of HEAD with changes may be compared with HEAD itself.
    keepRun(
      history,
      folder("dirty", { "x.png": picture(4, 4, 16) }),
      { label: `${"c".repeat(12)}-dirty`, commit: "c".repeat(12), dirty: true },
      new Date(2026, 9, 3),
    );
    const r = await screensChanges(dir, history, { since: "head", minPixels: 1 }, stub().deps);
    expect(r.counts.changed).toBe(1);
  });

  test("a bad --threshold stops with a message, not a stack trace", () => {
    const a = folder("a", {});
    const r = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../scripts/screens-compare.ts"), a, a, "--threshold", "abc"],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(2);
    expect(r.stderr.trim()).toBe("--threshold needs a number of 0 or more");
  });

  test("the worktree is installed by the pnpm running this, a script or a program", () => {
    expect(pnpm("/opt/pnpm/bin/pnpm.cjs")).toEqual([process.execPath, ["/opt/pnpm/bin/pnpm.cjs"]]);
    expect(pnpm("/opt/pnpm12/node_modules/pnpm/pnpm")).toEqual([
      "/opt/pnpm12/node_modules/pnpm/pnpm",
      [],
    ]);
    expect(pnpm("/usr/lib/node_modules/npm/bin/npm-cli.js")).toEqual(["pnpm", []]);
    expect(pnpm("")).toEqual(["pnpm", []]);
  });

  test("with no kept run, says to run the screens first", async () => {
    await expect(screensChanges(dir, join(dir, "history"), {}, stub().deps)).rejects.toThrow(
      "No kept screens run yet: run pnpm screens first.",
    );
  });
});
