import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GuardedFolders, readGuardedState } from "./guarded-find.ts";

let home: string;
let statePath: string;
/** The program macOS keeps its answers for, as the tests name it. */
const PROGRAM = "/test/node";

beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), "pompom-guarded-")));
  for (const name of ["Documents", "Desktop", "Downloads"]) mkdirSync(join(home, name));
  statePath = join(home, "machine", "on-this-mac.json");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("GuardedFolders (markdown-reader-plan, When Spotlight leaves out Documents, Desktop and Downloads)", () => {
  function make(o: { read?: (f: string) => Promise<unknown>; settings?: () => void } = {}) {
    const reads: string[] = [];
    let settingsOpened = 0;
    const guarded = new GuardedFolders({
      home,
      statePath,
      program: PROGRAM,
      read: async (folder) => {
        reads.push(folder.slice(home.length + 1));
        return o.read ? o.read(folder) : [];
      },
      openSettings: async () => {
        settingsOpened++;
        o.settings?.();
      },
    });
    return {
      guarded,
      reads,
      settings: () => settingsOpened,
    };
  }

  it("names every folder macOS was never asked about without looking at it, Spotlight included", async () => {
    const g = make();
    expect(await g.guarded.leftOut()).toEqual({
      leftOut: ["Documents", "Desktop", "Downloads"],
      asked: false,
      waiting: false,
    });
    expect(g.reads).toEqual([]);
  });

  it("skips a folder that is not there", async () => {
    rmSync(join(home, "Desktop"), { recursive: true });
    expect((await make().guarded.leftOut()).leftOut).toEqual(["Documents", "Downloads"]);
  });

  it("a folder macOS has asked about but the server never read stays named, still not looked at", async () => {
    mkdirSync(join(home, "machine"), { recursive: true });
    writeFileSync(
      statePath,
      JSON.stringify({ v: 1, by: PROGRAM, asked: ["Documents", "Desktop", "Downloads"] }),
    );
    const g = make();
    expect(await g.guarded.leftOut()).toEqual({
      leftOut: ["Documents", "Desktop", "Downloads"],
      asked: true,
      waiting: false,
    });
    expect(g.reads).toEqual([]);
  });

  it("a folder read is kept in this run when the state file cannot be written", async () => {
    writeFileSync(join(home, "machine"), "");
    const g = make();
    expect((await g.guarded.allow()).leftOut).toEqual([]);
    expect((await g.guarded.leftOut()).leftOut).toEqual([]);
  });

  it("the first press reads each folder left out, so macOS asks, and remembers it asked", async () => {
    const g = make({
      // The user allows Documents and refuses Desktop and Downloads.
      read: async (folder) => {
        if (!folder.endsWith("Documents"))
          throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        return [];
      },
    });
    const r = await g.guarded.allow();
    expect(g.reads.sort()).toEqual(["Desktop", "Documents", "Downloads"]);
    expect(r).toEqual({
      asked: ["Documents", "Desktop", "Downloads"],
      settings: false,
      leftOut: ["Desktop", "Downloads"],
    });
    expect(g.settings()).toBe(0);
    const state = readGuardedState(statePath);
    expect(state.asked).toEqual(["Documents", "Desktop", "Downloads"]);
    expect(state.readable).toEqual(["Documents"]);
    expect(await g.guarded.leftOut()).toEqual({
      leftOut: ["Desktop", "Downloads"],
      asked: true,
      waiting: false,
    });
  });

  it("once macOS has asked, a press reads again (macOS asks nothing) and opens System Settings for those still refused", async () => {
    mkdirSync(join(home, "machine"));
    writeFileSync(
      statePath,
      JSON.stringify({ v: 1, by: PROGRAM, asked: ["Documents", "Desktop", "Downloads"] }),
    );
    const g = make({
      read: async (folder) => {
        if (!folder.endsWith("Desktop")) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        return [];
      },
    });
    const r = await g.guarded.allow();
    expect(r).toEqual({ asked: [], settings: true, leftOut: ["Documents", "Downloads"] });
    expect(g.reads).toEqual(["Documents", "Desktop", "Downloads"]);
    expect(g.settings()).toBe(1);
    expect(readGuardedState(statePath).readable).toEqual(["Desktop"]);
  });

  it("a folder turned on in System Settings since is no longer named after a press, and nothing opens", async () => {
    mkdirSync(join(home, "machine"));
    writeFileSync(
      statePath,
      JSON.stringify({ v: 1, by: PROGRAM, asked: ["Documents", "Desktop", "Downloads"] }),
    );
    const g = make();
    expect(await g.guarded.allow()).toEqual({ asked: [], settings: false, leftOut: [] });
    expect(g.settings()).toBe(0);
    expect((await g.guarded.leftOut()).leftOut).toEqual([]);
  });

  it("a folder read but empty to Spotlight is no longer said to be left out", async () => {
    const g = make();
    await g.guarded.allow();
    expect(readGuardedState(statePath).readable).toEqual(["Documents", "Desktop", "Downloads"]);
    expect((await g.guarded.leftOut()).leftOut).toEqual([]);
    // Nothing left out: a press asks and opens nothing.
    expect(await g.guarded.allow()).toEqual({ asked: [], settings: false, leftOut: [] });
    expect(g.settings()).toBe(0);
  });

  it("presses at once share one question", async () => {
    const g = make();
    const a = g.guarded.allow();
    const b = g.guarded.allow();
    expect(await a).toBe(await b);
    expect(g.reads).toHaveLength(3);
  });

  it("reads one folder at a time, and leaves the rest when macOS's question stays unanswered", async () => {
    const reads: string[] = [];
    const g = new GuardedFolders({
      home,
      statePath,
      program: PROGRAM,
      askTimeout: 50,
      read: (folder) => {
        reads.push(folder.slice(home.length + 1));
        return new Promise(() => {});
      },
      openSettings: async () => {},
    });
    const press = g.allow();
    await new Promise((r) => setTimeout(r, 20));
    // The first read waits on macOS; the next has not started.
    expect(reads).toEqual(["Documents"]);
    const r = await press;
    expect(r.asked).toEqual(["Documents"]);
    expect(reads).toEqual(["Documents"]);
    // Only Documents is remembered as asked, so Desktop and Downloads are asked about later.
    expect(readGuardedState(statePath).asked).toEqual(["Documents"]);
    // While that question is still open, a press starts no other read.
    expect((await g.allow()).asked).toEqual([]);
    expect(reads).toEqual(["Documents"]);
  });

  it("a read answered after the press stopped waiting is still remembered, and holds off System Settings until then", async () => {
    const answers: (() => void)[] = [];
    const reads: string[] = [];
    let settings = 0;
    const g = new GuardedFolders({
      home,
      statePath,
      program: PROGRAM,
      askTimeout: 20,
      read: (folder) => {
        reads.push(folder.slice(home.length + 1));
        return new Promise<void>((r) => answers.push(r));
      },
      openSettings: async () => {
        settings++;
      },
    });
    expect((await g.allow()).asked).toEqual(["Documents"]);
    expect(g.waiting).toBeDefined();
    // The page is told, so its button waits too.
    expect((await g.leftOut()).waiting).toBe(true);
    // Every folder marked asked meanwhile: still no System Settings over macOS's open question.
    mkdirSync(join(home, "machine"), { recursive: true });
    writeFileSync(
      statePath,
      JSON.stringify({ v: 1, by: PROGRAM, asked: ["Documents", "Desktop", "Downloads"] }),
    );
    expect((await g.allow()).settings).toBe(false);
    expect(settings).toBe(0);
    // The user allows Documents late: it is remembered as readable, and no longer named.
    answers[0]?.();
    await g.waiting;
    expect(g.waiting).toBeUndefined();
    expect(readGuardedState(statePath).readable).toEqual(["Documents"]);
    expect((await g.leftOut()).leftOut).toEqual(["Desktop", "Downloads"]);
    expect(reads).toEqual(["Documents"]);
  });

  it("a server stopped while macOS asks starts no further read, write or check", async () => {
    const answers: (() => void)[] = [];
    const reads: string[] = [];
    const g = new GuardedFolders({
      home,
      statePath,
      program: PROGRAM,
      read: (folder) => {
        reads.push(folder.slice(home.length + 1));
        return new Promise<void>((r) => answers.push(r));
      },
      openSettings: async () => {},
    });
    const press = g.allow();
    await new Promise((r) => setTimeout(r, 20));
    expect(reads).toEqual(["Documents"]);
    g.stop();
    answers[0]?.();
    await press;
    expect(reads).toEqual(["Documents"]);
    expect(readGuardedState(statePath).readable).toBeUndefined();
  });

  it("remembers what it asked when the state file cannot be written", async () => {
    // The machine folder is a file: nothing can be written there.
    writeFileSync(join(home, "machine"), "");
    const g = make();
    // Each read fails: the folders stay left out.
    const refusing = new GuardedFolders({
      home,
      statePath,
      program: PROGRAM,
      read: async () => {
        throw new Error("EPERM");
      },
      openSettings: async () => {
        opened++;
      },
    });
    let opened = 0;
    expect((await refusing.allow()).asked).toHaveLength(3);
    expect(readGuardedState(statePath)).toEqual({ v: 1 });
    const again = await refusing.allow();
    expect(again.settings).toBe(true);
    expect(opened).toBe(1);
    expect(g.reads).toEqual([]);
  });

  it("a record made for another program counts as nothing asked: Spotlight is not asked, macOS may ask again", async () => {
    mkdirSync(join(home, "machine"), { recursive: true });
    writeFileSync(
      statePath,
      JSON.stringify({ v: 1, by: "/old/node", asked: ["Documents", "Desktop", "Downloads"] }),
    );
    const g = make();
    expect(await g.guarded.leftOut()).toEqual({
      leftOut: ["Documents", "Desktop", "Downloads"],
      asked: false,
      waiting: false,
    });
    // A press asks as a first press does, and the record is then this program's.
    await g.guarded.allow();
    expect(g.reads).toEqual(["Documents", "Desktop", "Downloads"]);
    expect(readGuardedState(statePath, PROGRAM).asked).toEqual([
      "Documents",
      "Desktop",
      "Downloads",
    ]);
  });

  it("a read again that macOS holds (its answers reset) keeps System Settings shut, and is remembered when answered", async () => {
    mkdirSync(join(home, "machine"), { recursive: true });
    writeFileSync(
      statePath,
      JSON.stringify({ v: 1, by: PROGRAM, asked: ["Documents", "Desktop", "Downloads"] }),
    );
    const answers: (() => void)[] = [];
    let settings = 0;
    const g = new GuardedFolders({
      home,
      statePath,
      program: PROGRAM,
      timeout: 20,
      read: () => new Promise<void>((r) => answers.push(r)),
      openSettings: async () => {
        settings++;
      },
    });
    const r = await g.allow();
    expect(r).toEqual({
      asked: [],
      settings: false,
      leftOut: ["Documents", "Desktop", "Downloads"],
    });
    expect(settings).toBe(0);
    expect(answers).toHaveLength(1);
    expect((await g.leftOut()).waiting).toBe(true);
    answers[0]?.();
    await g.waiting;
    expect(readGuardedState(statePath, PROGRAM).readable).toEqual(["Documents"]);
  });

  it("a state file Pompom did not write counts as nothing asked", () => {
    mkdirSync(join(home, "machine"));
    writeFileSync(statePath, JSON.stringify({ v: 2, asked: 1 }));
    expect(readGuardedState(statePath)).toEqual({ v: 1 });
    writeFileSync(
      statePath,
      JSON.stringify({
        v: 1,
        by: PROGRAM,
        asked: ["Desktop", "x"],
        readable: ["Documents", "/etc"],
      }),
    );
    expect(readGuardedState(statePath)).toEqual({
      v: 1,
      by: PROGRAM,
      asked: ["Desktop"],
      readable: ["Documents"],
    });
    writeFileSync(statePath, JSON.stringify({ v: 1, asked: 5 }));
    expect(readGuardedState(statePath)).toEqual({ v: 1 });
    writeFileSync(statePath, "{");
    expect(readGuardedState(statePath)).toEqual({ v: 1 });
    expect(readFileSync(statePath, "utf8")).toBe("{");
  });
});
