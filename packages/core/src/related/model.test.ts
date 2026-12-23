import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, get, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicAddress } from "../update/stage.ts";
import { deadlineFor, KeepPartial, receivePartial } from "./download.ts";
import { takeLock } from "./lock.ts";
import {
  acceptedModel,
  BGE_M3,
  clearWanted,
  E5_SMALL,
  getModel,
  getModelFiles,
  isWanted,
  loadModelFiles,
  MODEL_BYTES,
  ModelDamaged,
  markAccepted,
  markWanted,
  modelDirOf,
  modelUrl,
  recordId,
  recordMB,
} from "./model.ts";

const temps: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "pompom-model-"));
  temps.push(d);
  return d;
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const A = Buffer.from("a".repeat(5000));
const B = Buffer.from(JSON.stringify({ tokenizer: true }));
const FILES = {
  "a.bin": { size: A.length, sha256: sha(A) },
  "b.json": { size: B.length, sha256: sha(B) },
};

/** What the local server answers for each file, by test. */
let answer: (name: string, res: import("node:http").ServerResponse, range?: string) => void;
let server: Server;
let base = "";
beforeAll(async () => {
  server = createServer((req, res) =>
    answer((req.url ?? "").split("/").pop() ?? "", res, req.headers.range),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => {
  server.close();
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});
/** The ranges asked for, by test. */
const asked: (number | undefined)[] = [];
const request = (url: string, signal?: AbortSignal, from?: number) =>
  new Promise<IncomingMessage>((resolve, reject) => {
    const name = url.split("/").pop();
    asked.push(from);
    const req = get(
      `${base}${name}`,
      { signal, headers: from ? { range: `bytes=${from}-` } : {} },
      resolve,
    );
    req.on("error", reject);
  });
const good = (name: string, res: import("node:http").ServerResponse) => {
  const body = name === "a.bin" ? A : B;
  res.writeHead(200, { "content-length": body.length });
  res.end(body);
};

describe("the model's one download (docs/related-notes-plan.md, section 4)", () => {
  it("gets each file whole, checked, into place, with its progress, and nothing left over", async () => {
    answer = good;
    const dir = tmp();
    const seen: number[] = [];
    await getModel({ dir, files: FILES, request, onProgress: (got) => seen.push(got) });
    expect(readFileSync(join(dir, "a.bin"))).toEqual(A);
    expect(readFileSync(join(dir, "b.json"))).toEqual(B);
    expect(seen.at(-1)).toBe(A.length + B.length);
    expect(readdirSync(dir).sort()).toEqual(["a.bin", "b.json", "folder-lock.db"]);
    // Again: the files are whole, so nothing is fetched.
    answer = () => {
      throw new Error("fetched again");
    };
    await getModel({ dir, files: FILES, request });
  });

  for (const [why, serve, said] of [
    [
      "a changed byte",
      (_n: string, res: import("node:http").ServerResponse) => {
        const body = Buffer.from(A);
        body[10] = 98;
        res.writeHead(200, { "content-length": body.length });
        res.end(body);
      },
      "the file did not match",
    ],
    [
      "a size other than its own",
      (_n: string, res: import("node:http").ServerResponse) => {
        res.writeHead(200, { "content-length": 12 });
        res.end("twelve bytes");
      },
      "the file did not match",
    ],
    [
      "an encoded body",
      (_n: string, res: import("node:http").ServerResponse) => {
        res.writeHead(200, { "content-length": A.length, "content-encoding": "gzip" });
        res.end(A);
      },
      "the server refused",
    ],
    [
      "a redirect",
      (_n: string, res: import("node:http").ServerResponse) => {
        res.writeHead(302, { location: "https://example.com/elsewhere" });
        res.end("x".repeat(100_000));
      },
      "the server refused",
    ],
    [
      "a refusal",
      (_n: string, res: import("node:http").ServerResponse) => {
        res.writeHead(404);
        res.end();
      },
      "the server refused",
    ],
  ] as const)
    it(`refuses ${why}, says so in fixed words, and leaves no file`, async () => {
      answer = serve;
      const dir = tmp();
      await expect(getModel({ dir, files: FILES, request })).rejects.toThrow(said);
      expect(readdirSync(dir)).toEqual(["folder-lock.db"]);
    });

  it("a body that stops coming, or runs past its deadline, ends as no connection, keeping what came", async () => {
    const dir = tmp();
    answer = (_n, res) => {
      res.writeHead(200, { "content-length": A.length });
      res.write(A.subarray(0, 100));
    };
    const res = await request(`${base}a.bin`);
    await expect(
      receivePartial(res, join(dir, "x.part"), FILES["a.bin"], 0, {
        deadline: Date.now() + 60_000,
        stallMs: 200,
      }),
    ).rejects.toThrow("no connection");
    const again = await request(`${base}a.bin`);
    await expect(
      receivePartial(again, join(dir, "y.part"), FILES["a.bin"], 0, { deadline: Date.now() + 150 }),
    ).rejects.toThrow("no connection");
    expect(readdirSync(dir).sort()).toEqual(["x.part", "y.part"]);
    expect(statSync(join(dir, "x.part")).size).toBe(100);
  });

  it("Stop ends it at once and leaves nothing, the lock let go", async () => {
    answer = (_n, res) => {
      res.writeHead(200, { "content-length": A.length });
      res.write(A.subarray(0, 100));
    };
    const dir = tmp();
    const stop = new AbortController();
    const going = getModel({ dir, files: FILES, request, signal: stop.signal });
    setTimeout(() => stop.abort(), 100);
    await expect(going).rejects.toThrow("stopped");
    expect(readdirSync(dir)).toEqual(["folder-lock.db"]);
  });

  it("two at once give one: the second is told another Pompom is getting it", async () => {
    const dir = tmp();
    const release = takeLock(join(dir, "folder-lock.db"));
    await expect(getModel({ dir, files: FILES, request })).rejects.toThrow("another Pompom");
    release();
    // A temporary file left by a crash goes, once the lock is had.
    writeFileSync(join(dir, "a.bin.deadbeef.part"), "left by a crash");
    answer = good;
    await getModel({ dir, files: FILES, request });
    expect(existsSync(join(dir, "a.bin.deadbeef.part"))).toBe(false);
  });

  it("from a folder on this computer, checked the same way", async () => {
    const from = tmp();
    writeFileSync(join(from, "a.bin"), A);
    writeFileSync(join(from, "b.json"), "not it");
    const dir = tmp();
    await expect(getModel({ dir, files: FILES, from })).rejects.toThrow("the file did not match");
    writeFileSync(join(from, "b.json"), B);
    await getModel({ dir, files: FILES, from });
    expect(readFileSync(join(dir, "b.json"))).toEqual(B);
  });

  it("the model's own files damaged or gone: loading refuses them", () => {
    const dir = tmp();
    writeFileSync(join(dir, "model_int8.onnx"), "not a model");
    expect(() => loadModelFiles(dir)).toThrow(ModelDamaged);
  });
});

/** Serves A from a `Range` when asked, as the site's function does; counts what it sent. */
let sent = 0;
const ranged = (name: string, res: import("node:http").ServerResponse, range?: string) => {
  const body = name === "a.bin" ? A : B;
  const m = range && /^bytes=(\d+)-$/.exec(range);
  if (m) {
    const from = Number(m[1]);
    if (from >= body.length) {
      res.writeHead(416, { "content-range": `bytes */${body.length}` });
      return res.end();
    }
    sent += body.length - from;
    res.writeHead(206, {
      "content-length": body.length - from,
      "content-range": `bytes ${from}-${body.length - 1}/${body.length}`,
    });
    return res.end(body.subarray(from));
  }
  sent += body.length;
  res.writeHead(200, { "content-length": body.length });
  res.end(body);
};

describe("a broken download continues where it ended (docs/search-by-meaning-plan.md, section 4)", () => {
  it("a connection that drops keeps the partial, and the next try asks only for the rest", async () => {
    const dir = tmp();
    answer = (name, res) => {
      if (name !== "a.bin") return good(name, res);
      res.writeHead(200, { "content-length": A.length });
      res.write(A.subarray(0, 1200));
      setTimeout(() => res.destroy(), 50);
    };
    await expect(getModel({ dir, files: FILES, request })).rejects.toThrow("no connection");
    expect(statSync(join(dir, "a.bin.partial")).size).toBe(1200);
    answer = ranged;
    sent = 0;
    asked.length = 0;
    const seen: number[] = [];
    await getModel({ dir, files: FILES, request, onProgress: (got) => seen.push(got) });
    expect(asked).toEqual([1200, undefined]);
    expect(sent).toBe(A.length - 1200 + B.length);
    expect(readFileSync(join(dir, "a.bin"))).toEqual(A);
    expect(seen.at(-1)).toBe(A.length + B.length);
    expect(readdirSync(dir).sort()).toEqual(["a.bin", "b.json", "folder-lock.db"]);
  });

  it("a 200 to a range starts again from the beginning", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "a.bin.partial"), A.subarray(0, 700));
    answer = good;
    await getModel({ dir, files: FILES, request });
    expect(readFileSync(join(dir, "a.bin"))).toEqual(A);
  });

  for (const [why, serve] of [
    [
      "a 206 for other bytes than the rest",
      (name: string, res: import("node:http").ServerResponse, range?: string) => {
        if (!range) return ranged(name, res);
        res.writeHead(206, {
          "content-length": A.length - 10,
          "content-range": `bytes 10-${A.length - 1}/${A.length}`,
        });
        res.end(A.subarray(10));
      },
    ],
    [
      "a 416",
      (name: string, res: import("node:http").ServerResponse, range?: string) => {
        if (!range) return ranged(name, res);
        res.writeHead(416, { "content-range": `bytes */${A.length}` });
        res.end();
      },
    ],
  ] as const)
    it(`${why}: the partial is deleted and the file fetched afresh`, async () => {
      const dir = tmp();
      writeFileSync(join(dir, "a.bin.partial"), A.subarray(0, 700));
      answer = serve;
      asked.length = 0;
      await getModel({ dir, files: FILES, request });
      expect(asked).toEqual([700, undefined, undefined]);
      expect(readFileSync(join(dir, "a.bin"))).toEqual(A);
    });

  it("a partial that fails the whole file's hash is deleted and fetched afresh, once", async () => {
    const dir = tmp();
    // The kept bytes are wrong: the rest comes, and the whole does not match.
    writeFileSync(join(dir, "a.bin.partial"), Buffer.alloc(700, 120));
    answer = ranged;
    asked.length = 0;
    await getModel({ dir, files: FILES, request });
    expect(asked).toEqual([700, undefined, undefined]);
    expect(readFileSync(join(dir, "a.bin"))).toEqual(A);
    // A server that always sends wrong bytes is not asked for ever.
    const again = tmp();
    writeFileSync(join(again, "a.bin.partial"), A.subarray(0, 700));
    answer = (_n, res, range) => {
      const body = Buffer.alloc(A.length, 120);
      if (range) {
        res.writeHead(206, {
          "content-length": A.length - 700,
          "content-range": `bytes 700-${A.length - 1}/${A.length}`,
        });
        return res.end(body.subarray(700));
      }
      res.writeHead(200, { "content-length": A.length });
      res.end(body);
    };
    await expect(getModel({ dir: again, files: FILES, request })).rejects.toThrow(
      "the file did not match",
    );
    expect(readdirSync(again)).toEqual(["folder-lock.db"]);
  });

  it("a partial as long as the file goes straight to its hash, with nothing fetched", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "a.bin.partial"), A);
    answer = (name, res) => {
      if (name === "a.bin") throw new Error("fetched again");
      good(name, res);
    };
    await getModel({ dir, files: FILES, request });
    expect(readFileSync(join(dir, "a.bin"))).toEqual(A);
  });

  it("Stop withdraws the partial; a shutdown keeps it for the next start", async () => {
    answer = (_n, res) => {
      res.writeHead(200, { "content-length": A.length });
      res.write(A.subarray(0, 100));
    };
    for (const [reason, left] of [
      [undefined, ["folder-lock.db"]],
      [new KeepPartial(), ["a.bin.partial", "folder-lock.db"]],
    ] as const) {
      const dir = tmp();
      const stop = new AbortController();
      const going = getModel({ dir, files: FILES, request, signal: stop.signal });
      setTimeout(() => stop.abort(reason), 100);
      await expect(going).rejects.toThrow("stopped");
      expect(readdirSync(dir).sort()).toEqual(left);
    }
  });

  it("a reply whose headers never come is no connection, and keeps the partial", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "a.bin.partial"), A.subarray(0, 300));
    answer = () => {
      // Never answers.
    };
    await expect(getModel({ dir, files: FILES, request, headersMs: 150 })).rejects.toThrow(
      "no connection",
    );
    expect(statSync(join(dir, "a.bin.partial")).size).toBe(300);
  });

  it("a whole file fetched afresh gets a whole file's time, not what was left of the resume's", async () => {
    const dir = tmp();
    // Kept bytes that are wrong: the rest comes, the hash fails, and the whole file comes slowly.
    writeFileSync(join(dir, "a.bin.partial"), Buffer.alloc(700, 120));
    answer = (name, res, range) => {
      if (name !== "a.bin" || range) return ranged(name, res, range);
      res.writeHead(200, { "content-length": A.length });
      res.write(A.subarray(0, 100));
      setTimeout(() => res.end(A.subarray(100)), 300);
    };
    const onlyA = { "a.bin": FILES["a.bin"] };
    await getModel({ dir, files: onlyA, request, deadline: Date.now() + 150 });
    expect(readFileSync(join(dir, "a.bin"))).toEqual(A);
    // The same when the server answers a range with the whole file.
    const again = tmp();
    writeFileSync(join(again, "a.bin.partial"), A.subarray(0, 700));
    answer = (name, res) => {
      if (name !== "a.bin") return good(name, res);
      res.writeHead(200, { "content-length": A.length });
      res.write(A.subarray(0, 100));
      setTimeout(() => res.end(A.subarray(100)), 300);
    };
    await getModel({ dir: again, files: onlyA, request, deadline: Date.now() + 150 });
    expect(readFileSync(join(again, "a.bin"))).toEqual(A);
  });

  it("a timeout of the caller's before any byte keeps the partial; only Stop withdraws it", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "a.bin.partial"), A.subarray(0, 300));
    answer = () => {
      // Never answers.
    };
    await expect(
      getModel({ dir, files: FILES, request, signal: AbortSignal.timeout(100) }),
    ).rejects.toThrow("no connection");
    expect(statSync(join(dir, "a.bin.partial")).size).toBe(300);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a write that fails other than for space keeps the partial and says so",
    async () => {
      const dir = tmp();
      const part = join(dir, "a.bin.partial");
      writeFileSync(part, A.subarray(0, 700));
      chmodSync(part, 0o400);
      answer = ranged;
      await expect(getModel({ dir, files: FILES, request })).rejects.toThrow(
        "the file could not be written",
      );
      expect(statSync(part).size).toBe(700);
    },
  );

  it("the deadline scales with what is left: 1 Mbit/s and two minutes", () => {
    expect(deadlineFor(0, 0)).toBe(120_000);
    expect(deadlineFor(585_000_000, 0)).toBe(120_000 + 4_680_000);
  });
});

describe("the model described by data (docs/search-by-meaning-plan.md, section 6)", () => {
  it("Related notes' names are unchanged; bge-m3 is the 585 MB file at its own address", () => {
    expect(MODEL_BYTES).toBe(135_137_766);
    expect(recordMB(E5_SMALL)).toBe(135);
    expect(recordMB(BGE_M3)).toBe(585);
    expect(modelUrl("tokenizer.json")).toBe(
      "https://withpompom.com/models/e5-small-q8/0b44a9d7b51c3c62/tokenizer.json",
    );
    expect(new ModelDamaged(BGE_M3).message).toBe(
      "The file for search by meaning is damaged. Get it again (585 MB).",
    );
    expect(new ModelDamaged().message).toBe(
      "The file for related notes is damaged. Get it again (135 MB).",
    );
  });

  it("any change to the record is another model", () => {
    const id = recordId(BGE_M3);
    expect(recordId({ ...BGE_M3 })).toBe(id);
    for (const other of [
      { ...BGE_M3, dim: 768 },
      { ...BGE_M3, pooling: "mean" as const },
      { ...BGE_M3, prefix: "query: " },
      { ...BGE_M3, maxTokens: 256 },
      {
        ...BGE_M3,
        files: {
          ...BGE_M3.files,
          "tokenizer.json": { size: 17_082_821, sha256: "0".repeat(64) },
        },
      },
    ])
      expect(recordId(other)).not.toBe(id);
  });
});

describe("the accepted model's record (docs/search-by-meaning-plan.md, section 6)", () => {
  it("is kept in the machine's folder by the whole record's name, written whole", () => {
    const root = tmp();
    expect(acceptedModel("search", root)).toBeNull();
    markAccepted("search", BGE_M3, root);
    expect(acceptedModel("search", root)).toBe(recordId(BGE_M3));
    expect(readdirSync(join(root, "models"))).toEqual(["search-accepted.json"]);
  });
});

describe("a yes kept until the file is here (docs/search-by-meaning-plan.md, section 4)", () => {
  it("names the exact model: a yes to another record is no yes to this one", () => {
    const root = tmp();
    expect(isWanted(BGE_M3, root)).toBe(false);
    markWanted(BGE_M3, root);
    expect(isWanted(BGE_M3, root)).toBe(true);
    expect(isWanted({ ...BGE_M3, dim: 768 }, root)).toBe(false);
    expect(isWanted(E5_SMALL, root)).toBe(false);
    expect(readdirSync(join(root, "models"))).toEqual(["bge-m3-q8.wanted"]);
    clearWanted(BGE_M3, root);
    expect(isWanted(BGE_M3, root)).toBe(false);
  });

  it("stays through a failed download, and goes once the files are here and checked", async () => {
    const root = tmp();
    const record = { ...BGE_M3, files: FILES };
    const dir = modelDirOf(record, root);
    mkdirSync(dir, { recursive: true });
    markWanted(record, root);
    // The record's own files, from a folder on this computer: a wrong one fails and keeps the yes.
    const from = tmp();
    writeFileSync(join(from, "a.bin"), A);
    writeFileSync(join(from, "b.json"), "not it");
    await expect(getModelFiles(record, { dir, from })).rejects.toThrow("the file did not match");
    expect(isWanted(record, root)).toBe(true);
    writeFileSync(join(from, "b.json"), B);
    await getModelFiles(record, { dir, from });
    expect(isWanted(record, root)).toBe(false);
  });
});

describe("public addresses only (Codex, 25 October 2026)", () => {
  it("refuses this computer, local and special networks, multicast and the reserved blocks", () => {
    for (const a of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "198.18.0.1",
      "198.19.255.255",
      "192.0.2.1",
      "203.0.113.9",
      "224.0.0.1",
      "239.255.255.250",
      "240.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "ff02::1",
      "2001:db8::1",
      "::ffff:127.0.0.1",
      "2002::1",
      "not an address",
    ])
      expect([a, publicAddress(a)]).toEqual([a, false]);
  });
  it("lets through public ones", () => {
    for (const a of ["104.21.48.1", "8.8.8.8", "2606:4700::6810:1", "2a00:1450:4009::200e"])
      expect([a, publicAddress(a)]).toEqual([a, true]);
  });
});

describe("the lock (Codex, 26 October 2026: the system's own, through SQLite)", () => {
  it("of many takers at once only one wins, and once let go it can be taken again", () => {
    const file = join(tmp(), "x.lock");
    const releases: (() => void)[] = [];
    let refused = 0;
    for (let i = 0; i < 5; i++)
      try {
        releases.push(takeLock(file));
      } catch {
        refused++;
      }
    expect(releases).toHaveLength(1);
    expect(refused).toBe(4);
    releases[0]?.();
    takeLock(file)();
  });
  it("is let go when a worker holding it ends, however it ends", async () => {
    const file = join(tmp(), "w.lock");
    const { Worker } = await import("node:worker_threads");
    const { createRequire } = await import("node:module");
    const sqlite = createRequire(import.meta.url).resolve("better-sqlite3");
    const w = new Worker(
      `const D = require(${JSON.stringify(sqlite)}); const db = new D(${JSON.stringify(file)});
       db.pragma("busy_timeout = 0"); db.pragma("locking_mode = EXCLUSIVE"); db.exec("BEGIN EXCLUSIVE");
       require("node:worker_threads").parentPort.postMessage("held"); setInterval(() => {}, 1000);`,
      { eval: true },
    );
    await new Promise((r) => w.once("message", r));
    expect(() => takeLock(file)).toThrow("already");
    await w.terminate();
    await new Promise((r) => setTimeout(r, 100));
    takeLock(file)();
  });
});
