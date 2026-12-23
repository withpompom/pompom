// The command bar's own searches in a worker lane of their own (docs/ask-followups-plan.md, section
// 6): for Pompom's screens served by the server, a search runs in the bar's worker, never queued
// behind Ask's, and is taken only at the state of the index it was asked at, so the screen gets what
// a main-thread search would give. A keystroke already replaced is not searched. The terminal never
// starts a worker.
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { endWorker, watchLoaded } from "../platform/worker-end.ts";
import {
  barLaneReady,
  endSearchThread,
  hasSearchThread,
  searchInBarLane,
  searchOffThread,
  warmBarLane,
} from "../search/search-thread.ts";
import type { SearchAnswer, SearchRequest } from "../search/search-worker.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { Context } from "./context.ts";
import { search } from "./search-command.ts";

// Every search the main thread makes, counted; the worker loads its own copy, not this one.
const calls = vi.hoisted(() => ({ n: 0 }));
vi.mock("../search/search.ts", async (original) => {
  const real = await original<typeof import("../search/search.ts")>();
  return {
    ...real,
    search: (...a: Parameters<typeof real.search>) => {
      calls.n++;
      return real.search(...a);
    },
  };
});

// The bar lane's answer, made "superseded" by a test that needs the command to see one.
const forced = vi.hoisted(() => ({ superseded: false }));
vi.mock("../search/search-thread.ts", async (original) => {
  const real = await original<typeof import("../search/search-thread.ts")>();
  return {
    ...real,
    searchInBarLane: (...a: Parameters<typeof real.searchInBarLane>) =>
      forced.superseded ? Promise.resolve("superseded" as const) : real.searchInBarLane(...a),
  };
});

const NOW = Date.UTC(2026, 10, 7, 9);
let dir: string;
let root: string;
let index: SearchIndex;
const put = (p: string, body: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), body);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-bar-lane-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", "version: 1\n");
  put("Arm.md", "# Arm\n\nThe gripper friction was halved in simulation. [[Hand]]\n");
  put("Hand.md", "---\naliases: [Fingers]\n---\n# Hand\n\nA softer gripper pad.\n");
  put("世界模型.md", "# 世界模型\n\n机器人的世界模型和抓取摩擦。\n");
  put("Private/Diary.md", "# Diary\n\nMy gripper friction worries.\n");
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  index.sync();
  calls.n = 0;
  forced.superseded = false;
});
afterEach(async () => {
  // endSearchThread starts termination but does not await it. Keep the fixture until every
  // worker has released its database handles, including on Windows.
  const terminate = Worker.prototype.terminate;
  const ending: Promise<number>[] = [];
  vi.spyOn(Worker.prototype, "terminate").mockImplementation(function (this: Worker) {
    const done = terminate.call(this);
    ending.push(done);
    return done;
  });
  endSearchThread(index);
  index.close();
  await Promise.all(ending);
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** The search command as one of Pompom's screens asks it through the server, or the terminal. */
async function asked(query: string, o: { client?: "browser" | "cli"; signal?: AbortSignal } = {}) {
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    index,
    now: NOW,
    client: o.client ?? "browser",
    ...(o.signal ? { signal: o.signal } : {}),
  });
  const before = calls.n;
  const out = await search.run(ctx, search.input.parse({ query, pdfs: true }));
  return { results: out.results, mainThread: calls.n - before };
}

describe("ending a search worker", () => {
  test("announces loaded without an index file or a request", async () => {
    const opened = new Int32Array(new SharedArrayBuffer(4));
    const worker = watchLoaded(
      new Worker(
        new URL("../../../../test/fixtures/worker-load-end/search-preload.cjs", import.meta.url),
        {
          execArgv: ["--conditions=source"],
          workerData: {
            opened,
            entry: new URL("../search/search-worker.ts", import.meta.url).href,
            root: index.vault.root,
            cacheDir: join(index.cacheDir, "not-created"),
            newest: new Int32Array(new SharedArrayBuffer(4)),
            ended: new Int32Array(new SharedArrayBuffer(4)),
          },
        },
      ),
    );
    try {
      const message = once(worker, "message");
      const first = await Promise.race([
        message,
        new Promise((resolve) => setTimeout(() => resolve(null), 10_000).unref()),
      ]);
      expect(first).toEqual([{ type: "loaded" }]);
      expect(Atomics.load(opened, 0), "SQLite opened before loaded").toBe(1);
    } finally {
      await endWorker(worker);
    }
  });

  test("one ended while it loads leaves by itself, without being cut off or opening the index", async () => {
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    const sent = vi.spyOn(Worker.prototype, "postMessage");
    void warmBarLane(index);
    const worker = sent.mock.contexts[0] as Worker;
    const left = new Promise<number>((resolve) => worker.once("exit", resolve));
    endSearchThread(index);
    await expect(left).resolves.toBe(0);
    expect(terminate).not.toHaveBeenCalled();
  });
});

describe("the command bar's searches in a lane of their own", () => {
  test("the screen gets what a main-thread search gives, with no search on the main thread", async () => {
    await warmBarLane(index);
    for (const query of ["gripper friction", "世界模型", "fingers", "diary"]) {
      const off = await asked(query);
      const here = await asked(query, { client: "cli" });
      expect(off.mainThread, query).toBe(0);
      expect(here.mainThread, query).toBe(1);
      expect(off.results, query).toEqual(here.results);
    }
    // The private note is there for Pompom's screens, marked private as on the main thread.
    const diary = (await asked("diary")).results.find((r) => r.path === "Private/Diary.md");
    expect(diary?.private).toBe(true);
    expect(hasSearchThread(index, "bar")).toBe(true);
    // Never in Ask's lane.
    expect(hasSearchThread(index, "ask")).toBe(false);
  });

  test("a worker not ready yet: searched on the main thread at once, and the worker started", async () => {
    const first = await asked("gripper");
    expect(first.mainThread).toBe(1);
    expect(first.results.some((r) => r.path === "Arm.md")).toBe(true);
    expect(hasSearchThread(index, "bar")).toBe(true);
    await warmBarLane(index);
    expect(barLaneReady(index)).toBe(true);
    expect((await asked("gripper")).mainThread).toBe(0);
  });

  test("a change between asking and answering: the main thread searches the index as it is now", async () => {
    await warmBarLane(index);
    // Asked, then the index changes before the worker's answer is taken.
    const asking = asked("gripper");
    put("Later.md", "# Later\n\nGripper notes written while the bar asked.\n");
    index.sync();
    const got = await asking;
    expect(got.mainThread).toBe(1);
    expect(got.results.some((r) => r.path === "Later.md")).toBe(true);
  });

  test("a keystroke already replaced is not searched: dropped if the tab has gone, searched here if not", async () => {
    await warmBarLane(index);
    expect(barLaneReady(index)).toBe(true);
    // Hold delivery until both keystrokes have updated the shared newest id. The real worker
    // then receives both in order, with the first deterministically superseded, already warm.
    const post = Worker.prototype.postMessage;
    const held: { worker: Worker; request: SearchRequest }[] = [];
    const sending = vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
      this: Worker,
      request: SearchRequest,
    ) {
      held.push({ worker: this, request });
    });
    const first = searchInBarLane(index, "grip", { limit: 20, now: NOW });
    const second = searchInBarLane(index, "gripper", { limit: 20, now: NOW });
    sending.mockRestore();
    expect(held).toHaveLength(2);
    for (const { worker, request } of held) post.call(worker, request);
    expect(await first).toBe("superseded");
    expect(await second).toMatchObject({
      results: expect.arrayContaining([expect.objectContaining({ path: "Arm.md" })]),
    });
  });

  test("through the command, a replaced keystroke: nothing if its tab cancelled it, searched here if not", async () => {
    await warmBarLane(index);
    forced.superseded = true;
    const gone = new AbortController();
    gone.abort();
    const dropped = await asked("grip", { signal: gone.signal });
    expect(dropped.results).toEqual([]);
    expect(dropped.mainThread).toBe(0);
    const waiting = await asked("grip", { signal: new AbortController().signal });
    expect(waiting.mainThread).toBe(1);
    expect(waiting.results.some((r) => r.path === "Arm.md")).toBe(true);
  });

  test("the terminal never starts a worker", async () => {
    await asked("gripper", { client: "cli" });
    expect(hasSearchThread(index, "bar")).toBe(false);
  });

  test("each lane takes the names that changed since it last asked, whatever the other took", async () => {
    // Both lanes asked once, so each has taken its log.
    await searchOffThread(index, ["gripper"], { limit: 5, now: NOW });
    await searchInBarLane(index, "gripper", { limit: 5, now: NOW });
    put("Hand.md", "---\naliases: [Fingers, Palm]\n---\n# Hand\n\nA softer gripper pad.\n");
    index.sync();
    expect(index.takeNamesChanged("ask")).toEqual(["Hand.md"]);
    expect(index.takeNamesChanged("bar")).toEqual(["Hand.md"]);
    expect(index.takeNamesChanged("bar")).toEqual([]);
  });

  test("after the worker fails a request, the next one sends every name again", async () => {
    await warmBarLane(index);
    expect(barLaneReady(index)).toBe(true);
    const post = Worker.prototype.postMessage;
    const sent = vi.spyOn(Worker.prototype, "postMessage");
    let failure: SearchAnswer | undefined;
    sent.mockImplementationOnce(function (this: Worker, request: SearchRequest) {
      this.once("message", (answer: SearchAnswer) => {
        failure = answer;
      });
      // An invalid names payload throws inside the real worker, before it can take the names.
      // No open database needs to be renamed or removed to exercise recovery.
      post.call(this, { ...request, names: null });
    });
    expect(await searchInBarLane(index, "gripper", { limit: 5, now: NOW })).toBeUndefined();
    expect(failure).toMatchObject({ ok: false, message: expect.any(String) });
    expect(failure).not.toHaveProperty("superseded");
    expect(await searchInBarLane(index, "gripper", { limit: 5, now: NOW })).toMatchObject({
      results: expect.arrayContaining([expect.objectContaining({ path: "Arm.md" })]),
    });
    const names = sent.mock.calls.map((c) => (c[0] as { names: unknown }).names);
    expect(names.at(-1)).toBe("all");
  });
});
