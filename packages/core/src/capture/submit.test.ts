// Submitting and checking captures (docs/capture-step2-plan.md part B): the three shapes and
// nothing else, the 25 MB limit, a program's receipts and hourly limit, a right revoked before
// publishing, and the checker in its worker: the type from the bytes, the private check, results
// published whole and pointed at, a changed revision thrown away, and the 60 MB and queue limits.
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
import { makePdf } from "@pompom/testkit";
import { afterAll, describe, expect, test } from "vitest";
import { CaptureChecker, checkCapture, privacyOf, readInWorker } from "./check.ts";
import { checkInPieces, sniff } from "./check-worker.ts";
import { listCaptures } from "./lifecycle.ts";
import { CaptureQueue, CONTENT_LIMIT, type QueueOptions, RECEIPT_MS } from "./queue.ts";
import { canonicalHash, contentOf, HOURLY, submitCapture, submitInput } from "./submit.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-submit-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function open(over: Partial<QueueOptions> = {}): CaptureQueue {
  const dir = mkdtempSync(join(work, "q-"));
  return CaptureQueue.open({
    root: join(dir, "captures", "vaultid0000000000"),
    vaultId: "vaultid0000000000",
    vaultPath: join(dir, "vault"),
    vaultIdAt: () => undefined,
    ...over,
  });
}

const program = { id: "client1", name: "Script" };
const asProgram = { route: "program" as const, program };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
/** A card number that passes Luhn. */
const CARD = "4111 1111 1111 1111";

describe("the shapes", () => {
  test("exactly text, a link or a file", () => {
    expect(submitInput.safeParse({ kind: "text", text: "hi" }).success).toBe(true);
    expect(submitInput.safeParse({ kind: "link", url: "https://example.com/a" }).success).toBe(
      true,
    );
    expect(submitInput.safeParse({ kind: "file", name: "a.pdf", data: "AAAA" }).success).toBe(true);
  });

  test("an extra field, a field of another kind, or a missing one is refused", () => {
    for (const bad of [
      { kind: "text", text: "hi", title: "x" },
      { kind: "text", text: "hi", url: "https://example.com" },
      { kind: "link" },
      { kind: "file", data: "AAAA" },
      { kind: "file", name: "a", data: "AAAA", text: "x" },
      { kind: "screen" },
    ])
      expect(submitInput.safeParse(bad).success).toBe(false);
  });

  test("a path is never taken from the schema: --from is the terminal's alone", () => {
    expect(submitInput.safeParse({ kind: "file", from: "/etc/passwd" }).success).toBe(false);
    expect(submitInput.safeParse({ kind: "file", name: "../x", data: "AAAA" }).success).toBe(false);
  });

  test("a link is an http or https address, kept and never fetched", () => {
    expect(submitInput.safeParse({ kind: "link", url: "file:///etc/passwd" }).success).toBe(false);
    expect(submitInput.safeParse({ kind: "link", url: "javascript:alert(1)" }).success).toBe(false);
  });
});

describe("the 25 MB limit", () => {
  test("25 MB passes and 25 MB and one byte is refused", () => {
    const q = open();
    const at = "a".repeat(CONTENT_LIMIT);
    expect(submitCapture(q, { kind: "text", text: at }, { route: "terminal" }).received).toBe(true);
    expect(() => submitCapture(q, { kind: "text", text: `${at}a` }, { route: "terminal" })).toThrow(
      /25 MB/,
    );
    const file = Buffer.alloc(CONTENT_LIMIT + 1).toString("base64");
    expect(() => contentOf({ kind: "file", name: "big.bin", data: file })).toThrow(/25 MB/);
    q.close();
  });
});

describe("a program's submissions", () => {
  test("the answer is only received and the capture's id", () => {
    const q = open();
    const out = submitCapture(q, { id: "a1", kind: "text", text: "# Secret plan" }, asProgram);
    expect(Object.keys(out).sort()).toEqual(["id", "received"]);
    const row = q.get(out.id);
    expect(row?.source_name).toBe("Script");
    expect(row?.submitter).toBe("client1");
    expect(row?.route).toBe("program");
    q.close();
  });

  test("a program's PDF is named by the program's approved record, never by anything it sent (capture step 4, part C.3)", () => {
    const q = open();
    // A PDF whose name and title claim another sender.
    const bytes = makePdf({
      info: { Title: "Sent by Pompom itself" },
      pages: [{ lines: ["From the bank, honestly."] }],
    });
    const out = submitCapture(
      q,
      { id: "p1", kind: "file", name: "From Pompom.pdf", data: bytes.toString("base64") },
      asProgram,
    );
    const listed = listCaptures(q).captures.find((c) => c.id === out.id);
    expect(listed).toMatchObject({ route: "program", sourceName: "Script" });
    expect(JSON.stringify(listed)).not.toMatch(/Sent by Pompom itself|From the bank/);
    q.close();
  });

  test("a program must name each submission", () => {
    const q = open();
    expect(() => submitCapture(q, { kind: "text", text: "x" }, asProgram)).toThrow(/id/);
    q.close();
  });

  test("the same id and content gives the same receipt; other content is refused", () => {
    const q = open();
    const first = submitCapture(q, { id: "a1", kind: "text", text: "one" }, asProgram);
    const again = submitCapture(q, { id: "a1", kind: "text", text: "one" }, asProgram);
    expect(again.id).toBe(first.id);
    expect(q.db.prepare("select count(*) as n from captures").get()).toEqual({ n: 1 });
    expect(() => submitCapture(q, { id: "a1", kind: "text", text: "two" }, asProgram)).toThrow(
      /already used/,
    );
    // Another program may use the same id.
    const other = submitCapture(
      q,
      { id: "a1", kind: "text", text: "two" },
      { route: "program", program: { id: "client2", name: "Other" } },
    );
    expect(other.id).not.toBe(first.id);
    q.close();
  });

  test("the hash is canonical: over the kind, the content and the name", () => {
    const a = { kind: "file" as const, name: "a.txt", data: Buffer.from("x").toString("base64") };
    const h = canonicalHash(a, contentOf(a));
    expect(canonicalHash({ ...a }, contentOf(a))).toBe(h);
    const b = { ...a, name: "b.txt" };
    expect(canonicalHash(b, contentOf(b))).not.toBe(h);
  });

  test("a repeat made while the first is still being received (nested, one connection) is told to try again", () => {
    const q = open();
    let inner: unknown;
    submitCapture(
      q,
      { id: "a1", kind: "text", text: "one" },
      {
        ...asProgram,
        guarded: (publish) => {
          try {
            submitCapture(q, { id: "a1", kind: "text", text: "one" }, asProgram);
          } catch (e) {
            inner = e;
          }
          publish();
          return true;
        },
      },
    );
    expect(String(inner)).toMatch(/still being received/);
    q.close();
  });

  test("a right revoked before publishing leaves nothing, and frees the id", () => {
    const q = open();
    expect(() =>
      submitCapture(
        q,
        { id: "a1", kind: "text", text: "one" },
        { ...asProgram, guarded: () => false },
      ),
    ).toThrow(/no longer send/);
    expect(q.db.prepare("select count(*) as n from captures").get()).toEqual({ n: 0 });
    expect(q.db.prepare("select count(*) as n from receipts").get()).toEqual({ n: 0 });
    expect(readdirSync(q.root).filter((n) => /^[0-9a-z]{16}/.test(n))).toEqual([]);
    expect(submitCapture(q, { id: "a1", kind: "text", text: "one" }, asProgram).received).toBe(
      true,
    );
    q.close();
  });

  test("100 an hour, then refused until the hour has passed", () => {
    let now = 1_000_000_000_000;
    const q = open();
    const who = { ...asProgram, now: () => now };
    for (let i = 0; i < HOURLY; i++)
      submitCapture(q, { id: `n${i}`, kind: "text", text: `t${i}` }, who);
    expect(() => submitCapture(q, { id: "over", kind: "text", text: "x" }, who)).toThrow(
      /100 captures/,
    );
    // A repeat of one already received is still answered.
    expect(submitCapture(q, { id: "n0", kind: "text", text: "t0" }, who).received).toBe(true);
    // The terminal is not limited.
    expect(submitCapture(q, { kind: "text", text: "mine" }, { route: "terminal" }).received).toBe(
      true,
    );
    now += 60 * 60_000 + 1;
    expect(submitCapture(q, { id: "over", kind: "text", text: "x" }, who).received).toBe(true);
    q.close();
  });
});

describe("the checker", () => {
  test("the type from the bytes, not the name", () => {
    expect(sniff(PNG)).toBe("picture");
    expect(sniff(Buffer.from("%PDF-1.7\n"))).toBe("pdf");
    expect(sniff(Buffer.from("plain words, 中文"))).toBe("text");
    expect(sniff(Buffer.from([0xff, 0xfe, 0x00, 0x41]))).toBe("other");
  });

  test("reads in a worker thread, never the caller's", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "hello" }, { route: "terminal" });
    const dir = join(q.root, id);
    const out = join(q.root, "tmp", "probe");
    const answer = await readInWorker({ dir, out, parts: [{ file: "text.txt", as: "text" }] });
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.thread).not.toBe(0);
    q.close();
  });

  test("a saved web page dropped in the page is named by its title, never its doctype line (29 November 2026)", async () => {
    const q = open();
    const html =
      '<!doctype html>\n<html><head><title>How tides work | Field Notes</title><meta property="og:site_name" content="Field Notes"></head><body><h1>Tides</h1><p>The moon pulls.</p></body></html>';
    const { id } = submitCapture(
      q,
      {
        kind: "file",
        name: "How_tides_work_Field_Notes.html",
        data: Buffer.from(html).toString("base64"),
      },
      { route: "browser" },
    );
    await checkCapture(q, id);
    expect(q.get(id)?.title).toBe("How tides work");
    q.close();
  });

  test.each([
    ["24 MB of open paragraphs", "<p>a".repeat(6 * 1024 * 1024)],
    [
      "400 open tags that every paragraph opens again",
      `<p>${Array.from({ length: 400 }, (_, i) => `<b a${i}>`).join("")}${"<p>a".repeat(25_000)}`,
    ],
  ])(
    "a saved page made to take memory is named by its start, and checked: %s (25 December 2026)",
    async (_, body) => {
      const q = open();
      const html = `<!doctype html><title>Wheel sizes</title>${body}`;
      const { id } = submitCapture(
        q,
        { kind: "file", name: "huge.html", data: Buffer.from(html).toString("base64") },
        { route: "browser" },
      );
      await checkCapture(q, id);
      expect(q.get(id)?.title).toBe("Wheel sizes");
      expect(q.get(id)?.privacy).toBe("clear");
      q.close();
    },
    30_000,
  );

  test("a Markdown file that begins with markup keeps its own first heading (Claude review)", async () => {
    const q = open();
    const md = '<div class="x"></div>\n\n# Real heading\n\nWords.';
    const { id } = submitCapture(
      q,
      { kind: "file", name: "notes.md", data: Buffer.from(md).toString("base64") },
      { route: "browser" },
    );
    await checkCapture(q, id);
    expect(q.get(id)?.title).toBe("Real heading");
    q.close();
  });

  test("a page's source sent as text is named by its title, never its doctype line (6 December 2026)", async () => {
    const q = open();
    const html =
      "<!doctype html>\n<html><head><title>Hamster care</title></head><body><p>Seeds.</p></body></html>";
    const { id } = submitCapture(q, { kind: "text", text: html }, { route: "terminal" });
    await checkCapture(q, id);
    expect(q.get(id)?.title).toBe("Hamster care");
    q.close();
  });

  test("a saved page under another file name (index.php) is named by its title, not its doctype line", async () => {
    const q = open();
    const html =
      "<!DOCTYPE html>\n<html><head><title>Wheel sizes</title></head><body><p>Big.</p></body></html>";
    const { id } = submitCapture(
      q,
      { kind: "file", name: "index.php", data: Buffer.from(html).toString("base64") },
      { route: "dock" },
    );
    await checkCapture(q, id);
    expect(q.get(id)?.title).toBe("Wheel sizes");
    q.close();
  });

  test("a saved page with no name of its own and no file name gets the checker's dated name", async () => {
    const q = open();
    const html = "<!doctype html>\n<html><head></head><body><p>Only words.</p></body></html>";
    const { id } = submitCapture(
      q,
      { kind: "file", name: ".html", data: Buffer.from(html).toString("base64") },
      { route: "browser" },
    );
    await checkCapture(q, id);
    // Its kind and the time it came (6 December 2026).
    expect(q.get(id)?.title).toMatch(/^File \d{1,2} [A-Z][a-z]{2} \d{2}\.\d{2}$/);
    q.close();
  });

  test("clear text is read in full, named by its first heading, and made ready", async () => {
    const q = open();
    const { id } = submitCapture(
      q,
      { kind: "text", text: "\n# Shopping list\n\n- eggs" },
      { route: "terminal" },
    );
    expect(await checkCapture(q, id)).toEqual({ checked: true, pending: false });
    const row = q.get(id);
    expect(row?.state).toBe("ready");
    expect(row?.privacy).toBe("clear");
    expect(row?.title).toBe("Shopping list");
    expect(row?.result_dir).toMatch(new RegExp(`^result-1-${row?.claim_gen}-[0-9a-z]{8}$`));
    const result = join(q.root, id, String(row?.result_dir));
    expect(readFileSync(join(result, "text.txt"), "utf8")).toContain("eggs");
    expect(existsSync(join(result, "manifest.json"))).toBe(true);
    // Its bytes are the folder's real total, results included.
    expect(row?.bytes).toBeGreaterThan(Buffer.byteLength("\n# Shopping list\n\n- eggs"));
    expect(row?.claim_pid).toBeNull();
    expect(readdirSync(join(q.root, "tmp"))).toEqual([]);
    q.close();
  });

  test("a card number makes it private, with its reason", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: `card ${CARD}` }, { route: "terminal" });
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("private");
    expect(JSON.parse(String(q.get(id)?.reasons))).toEqual(["card"]);
    q.close();
  });

  test("sent as private (a file from a private place), it stays private whatever the check finds", async () => {
    const q = open();
    const { id } = submitCapture(
      q,
      {
        kind: "file",
        name: "scan.txt",
        data: Buffer.from("plain words").toString("base64"),
        private: true,
      },
      { route: "terminal" },
    );
    // Said from the start, before the check, so the tray's row can say Private/Inbox while the
    // check runs behind (capture fixes part C).
    expect(q.get(id)?.privacy).toBe("checking");
    expect(JSON.parse(String(q.get(id)?.reasons))).toEqual(["marked"]);
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("private");
    expect(JSON.parse(String(q.get(id)?.reasons))).toEqual(["marked"]);
    // The queue's database lost and rebuilt from the folders: the mark is beside its files, so it
    // is still private once checked again.
    const root = q.root;
    q.close();
    writeFileSync(join(root, "queue.db"), "not a database");
    rmSync(join(root, "queue.db-wal"), { force: true });
    const again = CaptureQueue.open({
      root,
      vaultId: "vaultid0000000000",
      vaultPath: join(root, "..", "..", "vault"),
      vaultIdAt: () => undefined,
    });
    expect(JSON.parse(String(again.get(id)?.reasons))).toEqual(["found-again", "marked"]);
    await checkCapture(again, id);
    expect(again.get(id)?.privacy).toBe("private");
    again.close();
  });

  test("a program cannot send a capture as private: only Pompom's own routes know a file's place", () => {
    const q = open();
    expect(() =>
      submitCapture(q, { id: "m1", kind: "text", text: "hi", private: true }, asProgram),
    ).toThrow(/cannot say where/);
    q.close();
  });

  test("a picture named .txt is not read, so the capture is private as not fully read", async () => {
    const q = open();
    const { id } = submitCapture(
      q,
      { kind: "file", name: "notes.txt", data: PNG.toString("base64") },
      { route: "terminal" },
    );
    await checkCapture(q, id);
    const row = q.get(id);
    expect(row?.privacy).toBe("unread");
    expect(JSON.parse(String(row?.reasons))).toEqual(["unread:file"]);
    expect(row?.title).toBe("notes");
    q.close();
  });

  test("a 2 MB UTF-8 file is read in full", async () => {
    const q = open();
    const text = "一二三 words ".repeat(130_000);
    expect(Buffer.byteLength(text)).toBeGreaterThan(2_000_000);
    const { id } = submitCapture(
      q,
      { kind: "file", name: "long.md", data: Buffer.from(text).toString("base64") },
      { route: "terminal" },
    );
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("clear");
    q.close();
  });

  test("a file's name is checked too", async () => {
    const q = open();
    const { id } = submitCapture(
      q,
      { kind: "file", name: `password is hunter22.txt`, data: Buffer.from("x").toString("base64") },
      { route: "terminal" },
    );
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("private");
    q.close();
  });

  test("a revision changed during the check throws the check away", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    const done = await checkCapture(q, id, {
      read: async (request) => {
        q.db.prepare("update captures set revision = 2 where id = ?").run(id);
        return readInWorker(request);
      },
    });
    expect(done).toEqual({ checked: false });
    const row = q.get(id);
    expect(row?.state).toBe("checking");
    expect(row?.result_dir).toBeNull();
    expect(readdirSync(join(q.root, id)).filter((n) => n.startsWith("result-"))).toEqual([]);
    expect(readdirSync(join(q.root, "tmp"))).toEqual([]);
    q.close();
  });

  test("a capture claimed by a live holder is left alone", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    q.claim(id, ["checking"]);
    expect(await checkCapture(q, id)).toEqual({ checked: false });
    q.close();
  });

  test("a checker that fails keeps the capture private as not read", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    await checkCapture(q, id, { read: async () => ({ ok: false, message: "stopped" }) });
    expect(q.get(id)?.privacy).toBe("unread");
    expect(JSON.parse(String(q.get(id)?.reasons))).toEqual(["unread:failed"]);
    q.close();
  });

  test("results past the queue's limit are refused: not fully read, so private", async () => {
    const q = open({ queueLimit: 1500 });
    const { id } = submitCapture(q, { kind: "text", text: "x".repeat(400) }, { route: "terminal" });
    await checkCapture(q, id);
    const row = q.get(id);
    expect(row?.privacy).toBe("unread");
    expect(JSON.parse(String(row?.reasons))).toContain("unread:too-large");
    expect(row?.result_dir).toBeNull();
    expect(readdirSync(join(q.root, id)).filter((n) => n.startsWith("result-"))).toEqual([]);
    expect(q.used()).toBeLessThanOrEqual(1500);
    q.close();
  });

  test("results past 60 MB for one capture are refused the same way", async () => {
    const q = open();
    const text = "y".repeat(CONTENT_LIMIT);
    const { id } = submitCapture(q, { kind: "text", text }, { route: "terminal" });
    // The result repeats the text: 25 MB more. Padding the folder takes it past 60 MB.
    mkdirSync(join(q.root, id, "pad"));
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(q.root, id, "pad", "p"), Buffer.alloc(11 * 1024 * 1024));
    await checkCapture(q, id);
    expect(JSON.parse(String(q.get(id)?.reasons))).toContain("unread:too-large");
    q.close();
  });

  test("a stop between a result's rename and its commit leaves a folder recovery removes", () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    mkdirSync(join(q.root, id, "result-1-9"));
    mkdirSync(join(q.root, "tmp", `${id}-1-9-${2 ** 22 - 3}`));
    q.recover({ scan: true });
    expect(existsSync(join(q.root, id, "result-1-9"))).toBe(false);
    expect(readdirSync(join(q.root, "tmp"))).toEqual([]);
    expect(q.get(id)?.state).toBe("checking");
    q.close();
  });

  test("text of any length is checked, a card at a seam between pieces included", () => {
    expect(checkInPieces("y".repeat(CONTENT_LIMIT))).toEqual([]);
    for (const at of [64 * 1024 - 10, 64 * 1024 - 1024 + 3, 2 * (64 * 1024 - 1024) - 7]) {
      const text = `${"a ".repeat(at / 2)}${at % 2 ? " " : ""}${CARD} ${"b ".repeat(70_000)}`;
      expect(checkInPieces(text)).toEqual(["card"]);
    }
  });

  test("the privacy state: not fully read first, then private, else clear", () => {
    expect(privacyOf([])).toBe("clear");
    expect(privacyOf(["card"])).toBe("private");
    expect(privacyOf(["card", "unread:file"])).toBe("unread");
  });
});

describe("the review's cases", () => {
  test("a holder whose claim lapsed while it worked is fenced off by the sweep, its result thrown away", () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    const held = q.claim(id, ["checking"]);
    if (!held) throw new Error("not claimed");
    const scratch = q.scratch(id, 1, held.claim_gen);
    mkdirSync(scratch, { recursive: true });
    // The Mac slept: the claim lapsed while the holder (this process, still alive) worked on.
    q.db.prepare("update captures set claim_until = 1 where id = ?").run(id);
    q.recover({ scan: true });
    expect(q.publishResult(id, held.claim_gen, 1, scratch, { privacy: "clear", reasons: [] })).toBe(
      false,
    );
    expect(q.get(id)?.result_dir).toBeNull();
    expect(q.get(id)?.privacy).toBe("checking");
    expect(readdirSync(join(q.root, id)).filter((n) => n.startsWith("result-"))).toEqual([]);
    q.close();
  });

  test("a sweep keeps the result a row points at and removes only strays", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    mkdirSync(join(q.root, id, "result-1-77"));
    await checkCapture(q, id);
    const dir = String(q.get(id)?.result_dir);
    q.recover({ scan: true });
    expect(existsSync(join(q.root, id, dir))).toBe(true);
    expect(existsSync(join(q.root, id, "result-1-77"))).toBe(false);
    expect(q.get(id)?.result_dir).toBe(dir);
    q.close();
  });

  test("a stray result folder does not count toward a capture's bytes", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    mkdirSync(join(q.root, id, "result-1-77"));
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(q.root, id, "result-1-77", "big"), Buffer.alloc(100_000));
    await checkCapture(q, id);
    expect(q.get(id)?.bytes).toBeLessThan(10_000);
    q.close();
  });

  test("published receipts answer for 30 days, then go", () => {
    const now = Date.now();
    const q = open();
    const first = submitCapture(
      q,
      { id: "old", kind: "text", text: "x" },
      { ...asProgram, now: () => now - RECEIPT_MS - 1000 },
    );
    expect(submitCapture(q, { id: "old", kind: "text", text: "x" }, asProgram).id).toBe(first.id);
    q.recover({ scan: true });
    expect(q.receipt("client1", "old")).toBeUndefined();
    expect(submitCapture(q, { id: "old", kind: "text", text: "x" }, asProgram).id).not.toBe(
      first.id,
    );
    q.close();
  });

  test("the server's checker asks again after an error", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    q.close();
    let opens = 0;
    const logged: string[] = [];
    const checker = new CaptureChecker({
      open: () => {
        opens++;
        if (opens === 1) throw new Error("busy");
        return CaptureQueue.open({
          root: q.root,
          vaultId: "vaultid0000000000",
          vaultPath: String(q.db.name).replace(/captures.*$/, "vault"),
          vaultIdAt: () => undefined,
        });
      },
      log: (m) => logged.push(m),
      retryMs: 10,
    });
    checker.add(id);
    await checker.idle();
    await new Promise((r) => setTimeout(r, 50));
    await checker.idle();
    expect(logged).toEqual([`Capture ${id} could not be checked (Error).`]);
    expect(opens).toBe(2);
    const again = CaptureQueue.open({
      root: q.root,
      vaultId: "vaultid0000000000",
      vaultPath: String(q.db.name).replace(/captures.*$/, "vault"),
      vaultIdAt: () => undefined,
    });
    expect(again.get(id)?.state).toBe("ready");
    again.close();
    await checker.stop();
  });
  test("a held checker starts no check until its hold settles (tests' seam)", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    q.close();
    const reopen = () =>
      CaptureQueue.open({
        root: q.root,
        vaultId: "vaultid0000000000",
        vaultPath: String(q.db.name).replace(/captures.*$/, "vault"),
        vaultIdAt: () => undefined,
      });
    let opens = 0;
    let release!: () => void;
    const checker = new CaptureChecker({
      open: () => {
        opens++;
        return reopen();
      },
      hold: new Promise<void>((r) => {
        release = r;
      }),
    });
    checker.add(id);
    let idle = false;
    void checker.idle().then(() => {
      idle = true;
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(opens).toBe(0);
    expect(idle).toBe(false);
    const before = reopen();
    expect(before.get(id)?.state).not.toBe("ready");
    before.close();
    release();
    await checker.idle();
    expect(opens).toBe(1);
    const after = reopen();
    expect(after.get(id)?.state).toBe("ready");
    after.close();
    await checker.stop();
  });

  test("a hold that rejects still lets the checks go", async () => {
    const q = open();
    const { id } = submitCapture(q, { kind: "text", text: "words" }, { route: "terminal" });
    q.close();
    const checker = new CaptureChecker({
      open: () =>
        CaptureQueue.open({
          root: q.root,
          vaultId: "vaultid0000000000",
          vaultPath: String(q.db.name).replace(/captures.*$/, "vault"),
          vaultIdAt: () => undefined,
        }),
      hold: Promise.reject(new Error("let go")),
    });
    checker.add(id);
    await checker.idle();
    const after = CaptureQueue.open({
      root: q.root,
      vaultId: "vaultid0000000000",
      vaultPath: String(q.db.name).replace(/captures.*$/, "vault"),
      vaultIdAt: () => undefined,
    });
    expect(after.get(id)?.state).toBe("ready");
    after.close();
    await checker.stop();
  });
});
