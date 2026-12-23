// The server's PDF text job (docs/capture-step4-1b-plan.md, section 3), over a stand-in index and
// a reader stubbed to read the words from the bytes: it reads what the index wants and tells the
// quotation check; it waits while the user writes, unless a cloud question hurries it; it stops cleanly;
// and a long wait does not pile listeners up on its stop signal.

import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type PdfIndexView, PdfStore } from "@pompom/core";
import { afterAll, describe, expect, test } from "vitest";
import { closeAndWait } from "../../../test/close-server.ts";
import { PdfJobHost, type PdfJobOptions } from "./pdf-job-host.ts";

type PdfRead = Awaited<ReturnType<NonNullable<PdfJobOptions["read"]>>>;

const work = mkdtempSync(join(tmpdir(), "pompom-pdf-host-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function stubReader() {
  const calls: string[] = [];
  const read = async (file: string): Promise<PdfRead> => {
    calls.push(file);
    const words = readFileSync(file, "utf8").split("\n")[1] ?? "";
    return {
      pages: 1,
      title: "",
      check: "",
      embedded: false,
      xfa: false,
      read: [{ n: 1, lines: [{ text: words, y: 700, size: 10 }], check: "", state: "read" }],
      unreached: [],
    };
  };
  return { read, calls };
}

/** An index of PDFs that want their text until it is put, as search/store.ts's does. */
function standInIndex(vault: string, names: string[]) {
  const rows = new Map(
    names.map((path) => [path, { hash: null as string | null, text: null as string | null }]),
  );
  const stat = (path: string) => {
    const { size, mtimeMs } = statSync(join(vault, path));
    return { size, mtime: mtimeMs };
  };
  const view: PdfIndexView = {
    pdfsWanting: () =>
      [...rows]
        .filter(([, r]) => r.text === null)
        .map(([path, r]) => ({ path, ...stat(path), hash: r.hash, privacy: "public" as const })),
    setPdfHash: (path, _s, _m, hash) => {
      const r = rows.get(path);
      if (r) r.hash = hash;
      return Boolean(r);
    },
    putPdfText: (path, _h, _r, _e, pages) => {
      const r = rows.get(path);
      if (r) r.text = pages.map((p) => p.text).join(" ");
      return Boolean(r);
    },
    dropPdfTextNotFrom: () => 0,
    pdfHashOf: (path) => rows.get(path)?.hash ?? null,
    forgetPdfHashes: (hashes) => {
      let n = 0;
      for (const r of rows.values())
        if (r.hash && hashes.includes(r.hash)) {
          r.hash = null;
          r.text = null;
          n++;
        }
      return n;
    },
  };
  return { view, rows };
}

let n = 0;
function setup(names: string[]) {
  const dir = join(work, String(n++));
  const vault = join(dir, "vault");
  mkdirSync(vault, { recursive: true });
  for (const name of names) writeFileSync(join(vault, name), `%PDF-1.7\nwords of ${name}\n`);
  return { vault, cacheDir: join(dir, "cache"), ...standInIndex(vault, names) };
}

const until = async (ok: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe("The server's PDF text job", () => {
  test("reads every PDF the index wants, tells the quotation check, then rests", async () => {
    const s = setup(["a.pdf", "b.pdf"]);
    const r = stubReader();
    let stored = 0;
    const host = new PdfJobHost({
      index: s.view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => false,
      onStored: () => stored++,
      read: r.read,
      idleMs: 60_000,
    });
    host.start();
    await until(() => [...s.rows.values()].every((x) => x.text !== null));
    expect(s.rows.get("a.pdf")?.text).toBe("words of a.pdf");
    expect(r.calls).toHaveLength(2);
    expect(stored).toBeGreaterThanOrEqual(2);
    await host.close();
  });

  test("a poke while a round is under way is kept: a PDF added after the round looked is read at once, not after the idle wait", async () => {
    const s = setup(["a.pdf"]);
    const r = stubReader();
    let host: PdfJobHost | undefined;
    let added = false;
    const wanting = s.view.pdfsWanting.bind(s.view);
    // The round looks, finds nothing, and only then does the watcher's poke come for a new PDF:
    // the poke lands while no sleep is there to wake (fails without the kept poke: idle is a minute).
    const view: PdfIndexView = {
      ...s.view,
      pdfsWanting: (...args: Parameters<PdfIndexView["pdfsWanting"]>) => {
        const now = wanting(...args);
        if (!added && now.length === 0 && s.rows.get("a.pdf")?.text) {
          added = true;
          writeFileSync(join(s.vault, "b.pdf"), "%PDF-1.7\nwords of b.pdf\n");
          s.rows.set("b.pdf", { hash: null, text: null });
          host?.poke();
        }
        return now;
      },
    };
    host = new PdfJobHost({
      index: view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => false,
      read: r.read,
      idleMs: 60_000,
    });
    host.start();
    try {
      await until(() => s.rows.get("b.pdf")?.text === "words of b.pdf", 3_000);
    } finally {
      // Closed even when it times out, so its loop and store do not outlive the test (Codex).
      await host.close();
    }
  });

  test("what a round passed over is tried again after the idle wait, with nothing to poke it", async () => {
    // A picture that gave way to a capture, or a reader busy, is passed over; with no change in the
    // vault it must still be taken again, or a private one holds cloud questions for good (Codex
    // review of merge 2a, finding 3). Here the index refuses the first hash, as a row changed
    // meanwhile would.
    const s = setup(["a.pdf"]);
    const r = stubReader();
    let refuse = 1;
    const set = s.view.setPdfHash;
    s.view.setPdfHash = (...a: Parameters<PdfIndexView["setPdfHash"]>) =>
      refuse-- > 0 ? false : set(...a);
    const host = new PdfJobHost({
      index: s.view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => false,
      read: r.read,
      idleMs: 50,
    });
    host.start();
    await until(() => s.rows.get("a.pdf")?.text != null);
    expect(s.rows.get("a.pdf")?.text).toBe("words of a.pdf");
    await host.close();
  });

  /** The index's copies remember the store they came from, as search/store.ts's pdf_docs do. */
  function rememberingView(s: ReturnType<typeof setup>) {
    const from = new Map<string, string>();
    const view: PdfIndexView = {
      ...s.view,
      putPdfText: (path, h, rd, epoch, pages) => {
        from.set(path, epoch);
        return s.view.putPdfText(path, h, rd, epoch, pages);
      },
      dropPdfTextNotFrom: (epoch) => {
        let gone = 0;
        for (const [path, e] of from)
          if (e !== epoch) {
            const row = s.rows.get(path);
            if (row) row.text = null;
            from.delete(path);
            gone++;
          }
        return gone;
      },
    };
    return { from, view };
  }

  test("a store made again under another reader while it runs is opened again, and its PDFs read into it", async () => {
    const s = setup(["a.pdf"]);
    const r = stubReader();
    const { from, view } = rememberingView(s);
    const host = new PdfJobHost({
      index: view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => false,
      read: r.read,
      idleMs: 60_000,
    });
    host.start();
    await until(() => s.rows.get("a.pdf")?.text !== null && host.progress === undefined);
    const first = host.store.epoch;
    PdfStore.open(s.cacheDir, {
      readerName: process.platform === "darwin" ? "paddle" : "vision",
    }).close();
    host.poke();
    await until(
      () =>
        host.store.epoch !== first &&
        s.rows.get("a.pdf")?.text !== null &&
        from.get("a.pdf") === host.store.epoch,
    );
    expect(r.calls).toHaveLength(2);
    expect(s.rows.get("a.pdf")?.text).toBe("words of a.pdf");
    await host.close();
  });

  test("a store deleted while it runs is opened again, and its PDFs read into the new one", async () => {
    const s = setup(["a.pdf"]);
    const r = stubReader();
    const { from, view } = rememberingView(s);
    const host = new PdfJobHost({
      index: view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => false,
      read: r.read,
      idleMs: 60_000,
    });
    host.start();
    await until(() => s.rows.get("a.pdf")?.text !== null && host.progress === undefined);
    const first = host.store.epoch;
    const hash = s.rows.get("a.pdf")?.hash as string;
    expect(host.store.get(hash)).toBeDefined();
    // The job is idle. Release its only database handle before removing the files on Windows;
    // keep the host running so its next step must detect the loss and rebuild the copied text.
    host.store.close();
    for (const f of ["pdf-text.db", "pdf-text.db-wal", "pdf-text.db-shm"])
      rmSync(join(s.cacheDir, f), { force: true });
    host.poke();
    await until(
      () =>
        host.store.epoch !== first &&
        host.store.get(hash) !== undefined &&
        from.get("a.pdf") === host.store.epoch,
    );
    expect(r.calls).toHaveLength(2);
    expect(from.get("a.pdf")).toBe(host.store.epoch);
    expect(s.rows.get("a.pdf")?.text).toBe("words of a.pdf");
    await host.close();
  });

  test("after the vault's PDFs, reads the versions the quotation check waits on, from their bytes", async () => {
    const s = setup(["a.pdf"]);
    const r = stubReader();
    const old = Buffer.from("%PDF-1.7\nwords of an old version\n");
    const hash = createHash("sha256").update(old).digest("hex");
    let asked = 0;
    const host = new PdfJobHost({
      index: s.view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => false,
      read: r.read,
      idleMs: 60_000,
      versions: () => [
        {
          hash,
          bytes: async () => {
            asked++;
            return old;
          },
        },
      ],
    });
    host.start();
    await until(() => host.store.get(hash) !== undefined);
    // The vault's PDF first, then the version; its text in the store, nothing left in the folder.
    expect(r.calls).toHaveLength(2);
    expect(s.rows.get("a.pdf")?.text).toBe("words of a.pdf");
    expect(host.store.pages(hash).map((p) => p.text)).toEqual(["words of an old version"]);
    // Tried once this round, however often the loop looks.
    await new Promise((res) => setTimeout(res, 50));
    expect(asked).toBe(1);
    await host.close();
  });

  test("a picture's version the quotation check waits on is read by Pompom Read, from its bytes", async () => {
    // Capture step 5, merge 2b: a private picture in history, the trash or recent undo.
    const s = setup([]);
    const head = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
    head.writeUInt32BE(13, 8);
    head.write("IHDR", 12, "latin1");
    head.writeUInt32BE(400, 16);
    head.writeUInt32BE(300, 20);
    const shot = Buffer.concat([head, Buffer.from("WORDS:minutes of an old picture")]);
    const hash = createHash("sha256").update(shot).digest("hex");
    const staged = new Map<string, Buffer>();
    const reading = {
      stage: (path: string) => {
        staged.set("job", readFileSync(path));
        return "job";
      },
      stageBytes: () => "unused",
      drop: () => staged.clear(),
      read: async () => {
        const b = staged.get("job") ?? Buffer.alloc(0);
        const text = b.subarray(b.indexOf("WORDS:") + 6).toString("utf8");
        return {
          ok: true as const,
          lines: [
            { text, box: [0.1, 0.1, 0.5, 0.05] as [number, number, number, number], confidence: 1 },
          ],
          codes: [],
          width: 400,
          height: 300,
          frames: 1,
          complete: true,
        };
      },
    };
    const host = new PdfJobHost({
      index: s.view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => false,
      idleMs: 60_000,
      pictures: () => reading as unknown as ReturnType<NonNullable<PdfJobOptions["pictures"]>>,
      versions: () => [{ hash, bytes: async () => shot, picture: { ending: "png" } }],
    });
    host.start();
    await until(() => host.store.picture(hash) !== undefined);
    expect(host.store.picture(hash)?.text).toBe("minutes of an old picture");
    expect(host.store.get(hash)).toBeUndefined();
    await host.close();
  });

  test("a picture's version that gave way to a capture is read again when a question hurries the job", async () => {
    // Claude and Codex reviews of merge 2b: once tried, it waited for the vault's next change.
    const s = setup([]);
    const head = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
    head.writeUInt32BE(13, 8);
    head.write("IHDR", 12, "latin1");
    head.writeUInt32BE(400, 16);
    head.writeUInt32BE(300, 20);
    const shot = Buffer.concat([head, Buffer.from("WORDS:words in a trashed picture")]);
    const hash = createHash("sha256").update(shot).digest("hex");
    let reads = 0;
    const reading = {
      stage: () => "job",
      stageBytes: () => "unused",
      drop: () => undefined,
      read: async () => {
        reads++;
        if (reads === 1) return { ok: false as const, reason: "yielded" };
        return {
          ok: true as const,
          lines: [
            {
              text: "words in a trashed picture",
              box: [0.1, 0.1, 0.5, 0.05] as [number, number, number, number],
              confidence: 1,
            },
          ],
          codes: [],
          width: 400,
          height: 300,
          frames: 1,
          complete: true,
        };
      },
    };
    const host = new PdfJobHost({
      index: s.view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => false,
      idleMs: 60_000,
      pictures: () => reading as unknown as ReturnType<NonNullable<PdfJobOptions["pictures"]>>,
      versions: () => [{ hash, bytes: async () => shot, picture: { ending: "png" } }],
    });
    host.start();
    await until(() => reads === 1);
    await new Promise((res) => setTimeout(res, 50));
    expect(host.store.picture(hash)).toBeUndefined();
    const release = host.hurry();
    await until(() => host.store.picture(hash) !== undefined);
    expect(host.store.picture(hash)?.text).toBe("words in a trashed picture");
    release();
    await host.close();
  });

  test("waits while the user writes, reads once writing stops, and a cloud question hurries it", async () => {
    const s = setup(["a.pdf", "b.pdf"]);
    const r = stubReader();
    let writing = true;
    const host = new PdfJobHost({
      index: s.view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => writing,
      read: r.read,
      pauseMs: 10,
      idleMs: 60_000,
    });
    host.start();
    await new Promise((res) => setTimeout(res, 100));
    expect(r.calls).toHaveLength(0);
    const release = host.hurry();
    await until(() => r.calls.length === 2);
    release();
    await host.close();

    const t = setup(["c.pdf"]);
    const r2 = stubReader();
    const host2 = new PdfJobHost({
      index: t.view,
      vaultRoot: t.vault,
      cacheDir: t.cacheDir,
      writing: () => writing,
      read: r2.read,
      pauseMs: 10,
      idleMs: 60_000,
    });
    host2.start();
    await new Promise((res) => setTimeout(res, 50));
    expect(r2.calls).toHaveLength(0);
    writing = false;
    await until(() => r2.calls.length === 1);
    await host2.close();
  });

  test("with nothing left to read, it mends bm25's totals a step at a time, never while the user writes", async () => {
    const s = setup(["a.pdf"]);
    const r = stubReader();
    let steps = 3;
    let mended = 0;
    let writing = true;
    const host = new PdfJobHost({
      index: {
        ...s.view,
        mendPdfFts: () => {
          mended++;
          return --steps > 0;
        },
      },
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => writing,
      read: r.read,
      pauseMs: 10,
      idleMs: 60_000,
    });
    host.start();
    // Hurried through the user's writing, it reads, but does not mend.
    const release = host.hurry();
    await until(() => r.calls.length === 1);
    await new Promise((res) => setTimeout(res, 100));
    expect(mended).toBe(0);
    release();
    writing = false;
    host.poke();
    // Each step straight after the last, until there is nothing more, then it rests.
    await until(() => mended === 3);
    await new Promise((res) => setTimeout(res, 100));
    expect(mended).toBe(3);
    await host.close();
  });

  test("a long wait leaves no listeners behind on its stop signal, and close ends it", async () => {
    const s = setup(["a.pdf"]);
    const host = new PdfJobHost({
      index: s.view,
      vaultRoot: s.vault,
      cacheDir: s.cacheDir,
      writing: () => true,
      read: stubReader().read,
      pauseMs: 1,
    });
    host.start();
    // Many one-millisecond waits: at most the current one listens.
    await new Promise((res) => setTimeout(res, 200));
    expect(getEventListeners(host.stopSignal, "abort").length).toBeLessThanOrEqual(1);
    await host.close();
  });
});

describe("the server's PDF job with Captures off", () => {
  test("still runs, so a private PDF is read and never holds cloud questions for good", async () => {
    const { readFeatures } = await import("@pompom/core");
    const { memoryKeychain } = await import("../../../test/memory-keychain.ts");
    const { startServer } = await import("./server.ts");
    const work = mkdtempSync(join(tmpdir(), "pompom-pdf-capture-off-"));
    const vault = join(work, "vault");
    mkdirSync(join(vault, "Private"), { recursive: true });
    writeFileSync(join(vault, "pompom.yaml"), "version: 1\nid: c4ptur30ffzzzzzz\n");
    const server = await startServer({
      keychain: memoryKeychain(),
      vault,
      cacheDir: join(work, "cache"),
      port: 0,
      features: { ...readFeatures({}), capture: false },
    });
    try {
      expect(server.pdfJob).toBeDefined();
    } finally {
      await closeAndWait(server);
      rmSync(work, { recursive: true, force: true });
    }
  }, 30_000);
});
