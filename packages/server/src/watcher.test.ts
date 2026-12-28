import { EventEmitter } from "node:events";
import {
  chmodSync,
  existsSync,
  type FSWatcher,
  watch as fsWatch,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { platform } from "@pompom/core";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { ChangeScheduler, watchVault as startWatch, WATCH_PROBLEMS } from "./watcher.ts";

// Close every real watch even if an assertion fails, before its temporary folders are removed.
const watches: ReturnType<typeof startWatch>[] = [];
// The probe that proves a recursive watch live (docs/watcher-start-plan.md) is off unless a test
// asks for it: the tests of what events are told would otherwise also see the probe's check.
const watchVault: typeof startWatch = (root, onChange, o = {}) => {
  const w = startWatch(root, onChange, { probe: false, ...o });
  watches.push(w);
  return w;
};
afterEach(() => {
  for (const w of watches.splice(0)) w.close();
});
const dir = mkdtempSync(join(tmpdir(), "pompom-watch-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A wait for a change to be told, with how long it took printed when over half a second, so a run
 * that passes still shows a slow machine or a slow watcher. The 1 second budget itself is measured
 * elsewhere, on a quiet machine (the benches); these tests ask only whether a change is told at all.
 */
const late = async <T>(what: string, told: Promise<T>): Promise<T> => {
  const from = Date.now();
  const value = await told;
  const ms = Date.now() - from;
  if (ms > 500) console.info(`watcher: ${what} told after ${ms} ms`);
  return value;
};
/**
 * Waited for, not timed: on a busy machine the system tells a change late (12 December 2026).
 *
 * `again` makes the change once more, every half second until it is told, and only on a Mac. There,
 * with one watch per folder, each watch taken or let go starts anew the one stream they all share, and
 * what changes in a new stream's first moments is thrown away, never told late
 * (docs/watcher-start-plan.md): a single save may be lost for good, however long a test waits. Pompom
 * never watches that way on a Mac. On Linux, where it does, a change made once must be told.
 */
const soon = (what: string, check: () => void, again?: () => void) => {
  const repeat = platform().watchStartsDeaf ? again : undefined;
  let last = Date.now();
  let times = 0;
  const tried = () => {
    try {
      check();
    } catch (error) {
      if (repeat && Date.now() - last >= 500) {
        last = Date.now();
        times++;
        repeat();
      }
      throw error;
    }
  };
  return late(what, vi.waitFor(tried, { timeout: repeat ? 10_000 : 5000, interval: 25 })).finally(
    () => {
      if (times) console.info(`watcher: ${what} made again ${times} times`);
    },
  );
};
/**
 * A watch that hears: on a Mac the recursive watch proves itself through its own probe first, as it
 * does in Pompom, and what that told is set aside. So a change made once after this must be told.
 */
const hearing = async (
  root: string,
  seen: (string[] | "all")[],
  o: NonNullable<Parameters<typeof startWatch>[2]>,
) => {
  const proves = platform().watchStartsDeaf && !o.eachFolder;
  let live = false;
  const w = watchVault(root, (c) => seen.push(c), {
    ...o,
    ...(proves ? { probe: true, onProbe: (s) => (live ||= s === "live") } : {}),
  });
  if (proves)
    await vi.waitFor(() => expect(live && seen.includes("all")).toBe(true), {
      timeout: 15_000,
      interval: 25,
    });
  await wait(200);
  if (proves) seen.length = 0;
  return w;
};

test("bursts of changes merge into one job at a time, and 'all' takes over", async () => {
  const jobs: (string[] | "all")[] = [];
  let release: () => void = () => {};
  const s = new ChangeScheduler(async (job) => {
    jobs.push(job);
    await new Promise<void>((r) => (release = r));
  });
  s.add(["a.md"]);
  for (let i = 0; i < 100; i++) s.add([`n${i}.md`]);
  s.add("all");
  s.add(["b.md"]);
  release();
  await wait(10);
  release();
  await wait(10);
  expect(jobs).toEqual([["a.md"], "all"]);
});

test("during a full check a folder's own change, as Windows sends when something in it is read, waits for the check to end; at other times, or a file's, it is told", async () => {
  const root = join(dir, "noise");
  mkdirSync(join(root, "A"), { recursive: true });
  writeFileSync(join(root, "A", "x.md"), "x");
  let tell!: (event: "change" | "rename", name: string) => void;
  const watch = ((_: string, _o: unknown, on: (e: "change" | "rename", n: string) => void) => {
    tell = on;
    return Object.assign(new EventEmitter(), { close() {} }) as unknown as FSWatcher;
  }) as unknown as typeof fsWatch;
  const told = async (
    folderChangeIsNoise: boolean,
    event: "change" | "rename",
    name: string,
    checking = true,
  ) => {
    const seen: (string[] | "all")[] = [];
    const w = watchVault(root, (x) => seen.push(x), {
      delayMs: 10,
      eachFolder: false,
      folderChangeIsNoise,
      fullCheckRunning: () => checking,
      watch,
    });
    tell(event, name);
    await wait(80);
    w.close();
    return seen.flat();
  };
  expect(await told(true, "change", "A")).toEqual([]);
  // A folder moved in says "rename": what is in it is read, as ever.
  expect(await told(true, "rename", "A")).toContain("A/x.md");
  expect(await told(true, "change", "A/x.md")).toEqual(["A/x.md"]);
  // Elsewhere a folder's change still counts, and on Windows outside a full check: it may be access
  // given back to the folder, and nothing else would find what is in it.
  expect(await told(false, "change", "A")).toContain("A/x.md");
  expect(await told(true, "change", "A", false)).toContain("A/x.md");
  // One told during a full check is judged when the check ends: it may be access given back.
  let checking = true;
  const later: (string[] | "all")[] = [];
  const w = watchVault(root, (x) => later.push(x), {
    delayMs: 10,
    eachFolder: false,
    folderChangeIsNoise: true,
    fullCheckRunning: () => checking,
    watch,
  });
  tell("change", "A");
  await wait(350);
  expect(later).toEqual([]);
  checking = false;
  await wait(400);
  w.close();
  expect(later.flat()).toContain("A/x.md");
});

test("the scheduler says when the job running is a check of the whole vault", async () => {
  let release!: () => void;
  const s = new ChangeScheduler(() => new Promise<void>((r) => (release = r)));
  expect(s.checkingAll).toBe(false);
  s.add("all");
  expect(s.checkingAll).toBe(true);
  s.add(["a.md"]);
  release();
  await wait(10);
  expect(s.checkingAll).toBe(false);
  release();
  await s.idle();
  expect(s.checkingAll).toBe(false);
});

/** A scheduler whose jobs wait until released one by one, logging each job. */
function held(options: ConstructorParameters<typeof ChangeScheduler>[1] = {}) {
  const jobs: (string[] | "all")[] = [];
  const gates: Array<{ job: string[] | "all"; release: () => void; fail: () => void }> = [];
  const s = new ChangeScheduler(
    (job) =>
      new Promise<void>((resolve, reject) => {
        jobs.push(job);
        gates.push({ job, release: resolve, fail: () => reject(new Error("job failed")) });
      }),
    options,
  );
  const next = async (how: "release" | "fail" = "release") => {
    const g = gates.shift();
    if (!g) throw new Error("no job running");
    g[how]();
    await wait(1);
  };
  return { s, jobs, next };
}

describe("waits that steady change cannot hold (docs/save-wait-plan.md)", () => {
  test("caughtUp() resolves while changes keep arriving; idle() does not", async () => {
    const { s, next } = held();
    s.add(["a.md"]);
    let caught = false;
    let idle = false;
    void s.caughtUp().then(() => (caught = true));
    void s.idle().then(() => (idle = true));
    for (let i = 0; i < 5; i++) {
      s.add([`n${i}.md`]);
      await next();
    }
    expect(caught).toBe(true);
    expect(idle).toBe(false);
  });

  test("caughtUp() waits for a change added just before it, and resolves at once when nothing waits", async () => {
    const { s, next } = held();
    expect(await s.caughtUp()).toBe(true);
    s.add(["a.md"]);
    await next();
    s.add(["b.md"]);
    let caught = false;
    void s.caughtUp().then(() => (caught = true));
    await wait(1);
    expect(caught).toBe(false);
    await next();
    expect(caught).toBe(true);
  });

  test("a failed job it covered is reported even when a later job succeeds; its paths are read again until one reads them", async () => {
    const { s, jobs, next } = held({ retryMs: 60_000 });
    s.add(["a.md"]);
    s.add(["b.md"]);
    const covered = s.caughtUp();
    await next("fail");
    // Read again at once, the first time, with b.md, and that job succeeds.
    expect(jobs).toEqual([["a.md"], ["b.md", "a.md"]]);
    await next();
    expect(await covered).toBe(false);
    // Waits from now on are clean again.
    expect(await s.caughtUp()).toBe(true);
  });

  test("a path that keeps failing is tried again at most once a retry interval", async () => {
    const { s, jobs, next } = held({ retryMs: 50 });
    s.add(["a.md"]);
    await next("fail");
    await next("fail");
    expect(jobs).toEqual([["a.md"], ["a.md"]]);
    expect(await s.caughtUp()).toBe(false);
    // Counted, not timed: the third try comes after the back-off, whenever the Mac gets to it.
    for (let i = 0; i < 500 && jobs.length < 3; i++) await wait(10);
    expect(jobs).toEqual([["a.md"], ["a.md"], ["a.md"]]);
    await next();
    expect(await s.caughtUp()).toBe(true);
    s.close();
  });

  test("a path the index could not read this time is queued again", async () => {
    const jobs: (string[] | "all")[] = [];
    const s = new ChangeScheduler(async (job) => {
      jobs.push(job);
      return jobs.length === 1 ? { failed: ["b.md"] } : {};
    });
    s.add(["a.md", "b.md"]);
    await s.idle();
    expect(jobs).toEqual([["a.md", "b.md"], ["b.md"]]);
  });

  test("a file that stays unreadable is tried less and less often, not over and over", async () => {
    const jobs: (string[] | "all")[] = [];
    const s = new ChangeScheduler(
      async (job) => {
        jobs.push(job);
        return { failed: job === "all" ? [] : job.filter((p) => p === "bad.md") };
      },
      { retryMs: 60_000 },
    );
    s.add(["bad.md", "good.md"]);
    await s.idle();
    // Read, then once more at once; the next try waits a second.
    expect(jobs).toEqual([["bad.md", "good.md"], ["bad.md"]]);
    await wait(50);
    expect(jobs.length).toBe(2);
    s.close();
  });

  test("a path failing again moves its one retry rather than adding another, and a read cancels it", async () => {
    let fail = true;
    const jobs: (string[] | "all")[] = [];
    const s = new ChangeScheduler(
      async (job) => {
        jobs.push(job);
        if (fail) throw new Error("fault");
      },
      { retryMs: 30 },
    );
    s.add(["a.md"]);
    await s.idle();
    expect(jobs.length).toBe(2);
    // Told again by the watcher while its retry waits: read, fails, and the retry moves, not doubles.
    s.add(["a.md"]);
    await s.idle();
    expect(jobs.length).toBe(3);
    fail = false;
    for (let i = 0; i < 500 && jobs.length < 4; i++) await wait(10);
    await wait(150);
    // One retry fired and read it; no second chain, and nothing more once read.
    expect(jobs.length).toBe(4);
    expect(await s.caughtUp()).toBe(true);
    s.close();
  });

  test("a page's wait that knows its paths is not refused by another note's failure", async () => {
    const s = new ChangeScheduler(
      async (job) => {
        if (job !== "all" && job.includes("b.md")) throw new Error("fault");
      },
      { known: () => true, retryMs: 60_000 },
    );
    const since = s.mark();
    s.add(["b.md"], "own");
    s.add(["a.md"], "own");
    expect(await s.ownCaughtUp(since, new Set(["a.md"]))).toBe(true);
    expect(await s.ownCaughtUp(since, new Set(["b.md"]))).toBe(false);
    s.close();
  });

  test("a later save of a note that failed before hears of its own failure", async () => {
    const s = new ChangeScheduler(
      async (job) => {
        if (job !== "all" && job.includes("a.md")) throw new Error("fault");
      },
      { known: () => true, retryMs: 60_000 },
    );
    s.add(["a.md"], "own");
    await s.idle();
    const since = s.mark();
    s.add(["a.md"], "own");
    await s.idle();
    expect(await s.ownCaughtUp(since, new Set(["a.md"]))).toBe(false);
    s.close();
  });

  test("a second save of a note, coalesced with the first while waiting, hears of its own failure", async () => {
    // Codex, 16 November 2026: the waiting path kept its first change's number, and the failure was
    // recorded against it, so the second write's wait (since after the first) answered good.
    let open: () => void = () => {};
    let tries = 0;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const s = new ChangeScheduler(
      async (job) => {
        if (job !== "all" && job.includes("busy.md")) await gate;
        // The job carrying both writes throws; the retry reads it as a note that cannot be read.
        if (job !== "all" && job.includes("a.md")) {
          if (++tries === 1) throw new Error("fault");
          return { failed: ["a.md"] };
        }
      },
      { known: () => true, retryMs: 60_000 },
    );
    s.add(["busy.md"], "own");
    s.add(["a.md"], "own");
    const since = s.mark();
    s.add(["a.md"], "own");
    const second = s.ownCaughtUp(since, new Set(["a.md"]));
    open();
    expect(await second).toBe(false);
    // Once the retry has failed too, a wait begun after the second write still hears of it.
    await s.idle();
    expect(await s.ownCaughtUp(since, new Set(["a.md"]))).toBe(false);
    s.close();
  });

  test("a whole check taking a note from both sets records the failure against its latest own write", async () => {
    // Codex recheck: an older own write routed outside (with a new note) and a newer own save of the
    // same note in the own set; the whole check took both, and the older entry's number won.
    let open: () => void = () => {};
    let tries = 0;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    const s = new ChangeScheduler(
      async (job) => {
        if (job !== "all" && job.includes("busy.md")) return gate;
        // The whole check throws; its retry, and any later read, cannot read the note.
        if (job === "all" && ++tries === 1) throw new Error("fault");
        if (job === "all" || job.includes("a.md")) return { failed: ["a.md"] };
      },
      { known: (p) => p !== "new.md", retryMs: 60_000 },
    );
    // An own job running, so the next job is not own again while outside work waits: the whole check.
    s.add(["busy.md"], "own");
    s.add(["a.md", "new.md"], "own");
    const since = s.mark();
    s.add(["a.md"], "own");
    s.add("all");
    open();
    await s.idle();
    expect(await s.ownCaughtUp(since, new Set(["a.md"]))).toBe(false);
    s.close();
  });

  test("an own write whose lookup fails is still queued, with the outside changes", async () => {
    const { s, jobs, next } = held({
      known: () => {
        throw new Error("database busy");
      },
    });
    s.add(["first.md"]);
    s.add(["mine.md"], "own");
    let own = false;
    void s.ownIdle().then(() => (own = true));
    await next();
    expect(jobs).toEqual([["first.md"], ["mine.md"]]);
    expect(own).toBe(false);
    await next();
    expect(own).toBe(true);
  });

  test("the page hears of its own write's failure even when it came before the wait", async () => {
    const jobs: (string[] | "all")[] = [];
    const s = new ChangeScheduler(
      async (job) => {
        jobs.push(job);
        if (job !== "all" && job.includes("mine.md")) throw new Error("fault");
      },
      { known: () => true, retryMs: 60_000 },
    );
    const since = s.mark();
    s.add(["mine.md"], "own");
    await s.idle();
    expect(jobs.length).toBe(2);
    expect(await s.ownCaughtUp(since)).toBe(false);
    // A later request, after the failure: not told of a note it did not write.
    expect(await s.ownCaughtUp(s.mark())).toBe(true);
    s.close();
  });

  test("Pompom's own changes to known notes run before a waiting outside batch and a waiting whole check", async () => {
    const { s, jobs, next } = held({ known: (p) => p !== "new.md" });
    s.add(["first.md"]);
    s.add(["x.md"]);
    s.add("all");
    s.add(["mine.md"], "own");
    await next();
    expect(jobs).toEqual([["first.md"], ["mine.md"]]);
    await next();
    expect(jobs.at(-1)).toBe("all");
  });

  test("an own change to a path the index does not know goes with the outside changes", async () => {
    const { s, jobs, next } = held({ known: (p) => p !== "new.md" });
    s.add(["first.md"]);
    s.add(["x.md"]);
    s.add(["new.md"], "own");
    await next();
    expect(jobs).toEqual([["first.md"], ["x.md", "new.md"]]);
  });

  test("Pompom's own move, its old path known and its new one not, is read as one change", async () => {
    const { s, jobs, next } = held({ known: (p) => p === "A.md" || p === "first.md" });
    s.add(["first.md"]);
    s.add(["A.md", "P.md"], "own");
    await next();
    expect(jobs).toEqual([["first.md"], ["A.md", "P.md"]]);
  });

  test("an own path gone from the disk (renamed by another program meanwhile) goes with the outside changes", async () => {
    const gone = new Set<string>();
    const { s, jobs, next } = held({ known: () => true, exists: (p) => !gone.has(p) });
    s.add(["first.md"]);
    s.add(["A.md"], "own");
    gone.add("A.md");
    s.add(["P.md"]);
    await next();
    expect(jobs).toEqual([["first.md"], ["P.md", "A.md"]]);
  });

  test("under a steady stream of own writes, outside changes still run after at most one own job", async () => {
    const { s, jobs, next } = held({ known: () => true });
    s.add(["mine0.md"], "own");
    s.add(["x.md"]);
    for (let i = 1; i <= 4; i++) {
      s.add([`mine${i}.md`], "own");
      await next();
    }
    expect(jobs.slice(0, 2)).toEqual([["mine0.md"], ["x.md"]]);
  });

  test("ownCaughtUp() resolves while the outside job queued behind the own one is held", async () => {
    const { s, jobs, next } = held({ known: () => true });
    s.add(["x.md"]);
    s.add(["y.md"]);
    s.add(["mine.md"], "own");
    let own = false;
    let all = false;
    void s.ownCaughtUp().then(() => (own = true));
    void s.caughtUp().then(() => (all = true));
    await next();
    await next();
    expect(jobs).toEqual([["x.md"], ["mine.md"], ["y.md"]]);
    // y.md's job now runs and is held: the save's own wait is answered, the full wait is not.
    expect(own).toBe(true);
    expect(all).toBe(false);
    await next();
    expect(all).toBe(true);
  });

  test("ownIdle() waits for own writes made during the wait, not for outside ones", async () => {
    const { s, next } = held({ known: () => true });
    s.add(["mine.md"], "own");
    let done = false;
    void s.ownIdle().then(() => (done = true));
    s.add(["x.md"]);
    s.add(["mine2.md"], "own");
    await next();
    expect(done).toBe(false);
    await next();
    // x.md runs next (own overtakes at most once); mine2.md waits behind it.
    expect(done).toBe(false);
    await next();
    expect(done).toBe(true);
  });
});

test("folders held during a full check are read a few at a time, and one inside another only once", async () => {
  const root = join(dir, "held-batches");
  for (let i = 0; i < 40; i++) mkdirSync(join(root, `D${i}`, "sub"), { recursive: true });
  let tell!: (event: "change" | "rename", name: string) => void;
  const watch = ((_: string, _o: unknown, on: (e: "change" | "rename", n: string) => void) => {
    tell = on;
    return Object.assign(new EventEmitter(), { close() {} }) as unknown as FSWatcher;
  }) as unknown as typeof fsWatch;
  let checking = true;
  const read: string[] = [];
  let atFirstTurn = 0;
  const w = watchVault(root, () => {}, {
    delayMs: 10,
    eachFolder: false,
    folderChangeIsNoise: true,
    fullCheckRunning: () => checking,
    folder: (f) => {
      read.push(f);
      if (read.length === 1) setImmediate(() => (atFirstTurn = read.length));
      return [];
    },
    watch,
  });
  for (let i = 0; i < 40; i++) {
    tell("change", `D${i}/sub`);
    tell("change", `D${i}`);
  }
  await wait(350);
  expect(read).toEqual([]);
  checking = false;
  await wait(900);
  w.close();
  // The server had a turn before all of them were read.
  expect(atFirstTurn).toBeGreaterThan(0);
  expect(atFirstTurn).toBeLessThan(40);
  expect([...read].sort()).toEqual(Array.from({ length: 40 }, (_, i) => `D${i}`).sort());
});

test("a folder with a dot in its name, moved away, asks for a full check", async () => {
  mkdirSync(join(dir, "Archive.v1"));
  writeFileSync(join(dir, "Archive.v1", "x.md"), "x");
  const seen: (string[] | "all")[] = [];
  const w = await hearing(dir, seen, { delayMs: 30 });
  renameSync(join(dir, "Archive.v1"), join(dir, "Archive.v2"));
  await soon("a folder moved away", () => expect(seen).toContain("all")).finally(() => w.close());
}, 30_000);

for (const eachFolder of [false, true])
  describe(eachFolder ? "watching one folder at a time (Linux)" : "Node's recursive watching", {
    timeout: 30_000,
  }, () => {
    /** Made again only with one watch per folder: the recursive watch was proved to hear (`hearing`). */
    const again = (change: () => void) => (eachFolder ? change : undefined);
    const at = (name: string) => {
      const root = join(dir, `${name}-${eachFolder}`);
      mkdirSync(join(root, "Notes"), { recursive: true });
      mkdirSync(join(root, ".git", "objects"), { recursive: true });
      return root;
    };
    // Each path once: a save may be told in two batches, which is read twice and is harmless.
    const paths = (seen: (string[] | "all")[]) =>
      [...new Set(seen.flatMap((c) => (c === "all" ? ["all"] : c)))].sort();

    test("a save in a folder there from the start is told by its path", async () => {
      const root = at("save");
      writeFileSync(join(root, "Notes", "a.md"), "a");
      // FSEvents may still tell of the folders just made: the watch begins once they are old news.
      await wait(1000);
      const seen: (string[] | "all")[] = [];
      const w = await hearing(root, seen, { delayMs: 30, eachFolder });
      const save = () => writeFileSync(join(root, "Notes", "a.md"), "a again");
      save();
      await soon("a save", () => expect(paths(seen)).toContain("Notes/a.md"), again(save)).finally(
        () => w.close(),
      );
      // FSEvents, under load, may still tell late of the folders just made; inotify never does.
      if (eachFolder) expect(paths(seen)).toEqual(["Notes/a.md"]);
    });

    test("notes in folders made during the run are told by their paths, never as a whole check", async () => {
      const root = at("new");
      // FSEvents may still tell of the folders just made: the watch begins once they are old news.
      await wait(1000);
      const seen: (string[] | "all")[] = [];
      const w = await hearing(root, seen, { delayMs: 30, eachFolder });
      const made = () => {
        mkdirSync(join(root, "Made 中文", "inner", "deeper"), { recursive: true });
        writeFileSync(join(root, "Made 中文", "a.md"), "a");
        writeFileSync(join(root, "Made 中文", "inner", "deeper", "b.md"), "b");
      };
      made();
      await soon(
        "notes in new folders",
        () =>
          expect(paths(seen)).toEqual(
            expect.arrayContaining(["Made 中文/a.md", "Made 中文/inner/deeper/b.md"]),
          ),
        again(() => {
          utimesSync(join(root, "Made 中文"), new Date(), new Date());
          made();
        }),
      );
      // What else the first writes are told as has come too, before the list is emptied.
      await wait(400);
      expect(seen).not.toContain("all");
      // A later save in the new, deeper folder is seen too: it is watched now.
      seen.length = 0;
      const save = () =>
        writeFileSync(join(root, "Made 中文", "inner", "deeper", "b.md"), "b again");
      save();
      await soon(
        "a later save in a new folder",
        () => expect(paths(seen)).toEqual(["Made 中文/inner/deeper/b.md"]),
        again(save),
      ).finally(() => w.close());
    });

    // Windows uses the recursive backend. The Linux per-folder backend holds directory
    // handles and receives different self-events on Windows. Its recursive case still runs.
    test.skipIf(process.platform === "win32" && eachFolder)(
      "what is hidden is never told, and a folder removed asks for a full check",
      async () => {
        const root = at("hidden");
        mkdirSync(join(root, "Gone"));
        writeFileSync(join(root, "Gone", "x.md"), "x");
        // FSEvents may still tell of the folders just made: the watch begins once they are old news.
        await wait(1000);
        const seen: (string[] | "all")[] = [];
        const w = await hearing(root, seen, { delayMs: 30, eachFolder });
        writeFileSync(join(root, ".git", "objects", "ab"), "x");
        await wait(300);
        expect(paths(seen).filter((p) => p !== "all")).toEqual([]);
        if (eachFolder) expect(seen).toEqual([]);
        rmSync(join(root, "Gone"), { recursive: true });
        await soon(
          "a folder removed",
          () => expect(seen).toContain("all"),
          again(() => {
            mkdirSync(join(root, "Gone"));
            rmSync(join(root, "Gone"), { recursive: true });
          }),
        ).finally(() => w.close());
      },
    );
  });

// Folders that change under the watcher: renamed, deleted and made again, replaced, or links. Node's
// recursive watching is checked only where Pompom uses it (FSEvents): on Linux it never is.
for (const eachFolder of platform().watchEachFolder ? [true] : [false, true])
  describe(eachFolder
    ? "folders that change (one folder at a time)"
    : "folders that change (recursive)", { timeout: 45_000 }, () => {
    const at = (name: string) => {
      const root = join(dir, `${name}-folders-${eachFolder}`);
      mkdirSync(join(root, "A", "sub"), { recursive: true });
      writeFileSync(join(root, "A", "sub", "old.md"), "old");
      return root;
    };
    const paths = (seen: (string[] | "all")[]) =>
      [...new Set(seen.flatMap((c) => (c === "all" ? ["all"] : c)))].sort();
    const start = async (root: string, folder?: (f: string) => string[] | "all") => {
      await wait(1000);
      const seen: (string[] | "all")[] = [];
      const w = await hearing(root, seen, {
        delayMs: 30,
        eachFolder,
        ...(folder ? { folder } : {}),
      });
      return { seen, w };
    };
    /**
     * What the test did first has been told, and nothing more for 400 ms. Told late instead, as a whole
     * check, it would take in the save that follows, which is then never told by its path. A folder
     * made again at once may be told as nothing at all (no `touch`). `touch` names it again, for `soon`.
     */
    const quiet = async (seen: (string[] | "all")[], touch?: string) => {
      if (touch)
        await soon(
          "the first change",
          () => expect(seen.length).toBeGreaterThan(0),
          eachFolder ? () => utimesSync(touch, new Date(), new Date()) : undefined,
        );
      for (let n = -1; n !== seen.length; ) {
        n = seen.length;
        await wait(400);
      }
    };
    /**
     * Waited for, not timed: on a busy Mac the system tells a change late (12 December
     * 2026). A watch lost unnoticed still fails here: the regular check of folders against watches is
     * minutes off, and comes sooner only when the watcher itself noticed trouble.
     */
    const told = (
      seen: (string[] | "all")[],
      root: string,
      want: string[],
      w: { close: () => void },
    ) => {
      const save = () => {
        for (const p of want) writeFileSync(join(root, p), "saved");
      };
      save();
      return soon(
        want[0] ?? "",
        () => expect(paths(seen)).toEqual(expect.arrayContaining(want)),
        eachFolder ? save : undefined,
      ).finally(() => w.close());
    };

    // Windows uses the recursive backend. The Linux per-folder backend holds directory
    // handles and receives different self-events on Windows. Its recursive case still runs.
    test.skipIf(process.platform === "win32" && eachFolder)(
      "a folder renamed inside the vault is watched under its new name",
      async () => {
        const root = at("renamed");
        const { seen, w } = await start(root);
        renameSync(join(root, "A"), join(root, "B"));
        await quiet(seen, join(root, "B"));
        seen.length = 0;
        await told(seen, root, ["B/sub/new.md"], w);
        expect(paths(seen).filter((p) => p.startsWith("A/"))).toEqual([]);
      },
    );

    test("a folder deleted and made again at once is watched again", async () => {
      const root = at("remade");
      const { seen, w } = await start(root);
      rmSync(join(root, "A"), { recursive: true });
      mkdirSync(join(root, "A", "sub"), { recursive: true });
      await quiet(seen);
      seen.length = 0;
      await told(seen, root, ["A/sub/again.md"], w);
    });

    // Windows uses the recursive backend. The Linux per-folder backend holds directory
    // handles and receives different self-events on Windows. Its recursive case still runs.
    test.skipIf(process.platform === "win32" && eachFolder)(
      "a folder moved away and replaced: each is told by its own name",
      async () => {
        const root = at("replaced");
        const { seen, w } = await start(root);
        renameSync(join(root, "A"), join(root, "A.old"));
        mkdirSync(join(root, "A"));
        await quiet(seen, join(root, "A.old"));
        seen.length = 0;
        await told(seen, root, ["A.old/sub/kept.md", "A/fresh.md"], w);
        expect(paths(seen)).not.toContain("A/sub/kept.md");
      },
    );

    test("a folder replaced by a file, then by a folder again, is watched again", async () => {
      const root = at("file");
      const { seen, w } = await start(root);
      rmSync(join(root, "A"), { recursive: true });
      writeFileSync(join(root, "A"), "a file now");
      await wait(400);
      rmSync(join(root, "A"));
      mkdirSync(join(root, "A"));
      await quiet(seen);
      seen.length = 0;
      await told(seen, root, ["A/back.md"], w);
    });

    // Windows uses the recursive backend. The Linux per-folder backend holds directory
    // handles and receives different self-events on Windows. Its recursive case still runs.
    test.skipIf(process.platform === "win32" && eachFolder)(
      "a link to a folder is never followed, there at the start or made later",
      async () => {
        const root = at("links");
        const outside = join(dir, `outside-${eachFolder}`);
        const later = join(dir, `outside-later-${eachFolder}`);
        mkdirSync(outside, { recursive: true });
        mkdirSync(later, { recursive: true });
        writeFileSync(join(later, "there.md"), "there");
        symlinkSync(outside, join(root, "Linked"), "dir");
        const asked: string[] = [];
        const { seen, w } = await start(root, (f) => {
          asked.push(f);
          return [];
        });
        writeFileSync(join(outside, "x.md"), "x");
        symlinkSync(later, join(root, "Later"), "dir");
        await wait(400);
        writeFileSync(join(later, "y.md"), "y");
        await wait(400);
        w.close();
        // The link itself may be told as a path, and asked about as what may have been a folder
        // (the index never looks through it), never what is behind it.
        expect(paths(seen).filter((p) => p.includes("/"))).toEqual([]);
        expect(asked.filter((f) => f !== "Later" && f !== "Linked")).toEqual([]);
      },
    );

    test("a path gone or replaced is asked as a folder, whatever its name", async () => {
      const root = at("anyname");
      mkdirSync(join(root, "Archive.md"));
      writeFileSync(join(root, "Archive.md", "x.md"), "x");
      mkdirSync(join(root, "Notes"));
      writeFileSync(join(root, "Notes", "n.md"), "n");
      const had: Record<string, string[]> = {
        "Archive.md": ["Archive.md/x.md"],
        Notes: ["Notes/n.md"],
      };
      const asked: string[] = [];
      const { seen, w } = await start(root, (f) => {
        asked.push(f);
        return existsSync(join(root, f)) && !statSync(join(root, f)).isFile() ? [] : (had[f] ?? []);
      });
      // A folder named like a note, deleted; a folder replaced by a file.
      const gone = () => {
        mkdirSync(join(root, "Archive.md"), { recursive: true });
        rmSync(join(root, "Archive.md"), { recursive: true });
        rmSync(join(root, "Notes"), { recursive: true });
        writeFileSync(join(root, "Notes"), "a file now");
      };
      gone();
      await soon(
        "a folder gone and one replaced",
        () => {
          expect(asked).toEqual(expect.arrayContaining(["Archive.md", "Notes"]));
          expect(paths(seen)).toEqual(expect.arrayContaining(["Archive.md/x.md", "Notes/n.md"]));
        },
        eachFolder ? gone : undefined,
      ).finally(() => w.close());
    });

    // Linux's way again, never used on Windows: there it ran out its 45 s once in five whole runs
    // (20 December 2026).
    test.skipIf(process.platform === "win32" && eachFolder)(
      "a folder deleted and made again with a folder of its own name in it is watched",
      async () => {
        const root = at("samename");
        const { seen, w } = await start(root);
        rmSync(join(root, "A"), { recursive: true });
        mkdirSync(join(root, "A", "A"), { recursive: true });
        await quiet(seen);
        seen.length = 0;
        await told(seen, root, ["A/z.md"], w);
      },
    );

    test("a folder only touched asks what changed in it, and is told only that", async () => {
      const root = at("touched");
      const asked: string[] = [];
      const { seen, w } = await start(root, (f) => {
        asked.push(f);
        return f === "A" ? ["A/sub/gone.md"] : [];
      });
      const touch = () => utimesSync(join(root, "A"), new Date(), new Date(Date.now() - 60_000));
      touch();
      await soon(
        "a folder touched",
        () => expect(paths(seen)).toContain("A/sub/gone.md"),
        eachFolder ? touch : undefined,
      ).finally(() => w.close());
      expect(asked).toContain("A");
      expect(seen).not.toContain("all");
      expect(paths(seen)).toEqual(["A/sub/gone.md"]);
    });
  });

describe("outside changes in jobs of a bounded size (docs/save-wait-step3-plan.md, Part C)", () => {
  const names = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(4, "0")}.md`);
  const sizes = (jobs: (string[] | "all")[]) => jobs.map((j) => (j === "all" ? "all" : j.length));

  test("1,000 rewritten notes go as five jobs, and a save made after the first is read after it", async () => {
    const { s, jobs, next } = held({ known: () => true });
    s.add(names("r", 1000));
    expect(sizes(jobs)).toEqual([200]);
    s.add(["mine.md"], "own");
    await next();
    // The save goes next: it waited for one job of 200, not for 1,000.
    expect(jobs[1]).toEqual(["mine.md"]);
    for (let i = 0; i < 4; i++) await next();
    await next();
    expect(sizes(jobs)).toEqual([200, 1, 200, 200, 200, 200]);
    expect(new Set(jobs.flatMap((j) => (j === "all" ? [] : j))).size).toBe(1001);
  });

  test("a wait taken before the split covers all five jobs, and a failure in the fourth is reported", async () => {
    const { s, next } = held({ known: () => true, retryMs: 60_000 });
    s.add(names("r", 1000));
    let answer: boolean | undefined;
    void s.caughtUp().then((ok) => (answer = ok));
    await next();
    await next();
    await next();
    expect(answer).toBeUndefined();
    await next("fail");
    expect(answer).toBeUndefined();
    await next();
    expect(answer).toBe(false);
    s.close();
  });

  test("sized by time: jobs shrink when a path is slow and grow back, never under 10 nor over 200 (Part C3)", async () => {
    let clock = 0;
    // What a path costs now, ms; the job advances the clock by its paths' cost.
    let cost = 1;
    const jobs: (string[] | "all")[] = [];
    const s = new ChangeScheduler(
      async (job) => {
        jobs.push(job);
        clock += job === "all" ? 0 : job.length * cost;
      },
      { known: () => true, jobMs: 300, clock: () => clock },
    );
    s.add(names("r", 3000));
    await s.idle();
    // 1 ms a path: 200, then as many as fit in 300 ms, kept at 200.
    expect(sizes(jobs).slice(0, 3)).toEqual([200, 200, 200]);
    jobs.length = 0;
    cost = 15;
    s.add(names("s", 3000));
    await s.idle();
    // The first job at 15 ms a path is still 200 (3 s); the average then halves towards 20 a job.
    const slow = sizes(jobs) as number[];
    expect(slow[0]).toBe(200);
    expect(slow.slice(0, 7)).toEqual([200, 37, 26, 22, 21, 20, 20]);
    expect(slow.reduce((a, b) => a + b, 0)).toBe(3000);
    jobs.length = 0;
    cost = 100;
    s.add(names("t", 300));
    await s.idle();
    expect(Math.min(...(sizes(jobs) as number[]))).toBe(10);
    jobs.length = 0;
    cost = 1;
    s.add(names("u", 3000));
    await s.idle();
    expect(sizes(jobs).slice(-3)).toContain(200);
    s.close();
  });

  test("a save waits for one job sized by time, not for a job of 200 (Part C3)", async () => {
    let clock = 0;
    const order: string[] = [];
    let waited = 0;
    const s = new ChangeScheduler(
      async (job) => {
        if (job === "all") return;
        if (job.includes("mine.md")) waited = clock;
        order.push(job.length === 1 && job[0] === "mine.md" ? "mine" : String(job.length));
        clock += job.length * 30;
      },
      { known: () => true, jobMs: 300, clock: () => clock },
    );
    s.add(names("w", 50));
    await s.idle();
    clock = 0;
    order.length = 0;
    s.add(names("r", 1000));
    s.add(["mine.md"], "own");
    await s.ownCaughtUp();
    // At 30 ms a path a job is 10 paths: the save went after the first, 300 ms in, not 6 s.
    expect(order.slice(0, 2)).toEqual(["10", "mine"]);
    expect(waited).toBe(300);
    await s.idle();
    s.close();
  });

  test("own jobs, whole checks and a job that threw leave the size as it was (Part C3)", async () => {
    let clock = 0;
    let failNext = false;
    const jobs: (string[] | "all")[] = [];
    const s = new ChangeScheduler(
      async (job) => {
        jobs.push(job);
        // Outside paths cost 15 ms each; own jobs and whole checks are slow, and so is the failure.
        if (job === "all" || job.some((p) => p.startsWith("mine"))) clock += 5_000;
        else if (failNext) {
          failNext = false;
          clock += 5_000;
          throw new Error("job failed");
        } else clock += job.length * 15;
      },
      { known: () => true, jobMs: 300, clock: () => clock, retryMs: 600_000 },
    );
    const outsideSizes = () =>
      jobs.filter((j) => j !== "all" && !j.some((p) => p.startsWith("mine"))).map((j) => j.length);
    s.add(names("r", 1000));
    await s.idle();
    expect(outsideSizes().slice(-3)).toEqual([20, 20, 20]);
    jobs.length = 0;
    s.add(names("s", 100));
    s.add(["mine0.md"], "own");
    s.add(["mine1.md"], "own");
    s.add("all");
    await s.idle();
    jobs.length = 0;
    s.add(names("t", 100));
    await s.idle();
    expect(outsideSizes()).toEqual([20, 20, 20, 20, 20]);
    jobs.length = 0;
    failNext = true;
    s.add(names("u", 60));
    await s.idle();
    // The jobs after the one that threw (its retry among them) are still 20.
    expect(outsideSizes().length).toBeGreaterThanOrEqual(3);
    expect(new Set(outsideSizes())).toEqual(new Set([20]));
    s.close();
  });

  test("without jobMs every outside job is jobSize, however slow (Part C3)", async () => {
    let clock = 0;
    const jobs: (string[] | "all")[] = [];
    const s = new ChangeScheduler(
      async (job) => {
        jobs.push(job);
        clock += job === "all" ? 0 : job.length * 100;
      },
      { known: () => true, clock: () => clock },
    );
    s.add(names("r", 600));
    await s.idle();
    expect(sizes(jobs)).toEqual([200, 200, 200]);
    s.close();
  });

  test("a folder of 600 notes renamed outside goes as one job, beside 1,000 others still bounded", async () => {
    const before = new Set(names("Old/n", 600));
    const { s, jobs, next } = held({
      known: (p) => before.has(p) || p.startsWith("r"),
      spelt: (p) => (before.has(p) ? undefined : p),
    });
    s.add(names("r", 1000));
    s.add([...before, ...names("New/n", 600)]);
    for (let i = 0; i < 5; i++) await next();
    // The rewritten first, as they came; then every gone and new path of the rename together.
    expect(sizes(jobs)).toEqual([200, 200, 200, 200, 200, 1200]);
  });

  test("a case-only rename of a note and of a folder is never split, even when sorted before the rename", async () => {
    let renamed = false;
    const known = new Set(["Foo.md", ...names("Dir/n", 300), ...names("r", 1000)]);
    const { s, jobs, next } = held({
      known: (p) => known.has(p),
      // On a disk that ignores case, the old spelling is still found: as the new one once renamed.
      spelt: (p) =>
        renamed && (p === "Foo.md" || p.startsWith("Dir/"))
          ? p.replace(/^Foo|^Dir/, (m) => m.toLowerCase())
          : p,
    });
    s.add(names("r", 1000));
    // Told before the rename finished: sorted as rewritten.
    s.add(["Foo.md", ...names("Dir/n", 300)]);
    renamed = true;
    s.add(["foo.md", ...names("dir/n", 300)]);
    for (let i = 0; i < 5; i++) await next();
    const last = jobs.at(-1) as string[];
    expect(last).toContain("Foo.md");
    expect(last).toContain("foo.md");
    expect(last.filter((p) => /^Dir\//.test(p))).toHaveLength(300);
    expect(last.filter((p) => /^dir\//.test(p))).toHaveLength(300);
    expect(sizes(jobs)).toEqual([200, 200, 200, 200, 200, 602]);
  });

  test("each path of a 30,000-file checkout is looked up once as it comes in, never again at each job", async () => {
    let looked = 0;
    const { s, jobs, next } = held({
      known: () => {
        looked++;
        return true;
      },
      spelt: (p) => p,
    });
    s.add(names("big", 30_000));
    for (let i = 0; i < 149; i++) await next();
    expect(jobs).toHaveLength(150);
    expect(jobs.every((j) => j !== "all" && j.length === 200)).toBe(true);
    expect(looked).toBe(30_000);
  });

  test("1,000 deletions alone, or 1,000 additions alone, are split", async () => {
    const gone = held({ known: () => true, spelt: () => undefined });
    gone.s.add(names("g", 1000));
    for (let i = 0; i < 4; i++) await gone.next();
    expect(sizes(gone.jobs)).toEqual([200, 200, 200, 200, 200]);
    const added = held({ known: () => false });
    added.s.add(names("a", 1000));
    for (let i = 0; i < 4; i++) await added.next();
    expect(sizes(added.jobs)).toEqual([200, 200, 200, 200, 200]);
  });

  // Codex review of Part C (18 November 2026), one test per finding.
  test("a note sorted rewritten and renamed before its job runs is read with its new name", async () => {
    let renamed = false;
    const known = new Set(names("r", 300));
    const { s, jobs, next } = held({
      known: (p) => known.has(p),
      spelt: (p) =>
        renamed && p === "r0100.md" ? undefined : p === "fresh.md" && !renamed ? undefined : p,
    });
    s.add(["busy.md"]);
    // Sorted while still there; the rename's own event for it came before the rename was done.
    s.add(names("r", 300));
    renamed = true;
    s.add(["fresh.md"]);
    for (let i = 0; i < 4 && jobs.length < 4; i++) await next();
    const withOld = jobs.find((j) => j !== "all" && j.includes("r0100.md")) as string[];
    expect(withOld).toContain("fresh.md");
  });

  test("an ordinary folder renamed to a name like a staging folder is read as one move", async () => {
    const before = new Set(names("Old/n", 300));
    const { s, jobs, next } = held({
      known: (p) => before.has(p),
      spelt: (p) => (before.has(p) ? undefined : p),
    });
    s.add(["busy.md"]);
    s.add([...before, ...names("Archive.pompom-case-42/n", 300)]);
    await next();
    expect(sizes(jobs)).toEqual([1, 600]);
  });

  test("a move whose old paths could not be looked up is still read as one job", async () => {
    const { s, jobs, next } = held({
      known: (p) => {
        if (p.startsWith("Old/")) throw new Error("database busy");
        return false;
      },
      spelt: (p) => (p.startsWith("Old/") ? undefined : p),
    });
    s.add(["busy.md"]);
    s.add([...names("Old/n", 200), ...names("New/n", 200)]);
    await next();
    expect(sizes(jobs)).toEqual([1, 400]);
  });

  test("a folder deleted with 1,000 notes is split like any deletion, the folder's own path with them", async () => {
    const { s, jobs, next } = held({
      known: (p) => p.startsWith("Shelf/"),
      spelt: () => undefined,
    });
    s.add(["busy.md"]);
    s.add(["Shelf", ...names("Shelf/n", 1000)]);
    for (let i = 0; i < 6; i++) await next();
    expect(sizes(jobs)).toEqual([1, 200, 200, 200, 200, 200, 1]);
  });

  // Codex's recheck of those fixes.
  test("a folder of 300 sorted rewritten, renamed, its new names told first: one job with all 600", async () => {
    let renamed = false;
    const old = new Set(names("Old/n", 300));
    const { s, jobs, next } = held({
      known: (p) => old.has(p),
      spelt: (p) => (old.has(p) ? (renamed ? undefined : p) : renamed ? p : undefined),
    });
    s.add(["busy.md"]);
    s.add([...old]);
    renamed = true;
    s.add(names("New/n", 300));
    await next();
    expect(sizes(jobs)).toEqual([1, 600]);
  });

  test("a failed own save's retry does not make its wait queue behind old outside work", async () => {
    const gates: Array<() => void> = [];
    const s = new ChangeScheduler(
      (job) => {
        if (job !== "all" && job.length === 1 && job[0] === "A.md")
          return Promise.resolve({ failed: ["A.md"] });
        return new Promise<void>((r) => gates.push(r));
      },
      { known: () => true, retryMs: 60_000 },
    );
    s.add(["busy.md"]);
    s.add([...names("r", 600), "A.md"]);
    const since = s.mark();
    s.add(["A.md"], "own");
    let answer: boolean | undefined;
    void s.ownCaughtUp(since, new Set(["A.md"])).then((ok) => (answer = ok));
    gates.shift()?.();
    await wait(5);
    // Answered as soon as its own job failed, while the 600 outside paths still wait.
    expect(answer).toBe(false);
    expect(gates.length).toBe(1);
    s.close();
  });

  test("a folder deleted while the index cannot answer is still split: absent is gone", async () => {
    const { s, jobs, next } = held({
      known: () => {
        throw new Error("database busy");
      },
      spelt: () => undefined,
    });
    s.add(["busy.md"]);
    s.add(["Shelf", ...names("Shelf/n", 1000)]);
    for (let i = 0; i < 6; i++) await next();
    expect(sizes(jobs)).toEqual([1, 200, 200, 200, 200, 200, 1]);
  });

  test("an own write the index could not read answers its wait with a failure, until it is read", async () => {
    let reads = 0;
    const s = new ChangeScheduler(
      async (job) => {
        if (job !== "all" && job.includes("a.md") && ++reads === 1) return { failed: ["a.md"] };
        return {};
      },
      { known: () => true, retryMs: 60_000 },
    );
    const since = s.mark();
    s.add(["a.md"], "own");
    expect(await s.ownCaughtUp(since, new Set(["a.md"]))).toBe(false);
    // Its retry, read at once, is still an own write: once read, a wait after it answers good.
    await s.idle();
    expect(reads).toBe(2);
    expect(await s.ownCaughtUp(since, new Set(["a.md"]))).toBe(true);
    s.close();
  });
});

describe("the system's limits (one folder at a time)", () => {
  test("at the limit on watches: what is watched stays, said once, the vault checked once", async () => {
    const root = join(dir, "limit");
    for (const f of ["A", "B", "C"]) mkdirSync(join(root, f), { recursive: true });
    await wait(200);
    let taken = 0;
    // The root and one folder may be watched; every other watch is refused as inotify refuses it.
    const limited = ((path: string, listener: (e: string, n: string | null) => void) => {
      if (++taken > 2)
        throw Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), {
          code: "ENOSPC",
        });
      return fsWatch(path, listener);
    }) as unknown as typeof fsWatch;
    const seen: (string[] | "all")[] = [];
    const logs: string[] = [];
    const w = watchVault(root, (c) => seen.push(c), {
      delayMs: 30,
      eachFolder: true,
      watch: limited,
      log: (m) => logs.push(m),
    });
    await wait(200);
    expect(seen).toEqual(["all"]);
    expect(logs).toEqual([WATCH_PROBLEMS.limit]);
    seen.length = 0;
    // What is watched is still seen; a new folder past the limit has its files read once, not looped.
    const changed = () => {
      writeFileSync(join(root, "A", "a.md"), "a");
      mkdirSync(join(root, "D"), { recursive: true });
      writeFileSync(join(root, "D", "d.md"), "d");
    };
    changed();
    // Long enough to see a loop, then for both to be told, however late.
    await wait(1500);
    await soon(
      "past the limit",
      () => expect(seen.flat()).toEqual(expect.arrayContaining(["A/a.md", "D/d.md"])),
      () => {
        changed();
        utimesSync(join(root, "D"), new Date(), new Date());
      },
    ).finally(() => w.close());
    expect(seen).not.toContain("all");
    expect(logs).toEqual([WATCH_PROBLEMS.limit]);
  });

  test("a burst that may have filled the system's queue asks for one whole check, said once", async () => {
    const root = join(dir, "burst");
    mkdirSync(join(root, "Notes"), { recursive: true });
    await wait(200);
    const seen: (string[] | "all")[] = [];
    const logs: string[] = [];
    const w = watchVault(root, (c) => seen.push(c), {
      delayMs: 30,
      eachFolder: true,
      queue: 16,
      log: (m) => logs.push(m),
    });
    await wait(200);
    const burst = () => {
      for (let i = 0; i < 40; i++) writeFileSync(join(root, "Notes", `n${i}.md`), `n${i}`);
    };
    burst();
    await wait(400);
    burst();
    await soon("a burst", () => expect(seen).toContain("all"), burst);
    await wait(400);
    w.close();
    expect(logs).toEqual([WATCH_PROBLEMS.overflow]);
  });

  test("a watch that keeps failing is tried again less often, and said once", async () => {
    const root = join(dir, "failing");
    mkdirSync(root, { recursive: true });
    const tries: number[] = [];
    const t0 = Date.now();
    const failing = (() => {
      tries.push(Date.now() - t0);
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    }) as unknown as typeof fsWatch;
    const seen: (string[] | "all")[] = [];
    const logs: string[] = [];
    const w = watchVault(root, (c) => seen.push(c), {
      delayMs: 30,
      eachFolder: false,
      watch: failing,
      log: (m) => logs.push(m),
    });
    await wait(3500);
    w.close();
    // At 0, 1 and 3 seconds: not every second for ever.
    expect(tries.length).toBe(3);
    expect(logs).toEqual([WATCH_PROBLEMS.error]);
    expect(seen).toContain("all");
  }, 10_000);
});

/**
 * A stand-in for `fs.watch` that watches for real but lets a test decide what each watch hears:
 * `deaf` paths hear nothing (a dead watch), `drop` names are lost (a full queue), and `fire` sends
 * an event or an error to the watch on a path as if the system had.
 */
function controlledWatch(o: {
  deaf?: (path: string, nth: number) => boolean;
  drop?: (name: string) => boolean;
  refuse?: (path: string) => boolean;
}) {
  const listeners = new Map<string, (event: string, name: string | null) => void>();
  const handles = new Map<string, FSWatcher>();
  const calls: string[] = [];
  const watch = ((path: string, listener: (event: string, name: string | null) => void) => {
    calls.push(path);
    if (o.refuse?.(path))
      throw Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), {
        code: "ENOSPC",
      });
    const nth = calls.filter((c) => c === path).length;
    const deaf = o.deaf?.(path, nth) ?? false;
    const w = fsWatch(path, (event, name) => {
      if (deaf || (name && o.drop?.(String(name)))) return;
      listener(event, name);
    });
    listeners.set(path, listener);
    handles.set(path, w);
    return w;
  }) as unknown as typeof fsWatch;
  return {
    watch,
    calls,
    /** Whether a watch on the folder was ever really taken, not refused. */
    watched: (path: string) => handles.has(path),
    fire: (path: string, name: string) => listeners.get(path)?.("rename", name),
    error: (path: string) => handles.get(path)?.emit("error", new Error("EIO")),
  };
}

describe("events lost or wrong, and the check of folders against watches (one folder at a time)", () => {
  const paths = (seen: (string[] | "all")[]) =>
    [...new Set(seen.flatMap((c) => (c === "all" ? ["all"] : c)))].sort();
  /**
   * Waited for, not timed: on a busy machine the system tells a change late (twice on 12 December
   * 2026). Only where the regular check is too far off to have told it in the watch's place.
   */
  const told = (seen: (string[] | "all")[], root: string, want: string[]) => {
    const save = () => {
      for (const p of want) writeFileSync(join(root, p), "saved");
    };
    save();
    return soon(want[0] ?? "", () => expect(paths(seen)).toEqual(want), save);
  };
  /**
   * The watches are there before a test writes, so it is the watch that tells the change and not the
   * check, which comes back every 300 ms while a folder is unwatched. Then a moment for that check to
   * have told what it read.
   */
  const taken = async (there: () => boolean, w: { close: () => void }) => {
    try {
      await vi.waitFor(() => expect(there()).toBe(true), { timeout: 5000, interval: 25 });
    } catch (error) {
      w.close();
      throw error;
    }
    await wait(300);
  };

  test("an event queued before a folder above it became a link is never followed", async () => {
    const root = join(dir, "swapped");
    mkdirSync(join(root, "A"), { recursive: true });
    const outside = join(dir, "swapped-outside");
    mkdirSync(join(outside, "share", "deep"), { recursive: true });
    writeFileSync(join(outside, "share", "x.md"), "x");
    // Every watch hears nothing on its own: the test delivers the queued event itself.
    const c = controlledWatch({ deaf: () => true });
    const seen: (string[] | "all")[] = [];
    const w = watchVault(root, (x) => seen.push(x), {
      delayMs: 30,
      eachFolder: true,
      watch: c.watch,
    });
    await wait(100);
    renameSync(join(root, "A"), join(root, "A.old"));
    symlinkSync(outside, join(root, "A"));
    c.calls.length = 0;
    c.fire(join(root, "A"), "share");
    await wait(200);
    w.close();
    // No watch through the link, and nothing behind it told.
    expect(c.calls).toEqual([]);
    expect(paths(seen).filter((p) => p.includes("x.md") || p.includes("deep"))).toEqual([]);
  });

  test("a watch that heard nothing while its folder changed is renewed by the check", async () => {
    const root = join(dir, "deaf");
    mkdirSync(join(root, "A"), { recursive: true });
    // A's first watch is dead, as one is when a folder is made again with the old inode number.
    const c = controlledWatch({ deaf: (p, nth) => p === join(root, "A") && nth === 1 });
    const seen: (string[] | "all")[] = [];
    const w = watchVault(root, (x) => seen.push(x), {
      delayMs: 30,
      eachFolder: true,
      watch: c.watch,
      passMs: { degraded: 300, healthy: 300 },
    });
    await wait(100);
    mkdirSync(join(root, "A", "new"));
    writeFileSync(join(root, "A", "new", "x.md"), "x");
    writeFileSync(join(root, "A", "a.md"), "a");
    await soon("what a dead watch missed", () =>
      expect(paths(seen)).toEqual(expect.arrayContaining(["A/a.md", "A/new/x.md"])),
    );
    // The check took both watches, so a save there needs no check of its own.
    await taken(
      () =>
        c.calls.filter((p) => p === join(root, "A")).length > 1 &&
        c.watched(join(root, "A", "new")),
      w,
    );
    seen.length = 0;
    const save = () => writeFileSync(join(root, "A", "new", "y.md"), "y");
    save();
    await soon(
      "a save after the check",
      () => expect(paths(seen)).toContain("A/new/y.md"),
      save,
    ).finally(() => w.close());
  });

  test("past the limit on watches, folders not watched are checked, and watched once they can be", async () => {
    const root = join(dir, "limit-recovers");
    for (const f of ["A", "B", "C"]) mkdirSync(join(root, f), { recursive: true });
    let full = true;
    const c = controlledWatch({ refuse: (p) => full && p !== root });
    const seen: (string[] | "all")[] = [];
    const logs: string[] = [];
    const w = watchVault(root, (x) => seen.push(x), {
      delayMs: 30,
      eachFolder: true,
      watch: c.watch,
      log: (m) => logs.push(m),
      passMs: { degraded: 300, healthy: 60_000 },
    });
    await wait(100);
    seen.length = 0;
    // Written into folders no watch could be taken for: found by the check, in place of events.
    writeFileSync(join(root, "B", "b.md"), "b");
    writeFileSync(join(root, "C", "c.md"), "c");
    await soon("saves in folders not watched", () =>
      expect(paths(seen)).toEqual(expect.arrayContaining(["B/b.md", "C/c.md"])),
    );
    // Room again: the check takes the watches, and saves are told as they happen.
    full = false;
    await taken(() => ["A", "B", "C"].every((f) => c.watched(join(root, f))), w);
    seen.length = 0;
    await told(seen, root, ["B/b.md"]).finally(() => w.close());
    expect(logs).toEqual([WATCH_PROBLEMS.limit]);
  });

  test("a folder whose event a full queue lost is watched after the check", async () => {
    const root = join(dir, "overflow-folder");
    mkdirSync(join(root, "Notes"), { recursive: true });
    const c = controlledWatch({ drop: (name) => name === "New" });
    const seen: (string[] | "all")[] = [];
    const w = watchVault(root, (x) => seen.push(x), {
      delayMs: 30,
      eachFolder: true,
      watch: c.watch,
      queue: 16,
      passMs: { degraded: 300, healthy: 60_000 },
    });
    await wait(100);
    mkdirSync(join(root, "New"));
    const many = () => {
      for (let i = 0; i < 40; i++) writeFileSync(join(root, "Notes", `n${i}.md`), `n${i}`);
    };
    many();
    await soon("a full queue", () => expect(seen).toContain("all"), many);
    await taken(() => c.watched(join(root, "New")), w);
    seen.length = 0;
    await told(seen, root, ["New/later.md"]).finally(() => w.close());
  });

  test.skipIf(process.getuid?.() === 0)(
    "a folder that could not be read for a while keeps its folders, and is read again when it can be",
    async () => {
      const root = join(dir, "unreadable-for-a-while");
      mkdirSync(join(root, "A", "B"), { recursive: true });
      // The vault's and A's watches hear nothing, so only the check sees what happens to A.
      const c = controlledWatch({ deaf: (p) => p === root || p === join(root, "A") });
      const seen: (string[] | "all")[] = [];
      const w = watchVault(root, (x) => seen.push(x), {
        delayMs: 30,
        eachFolder: true,
        watch: c.watch,
        passMs: { degraded: 300, healthy: 300 },
      });
      try {
        await wait(100);
        // A changes while it cannot be read (as with too many files open): the check finds it so.
        chmodSync(join(root, "A"), 0o000);
        utimesSync(join(root, "A"), new Date(), new Date(Date.now() + 5000));
        await wait(800);
        // Readable again, its time as it was when the read failed.
        chmodSync(join(root, "A"), 0o755);
        await wait(1200);
        seen.length = 0;
        const save = () => writeFileSync(join(root, "A", "B", "later.md"), "later");
        save();
        await soon(
          "a save under a folder readable again",
          () => expect(paths(seen)).toContain("A/B/later.md"),
          save,
        );
      } finally {
        chmodSync(join(root, "A"), 0o755);
        w.close();
      }
    },
  );

  test("a folder's watch that fails is taken again", async () => {
    const root = join(dir, "folder-error");
    mkdirSync(join(root, "A"), { recursive: true });
    const c = controlledWatch({});
    const seen: (string[] | "all")[] = [];
    const w = watchVault(root, (x) => seen.push(x), {
      delayMs: 30,
      eachFolder: true,
      watch: c.watch,
      passMs: { degraded: 300, healthy: 60_000 },
    });
    await wait(100);
    c.error(join(root, "A"));
    await taken(() => c.calls.filter((p) => p === join(root, "A")).length === 2, w);
    seen.length = 0;
    await told(seen, root, ["A/after.md"]).finally(() => w.close());
  });

  test("the vault's own folder's watch that fails is started again, then the vault checked once", async () => {
    const root = join(dir, "root-error");
    mkdirSync(join(root, "A"), { recursive: true });
    const c = controlledWatch({});
    const seen: { at: number; change: string[] | "all" }[] = [];
    const t0 = Date.now();
    const logs: string[] = [];
    const w = watchVault(root, (x) => seen.push({ at: Date.now() - t0, change: x }), {
      delayMs: 30,
      eachFolder: true,
      watch: c.watch,
      log: (m) => logs.push(m),
    });
    await wait(100);
    c.error(root);
    const failedAt = Date.now() - t0;
    await wait(1500);
    // Checked after watching again, for what changed while nothing watched.
    expect(seen.some((s) => s.change === "all" && s.at >= failedAt + 900)).toBe(true);
    seen.length = 0;
    const save = () => {
      writeFileSync(join(root, "top.md"), "top");
      writeFileSync(join(root, "A", "a.md"), "a");
    };
    save();
    await soon(
      "top.md",
      () => expect(paths(seen.map((s) => s.change))).toEqual(["A/a.md", "top.md"]),
      save,
    ).finally(() => w.close());
    expect(logs).toEqual([WATCH_PROBLEMS.error]);
  }, 20_000);
});

test("after the recursive watch fails and starts again, the vault is checked once more", async () => {
  const root = join(dir, "recursive-again");
  mkdirSync(root, { recursive: true });
  let first: FSWatcher | undefined;
  const watch = ((path: string, options: object, listener: () => void) => {
    const w = fsWatch(path, options, listener);
    first ??= w;
    return w;
  }) as unknown as typeof fsWatch;
  const seen: { at: number; change: string[] | "all" }[] = [];
  const t0 = Date.now();
  const w = watchVault(root, (x) => seen.push({ at: Date.now() - t0, change: x }), {
    delayMs: 30,
    eachFolder: false,
    watch,
  });
  await wait(100);
  first?.emit("error", new Error("EIO"));
  const failedAt = Date.now() - t0;
  // Written while nothing watches: only the check after starting again finds it.
  await wait(300);
  writeFileSync(join(root, "meanwhile.md"), "m");
  await wait(1200);
  w.close();
  // One check when it failed, and one, only one, once it watched again (FSEvents may also tell
  // late of the folder just made, before the failure).
  const alls = seen.filter((s) => s.change === "all");
  expect(alls.filter((s) => s.at >= failedAt && s.at < failedAt + 900)).toHaveLength(1);
  expect(alls.filter((s) => s.at >= failedAt + 900)).toHaveLength(1);
}, 10_000);

/**
 * A stand-in for the recursive `fs.watch` that hears nothing until a test declares it live, as
 * FSEvents does for its first seconds: events before then are discarded, never delayed.
 */
function lateWatch() {
  let live = false;
  const streams: { on: (event: string, name: string | null) => void; w: EventEmitter }[] = [];
  const watch = ((_path: string, _o: unknown, on: (event: string, name: string | null) => void) => {
    const w = Object.assign(new EventEmitter(), { close: () => {} });
    streams.push({ on, w });
    return w;
  }) as unknown as typeof fsWatch;
  return {
    watch,
    streams,
    goLive: () => {
      live = true;
    },
    /** An event on the newest stream (or the one given), heard only once it is live. */
    tell: (name: string | null, stream = streams.length - 1, event = "rename") => {
      if (live) streams[stream]?.on(event, name);
    },
    error: () => streams.at(-1)?.w.emit("error", new Error("EIO")),
  };
}

/** Waits until a condition holds, so a slow machine waits longer rather than failing. */
async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms`);
    await wait(20);
  }
}

describe("the watch's first seconds (docs/watcher-start-plan.md)", () => {
  const probes = (root: string) =>
    readdirSync(root).filter((n) => /^\.pompom-watch-probe-[0-9a-f]{16}$/.test(n));
  const fresh = (name: string) => {
    const root = join(dir, name);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "a.md"), "a");
    return root;
  };
  const allCount = (seen: (string[] | "all")[]) => seen.filter((c) => c === "all").length;

  test("a change made before the stream is live is checked once the stream proves itself, through its own probe", async () => {
    const root = fresh("probe-live");
    const late = lateWatch();
    const seen: (string[] | "all")[] = [];
    const states: string[] = [];
    watchVault(root, (c) => seen.push(c), {
      delayMs: 10,
      eachFolder: false,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 60_000 },
      onProbe: (s) => states.push(s),
    });
    const [probe] = probes(root);
    expect(probe).toBeDefined();
    // Written while the stream hears nothing: no event will ever name it.
    writeFileSync(join(root, "a.md"), "changed");
    late.tell("a.md");
    await wait(50);
    expect(seen).toEqual([]);
    late.goLive();
    late.tell(probe as string);
    await until(() => seen.length > 0);
    // The probe is never told as a change; the whole vault is checked, and the probe is gone.
    expect(seen).toEqual(["all"]);
    expect(states).toEqual(["live"]);
    expect(probes(root)).toEqual([]);
  });

  test("the probe is touched until the stream tells it: one write in the deaf seconds alone would never be seen", async () => {
    const root = fresh("probe-touch");
    // The real watch, deaf until the test lets it hear: only what happens after that is told.
    let live = false;
    const watch = ((path: string, opts: unknown, on: (e: string, n: string | null) => void) =>
      fsWatch(path, opts as { recursive: boolean }, (e, n) => {
        if (live) on(e, n);
      })) as unknown as typeof fsWatch;
    const states: string[] = [];
    watchVault(root, () => {}, {
      delayMs: 10,
      eachFolder: false,
      probe: true,
      watch,
      probeMs: { bound: 60_000, touch: 50 },
      onProbe: (s) => states.push(s),
    });
    await wait(300);
    live = true;
    // FSEvents under load can take many seconds to start telling; the bound (a minute here) is not
    // what is tested.
    await until(() => states.length > 0, 40_000);
    expect(states).toEqual(["live"]);
    await until(() => probes(root).length === 0);
  }, 60_000);

  test("any event of the stream proves it, not only the probe's", async () => {
    const root = fresh("probe-any");
    const late = lateWatch();
    const seen: (string[] | "all")[] = [];
    watchVault(root, (c) => seen.push(c), {
      delayMs: 10,
      eachFolder: false,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 60_000 },
    });
    late.goLive();
    late.tell("a.md");
    await until(() => seen.length > 0);
    await wait(50);
    expect(seen).toEqual(["all"]);
    expect(probes(root)).toEqual([]);
  });

  test("a nameless event after the probe still asks for a check", async () => {
    const root = fresh("probe-nameless");
    const late = lateWatch();
    const seen: (string[] | "all")[] = [];
    watchVault(root, (c) => seen.push(c), {
      delayMs: 10,
      eachFolder: false,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 60_000 },
    });
    late.goLive();
    late.tell(probes(root)[0] as string);
    await until(() => allCount(seen) === 1);
    late.tell(null);
    await until(() => allCount(seen) === 2);
  });

  test("a folder's change held during a full check and told after it is not taken as proof", async () => {
    const root = fresh("probe-held");
    mkdirSync(join(root, "A"));
    writeFileSync(join(root, "A", "x.md"), "x");
    const late = lateWatch();
    const seen: (string[] | "all")[] = [];
    let checking = true;
    watchVault(root, (c) => seen.push(c), {
      delayMs: 10,
      eachFolder: false,
      folderChangeIsNoise: true,
      fullCheckRunning: () => checking,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 60_000 },
    });
    late.goLive();
    // The live stream's own event proves it once; the held folder told later is not a second proof.
    late.tell("A", 0, "change");
    await until(() => allCount(seen) === 1);
    checking = false;
    await until(() => seen.some((c) => c !== "all"));
    await wait(100);
    expect(allCount(seen)).toBe(1);
  });

  test("at the bound the vault is checked anyway, said once; a stream live later brings one more check", async () => {
    const root = fresh("probe-bound");
    const late = lateWatch();
    const seen: (string[] | "all")[] = [];
    const logs: string[] = [];
    watchVault(root, (c) => seen.push(c), {
      delayMs: 10,
      eachFolder: false,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 100, cap: 60_000 },
      log: (m) => logs.push(m),
    });
    await until(() => allCount(seen) === 1);
    expect(logs).toEqual([WATCH_PROBLEMS.slow]);
    // Still listening, probe kept.
    expect(probes(root)).toHaveLength(1);
    late.goLive();
    late.tell(probes(root)[0] as string);
    await until(() => allCount(seen) === 2);
    expect(probes(root)).toEqual([]);
    expect(logs).toEqual([WATCH_PROBLEMS.slow]);
  });

  test("past the cap the probe goes and the vault is checked once a minute until the stream's first event", async () => {
    const root = fresh("probe-cap");
    const late = lateWatch();
    const seen: (string[] | "all")[] = [];
    watchVault(root, (c) => seen.push(c), {
      delayMs: 5,
      eachFolder: false,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 50, cap: 100 },
      passMs: { degraded: 60 },
    });
    // The bound's check, then the minute's (here 60 ms) again and again.
    await until(() => allCount(seen) >= 3);
    expect(probes(root)).toEqual([]);
    late.goLive();
    late.tell("a.md");
    // The first event brings one last check, and the minute's stop.
    await wait(100);
    const after = allCount(seen);
    await wait(300);
    expect(allCount(seen)).toBe(after);
  });

  test("a restart after an error probes again and checks once it is live, not twice; the failed stream's events and bound do nothing", async () => {
    const root = fresh("probe-restart");
    const late = lateWatch();
    const seen: (string[] | "all")[] = [];
    const logs: string[] = [];
    watchVault(root, (c) => seen.push(c), {
      delayMs: 10,
      eachFolder: false,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 2000, cap: 60_000 },
      log: (m) => logs.push(m),
    });
    // The first stream fails before it is proved: its bound must not fire later.
    late.error();
    // The failure's own check at once.
    await until(() => allCount(seen) === 1);
    await until(() => late.streams.length === 2, 10_000);
    // The new stream has its probe and has not checked yet: a check before it is live would not count.
    expect(probes(root)).toHaveLength(1);
    expect(allCount(seen)).toBe(1);
    late.goLive();
    // An event of the failed stream proves nothing.
    late.tell("a.md", 0);
    await wait(100);
    expect(allCount(seen)).toBe(1);
    late.tell(probes(root)[0] as string);
    await until(() => allCount(seen) === 2);
    // No stale bound from the first stream (it would have come 2 s after it began): nothing more,
    // and no "slow" said.
    await wait(1500);
    expect(allCount(seen)).toBe(2);
    expect(logs).toEqual([WATCH_PROBLEMS.error]);
  }, 20_000);

  test("close ends the probe: its file goes, its timers stop, and later events and errors do nothing", async () => {
    const root = fresh("probe-close");
    const late = lateWatch();
    const seen: (string[] | "all")[] = [];
    const w = watchVault(root, (c) => seen.push(c), {
      delayMs: 10,
      eachFolder: false,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 50 },
    });
    expect(probes(root)).toHaveLength(1);
    w.close();
    expect(probes(root)).toEqual([]);
    late.goLive();
    late.tell("a.md");
    late.error();
    await wait(1500);
    expect(seen).toEqual([]);
    expect(late.streams).toHaveLength(1);
  });

  test("the probe's path, once replaced or written to by something else, is left alone", async () => {
    const root = fresh("probe-replaced");
    const late = lateWatch();
    const w = watchVault(root, () => {}, {
      eachFolder: false,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 60_000 },
    });
    const [probe] = probes(root);
    writeFileSync(join(root, probe as string), "someone else's");
    w.close();
    expect(readdirSync(root)).toContain(probe);
  });

  test.skipIf(process.platform === "win32")(
    "a link put in the probe's place is never touched through or deleted",
    async () => {
      const root = fresh("probe-link");
      const old = (Date.now() - 120_000) / 1000;
      utimesSync(join(root, "a.md"), old, old);
      const late = lateWatch();
      const w = watchVault(root, () => {}, {
        eachFolder: false,
        probe: true,
        watch: late.watch,
        probeMs: { bound: 60_000, touch: 20 },
      });
      const [probe] = probes(root);
      rmSync(join(root, probe as string));
      symlinkSync(join(root, "a.md"), join(root, probe as string));
      await wait(200);
      w.close();
      expect(Math.round(statSync(join(root, "a.md")).mtimeMs / 1000)).toBe(Math.round(old));
      expect(readdirSync(root)).toContain(probe);
    },
  );

  test("only a leftover probe is cleaned up: exactly its name, an empty file, over a minute old", () => {
    const root = fresh("probe-clean");
    const old = (Date.now() - 120_000) / 1000;
    const put = (name: string, text = "") => {
      writeFileSync(join(root, name), text);
      utimesSync(join(root, name), old, old);
    };
    put(".pompom-watch-probe-0123456789abcdef");
    put(".pompom-watch-probe-1111111111111111", "not empty");
    put(".pompom-watch-probe-0123456789abcdef (conflicted copy)");
    put(".pompom-watch-probe-ABCDEF0123456789");
    writeFileSync(join(root, ".pompom-watch-probe-2222222222222222"), "");
    mkdirSync(join(root, ".pompom-watch-probe-3333333333333333"));
    const links = process.platform !== "win32";
    if (links) symlinkSync(join(root, "a.md"), join(root, ".pompom-watch-probe-4444444444444444"));
    const late = lateWatch();
    watchVault(root, () => {}, {
      eachFolder: false,
      probe: true,
      watch: late.watch,
      probeMs: { bound: 60_000 },
    });
    const left = readdirSync(root);
    expect(left).not.toContain(".pompom-watch-probe-0123456789abcdef");
    for (const kept of [
      ".pompom-watch-probe-1111111111111111",
      ".pompom-watch-probe-0123456789abcdef (conflicted copy)",
      ".pompom-watch-probe-ABCDEF0123456789",
      ".pompom-watch-probe-2222222222222222",
      ".pompom-watch-probe-3333333333333333",
      ...(links ? [".pompom-watch-probe-4444444444444444"] : []),
    ])
      expect(left, kept).toContain(kept);
  });

  test("two watches on one folder each have a probe of their own", () => {
    const root = fresh("probe-two");
    for (const late of [lateWatch(), lateWatch()])
      watchVault(root, () => {}, {
        eachFolder: false,
        probe: true,
        watch: late.watch,
        probeMs: { bound: 60_000 },
      });
    expect(probes(root)).toHaveLength(2);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a top folder that cannot be written has no probe, and the bound applies",
    async () => {
      const root = fresh("probe-readonly");
      chmodSync(root, 0o555);
      try {
        const late = lateWatch();
        const seen: (string[] | "all")[] = [];
        watchVault(root, (c) => seen.push(c), {
          delayMs: 10,
          eachFolder: false,
          probe: true,
          watch: late.watch,
          probeMs: { bound: 50, cap: 60_000 },
        });
        expect(probes(root)).toEqual([]);
        await until(() => seen.length > 0);
        expect(seen).toEqual(["all"]);
      } finally {
        chmodSync(root, 0o755);
      }
    },
  );

  test("with one watch per folder there is no probe, even when asked", async () => {
    const root = fresh("probe-each");
    const states: string[] = [];
    // What the folder watches themselves tell is theirs (a Mac's may tell the folder at once); the
    // probe never starts, so it brings no check of its own.
    watchVault(root, () => {}, {
      delayMs: 10,
      eachFolder: true,
      probe: true,
      probeMs: { bound: 50 },
      onProbe: (s) => states.push(s),
    });
    await wait(200);
    expect(probes(root)).toEqual([]);
    expect(states).toEqual([]);
  });
});

describe("own changes beside a whole check (docs/save-wait-step3-plan.md, Part D)", () => {
  /** Jobs held until the test lets each one go, by name: "all", or the first path. */
  function gated(options: ConstructorParameters<typeof ChangeScheduler>[1] = {}) {
    const jobs: (string[] | "all")[] = [];
    const gates = new Map<
      string,
      { ok: () => void; fail: () => void; unread: (p: string[]) => void }
    >();
    const s = new ChangeScheduler(
      (job) =>
        new Promise<unknown>((resolve, reject) => {
          jobs.push(job);
          gates.set(job === "all" ? "all" : (job[0] as string), {
            ok: () => resolve(undefined),
            fail: () => reject(new Error("job failed")),
            unread: (failed) => resolve({ failed }),
          });
        }),
      { known: () => true, retryMs: 60_000, ...options },
    );
    const let_ = async (name: string, how: "ok" | "fail" = "ok") => {
      const g = gates.get(name);
      if (!g) throw new Error(`no job ${name} running`);
      gates.delete(name);
      g[how]();
      await wait(1);
    };
    return { s, jobs, gates, let_ };
  }

  test("a save made during a whole check runs beside it and is answered before the check ends", async () => {
    const { s, jobs, let_ } = gated();
    s.add("all");
    expect(jobs).toEqual(["all"]);
    const since = s.mark();
    s.add(["mine.md"], "own");
    // Beside the check, at once: the host reads it between two slices.
    expect(jobs).toEqual(["all", ["mine.md"]]);
    let answer: boolean | undefined;
    void s.ownCaughtUp(since, new Set(["mine.md"])).then((ok) => (answer = ok));
    let caught = false;
    void s.caughtUp().then(() => (caught = true));
    await let_("mine.md");
    expect(answer).toBe(true);
    // A wait for everything still waits for the check.
    expect(caught).toBe(false);
    expect(s.checkingAll).toBe(true);
    await let_("all");
    expect(caught).toBe(true);
    s.close();
  });

  test("an own job that fails beside a whole check is reported, kept past the check's end, and retried after it", async () => {
    const { s, jobs, let_ } = gated();
    s.add("all");
    const since = s.mark();
    s.add(["mine.md"], "own");
    const wait1 = s.ownCaughtUp(since, new Set(["mine.md"]));
    await let_("mine.md", "fail");
    expect(await wait1).toBe(false);
    await let_("all");
    // The check's end did not clear the save's failure; it is read again after the check.
    expect(s.failing).toBe(true);
    expect(jobs).toEqual(["all", ["mine.md"], ["mine.md"]]);
    await let_("mine.md");
    expect(s.failing).toBe(false);
    s.close();
  });

  test("own saves beside a check go one job at a time, and idle() waits for both", async () => {
    const { s, jobs, let_ } = gated();
    s.add("all");
    s.add(["a.md"], "own");
    s.add(["b.md"], "own");
    s.add(["c.md"], "own");
    expect(jobs).toEqual(["all", ["a.md"]]);
    let idle = false;
    void s.idle().then(() => (idle = true));
    await let_("a.md");
    expect(jobs).toEqual(["all", ["a.md"], ["b.md", "c.md"]]);
    await let_("all");
    expect(idle).toBe(false);
    await let_("b.md");
    expect(idle).toBe(true);
    s.close();
  });

  test("an own path gone from the disk during a check waits for after it, with the outside changes", async () => {
    const { s, jobs, let_ } = gated({ exists: (p) => p !== "moved.md" });
    s.add("all");
    s.add(["moved.md"], "own");
    expect(jobs).toEqual(["all"]);
    await let_("all");
    expect(jobs).toEqual(["all", ["moved.md"]]);
    await let_("moved.md");
    s.close();
  });
});

test("during a whole check, a save to a note the index has not reached yet runs beside it; with a gone path waiting it does not", async () => {
  const jobs: (string[] | "all")[] = [];
  const gates: Array<() => void> = [];
  const s = new ChangeScheduler(
    (job) =>
      new Promise<void>((r) => {
        jobs.push(job);
        gates.push(r);
      }),
    { known: (p) => p.startsWith("old"), spelt: (p) => (p === "old-gone.md" ? undefined : p) },
  );
  s.add("all");
  s.add(["not-reached.md"], "own");
  expect(jobs).toEqual(["all", ["not-reached.md"]]);
  gates[1]?.();
  await wait(1);
  // A gone path waiting: a new note may be its new name, so it waits for after the check.
  s.add(["old-gone.md"]);
  s.add(["another.md"], "own");
  expect(jobs).toEqual(["all", ["not-reached.md"]]);
  gates[0]?.();
  await wait(1);
  expect(jobs.at(-1)).toEqual(expect.arrayContaining(["old-gone.md", "another.md"]));
  s.close();
});

test("a save to a note not yet indexed waits for after a check that took a gone path with it", async () => {
  const jobs: (string[] | "all")[] = [];
  const gates: Array<() => void> = [];
  const s = new ChangeScheduler(
    (job) =>
      new Promise<void>((r) => {
        jobs.push(job);
        gates.push(r);
      }),
    { known: (p) => p.startsWith("old"), spelt: (p) => (p === "old-gone.md" ? undefined : p) },
  );
  s.add(["busy.md"]);
  s.add(["old-gone.md"]);
  s.add("all");
  gates[0]?.();
  await wait(1);
  expect(jobs).toEqual([["busy.md"], "all"]);
  // The check took the gone path; its begin may not have paired it yet with this new name.
  s.add(["renamed.md"], "own");
  expect(jobs).toEqual([["busy.md"], "all"]);
  gates[1]?.();
  await wait(1);
  expect(jobs.at(-1)).toEqual(["renamed.md"]);
  s.close();
});

test("during a whole check, an own move of a known note to a new name is never split: both halves wait for after it", async () => {
  const jobs: (string[] | "all")[] = [];
  const gates: Array<() => void> = [];
  const s = new ChangeScheduler(
    (job) =>
      new Promise<void>((r) => {
        jobs.push(job);
        gates.push(r);
      }),
    { known: (p) => p === "A.md", spelt: (p) => (p === "A.md" ? undefined : p) },
  );
  s.add("all");
  // An undo moving A.md back to B.md, told by Pompom as one change.
  s.add(["A.md", "B.md"], "own");
  expect(jobs).toEqual(["all"]);
  gates[0]?.();
  await wait(1);
  expect(jobs.at(-1)).toEqual(expect.arrayContaining(["A.md", "B.md"]));
  s.close();
});
