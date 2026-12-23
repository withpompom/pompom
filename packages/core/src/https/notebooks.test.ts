// Several notebooks moving to HTTPS together on Windows (docs/windows-https-plan.md, section 4):
// a start read and recorded under the HTTPS lock, every server found answering with its instance,
// the refusals that name the one in the way, and the second look before `moved`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { askServer } from "../commands/server-file.ts";
import type { SecretStore } from "../platform/types.ts";
import {
  clearStarting,
  everyServerKeepsAppTokens,
  findNotebooks,
  notebooksChanged,
  readHttpsAtStart,
  runningNotebooks,
  STARTING_MS,
  startingRecord,
} from "./notebooks.ts";
import { readHttpsFile, withHttpsLock, writeHttpsFile } from "./state.ts";

const noKeys: SecretStore = {
  get: async () => null,
  getBytes: async () => null,
  set: async () => {},
  delete: async () => false,
};

let machine: string;
let run: string;
beforeEach(() => {
  machine = mkdtempSync(join(tmpdir(), "pompom-notebooks-"));
  run = join(machine, "run");
  mkdirSync(run);
});
afterEach(() => rmSync(machine, { recursive: true, force: true }));

describe("a server's start", () => {
  it("reads the state and records itself under the HTTPS lock, waiting for a move that holds it", async () => {
    const socket = join(run, "aa.key");
    let release: () => void = () => {};
    const holding = new Promise<void>((r) => {
      release = r;
    });
    let held: () => void = () => {};
    const isHeld = new Promise<void>((r) => {
      held = r;
    });
    // A terminal's move holds the lock, and writes `moved` before it lets go.
    const move = withHttpsLock(machine, async () => {
      held();
      await holding;
      writeHttpsFile(machine, {
        v: 1,
        state: "moved",
        host: "t.localhost",
        movedAt: 1,
        authorities: [],
      });
    });
    await isHeld;
    const lines: string[] = [];
    const start = readHttpsAtStart({
      machine,
      secrets: noKeys,
      socket,
      vault: "/v",
      log: (l) => lines.push(l),
      lockMs: 100,
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(lines).toEqual(["Waiting for the move to HTTPS in a terminal to finish."]);
    expect(existsSync(startingRecord(socket))).toBe(false);
    release();
    await move;
    // Started after `moved`: it serves HTTPS.
    expect((await start).state).toBe("moved");
  });

  it("leaves its record beside its way in while not moved, and none once moved", async () => {
    const socket = join(run, "bb.key");
    expect((await readHttpsAtStart({ machine, secrets: noKeys, socket, vault: "/v" })).state).toBe(
      "plain",
    );
    expect(JSON.parse(readFileSync(startingRecord(socket), "utf8"))).toEqual({
      pid: process.pid,
      vault: "/v",
    });
    expect(readHttpsFile(machine)).toMatchObject({ state: "plain" });
    clearStarting(socket);
    expect(existsSync(startingRecord(socket))).toBe(false);
    writeHttpsFile(machine, {
      v: 1,
      state: "moved",
      host: "t.localhost",
      movedAt: 1,
      authorities: [],
    });
    await readHttpsAtStart({ machine, secrets: noKeys, socket, vault: "/v" });
    expect(existsSync(startingRecord(socket))).toBe(false);
  });
});

/** A stand-in for each server's answer over its way in, by file name. */
function servers(
  answers: Record<string, { status?: number; json?: unknown } | NodeJS.ErrnoException>,
): typeof askServer {
  return (async (socket: string) => {
    const name = socket.slice(run.length + 1);
    const a = answers[name];
    if (!a) throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
    if (a instanceof Error) throw a;
    return { status: a.status ?? 200, json: a.json };
  }) as typeof askServer;
}

const way = (name: string) => writeFileSync(join(run, name), "x");
const answer = (vault: string, instance: string, byService = true, appTokens?: number) => ({
  json: {
    https: false,
    unsaved: false,
    instance,
    vault,
    byService,
    ...(appTokens !== undefined ? { appTokens, version: "0.1.0" } : {}),
  },
});

describe("finding every notebook's server", () => {
  it("finds each answering, leaves out one that ended, and lets this notebook's be started by hand", async () => {
    for (const n of ["a1.key", "b2.key", "c3.key"]) way(n);
    const ask = servers({
      "a1.key": answer("C:\\Users\\p\\Notes", "i1", false),
      "b2.key": answer("C:\\Users\\p\\Work", "i2", true, 1),
    });
    const r = await findNotebooks({ run, mine: join(run, "a1.key"), ask });
    // Each says whether it cancels a connected app's token at the browser's address.
    expect(r).toEqual({
      found: [
        {
          vault: "C:\\Users\\p\\Notes",
          socket: join(run, "a1.key"),
          instance: "i1",
          appTokens: false,
        },
        {
          vault: "C:\\Users\\p\\Work",
          socket: join(run, "b2.key"),
          instance: "i2",
          version: "0.1.0",
          appTokens: true,
        },
      ],
    });
  });

  it("refuses, naming it, when another was started by hand", async () => {
    way("a1.key");
    way("b2.key");
    const ask = servers({
      "a1.key": answer("/n/Notes", "i1"),
      "b2.key": answer("/n/Work", "i2", false),
    });
    const r = await findNotebooks({ run, mine: join(run, "a1.key"), ask });
    expect(r).toEqual({
      refused:
        "Pompom for 'Work' was started by hand (pompom serve). Stop it first: every Pompom on this computer moves to HTTPS together.",
    });
  });

  it("refuses when one does not answer, or is of an earlier version with no instance", async () => {
    way("a1.key");
    const slow = servers({
      "a1.key": Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
    });
    expect(await findNotebooks({ run, mine: "", ask: slow })).toEqual({
      refused: "Pompom for another notebook did not answer: run pompom open again in a minute.",
    });
    const old = servers({ "a1.key": { status: 404, json: {} } });
    expect(await findNotebooks({ run, mine: "", ask: old })).toMatchObject({
      refused: expect.stringMatching(/earlier version/),
    });
  });

  it("refuses while one is starting, and passes over a start whose process has ended", async () => {
    writeFileSync(join(run, "d4.key.starting"), JSON.stringify({ pid: 42, vault: "/n/Diary" }));
    const ask = servers({});
    expect(await findNotebooks({ run, mine: "", ask, alive: () => true })).toEqual({
      refused: "Pompom for 'Diary' is starting: run pompom open again in a minute.",
    });
    expect(await findNotebooks({ run, mine: "", ask, alive: () => false })).toEqual({ found: [] });
  });

  it("asked again before moved, says when one started again or ended, and nothing when all are the same", async () => {
    way("a1.key");
    way("b2.key");
    const o = { run, mine: join(run, "a1.key") };
    const before = servers({
      "a1.key": answer("/n/Notes", "i1"),
      "b2.key": answer("/n/Work", "i2"),
    });
    const r = await findNotebooks({ ...o, ask: before });
    if (!("found" in r)) throw new Error("refused");
    expect(await notebooksChanged(r.found, { ...o, ask: before })).toBeUndefined();
    const restarted = servers({
      "a1.key": answer("/n/Notes", "i1"),
      "b2.key": answer("/n/Work", "i9"),
    });
    expect(await notebooksChanged(r.found, { ...o, ask: restarted })).toBe(
      "Pompom for 'Work' started again while Pompom was moving to HTTPS: run pompom open again in a minute.",
    );
    const ended = servers({ "a1.key": answer("/n/Notes", "i1") });
    expect(await notebooksChanged(r.found, { ...o, ask: ended })).toMatch(/'Work' stopped while/);
  });
});

describe("whether every server keeps connected apps' tokens, asked just before moved", () => {
  const keeps = { json: { appTokens: 1 } };
  it("only when every way in answers with the rule; one gone is passed over", async () => {
    for (const n of ["a1.sock", "b2.key", "c3.sock"]) way(n);
    const ask = servers({ "a1.sock": keeps, "b2.key": keeps });
    expect(await everyServerKeepsAppTokens({ run, ask })).toBe(true);
  });
  it("not when one is older, says no, does not answer in time, or is starting", async () => {
    way("a1.sock");
    way("b2.key");
    const cases: Array<[Record<string, unknown>, (() => void)?]> = [
      [{ "a1.sock": keeps, "b2.key": { json: { instance: "i2", vault: "/w" } } }],
      [{ "a1.sock": keeps, "b2.key": { json: { appTokens: 0 } } }],
      // A way-in file that cannot be read may be a server still running.
      [{ "a1.sock": keeps, "b2.key": new Error("Pompom is not running for you.") }],
      [{ "a1.sock": keeps, "b2.key": { status: 404, json: {} } }],
      [
        {
          "a1.sock": keeps,
          "b2.key": Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
        },
      ],
      [
        { "a1.sock": keeps, "b2.key": keeps },
        () => writeFileSync(join(run, "c3.sock.starting"), JSON.stringify({ pid: process.pid })),
      ],
    ];
    for (const [answers, before] of cases) {
      before?.();
      expect(
        await everyServerKeepsAppTokens({
          run,
          ask: servers(answers as Parameters<typeof servers>[0]),
        }),
        JSON.stringify(answers),
      ).toBe(false);
    }
  });
  it("passes over a start whose process has ended, and no run folder at all", async () => {
    writeFileSync(join(run, "c3.sock.starting"), JSON.stringify({ pid: 99_999_999 }));
    expect(await everyServerKeepsAppTokens({ run, ask: servers({}), alive: () => false })).toBe(
      true,
    );
    expect(await everyServerKeepsAppTokens({ run: join(run, "none") })).toBe(true);
  });
});

describe("the notebooks still running, for pompom https remove", () => {
  it("names each answering and a start under way; passes over the ended, the silent and the stale", async () => {
    for (const n of ["a1.key", "b2.sock", "c3.key", "e5.key", "g7.key"]) way(n);
    writeFileSync(join(run, "d4.key.starting"), JSON.stringify({ pid: 42, vault: "/n/Diary" }));
    writeFileSync(join(run, "f6.key.starting"), JSON.stringify({ pid: 43, vault: "/n/Old" }));
    const ask = servers({
      "a1.key": answer("/n/Notes", "i1"),
      // An earlier version without the route still answers: running.
      "b2.sock": { status: 404, json: {} },
      "c3.key": Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
      // Its port now held by another program.
      "g7.key": new Error("This is not Pompom's server."),
    });
    const r = await runningNotebooks({ run, ask, alive: (pid) => pid === 42 });
    expect(r).toEqual(["'Notes'", "another notebook", "'Diary'"]);
  });

  it("passes over a start's record older than any start, whatever process has its number now", async () => {
    writeFileSync(join(run, "d4.key.starting"), JSON.stringify({ pid: 42, vault: "/n/Diary" }));
    const later = Date.now() + STARTING_MS + 1000;
    expect(
      await runningNotebooks({ run, ask: servers({}), alive: () => true, now: later }),
    ).toEqual([]);
  });

  it("is empty with no run folder, or when every server has ended", async () => {
    expect(await runningNotebooks({ run: join(machine, "none"), ask: servers({}) })).toEqual([]);
    way("a1.key");
    expect(await runningNotebooks({ run, ask: servers({}) })).toEqual([]);
  });
});
