// A starved check is tried again, bounded (docs/capture-fixes-plan.md, D): a picture the reader was
// starved of (`later`) leaves the capture checking with nothing published, at most MOST_ATTEMPTS
// attempts at one revision and MOST_CHECKING_MS from the first; past either, or with no one to try
// again (the terminal), it is not read, which means private. The count lives in the queue's row.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { afterAll, describe, expect, test, vi } from "vitest";
import {
  CaptureChecker,
  checkCapture,
  MOST_ATTEMPTS,
  MOST_CHECKING_MS,
  readInWorker,
} from "./check.ts";
import { recheckCapture, showCapture } from "./lifecycle.ts";
import type { PdfRead } from "./pdf/pdf-reader.ts";
import { readScannedPage } from "./pdf/pdf-scanned.ts";
import { CaptureQueue, MOST_CUT_SHORT, MOST_ERRORS } from "./queue.ts";
import type { PictureReading } from "./read/picture-capture.ts";
import { dropJob, type PictureRead, Reader, stageJob } from "./read/reader.ts";
import { submitCapture } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-starved-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const READ: PictureRead = {
  ok: true,
  lines: [{ text: "Meeting at three", box: [0.05, 0.1, 0.6, 0.04], confidence: 1 }],
  codes: [],
  width: 64,
  height: 48,
  frames: 1,
  complete: true,
};
const STARVED: PictureRead = { ok: false, reason: "later" };

/** A reading that answers each picture with the next of `answers` (the last one repeated). */
function reading(answers: PictureRead[]): PictureReading {
  let n = 0;
  return {
    read: async () => answers[Math.min(n++, answers.length - 1)] as PictureRead,
    stage: () => `job-${n}`,
    drop: () => {},
  };
}

function setup(pdf = false) {
  const dir = mkdtempSync(join(work, "v-"));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  const q = CaptureQueue.open({
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: root,
    vaultIdAt: () => undefined,
  });
  const png = createCanvas(64, 48).toBuffer("image/png");
  const { id } = submitCapture(
    q,
    {
      kind: "file",
      name: pdf ? "scan.pdf" : "Screenshot.png",
      data: (pdf ? Buffer.from("%PDF-1.7\nscan\n") : png).toString("base64"),
    },
    { route: "browser" },
  );
  return { q, id };
}

describe("a starved check", () => {
  test("Try again reads the current picture after exhaustion and publishes only new privacy and words", async () => {
    const { q, id } = setup();
    try {
      q.db
        .prepare(
          "update captures set check_rev = revision, check_attempts = 3, check_since = ? where id = ?",
        )
        .run(Date.now(), id);
      await checkCapture(q, id, { pictures: reading([STARVED]) });
      const before = q.get(id);
      expect(before).toMatchObject({ state: "ready", privacy: "unread" });
      recheckCapture(q, id);
      const r = reading([READ]);
      const read = vi.spyOn(r, "read");
      expect(await checkCapture(q, id, { pictures: r })).toEqual({ checked: true, pending: false });
      expect(read).toHaveBeenCalledOnce();
      expect(q.get(id)).toMatchObject({
        state: "ready",
        privacy: "clear",
        check_attempts: 1,
        revision: before?.revision,
        attempt: before?.attempt,
        note_path: before?.note_path,
        received: before?.received,
        route: before?.route,
        submitter: before?.submitter,
      });
      expect(showCapture(q, id).text).toContain("Meeting at three");
    } finally {
      q.close();
    }
  });

  test("Try again drops cached unread scanned pages so this revision can actually be read again", () => {
    const { q, id } = setup(true);
    try {
      const held = q.claim(id, ["checking"]);
      if (!held) throw new Error("missing claim");
      q.keepScanned(id, held.claim_gen, held.revision, "part-0", { n: 1, ok: false, why: "time" });
      q.release(id, held.claim_gen);
      q.db.prepare("update captures set state = 'ready', privacy = 'unread' where id = ?").run(id);
      expect(q.scannedPages(id, held.revision, "part-0").size).toBe(1);
      recheckCapture(q, id);
      expect(q.scannedPages(id, held.revision, "part-0").size).toBe(0);
    } finally {
      q.close();
    }
  });
  test("stays checking with nothing published, and is read in full when the reader gets to it", async () => {
    const { q, id } = setup();
    const r = reading([STARVED, READ]);
    let at = Date.now();
    const now = () => at;
    // Before, a starved picture was published at once as not read: private.
    expect(await checkCapture(q, id, { pictures: r, defer: true, now })).toEqual({
      checked: false,
      later: { attempts: 1 },
    });
    let row = q.get(id);
    expect(row?.state).toBe("checking");
    expect(row?.privacy).toBe("checking");
    expect(row?.result_dir).toBeNull();
    expect(row?.check_attempts).toBe(1);
    // The claim was given back: the next attempt can take it.
    expect(row?.claim_until).toBeNull();
    at += 30_000;
    expect(await checkCapture(q, id, { pictures: r, defer: true, now })).toEqual({
      checked: true,
      pending: false,
    });
    row = q.get(id);
    expect(row?.privacy).toBe("clear");
    expect(row?.check_attempts).toBe(2);
    q.close();
  });

  test(`past ${MOST_ATTEMPTS} attempts it is not read, so private (fail-closed), saying it took too long`, async () => {
    const { q, id } = setup();
    const r = reading([STARVED]);
    let at = Date.now();
    const now = () => at;
    for (let n = 1; n < MOST_ATTEMPTS; n++) {
      at += 60_000;
      expect(await checkCapture(q, id, { pictures: r, defer: true, now })).toEqual({
        checked: false,
        later: { attempts: n },
      });
    }
    at += 60_000;
    expect(await checkCapture(q, id, { pictures: r, defer: true, now })).toEqual({
      checked: true,
      pending: false,
    });
    const row = q.get(id);
    expect(row?.privacy).toBe("unread");
    expect(row?.reasons).toContain("unread:");
    q.close();
  });

  test("past ten minutes of starved reading it is not read, however few attempts", async () => {
    const { q, id } = setup();
    let at = 1_000_000;
    const now = () => at;
    // Each starved read keeps the reader six minutes: the second attempt passes ten.
    const r: PictureReading = {
      ...reading([]),
      read: async () => {
        at += 6 * 60_000;
        return STARVED;
      },
    };
    expect((await checkCapture(q, id, { pictures: r, defer: true, now })).checked).toBe(false);
    at = q.get(id)?.check_next ?? at;
    expect(await checkCapture(q, id, { pictures: r, defer: true, now })).toEqual({
      checked: true,
      pending: false,
    });
    expect(q.get(id)?.privacy).toBe("unread");
    q.close();
  });

  test("the count is the queue's: a queue opened again goes on from it", async () => {
    const { q, id } = setup();
    const r = reading([STARVED]);
    let at = Date.now();
    const now = () => at;
    await checkCapture(q, id, { pictures: r, defer: true, now });
    const again = CaptureQueue.open({
      root: q.root,
      vaultId: "vaultid0000000000",
      vaultPath: join(q.root, "..", "..", "vault"),
      vaultIdAt: () => undefined,
    });
    q.close();
    for (let n = 2; n < MOST_ATTEMPTS; n++) {
      at += 60_000;
      expect((await checkCapture(again, id, { pictures: r, defer: true, now })).checked).toBe(
        false,
      );
    }
    at += 60_000;
    expect((await checkCapture(again, id, { pictures: r, defer: true, now })).checked).toBe(true);
    expect(again.get(id)?.privacy).toBe("unread");
    again.close();
  });

  test("with no one to try again (the terminal, no server) it is not read at once", async () => {
    const { q, id } = setup();
    expect(await checkCapture(q, id, { pictures: reading([STARVED]) })).toEqual({
      checked: true,
      pending: false,
    });
    expect(q.get(id)?.privacy).toBe("unread");
    q.close();
  });
});

describe("the ten-minute bound is for starved checks only (review I1)", () => {
  test("I1a: a check cut short by a restart is read again later, not published unread", async () => {
    const { q, id } = setup();
    const at = 5_000_000;
    // An attempt began, then the server stopped (a lid closed, an update) with no starved wait
    // kept; it comes back eleven minutes later.
    q.db
      .prepare(
        "update captures set check_rev = revision, check_attempts = 1, check_since = ?, check_next = null where id = ?",
      )
      .run(at, id);
    const r = reading([READ]);
    const read = vi.spyOn(r, "read");
    try {
      expect(
        await checkCapture(q, id, { pictures: r, defer: true, now: () => at + 11 * 60_000 }),
      ).toEqual({ checked: true, pending: false });
      expect(read).toHaveBeenCalledOnce();
      expect(q.get(id)?.privacy).toBe("clear");
    } finally {
      q.close();
    }
  });

  test("I1a: a starved wait the server was not running for is not counted", async () => {
    const { q, id } = setup();
    let at = 5_000_000;
    const now = () => at;
    expect(await checkCapture(q, id, { pictures: reading([STARVED]), defer: true, now })).toEqual({
      checked: false,
      later: { attempts: 1 },
    });
    // The next attempt was due in 30 seconds; the Mac slept for an hour first.
    at += 60 * 60_000;
    expect(await checkCapture(q, id, { pictures: reading([READ]), defer: true, now })).toEqual({
      checked: true,
      pending: false,
    });
    expect(q.get(id)?.privacy).toBe("clear");
    q.close();
  });

  test("I1b: a scanned PDF still saving pages is never stopped by the ten minutes", async () => {
    const { q, id } = setup(true);
    let at = 5_000_000;
    const pages = 15;
    const long: PdfRead = {
      ...scan,
      pages,
      read: Array.from({ length: pages }, (_, i) => ({
        n: i + 1,
        lines: [],
        check: "",
        state: "scanned" as const,
      })),
    };
    const kept: number[] = [];
    try {
      const got = await checkCapture(q, id, {
        now: () => at,
        defer: true,
        readPdf: async () => long,
        pictures: { ...reading([READ]), stageBytes: () => "page.png" },
        // Each page takes a minute (drawn and read on a loaded Mac): fifteen in all, each minute
        // on the capture's clock of reading time, as a real page's turn is (Codex round 4 nit 1).
        readScanned: async (_file, n, o) => {
          o.turn?.start();
          at += 60_000;
          o.turn?.end();
          kept.push(n);
          return {
            n,
            ok: true,
            lines: [{ text: `Page ${n} of the scan`, y: 10, size: 12 }],
            codes: [],
            complete: true,
          };
        },
      });
      expect(kept).toHaveLength(pages);
      expect(got).toEqual({ checked: true, pending: false });
      expect(q.get(id)?.privacy).not.toBe("unread");
    } finally {
      q.close();
    }
  });

  test("I1c: an error spends no starved attempt: after one, a starved check still waits and tries again", async () => {
    const { q, id } = setup();
    const fails = async (): Promise<never> => {
      throw new Error("SQLITE_BUSY");
    };
    let at = 5_000_000;
    const now = () => at;
    try {
      await expect(
        checkCapture(q, id, { pictures: reading([READ]), defer: true, read: fails, now }),
      ).rejects.toThrow("SQLITE_BUSY");
      expect(q.get(id)).toMatchObject({ check_errors: 1, check_starved: 0 });
      // Two starved attempts still wait for the reader, as with no error before them.
      for (let n = 1; n < MOST_ATTEMPTS; n++) {
        at += 60_000;
        expect(
          (await checkCapture(q, id, { pictures: reading([STARVED]), defer: true, now })).checked,
        ).toBe(false);
      }
      at += 60_000;
      expect(await checkCapture(q, id, { pictures: reading([READ]), defer: true, now })).toEqual({
        checked: true,
        pending: false,
      });
      expect(q.get(id)?.privacy).toBe("clear");
    } finally {
      q.close();
    }
  });

  test(`round 2: a check that fails with an error every time ends after ${MOST_ERRORS}, not read (private), never checked in a loop`, async () => {
    const { q, id } = setup();
    const fails = vi.fn(async (): Promise<never> => {
      throw new Error("EACCES");
    });
    try {
      for (let n = 0; n < MOST_ERRORS; n++)
        await expect(
          checkCapture(q, id, { pictures: reading([READ]), defer: true, read: fails }),
        ).rejects.toThrow("EACCES");
      expect(fails).toHaveBeenCalledTimes(MOST_ERRORS);
      // The next attempt (the checker's last retry, or the hourly round) reads nothing and
      // publishes it not read: private, with Try again offered.
      expect(
        await checkCapture(q, id, { pictures: reading([READ]), defer: true, read: fails }),
      ).toEqual({ checked: true, pending: false });
      expect(fails).toHaveBeenCalledTimes(MOST_ERRORS);
      expect(q.get(id)).toMatchObject({ state: "ready", privacy: "unread" });
      expect(JSON.parse(q.get(id)?.reasons ?? "[]")).toContain("unread:failed");
    } finally {
      q.close();
    }
  });

  test("round 2 (Codex): a third attempt cut short by a restart does not use up the starved attempts", async () => {
    const { q, id } = setup();
    let at = 5_000_000;
    const now = () => at;
    try {
      for (let n = 1; n < MOST_ATTEMPTS; n++) {
        at += 60_000;
        expect(
          (await checkCapture(q, id, { pictures: reading([STARVED]), defer: true, now })).checked,
        ).toBe(false);
      }
      // The third attempt begins, then the server stops before it ends.
      at += 60_000;
      const held = q.claim(id, ["checking"], at);
      if (!held) throw new Error("missing claim");
      expect(q.checkAttempt(id, held.claim_gen, held.revision, at, { wait: true })).toMatchObject({
        attempts: MOST_ATTEMPTS,
        exhausted: false,
      });
      q.release(id, held.claim_gen);
      // After the restart: read, not published unread for an attempt that never ended.
      at += 60_000;
      const r = reading([READ]);
      const read = vi.spyOn(r, "read");
      expect(await checkCapture(q, id, { pictures: r, defer: true, now })).toEqual({
        checked: true,
        pending: false,
      });
      expect(read).toHaveBeenCalledOnce();
      expect(q.get(id)?.privacy).toBe("clear");
    } finally {
      q.close();
    }
  });

  test(`round 2: attempts cut short every time (a crash each time) end after ${MOST_CUT_SHORT}, not read`, async () => {
    const { q, id } = setup();
    const at = 5_000_000;
    try {
      for (let n = 0; n < MOST_CUT_SHORT; n++) {
        const held = q.claim(id, ["checking"], at + n);
        if (!held) throw new Error("missing claim");
        expect(q.checkAttempt(id, held.claim_gen, held.revision, at + n)).toMatchObject({
          exhausted: false,
        });
        q.release(id, held.claim_gen);
      }
      const read = vi.fn(async () => READ);
      expect(
        await checkCapture(q, id, {
          pictures: { ...reading([]), read },
          defer: true,
          now: () => at + MOST_CUT_SHORT,
        }),
      ).toEqual({ checked: true, pending: false });
      expect(read).not.toHaveBeenCalled();
      expect(q.get(id)?.privacy).toBe("unread");
    } finally {
      q.close();
    }
  });
});

const scan: PdfRead = {
  pages: 1,
  title: "",
  check: "",
  embedded: false,
  xfa: false,
  read: [{ n: 1, lines: [], check: "", state: "scanned" }],
  unreached: [],
};

describe("Part D regression checks", () => {
  test.each(["attempts", "elapsed"])("exhausted %s admits no more reader calls", async (limit) => {
    const { q, id } = setup();
    const at = Date.now();
    q.db
      .prepare(
        "update captures set check_rev = revision, check_attempts = ?, check_starved = ?, check_since = ?, check_next = ? where id = ?",
      )
      // Elapsed: a starved attempt's wait reached the end of its ten minutes.
      .run(
        limit === "attempts" ? 3 : 1,
        limit === "attempts" ? 3 : 1,
        at - (limit === "elapsed" ? MOST_CHECKING_MS : 1),
        limit === "elapsed" ? at : null,
        id,
      );
    const read = vi.fn(async () => READ);
    try {
      expect(
        (await checkCapture(q, id, { pictures: { ...reading([]), read }, defer: true })).checked,
      ).toBe(true);
      expect(read).not.toHaveBeenCalled();
      expect(q.get(id)?.check_attempts).toBe(limit === "attempts" ? 3 : 1);
      expect(q.get(id)?.privacy).toBe("unread");
    } finally {
      q.close();
    }
  });

  test("recovery and direct admission respect durable back-off after reopening", async () => {
    const { q, id } = setup();
    const read = vi.fn(async () => STARVED);
    const pictures = { ...reading([]), read };
    await checkCapture(q, id, { pictures, defer: true });
    let at = Date.now();
    const again = CaptureQueue.open({
      now: () => at,
      root: q.root,
      vaultId: "vaultid0000000000",
      vaultPath: join(q.root, "..", "..", "vault"),
      vaultIdAt: () => undefined,
    });
    q.close();
    try {
      expect(again.recover()).not.toContain(id);
      await checkCapture(again, id, { pictures, defer: true });
      expect(read).toHaveBeenCalledTimes(1);
      expect(again.get(id)?.check_attempts).toBe(1);
      at += 30_000;
      expect(again.recover()).toContain(id);
      await checkCapture(again, id, { pictures, defer: true, now: () => at });
      expect(read).toHaveBeenCalledTimes(2);
      expect(again.get(id)?.check_attempts).toBe(2);
      // A revision made while waiting starts with a fresh budget, without inheriting the wait.
      again.db.prepare("update captures set revision = revision + 1 where id = ?").run(id);
      expect(again.recover()).toContain(id);
      await checkCapture(again, id, { pictures, defer: true, now: () => at });
      expect(again.get(id)?.check_attempts).toBe(1);
      expect(read).toHaveBeenCalledTimes(3);
    } finally {
      again.close();
    }
  });

  test("the terminal, with no server to wait for, reads a capture in back-off at once", async () => {
    const { q, id } = setup();
    const read = vi.fn(async () => STARVED);
    const pictures = { ...reading([]), read };
    await checkCapture(q, id, { pictures, defer: true });
    expect(q.get(id)?.check_next).not.toBeNull();
    // Read again now, not published unread for the server's wait (Claude review of the draft).
    await checkCapture(q, id, { pictures });
    expect(read).toHaveBeenCalledTimes(2);
    expect(q.get(id)?.check_attempts).toBe(2);
    expect(q.get(id)?.state).not.toBe("checking");
  });

  test.each([false, true])(
    "starved scanned capture is terminal time when defer=%s cannot retry",
    async (defer) => {
      const { q, id } = setup(true);
      if (defer)
        q.db
          .prepare(
            "update captures set check_rev = revision, check_attempts = 2, check_starved = 2, check_since = ?, check_next = ? where id = ?",
          )
          .run(Date.now(), Date.now(), id);
      const pictures = { ...reading([STARVED]), stageBytes: () => "page.png" };
      try {
        await checkCapture(q, id, {
          pictures,
          defer,
          readPdf: async () => scan,
          readScanned: (file, n, o) =>
            readScannedPage(file, n, {
              ...o,
              draw: async () => ({ png: Buffer.from("png"), width: 64, height: 48 }),
            }),
        });
        expect(q.get(id)?.privacy).toBe("unread");
        expect(JSON.parse(q.get(id)?.facts ?? "{}").pdf.notRead).toEqual([
          { why: "time", pages: [[1, 1]] },
        ]);
      } finally {
        q.close();
      }
    },
  );

  test("busy scanned page reaching its deadline defers the capture", async () => {
    const { q, id } = setup(true);
    try {
      const got = await checkCapture(q, id, {
        defer: true,
        readPdf: async () => scan,
        pictures: { ...reading([{ ok: false, reason: "busy" }]), stageBytes: () => "page.png" },
        readScanned: (file, n, o) =>
          readScannedPage(file, n, {
            ...o,
            mostMs: 1,
            draw: async () => ({ png: Buffer.from("png"), width: 64, height: 48 }),
          }),
      });
      expect(got).toEqual({ checked: false, later: { attempts: 1 } });
      expect(q.get(id)?.result_dir).toBeNull();
    } finally {
      q.close();
    }
  });
});

test("an in-flight picture stops at the revision's ten-minute deadline", async () => {
  const { q, id } = setup();
  const at = Date.now();
  q.db
    .prepare(
      "update captures set check_rev = revision, check_attempts = 1, check_since = ?, check_next = ? where id = ?",
    )
    // A starved attempt's wait, due now, with 20 ms of its ten minutes left.
    .run(at - MOST_CHECKING_MS + 20, at, id);
  vi.useFakeTimers();
  let release: ((r: PictureRead) => void) | undefined;
  const events: string[] = [];
  const pictures: PictureReading = {
    ...reading([]),
    read: (_name, o) =>
      new Promise((resolve) => {
        release = resolve;
        o?.signal?.addEventListener(
          "abort",
          () => {
            events.push("cancel");
            resolve(STARVED);
          },
          { once: true },
        );
      }),
    drop: () => events.push("drop"),
  };
  let result: unknown;
  const pending = checkCapture(q, id, { pictures, defer: true }).then((r) => {
    result = r;
  });
  try {
    await vi.advanceTimersByTimeAsync(60);
    expect(result).toEqual({ checked: true, pending: false });
    expect(events).toEqual(["cancel", "drop"]);
    expect(q.get(id)?.reasons).toContain("unread:time");
  } finally {
    release?.(STARVED);
    await pending;
    vi.useRealTimers();
    q.close();
  }
});

test("waiting for a worker's turn does not run the ten minutes down: the capture is read when its turn comes (review round 2)", async () => {
  const { q, id } = setup();
  let at = 5_000_000;
  q.db
    .prepare(
      "update captures set check_rev = revision, check_attempts = 1, check_starved = 1, check_since = ?, check_next = ? where id = ?",
    )
    // A starved attempt's wait, due now, with half a minute of its ten minutes left.
    .run(at - MOST_CHECKING_MS + 30_000, at, id);
  const read = vi.fn(readInWorker);
  try {
    const got = await checkCapture(q, id, {
      now: () => at,
      pictures: reading([READ]),
      // Other captures hold every worker for eleven minutes first.
      workerTurn: async () => {
        at += 11 * 60_000;
        return () => {};
      },
      read,
    });
    expect(read).toHaveBeenCalledOnce();
    expect(got).toEqual({ checked: true, pending: false });
    expect(q.get(id)?.privacy).toBe("clear");
  } finally {
    q.close();
  }
});

test("waiting for the PDF lane does not run the ten minutes down: a PDF behind others is read, not published unread (review round 2)", async () => {
  const { q, id } = setup(true);
  let at = 5_000_000;
  const read = vi.fn(readInWorker);
  try {
    const got = await checkCapture(q, id, {
      now: () => at,
      defer: true,
      pictures: null,
      // Twelve PDFs dropped at once: this one waits eleven minutes for the lane, then is read.
      readPdf: async () => {
        at += 11 * 60_000;
        return { ...scan, read: [{ n: 1, lines: [], check: "", state: "read" as const }] };
      },
      read,
    });
    expect(read).toHaveBeenCalledOnce();
    expect(got).toEqual({ checked: true, pending: false });
    expect(q.get(id)?.privacy).not.toBe("unread");
  } finally {
    q.close();
  }
});

/**
 * Pompom Read's own queue with a stand-in process (the protocol as reader.test.ts speaks it): the
 * first picture sent is never answered until it is cancelled (another capture's, holding the
 * reader); every later one is read at once.
 */
const HOLDING_STUB = `
const send = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); process.stdout.write(Buffer.concat([h, b])); };
let held = Buffer.alloc(0);
let pictures = 0;
let job;
process.stdin.on("end", () => process.exit(0));
process.stdin.on("data", (d) => {
  held = Buffer.concat([held, d]);
  while (held.length >= 4) {
    const n = held.readUInt32BE(0); if (held.length < 4 + n) return;
    const m = JSON.parse(held.subarray(4, 4 + n)); held = held.subarray(4 + n);
    if (m.op === "read-picture" && m.fields.size) { globalThis.size = m.fields.size; globalThis.got = 0; globalThis.pid_ = m.id; continue; }
    if (m.op === "read-bytes") { globalThis.got += Buffer.from(m.fields.data, "base64").length; if (globalThis.got < globalThis.size) continue; m.id = globalThis.pid_; m.op = "read-picture"; }
    const ans = (ok, fields) => send({ v: 1, id: m.id, ok, fields });
    if (m.op === "read-status") { ans(true, { version: 1, languages: ["en-US"] }); continue; }
    if (m.op === "read-cancel") { ans(true, {}); send({ v: 1, id: job, ok: false, fields: { reason: "cancelled" } }); continue; }
    job = m.id;
    pictures++;
    if (pictures === 1) continue;
    ans(true, { part: 0, lines: [{ text: "Meeting at three", box: [0.1, 0.1, 0.5, 0.05], confidence: 1 }], codes: [] });
    ans(true, { done: true, width: 64, height: 48, parts: 1, frames: 1 });
  }
});
`;

/** A real Reader (its queue, its turns) over the stand-in, as `pictureReading` makes one. */
function realReading() {
  const at = mkdtempSync(join(work, "reader-"));
  const program = join(at, "stub.mjs");
  writeFileSync(program, HOLDING_STUB);
  const root = join(at, "root");
  mkdirSync(root);
  const picture = join(at, "other.png");
  writeFileSync(picture, createCanvas(64, 48).toBuffer("image/png"));
  const reader = new Reader({
    program,
    root,
    limits: { idleMs: 200 },
    start: (p, args) =>
      spawn(process.execPath, [p, ...args], {
        stdio: ["pipe", "pipe", "ignore"],
        env: process.env,
      }),
  });
  const reading: PictureReading = {
    read: (name, o) => reader.read(name, o),
    admits: true,
    stage: (path) => stageJob(root, { path }, "img"),
    stageBytes: (png) => stageJob(root, { bytes: png }, "png"),
    drop: (name) => dropJob(root, name),
  };
  /** Another capture's picture, holding the reader until `free` cancels it. */
  const holdReader = () => {
    const stop = new AbortController();
    const name = reading.stage(picture);
    const done = reader.read(name, { signal: stop.signal });
    return { done, free: () => stop.abort() };
  };
  return { reader, reading, holdReader };
}

/** The real worker, watched: it writes the result folder publishResult renames into place (Codex r3). */
const readClear = () => vi.fn(readInWorker);

test("waiting behind another capture's picture in Pompom Read's own queue does not run the ten minutes down: timed from its turn (review round 3)", async () => {
  const { q, id } = setup();
  const { reader, reading, holdReader } = realReading();
  let at = 5_000_000;
  q.db
    .prepare(
      "update captures set check_rev = revision, check_attempts = 1, check_starved = 1, check_since = ?, check_next = ? where id = ?",
    )
    // A starved attempt's wait, due now, with half a minute of its ten minutes left.
    .run(at - MOST_CHECKING_MS + 30_000, at, id);
  const other = holdReader();
  const asked = vi.spyOn(reading, "read");
  const read = readClear();
  try {
    const got = checkCapture(q, id, { now: () => at, defer: true, pictures: reading, read });
    // This capture's picture is in the reader's queue, behind the other.
    await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce(), { timeout: 10_000 });
    // The other is read for 31 seconds of the test clock, then its turn ends.
    at += 31_000;
    other.free();
    expect((await other.done).ok).toBe(false);
    expect(await got).toEqual({ checked: true, pending: false });
    expect(read).toHaveBeenCalledOnce();
    expect(q.get(id)?.privacy).toBe("clear");
  } finally {
    reader.close();
    q.close();
  }
});

test("a scanned page waiting behind another capture's picture in Pompom Read's queue does not run the ten minutes down; the page keeps its own deadline (review round 3)", async () => {
  const { q, id } = setup(true);
  const { reader, reading, holdReader } = realReading();
  let at = 5_000_000;
  const other = holdReader();
  const asked = vi.spyOn(reading, "read");
  const read = readClear();
  try {
    const got = checkCapture(q, id, {
      now: () => at,
      defer: true,
      pictures: reading,
      readPdf: async () => scan,
      // The drawing stands in for the PDF processes; the reading is the real reader's queue.
      readScanned: (file, n, o) =>
        readScannedPage(file, n, {
          ...o,
          draw: async () => ({
            png: createCanvas(64, 48).toBuffer("image/png"),
            width: 64,
            height: 48,
          }),
        }),
      read,
    });
    await vi.waitFor(() => expect(asked).toHaveBeenCalledOnce(), { timeout: 10_000 });
    // Eleven minutes of the test clock pass while the other capture's picture is read.
    at += 11 * 60_000;
    other.free();
    await other.done;
    expect(await got).toEqual({ checked: true, pending: false });
    expect(read).toHaveBeenCalledOnce();
    expect(q.get(id)?.privacy).not.toBe("unread");
  } finally {
    reader.close();
    q.close();
  }
});

test("repeated scheduler adds deduplicate a revision's durable retry timer", async () => {
  const { q, id } = setup();
  await checkCapture(q, id, { pictures: reading([STARVED]), defer: true });
  const checker = new CaptureChecker({
    open: () =>
      CaptureQueue.open({
        root: q.root,
        vaultId: "vaultid0000000000",
        vaultPath: join(q.root, "..", "..", "vault"),
        vaultIdAt: () => undefined,
      }),
  });
  vi.useFakeTimers();
  try {
    // A restart's recovery excludes waiting rows; the checker must restore their timers.
    checker.add(...q.recover());
    await checker.idle();
    expect(vi.getTimerCount()).toBe(1);
    checker.add(id, id);
    await checker.idle();
    expect(vi.getTimerCount()).toBe(1);
    expect(q.get(id)?.check_attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(q.recover()).not.toContain(id);
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    await checker.stop();
    vi.useRealTimers();
    q.close();
  }
});

test("a check asked for again while it runs is checked once more when it ends", async () => {
  // Codex recheck of part D: recovery fencing off a running check asked again, and the request
  // was dropped because the id was still in hand; the capture waited for the hourly round.
  const { q, id } = setup();
  // Someone else holds the claim, so each check ends at once with nothing done.
  expect(q.claim(id, ["checking"], Date.now())).toBeTruthy();
  let opens = 0;
  let checker: CaptureChecker | undefined;
  checker = new CaptureChecker({
    open: () => {
      opens++;
      if (opens === 1) checker?.add(id);
      return CaptureQueue.open({
        root: q.root,
        vaultId: "vaultid0000000000",
        vaultPath: join(q.root, "..", "..", "vault"),
        vaultIdAt: () => undefined,
      });
    },
  });
  try {
    checker.add(id);
    await checker.idle();
    expect(opens).toBe(2);
  } finally {
    await checker.stop();
    q.close();
  }
});
