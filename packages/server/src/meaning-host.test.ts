// Search by meaning in the server (docs/search-by-meaning-plan.md, section 8), with the fake model:
// reads the vault once asked, answers a search through the two workers, ends the model's worker
// when idle and starts it again for the next search; Stop withdraws the yes.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BGE_M3,
  COMMANDS,
  Context,
  isWanted,
  MeaningStore,
  markWanted,
  takeLock,
  WorkerExitScope,
} from "@pompom/core";
import { afterAll, describe, expect, it, vi } from "vitest";
import { MeaningHost } from "./meaning-host.ts";

const temps: string[] = [];
const hosts: MeaningHost[] = [];
afterAll(async () => {
  const exits = new WorkerExitScope();
  for (const h of hosts) await exits.run(() => h.close());
  await exits.exited();
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
const tmp = (n: string) => {
  const d = mkdtempSync(join(tmpdir(), `pompom-meaning-host-${n}-`));
  temps.push(d);
  return d;
};
// 60 s, as the longest waits on the finder below: a first reading started under a whole suite's
// load took over 15 s on the test Mac (Rail's receipt, 6 December 2026). Every test using it
// allows 90 s, so its own "timed out" is the error seen, never the test's.
const until = async (ok: () => boolean, ms = 60_000) => {
  const t = Date.now();
  while (!ok()) {
    if (Date.now() - t > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
};

describe("search by meaning in the server", () => {
  it("creates no finder without a usable model", async () => {
    const machineRoot = tmp("missing-machine");
    const host = new MeaningHost({
      vaultRoot: tmp("missing-vault"),
      cacheDir: tmp("missing-cache"),
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
    });
    hosts.push(host);
    expect(host.testFinder()).toBeNull();
  });

  it("starts the finder when a model arrives later and reads changes from before its start", async () => {
    const vault = tmp("late-vault");
    const machineRoot = tmp("late-machine");
    const logs: string[] = [];
    const options = {
      vaultRoot: vault,
      cacheDir: tmp("late-cache"),
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: false,
      log: (line: string) => logs.push(line),
    };
    const host = new MeaningHost(options);
    hosts.push(host);
    writeFileSync(join(vault, "Tea.md"), "# Tea\n\nOolong leaves steep in the teapot.\n");
    host.changed(["Tea.md"]);
    // The test model becomes usable without another changed() call or a search to wake it.
    options.testModel = true;
    // Detecting the model and loading native workers have separate allowances. The Windows
    // PC has taken over ten seconds to load a worker under suite load.
    await vi.waitFor(() => expect(host.testFinder()).not.toBeNull(), { timeout: 10_000 });
    await vi.waitFor(
      () => {
        const status = host.status();
        expect(status.complete && status.pieces > 0, JSON.stringify({ status, logs })).toBe(true);
      },
      { timeout: 60_000 },
    );
    const found = await host.search("tab", "oolong teapot");
    expect(found.state === "ready" && found.found[0]?.path).toBe("Tea.md");
  }, 90_000);

  it("rebuilds pieces stored before the finder starts, even while reading is paused", async () => {
    const machineRoot = tmp("stored-machine");
    const cacheDir = tmp("stored-cache");
    const logs: string[] = [];
    const options = {
      vaultRoot: tmp("stored-vault"),
      cacheDir,
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: false,
      log: (line: string) => logs.push(line),
    };
    const host = new MeaningHost(options);
    hosts.push(host);
    host.battery(true);
    const store = new MeaningStore(cacheDir);
    try {
      const gen = store.readingGen("test/1");
      store.putNote(gen, "Tea.md", "tea", [{ hash: "piece", line: 3, words: "Oolong tea" }]);
      store.putVec("test/1", "piece", Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0]));
      store.complete(gen);
    } finally {
      store.close();
    }
    options.testModel = true;
    await vi.waitFor(() => expect(host.testFinder()).not.toBeNull(), { timeout: 10_000 });
    await vi.waitFor(
      () => {
        const status = host.status();
        expect(status.pieces, JSON.stringify({ status, logs })).toBe(1);
      },
      { timeout: 60_000 },
    );
    expect(host.status().warm).toBe(false);
    const finder = host.testFinder();
    expect(finder).not.toBeNull();
    host.changed(["Tea.md"]);
    expect(host.testFinder()).toBe(finder);
  }, 90_000);

  it("reads the vault, answers a search, and lets the model go when idle", async () => {
    const vault = tmp("vault");
    mkdirSync(join(vault, "Notes"), { recursive: true });
    writeFileSync(join(vault, "Notes/Bread.md"), "# Bread\n\nSourdough starter needs flour.\n");
    writeFileSync(join(vault, "Notes/Tea.md"), "# Tea\n\nOolong leaves steep in the teapot.\n");
    const machineRoot = tmp("machine");
    const host = new MeaningHost({
      vaultRoot: vault,
      cacheDir: tmp("cache"),
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: true,
      idleMs: 300,
    });
    hosts.push(host);
    host.changed("all");
    await until(() => host.status().complete && !host.status().reading);
    const found = await host.search("tab", "oolong teapot");
    expect(found.state === "ready" && found.found[0]).toMatchObject({
      path: "Notes/Tea.md",
      line: 3,
    });
    await until(() => !host.status().warm);
    // Cold again: the next search starts the model once more.
    const again = await host.search("tab", "sourdough flour");
    expect(again.state === "ready" && again.found[0]?.path).toBe("Notes/Bread.md");
    // A note added after the first reading counts at once in the status's pieces.
    const before = host.status().pieces;
    expect(before).toBeGreaterThan(0);
    writeFileSync(join(vault, "Notes/Rice.md"), "# Rice\n\nJasmine rice rests after steaming.\n");
    host.changed(["Notes/Rice.md"]);
    await until(() => host.status().pieces > before);
    // A search made stale before its turn gives nothing.
    const stop = new AbortController();
    stop.abort();
    expect(await host.search("tab", "tea", { signal: stop.signal })).toEqual({ state: "stale" });
    // The finder dies: a search is answered as unavailable, never left waiting, and the next one
    // has a new finder.
    await host.testFinder()?.terminate();
    const after = await host.search("tab", "oolong teapot");
    expect(["unavailable", "ready"]).toContain(after.state);
    const next = await host.search("tab", "oolong teapot");
    expect(next.state === "ready" && next.found[0]?.path).toBe("Notes/Tea.md");
  }, 90_000);

  it("on battery a change does not wake the model; it reads once the battery ends; a search aborted while the model woke lets it go (Fable)", async () => {
    const vault = tmp("vault");
    writeFileSync(join(vault, "Tea.md"), "# Tea\n\nOolong leaves steep in the teapot.\n");
    const machineRoot = tmp("machine");
    const host = new MeaningHost({
      vaultRoot: vault,
      cacheDir: tmp("cache"),
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: true,
      idleMs: 300,
    });
    hosts.push(host);
    host.battery(true);
    host.changed("all");
    await new Promise((r) => setTimeout(r, 500));
    expect(host.status().warm).toBe(false);
    // The bar says why reading waits, writing first (section 3).
    expect(host.status().paused).toBe("battery");
    host.writing(true);
    expect(host.status().paused).toBe("writing");
    host.writing(false);
    host.battery(false);
    expect(host.status().paused).toBeUndefined();
    await until(() => host.status().complete && !host.status().reading);
    await until(() => !host.status().warm);
    // Read through, a change that waits while the user writes is said too (filing's card, section 1);
    // with nothing to read, writing is no reason to give.
    host.writing(true);
    expect(host.status().paused).toBeUndefined();
    host.changed(["Tea.md"]);
    expect(host.status().paused).toBe("writing");
    host.writing(false);
    expect(host.status().paused).toBeUndefined();
    await until(() => host.status().warm && !host.status().reading);
    await until(() => !host.status().warm);
    // Cold: a search aborted while the model wakes still lets it go when idle.
    const stop = new AbortController();
    const asked = host.search("tab", "tea", { signal: stop.signal });
    stop.abort();
    expect(await asked).toEqual({ state: "stale" });
    await until(() => !host.status().warm, 5_000);
  }, 90_000);

  it("on battery a search still answers, cold and warm, while reading waits", async () => {
    const vault = tmp("battery-vault");
    mkdirSync(join(vault, "Notes"), { recursive: true });
    writeFileSync(join(vault, "Notes/Bread.md"), "# Bread\n\nSourdough starter needs flour.\n");
    writeFileSync(join(vault, "Notes/Tea.md"), "# Tea\n\nOolong leaves steep in the teapot.\n");
    const machineRoot = tmp("battery-machine");
    const host = new MeaningHost({
      vaultRoot: vault,
      cacheDir: tmp("battery-cache"),
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: true,
      idleMs: 300,
    });
    hosts.push(host);
    // Read on the mains, then the model is let go.
    host.changed("all");
    await until(() => host.status().complete && !host.status().reading);
    await until(() => !host.status().warm);
    const before = host.status().pieces;
    // Unplugged, with a note still to read: the reading waits and the model stays down.
    host.battery(true);
    writeFileSync(join(vault, "Notes/Rice.md"), "# Rice\n\nJasmine rice rests after steaming.\n");
    host.changed(["Notes/Rice.md"]);
    expect(host.status().paused).toBe("battery");
    expect(host.status().warm).toBe(false);
    // Cold: the search itself starts the model. The pause is for reading, never for a search.
    const cold = await host.search("tab", "oolong teapot");
    expect(cold.state === "ready" && cold.found[0]).toMatchObject({
      path: "Notes/Tea.md",
      line: 3,
    });
    // Warm: the next search too.
    const warm = await host.search("tab", "sourdough flour");
    expect(warm.state === "ready" && warm.found[0]?.path).toBe("Notes/Bread.md");
    // The searches read nothing: the note still waits, and the model is let go again.
    expect(host.status().paused).toBe("battery");
    expect(host.status().pieces).toBe(before);
    await until(() => !host.status().warm);
    // Back on the mains, the waiting note is read.
    host.battery(false);
    await until(() => host.status().pieces > before);
  }, 90_000);

  it("a model that cannot start answers nothing, and the next search tries again", async () => {
    const cacheDir = tmp("cache");
    const machineRoot = tmp("machine");
    // Another reader holds the cache's meaning lock past the worker's grace.
    const release = takeLock(join(cacheDir, "meaning-lock.db"));
    const lines: string[] = [];
    const host = new MeaningHost({
      vaultRoot: tmp("vault"),
      cacheDir,
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: true,
      log: (l) => lines.push(l),
    });
    hosts.push(host);
    expect(await host.search("tab", "tea")).toEqual({ state: "unavailable" });
    expect(lines.some((l) => l.includes("could not start"))).toBe(true);
    expect(host.status().warm).toBe(false);
    release();
    expect(await host.search("tab", "tea")).toEqual({ state: "ready", found: [] });
  }, 90_000);

  it("remove lets the model go and takes the file; no search starts it meanwhile", async () => {
    const vault = tmp("vault");
    writeFileSync(join(vault, "Tea.md"), "# Tea\n\nOolong leaves steep in the teapot.\n");
    const machineRoot = tmp("machine");
    const host = new MeaningHost({
      vaultRoot: vault,
      cacheDir: tmp("cache"),
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: true,
    });
    hosts.push(host);
    host.changed("all");
    await until(() => host.status().complete && !host.status().reading);
    const removing = host.remove();
    expect((await host.search("tab", "oolong")).state).toBe("no model");
    await removing;
    expect(host.status().warm).toBe(false);
    expect(host.status().failed).toBeUndefined();
  }, 90_000);

  it("Stop withdraws the yes", async () => {
    const machineRoot = tmp("machine");
    markWanted(BGE_M3, machineRoot);
    const host = new MeaningHost({
      vaultRoot: tmp("vault"),
      cacheDir: tmp("cache"),
      modelDir: join(machineRoot, "models", BGE_M3.name),
      machineRoot,
      testModel: true,
    });
    hosts.push(host);
    expect(host.status().wanted).toBe(true);
    host.stop();
    expect(isWanted(BGE_M3, machineRoot)).toBe(false);
  });
});

// The download through the host (step 7): a shutdown is not Stop, and Stop through the command.
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const A = Buffer.from("m".repeat(4000));
const FILES = { "a.bin": { size: A.length, sha256: sha(A) } };

/** A local server for the model's file, answering as each test says; the ranges asked are kept. */
async function fileServer() {
  const asked: (string | undefined)[] = [];
  let answer: (res: ServerResponse, range?: string) => void = () => {};
  const server = createServer((req, res) => {
    asked.push(req.headers.range);
    answer(res, req.headers.range);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const request = (url: string, signal?: AbortSignal, from?: number) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const req = get(
        `${base}${url.split("/").pop()}`,
        { signal, headers: from ? { range: `bytes=${from}-` } : {} },
        resolve,
      );
      req.on("error", reject);
    });
  return {
    asked,
    request,
    answer: (a: typeof answer) => {
      answer = a;
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** The first 1,000 bytes, then nothing more: a download under way. */
const stalls = (res: ServerResponse) => {
  res.writeHead(200, { "content-length": A.length });
  res.write(A.subarray(0, 1000));
};

describe("search by meaning's download in the server", () => {
  it("a shutdown is not Stop: the yes and the partial stay, and the next start goes on from where it ended", async () => {
    const files = await fileServer();
    try {
      files.answer(stalls);
      const machineRoot = tmp("machine");
      const modelDir = join(machineRoot, "models", BGE_M3.name);
      markWanted(BGE_M3, machineRoot);
      const o = {
        vaultRoot: tmp("vault"),
        cacheDir: tmp("cache"),
        modelDir,
        machineRoot,
        testGet: { request: files.request, files: FILES },
      };
      // The kept yes starts the download at once.
      const first = new MeaningHost(o);
      await until(() => first.status().got >= 1000);
      await first.close();
      expect(isWanted(BGE_M3, machineRoot)).toBe(true);
      expect(statSync(join(modelDir, "a.bin.partial")).size).toBe(1000);
      expect(first.status().failed).toBeUndefined();

      // Started again: it asks only for the rest. (The yes is let go only for the model's own
      // files, not these, as getModelFiles' own tests show.)
      files.answer((res, range) => {
        const from = Number(/bytes=(\d+)-/.exec(range ?? "")?.[1] ?? 0);
        res.writeHead(206, {
          "content-length": A.length - from,
          "content-range": `bytes ${from}-${A.length - 1}/${A.length}`,
        });
        res.end(A.subarray(from));
      });
      const second = new MeaningHost(o);
      hosts.push(second);
      await until(() => existsSync(join(modelDir, "a.bin")));
      expect(files.asked.at(-1)).toBe("bytes=1000-");
      expect(readFileSync(join(modelDir, "a.bin"))).toEqual(A);
      expect(existsSync(join(modelDir, "a.bin.partial"))).toBe(false);
    } finally {
      files.close();
    }
  }, 90_000);

  it("Stop through the command ends the download, takes its partial, withdraws the yes, and is no failure", async () => {
    const files = await fileServer();
    try {
      files.answer(stalls);
      const machineRoot = tmp("machine");
      const modelDir = join(machineRoot, "models", BGE_M3.name);
      const host = new MeaningHost({
        vaultRoot: tmp("vault"),
        cacheDir: tmp("cache"),
        modelDir,
        machineRoot,
        testGet: { request: files.request, files: FILES },
      });
      hosts.push(host);
      host.get();
      expect(isWanted(BGE_M3, machineRoot)).toBe(true);
      await until(() => host.status().got >= 1000);
      const stop = COMMANDS.find((c) => c.name === "meaning stop");
      const ctx = new Context({ cacheDir: tmp("ctx"), meaning: host });
      try {
        await stop?.run(ctx, {});
      } finally {
        ctx.close();
      }
      expect(isWanted(BGE_M3, machineRoot)).toBe(false);
      await until(
        () => host.status().model === "missing" && !existsSync(join(modelDir, "a.bin.partial")),
      );
      expect(host.status().failed).toBeUndefined();
      expect(host.status().got).toBe(0);
    } finally {
      files.close();
    }
  }, 90_000);
});
