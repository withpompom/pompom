// The PDF reader through its real processes (docs/capture-step4-plan.md, part A and section 5):
// the hand-written fixtures read by pdf-text.ts and drawn by pdf-picture.ts under their flags, the
// guard and, on macOS, the sandbox; and a PDF capture checked end to end.
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  bombPdf,
  busyAllowance,
  handPdfs,
  makePdf,
  paperPdf,
  Random,
  textPdf,
} from "@pompom/testkit";
import { afterAll, describe, expect, test } from "vitest";
import { CaptureChecker, checkCapture } from "../check.ts";
import { pdfPictureFile, pdfTextFile } from "../check-worker.ts";
import { showCapture } from "../lifecycle.ts";
import { CaptureQueue } from "../queue.ts";
import { submitCapture } from "../submit.ts";
import { notReadWords, pdfOutcome } from "./pdf-capture.ts";
import {
  cpuFor,
  drawPage,
  Lane,
  launch,
  pngShape,
  readPdf,
  sandboxProfile,
  withCpuLimit,
} from "./pdf-reader.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-pdf-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A key of a shape the private check knows. */
const TOKEN = ["AKIA", "QWERTYUIOPASDFGH"].join("");
const CARD = "4111 1111 1111 1111";
const fixtures = handPdfs(TOKEN);

const fileOf = (name: string, bytes: Buffer) => {
  const file = join(work, `${name}.pdf`);
  writeFileSync(file, bytes);
  return file;
};
const read = (name: keyof typeof fixtures, o: Parameters<typeof readPdf>[1] = {}) =>
  readPdf(fileOf(name, fixtures[name] as Buffer), { picture: false, ...o });

describe("Reading a PDF in its own process", () => {
  test("the guard is given to Node as a file address, which Windows needs for an absolute path", () => {
    for (const script of ["pdf-text", "pdf-picture"] as const) {
      const how = launch(script, [], "/tmp/x.pdf");
      const all = [how.command, ...how.args];
      const guard = all[all.indexOf("--import") + 1] ?? "";
      expect(guard.startsWith("file:")).toBe(true);
      expect(guard.endsWith(".ts") || guard.endsWith(".js")).toBe(true);
    }
  });

  // The server is an Interactive agent now; its PDF processes go to the background band themselves
  // (docs/heavy-work-priority-plan.md), sandbox and time limit unchanged around them.
  test.runIf(process.platform === "darwin")(
    "on a Mac the PDF processes start in the background band, inside the time limit, around the sandbox",
    () => {
      const how = launch("pdf-text", [], "/tmp/x.pdf");
      const all = [how.command, ...how.args];
      const tp = all.indexOf("/usr/sbin/taskpolicy");
      expect(tp).toBeGreaterThan(all.indexOf('ulimit -t "$0" || exit 1; exec "$@"'));
      expect(all[tp + 1]).toBe("-b");
      expect(all[tp + 2]).toBe("/usr/bin/sandbox-exec");
    },
  );

  test("text, page by page, with its title and page count", async () => {
    const r = await read("text");
    expect(r.failed).toBeUndefined();
    expect(r.pages).toBe(2);
    expect(r.title).toBe("Grasp success");
    expect(r.read.map((p) => p.state)).toEqual(["read", "read"]);
    expect(r.read[0]?.lines.map((l) => l.text)).toEqual([
      "Page 1 says the robot held the cup for 3 seconds before it let go.",
      "A second line of plain words.",
    ]);
    expect(r.unreached).toEqual([]);
  }, 30_000);

  test("Chinese and mixed lines read back as written, and drawn in a font not in the PDF (the rendering set's paper)", async () => {
    const r = await readPdf(fileOf("paper", paperPdf()), { picture: true });
    expect(r.pages).toBe(24);
    expect(r.read.every((p) => p.state === "read")).toBe(true);
    const one = r.read[0]?.lines.map((l) => l.text).join("\n") ?? "";
    expect(one).toContain("我们研究动作分块");
    expect(one).toContain("41 of 50 trials (82%)");
    // Drawn, though its font is not in the PDF: pdf.js's own canvases come from the canvas given.
    expect(r.picture?.width).toBe(1440);
  }, 60_000);

  test("its first page drawn, a PNG judged by its structure", async () => {
    const r = await read("text", { picture: true });
    expect(r.picture?.width).toBe(1440);
    expect(r.picture?.height).toBe(Math.floor((792 * 1440) / 612));
    expect(r.picture && pngShape(r.picture.png)).toEqual({
      width: r.picture?.width,
      height: r.picture?.height,
    });
  }, 30_000);

  test("a later page drawn at 200 dpi for Pompom Read; a page not there, or stopped, draws nothing (capture step 5)", async () => {
    const file = fileOf("three", textPdf(3));
    const two = await drawPage(file, 2);
    // A letter page, 8.5 by 11 inches, at 200 dots an inch.
    expect(two?.width).toBe(1700);
    expect(two?.height).toBe(2200);
    expect(two && pngShape(two.png)).toEqual({ width: 1700, height: 2200 });
    expect(await drawPage(file, 4)).toBeUndefined();
    expect(await drawPage(file, 0)).toBeUndefined();
    const stop = new AbortController();
    stop.abort();
    expect(await drawPage(file, 1, { signal: stop.signal })).toBeUndefined();
  }, 60_000);

  test.each([
    "form",
    "comment",
    "outline",
    "metadata",
    "alt-text",
    "page-label",
    "embedded",
    "javascript",
    "choices",
    "page-script",
    "attached-comment",
  ] as const)(
    "text hidden in %s reaches the check",
    async (name) => {
      const r = await read(name);
      const o = pdfOutcome(r, `${name}.pdf`);
      expect(o.check).toContain(TOKEN);
      // Never in the note's text.
      expect(o.pages.map((p) => p.text).join("\n")).not.toContain(TOKEN);
    },
    30_000,
  );

  test("embedded files and an XFA form make it not read in full", async () => {
    expect((await read("embedded")).embedded).toBe(true);
    expect((await read("xfa")).xfa).toBe(true);
  }, 30_000);

  test("locked with a password: not read; an owner password only: read", async () => {
    expect((await read("locked")).failed).toBe("locked");
    const owner = await read("owner-only");
    expect(owner.failed).toBeUndefined();
    expect(owner.read[0]?.lines[0]?.text).toContain("Page 1 says");
  }, 30_000);

  test("scanned, a receipt, text as outlines: scanned; hidden letters: garbled; blank: read", async () => {
    expect((await read("scanned")).read.map((p) => p.state)).toEqual(["scanned", "read"]);
    expect((await read("receipt")).read.map((p) => p.state)).toEqual(["scanned"]);
    expect((await read("outlines")).read.map((p) => p.state)).toEqual(["scanned"]);
    expect((await read("hidden")).read.map((p) => p.state)).toEqual(["garbled"]);
    expect((await read("blank")).read.map((p) => p.state)).toEqual(["read"]);
  }, 60_000);

  test("truncated, malformed and lying files never throw", async () => {
    for (const name of ["truncated", "malformed", "lying-count"] as const) {
      const r = await read(name);
      const o = pdfOutcome(r, `${name}.pdf`);
      if (name === "malformed") expect(r.failed).toBe("unreadable");
      // A count that lies is not believed: pdf.js counts the pages there are, and the one page
      // there is is read (it never claims pages that are not there).
      if (name === "lying-count") {
        expect(r.pages).toBe(1);
        expect(o.pages.map((p) => p.state)).toEqual(["read"]);
      }
    }
  }, 90_000);

  test("a part pdf.js would leave out (a broken picture or form) makes the page not read", async () => {
    // Read leniently, the page's words come back without what the broken part holds, and the
    // page would count as read in full.
    for (const raw of ["/Fm9 Do", "q 1 0 0 1 0 0 cm /Im9 Do Q"]) {
      const r = await readPdf(
        fileOf("broken-part", makePdf({ pages: [{ lines: ["Visible words."], raw }] })),
        {
          picture: false,
        },
      );
      expect(r.read.find((p) => p.n === 1)?.state).toBe("failed");
      expect(pdfOutcome(r, "broken-part.pdf").full).toBe(false);
    }
  }, 60_000);

  test("a page without words whose picture is past the size limit is not read, never an empty page read", async () => {
    const r = await readPdf(fileOf("huge-scan", makePdf({ pages: [{ huge: true }] })), {
      picture: false,
    });
    expect(r.read.find((p) => p.n === 1)?.state).toBe("failed");
    expect(pdfOutcome(r, "huge-scan.pdf").full).toBe(false);
  }, 60_000);

  test("words in a font missing from the page are read, and more links than are taken make the page not read", async () => {
    const missingFont = await readPdf(
      fileOf(
        "missing-font",
        makePdf({
          pages: [{ lines: ["Visible words."], raw: "BT /F7 12 Tf 72 500 Td (Hidden) Tj ET" }],
        }),
      ),
      { picture: false },
    );
    expect(missingFont.read[0]?.lines.map((l) => l.text)).toContain("Hidden");
    const links = Array.from(
      { length: 201 },
      (_, i) =>
        `<< /Type /Annot /Subtype /Link /Rect [72 600 300 620] /A << /S /URI /URI (https://example.test/${i}) >> >>`,
    ).join(" ");
    const many = await readPdf(
      fileOf(
        "many-links",
        makePdf({ pages: [{ lines: ["Links."], extra: `/Annots [${links}]` }] }),
      ),
      { picture: false },
    );
    expect(many.read[0]?.state).toBe("failed");
  }, 60_000);

  test("a file attached to a comment is a file not read, as one attached to the PDF", async () => {
    const o = pdfOutcome(await read("attached-comment"), "attached-comment.pdf");
    expect(o.full).toBe(false);
    expect(o.facts.notRead).toContainEqual({ why: "embedded" });
  }, 30_000);

  test("a read stopped before it starts starts no process and reads nothing", async () => {
    const stop = new AbortController();
    stop.abort();
    const r = await readPdf(fileOf("stopped-early", textPdf(3)), {
      picture: true,
      signal: stop.signal,
    });
    expect(r.read).toEqual([]);
    expect(r.picture).toBeUndefined();
  }, 30_000);

  test("text past a limit is never dropped quietly: the page, or the PDF, is not read whole", async () => {
    // A key on the 5,001st line of a page: that page is not read, and the PDF is not read in full.
    // Tiny text, so every line is on the page (pdf.js gives no text from below its edge).
    const lines = Array.from({ length: 5_001 }, (_, i) => `Line ${i + 1}`);
    lines[5_000] = `The key ${TOKEN}`;
    const dense = await readPdf(fileOf("dense", makePdf({ pages: [{ lines, size: 0.1 }] })), {
      picture: false,
    });
    expect(dense.read.map((p) => p.state)).toEqual(["failed"]);
    expect(pdfOutcome(dense, "dense.pdf").full).toBe(false);
    // More of the document's own text than is read (here a title past its size): not read whole.
    const long = await readPdf(
      fileOf(
        "long-info",
        makePdf({ pages: [{ lines: ["Short."] }], info: { Subject: "x".repeat(400_001) } }),
      ),
      { picture: false },
    );
    const o = pdfOutcome(long, "long-info.pdf");
    expect(o.full).toBe(false);
    expect(notReadWords(o.facts)).toContain("It holds more text than Pompom reads");
  }, 60_000);

  test("past the PDF's time: the pages read are kept, the rest not read in time", async () => {
    // Its time is measured here, not guessed: twice what a one-page PDF takes is enough for the
    // first page and far too little for 5,000 on any computer, however busy.
    // The quicker of two readings: the first of a run also loads the reader, which once gave a
    // budget long enough for all the pages.
    let onePage = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 2; i++) {
      const started = Date.now();
      await readPdf(fileOf("short", textPdf(1)), { picture: false });
      onePage = Math.min(onePage, Date.now() - started);
    }
    // On a busy runner twice that once ran out before the file had opened, so no page count and
    // nothing read (the cloud Mac twice, 19 November 2026): the budget doubles, at most twice,
    // until a page is read. 5,000 pages keep even eight times a one-page read short of them all
    // (500 took about three times as long as one page on the Mac); a whole read is never timed
    // here, which made the file a whole 500-page read longer and a later test wait (Stream C,
    // 20 November 2026).
    const file = fileOf("long", textPdf(5000));
    // All 5,000 may be read here (500 is the reader's own cap), so only the time stops it.
    const within = (times: number) =>
      readPdf(file, { picture: false, limits: { pdfMs: times * onePage, pages: 5000 } });
    let r = await within(2);
    for (const times of [4, 8]) {
      if (r.read.some((p) => p.state === "read")) break;
      r = await within(times);
    }
    expect(r.pages).toBe(5000);
    const o = pdfOutcome(r, "long.pdf");
    expect(o.full).toBe(false);
    expect(r.read.filter((p) => p.state === "read").length).toBeGreaterThan(0);
    expect(notReadWords(o.facts).some((w) => w.endsWith("not read in time"))).toBe(true);
  }, 60_000);

  test("past 1 GB, or here past 300 MB, the reader is ended and the page not read", async () => {
    const file = fileOf("bomb", await bombPdf({ mb: 1024 }));
    const started = Date.now();
    const r = await readPdf(file, { picture: false, limits: { rssBytes: 300 * 1024 * 1024 } });
    expect(Date.now() - started).toBeLessThan(60_000);
    // Ended as it opened (unreadable), or with page 1 said not read: never quietly missing.
    expect(r.failed === "unreadable" || r.read.find((p) => p.n === 1)?.state === "failed").toBe(
      true,
    );
    expect(pdfChildren()).toBe(0);
  }, 90_000);

  test("stopped: ended at once, nothing left running", async () => {
    const stop = new AbortController();
    const going = readPdf(fileOf("stop", textPdf(200)), { picture: false, signal: stop.signal });
    setTimeout(() => stop.abort(), 300);
    const started = Date.now();
    const r = await going;
    expect(Date.now() - started).toBeLessThan(5_000 * busyAllowance());
    expect(r.read.length).toBeLessThan(200);
    expect(pdfChildren()).toBe(0);
  }, 30_000);

  test("a first page too slow for its own turn is still drawn, once read with the rest", async () => {
    // A first page given 1 ms misses its turn; it is read with the others, and drawn after.
    const r = await readPdf(fileOf("slow-first", textPdf(3)), {
      picture: true,
      limits: { firstPageMs: 1 },
    });
    expect(r.read.find((p) => p.n === 1)?.state).toBe("read");
    expect(r.picture?.width).toBeGreaterThan(0);
  }, 60_000);

  test("processor time: three times a process's own time, and a few seconds", () => {
    expect(cpuFor(10_000)).toBe(35);
    expect(cpuFor(0)).toBe(5);
  });
});

describe("A PDF capture checked", () => {
  const queue = () => {
    const dir = mkdtempSync(join(work, "q-"));
    return CaptureQueue.open({
      root: join(dir, "captures", "vaultid0000000000"),
      vaultId: "vaultid0000000000",
      vaultPath: join(dir, "vault"),
      vaultIdAt: () => undefined,
    });
  };
  const submit = (q: CaptureQueue, name: string, bytes: Buffer) =>
    submitCapture(q, { kind: "file", name, data: bytes.toString("base64") }, { route: "terminal" })
      .id;

  test("read in full: clear, named by its title, its pages and picture published", async () => {
    const q = queue();
    const id = submit(q, "paper.pdf", fixtures.text as Buffer);
    await checkCapture(q, id);
    const row = q.get(id);
    expect(row?.privacy).toBe("clear");
    expect(row?.title).toBe("Grasp success");
    const result = join(q.root, id, String(row?.result_dir));
    expect(readFileSync(join(result, "text.txt"), "utf8")).toContain("Page 2 says");
    expect(existsSync(join(result, pdfTextFile("file")))).toBe(true);
    expect(existsSync(join(result, pdfPictureFile("file")))).toBe(true);
    const shown = showCapture(q, id);
    expect(shown.pages).toBe(2);
    expect(shown.picture?.width).toBe(1440);
    expect(shown.words).toBe(true);
    expect(shown.text).toContain("Page 1 says");
    expect(shown.text).not.toContain("%PDF");
    expect(shown.notRead).toEqual([]);
    q.close();
  }, 60_000);

  test("a link whose address can hold a key makes it private; a plain one does not", async () => {
    const linked = (uri: string) =>
      makePdf({
        pages: [
          {
            lines: ["The report is linked below."],
            extra: `/Annots [<< /Type /Annot /Subtype /Link /Rect [72 600 300 620] /A << /S /URI /URI (${uri}) >> >>]`,
          },
        ],
      });
    const q = queue();
    const keyed = submit(q, "keyed.pdf", linked("https://example.test/report?access=bluebird"));
    await checkCapture(q, keyed);
    expect(q.get(keyed)?.privacy).toBe("private");
    expect(JSON.parse(String(q.get(keyed)?.reasons))).toContain("link-key");
    const plain = submit(q, "plain.pdf", linked("https://example.test/about"));
    await checkCapture(q, plain);
    expect(q.get(plain)?.privacy).toBe("clear");
  }, 60_000);

  test("a card number in a form field makes it private", async () => {
    const q = queue();
    const id = submit(q, "form.pdf", handPdfs(CARD).form as Buffer);
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("private");
    expect(JSON.parse(String(q.get(id)?.reasons))).toEqual(["card"]);
    q.close();
  }, 60_000);

  test("a scanned page: not fully read, with its reason in words", async () => {
    const q = queue();
    const id = submit(q, "Scan 12.pdf", fixtures.scanned as Buffer);
    await checkCapture(q, id);
    expect(q.get(id)?.privacy).toBe("unread");
    expect(JSON.parse(String(q.get(id)?.reasons))).toEqual(["unread:file"]);
    const shown = showCapture(q, id);
    expect(shown.notRead).toEqual(["Page 1 is scanned and not read yet"]);
    // What was read is still shown: page 2.
    expect(shown.text).toContain("Page 2 says");
    q.close();
  }, 60_000);
});

/** Whether a process is still there. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
};
const until = async (ok: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return ok();
};

describe("Nothing left running when the checker is killed outright", () => {
  test.skipIf(process.platform === "win32")(
    "a PDF process spinning in a loop is ended by the system once its processor time is spent",
    async () => {
      const how = withCpuLimit({ command: process.execPath, args: ["-e", "for (;;) {}"] }, 1);
      const started = Date.now();
      const child = spawn(how.command, how.args, { stdio: "ignore", env: {} });
      const ended = await new Promise<NodeJS.Signals | null>((resolve) =>
        child.on("exit", (_code, signal) => resolve(signal)),
      );
      expect(["SIGXCPU", "SIGKILL"]).toContain(ended);
      expect(Date.now() - started).toBeLessThan(10_000);
    },
    15_000,
  );

  test("a PDF process past its memory ends itself, measured from inside (as on Windows)", async () => {
    // A file address: Windows refuses an absolute path for --import.
    const guard = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "guard.ts")).href;
    // Native memory (a Buffer outside the heap), as a decoded picture or the canvas would hold.
    const code = await new Promise<number | null>((resolve) => {
      const p = spawn(
        process.execPath,
        [
          "--import",
          guard,
          "-e",
          "const b = Buffer.alloc(300 * 1024 * 1024, 1); setInterval(() => b[0]++, 50);",
        ],
        { stdio: "ignore", env: { POMPOM_PDF_RSS: String(150 * 1024 * 1024) } },
      );
      const t = setTimeout(() => p.kill("SIGKILL"), 10_000);
      p.on("exit", (c) => {
        clearTimeout(t);
        resolve(c);
      });
    });
    expect(code).toBe(3);
  }, 15_000);

  test("an idle PDF process ends itself when its checker goes", async () => {
    // A file address: Windows refuses an absolute path for --import.
    const guard = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "guard.ts")).href;
    // A stand-in checker: starts a PDF process under the guard, says its number, and waits.
    const checker = spawn(
      process.execPath,
      [
        "-e",
        `const c = require("node:child_process").spawn(process.execPath, ["--import", ${JSON.stringify(guard)}, "-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
         console.log(c.pid); setInterval(() => {}, 1000);`,
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const pid = await new Promise<number>((resolve) =>
      checker.stdout?.once("data", (d: Buffer) => resolve(Number(d.toString().trim()))),
    );
    expect(pid).toBeGreaterThan(0);
    // Still running while its checker is there.
    await new Promise((r) => setTimeout(r, 1_500));
    expect(alive(pid)).toBe(true);
    checker.kill("SIGKILL");
    expect(await until(() => !alive(pid), 5_000)).toBe(true);
  }, 15_000);
});

describe("The macOS sandbox for real", () => {
  test.runIf(process.platform === "darwin")(
    "reads only the system's files and the places given, never a file elsewhere",
    () => {
      const allowed = realpathSync(mkdtempSync(join(work, "sandbox-")));
      writeFileSync(join(allowed, "ok.txt"), "ok");
      const profile = sandboxProfile([allowed, dirname(process.execPath)]);
      const tryRead = (file: string) =>
        execFileSync(
          "/usr/bin/sandbox-exec",
          [
            "-p",
            profile,
            process.execPath,
            "-e",
            `try { require("node:fs").readFileSync(${JSON.stringify(file)}); console.log("read"); } catch { console.log("refused"); }`,
          ],
          { encoding: "utf8", env: {} },
        ).split("\n");
      expect(tryRead(join(allowed, "ok.txt"))[0]).toBe("read");
      // Outside the folders people keep files in, and still refused (a vault under /etc, /opt).
      expect(tryRead("/etc/hosts")[0]).toBe("refused");
    },
    30_000,
  );
});

describe("A hostile script under the PDF processes' own flags and guard", () => {
  test("cannot fetch, load the network or a process, read another file, write, or make code from strings", async () => {
    const server = createServer((c) => c.end());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const allowed = realpathSync(mkdtempSync(join(work, "hostile-")));
    const outside = realpathSync(mkdtempSync(join(work, "outside-")));
    mkdirSync(join(allowed, "w"));
    writeFileSync(join(outside, "secret.txt"), "not yours");
    const script = join(allowed, "hostile.mjs");
    writeFileSync(
      script,
      `const out = {};
const tryit = async (k, f) => { try { await f(); out[k] = "allowed"; } catch { out[k] = "refused"; } };
await tryit("fetch", () => fetch("http://127.0.0.1:${port}/"));
await tryit("import net", () => import("node:net"));
await tryit("import child_process", () => import("node:child_process"));
await tryit("import vm", () => import("node:vm"));
await tryit("connect", () => new Promise((ok, no) => {
  const s = process.getBuiltinModule("node:net").connect(${port}, "127.0.0.1");
  s.on("connect", () => { s.destroy(); ok(); });
  s.on("error", no);
  setTimeout(() => no(new Error("no answer")), 3000);
}));
await tryit("read another file", () => process.getBuiltinModule("node:fs").readFileSync(${JSON.stringify(join(outside, "secret.txt"))}));
await tryit("write", () => process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(join(allowed, "w", "x.txt"))}, "x"));
await tryit("start a process", () => process.getBuiltinModule("node:child_process").execFileSync("/bin/echo"));
await tryit("new Function", () => new Function("return 1")());
await tryit("eval", () => eval("1"));
process.stdout.write(JSON.stringify(out));
`,
    );
    // The text reader's own launch, its script swapped for this one (allowed to be read as its PDF).
    const how = launch("pdf-text", [], allowed);
    const at = how.args.findIndex((a) => /pdf-text\.(ts|js)$/.test(a));
    expect(at).toBeGreaterThan(0);
    const args = [...how.args];
    args[at] = script;
    const child = spawn(how.command, args, { stdio: ["ignore", "pipe", "pipe"], env: {} });
    let text = "";
    child.stdout?.on("data", (d: Buffer) => (text += d.toString()));
    await new Promise((r) => child.on("close", r));
    server.close();
    const out = JSON.parse(text) as Record<string, string>;
    expect(out).toMatchObject({
      fetch: "refused",
      "import net": "refused",
      "import child_process": "refused",
      "import vm": "refused",
      "read another file": "refused",
      write: "refused",
      "start a process": "refused",
      "new Function": "refused",
      eval: "refused",
    });
    expect(existsSync(join(allowed, "w", "x.txt"))).toBe(false);
    // Node's permissions do not close the network; on macOS the system's sandbox does.
    if (process.platform === "darwin") expect(out.connect).toBe("refused");
  }, 30_000);

  test("the text reader never loads the canvas: no native code, and the canvas's folders not readable", () => {
    const how = launch("pdf-text", [], "/tmp/x.pdf");
    const joined = how.args.join("\n");
    expect(how.args).not.toContain("--allow-addons");
    expect(joined).not.toMatch(/napi-rs/);
    const picture = launch("pdf-picture", [], "/tmp/x.pdf");
    expect(picture.args).toContain("--allow-addons");
    expect(picture.args.join("\n")).toMatch(/napi-rs/);
  });
});

/**
 * How many PDF processes this process has running now. pgrep runs in the C locale: in a UTF-8 one,
 * any process on the machine whose command line is not valid UTF-8 makes it fail ("illegal byte
 * sequence", exit 3), which this count used to read as none running (the burst of ten failing on the development Mac with "expected 0 to be 1", 3 December 2026). Only "no match" (exit 1) counts as none.
 */
function pdfChildren(): number {
  if (process.platform === "win32") return 0;
  try {
    return execFileSync("/usr/bin/pgrep", ["-P", String(process.pid), "-f", "pdf-(text|picture)"], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    })
      .split("\n")
      .filter(Boolean).length;
  } catch (e) {
    if ((e as { status?: number }).status === 1) return 0;
    throw e;
  }
}

describe("One PDF at a time, every first page first", () => {
  test("a burst of ten: never two read at once, every first page before any second, each soon after the one before", async () => {
    // What one short read takes here now, from the reader's start to its answer.
    const warm = Date.now();
    await readPdf(fileOf("burst-start", textPdf(1)), { picture: false });
    const readerStart = Date.now() - warm;
    const files = Array.from({ length: 10 }, (_, i) => fileOf(`burst-${i}`, textPdf(4)));
    const events: { pdf: number; page: number; at: number }[] = [];
    let most = 0;
    let probeFailed: unknown;
    const watch = setInterval(() => {
      try {
        most = Math.max(most, pdfChildren());
      } catch (e) {
        probeFailed ??= e;
      }
    }, 25);
    // Each first page within 2 seconds of the one before (the first of staging) on a quiet Mac,
    // and a one-page read's time on top, measured just before: each first page is a reader
    // started, and the first few starts are slow on a busy Mac (the cloud Mac 2.9 to 4.9 s
    // against about 2.5 s in four runs on 19 and 20 November, one on a branch with no PDF change;
    // this Mac 3.8, 4.9, 4.2 s, then 0.6 to 1.6 s, against 4.1 s, with a one-page read 1.9 s).
    const limit = 2_000 * busyAllowance() + readerStart;
    // A first page's own turn (from the document's frame to page 1's; the reader's start before
    // it has its own openMs) is as long as that here. With the reader's 2 seconds, a first page
    // slowed past its turn by a loaded Mac is read later with its PDF's other pages, as designed
    // (its own test: "a first page too slow for its own turn"), which this order check would
    // read as a lane fault (the whole unit stage on 3 December 2026: every page read, one first
    // page after other PDFs' second pages).
    const started = Date.now();
    const reads = await Promise.all(
      files.map((f, pdf) =>
        readPdf(f, {
          picture: false,
          limits: { firstPageMs: limit },
          onPage: (page) => events.push({ pdf, page, at: Date.now() }),
        }),
      ),
    );
    clearInterval(watch);
    if (probeFailed) throw probeFailed; // the count itself broke: never read as none running
    const states = reads.map((r, pdf) => ({
      pdf: files[pdf],
      failed: r.failed,
      pages: r.pages,
      read: r.read.map(({ n, state }) => ({ page: n, state })),
      unreached: r.unreached,
    }));
    expect(
      reads.every((r) => r.read.length === 4 && r.read.every((p) => p.state === "read")),
      JSON.stringify(states, null, 2),
    ).toBe(true);
    if (process.platform !== "win32") expect(most).toBe(1);
    const firsts = events.filter((e) => e.page === 1);
    expect(firsts).toHaveLength(10);
    const lastFirst = events.lastIndexOf(firsts.at(-1) as (typeof events)[number]);
    const firstLater = events.findIndex((e) => e.page > 1);
    // On failure: the order, and each PDF's pages, so a first page read late after its own run
    // ended another way (a crash, memory, frames) can be told from a fault in the lane.
    expect(
      lastFirst,
      JSON.stringify({ order: events.map(({ pdf, page }) => [pdf, page]), states }),
    ).toBeLessThan(firstLater);
    // A first page held behind another PDF's later pages is still caught by the order above.
    let before = started;
    for (const [i, e] of firsts.entries()) {
      expect(e.at - before, `first page ${i + 1} of 10`).toBeLessThan(limit);
      before = e.at;
    }
  }, 120_000);

  test("through the server's checker: a capture behind long ones is checked first, its workers not held", async () => {
    const dir = mkdtempSync(join(work, "checker-"));
    // Opened for each check, as the server's checker does (it closes each when done).
    const open = () =>
      CaptureQueue.open({
        root: join(dir, "captures", "vaultid0000000000"),
        vaultId: "vaultid0000000000",
        vaultPath: join(dir, "vault"),
        vaultIdAt: () => undefined,
      });
    const q = open();
    const submitOne = (name: string, bytes: Buffer) =>
      submitCapture(
        q,
        { kind: "file", name, data: bytes.toString("base64") },
        { route: "terminal" },
      ).id;
    const longs = [1, 2, 3].map((i) => submitOne(`long-${i}.pdf`, textPdf(200)));
    const short = submitOne("short.pdf", textPdf(1));
    const doneAt = new Map<string, number>();
    const checker = new CaptureChecker({
      open,
      most: 2,
      onChecked: (id) => doneAt.set(id, Date.now()),
    });
    checker.add(...longs, short);
    await checker.idle();
    await checker.stop();
    expect(doneAt.size).toBe(4);
    // Two workers, three long PDFs ahead: the short one was still checked before any of them.
    const shortAt = doneAt.get(short) as number;
    for (const id of longs) expect(shortAt).toBeLessThan(doneAt.get(id) as number);
    q.close();
  }, 120_000);

  test("a first page waiting: a PDF being read gives way after the page it is on", async () => {
    const long = fileOf("lane-long", textPdf(60));
    const short = fileOf("lane-short", textPdf(1));
    const events: string[] = [];
    let shortDone = false;
    const longRead = readPdf(long, {
      picture: false,
      onPage: (page) => {
        events.push(`long ${page}`);
        // Once the long one is on its later pages, a new PDF arrives.
        if (page === 3 && !shortDone) {
          shortDone = true;
          void readPdf(short, {
            picture: false,
            onPage: (p) => events.push(`short ${p}`),
          });
        }
      },
    });
    const r = await longRead;
    expect(r.read).toHaveLength(60);
    const at = events.indexOf("short 1");
    expect(at).toBeGreaterThan(events.indexOf("long 3"));
    // The short PDF's first page came within a page or two of arriving, not after the long one's 60.
    expect(at - events.indexOf("long 3")).toBeLessThanOrEqual(3);
  }, 120_000);
});

describe("Frames through the real pipe", () => {
  test("a page's frame past its limit is refused, that page not read, and reading goes on after it", async () => {
    const file = fileOf(
      "big-frame",
      makePdf({
        pages: [
          { lines: ["Short one."] },
          { lines: Array.from({ length: 60 }, (_, i) => `Line ${i} ${"y".repeat(50)}`), size: 6 },
          { lines: ["Short three."] },
        ],
      }),
    );
    const r = await readPdf(file, { picture: false, limits: { frameBytes: 1_500 } });
    expect(r.failed).toBeUndefined();
    expect(r.read.map((p) => [p.n, p.state])).toEqual([
      [1, "read"],
      [2, "failed"],
      [3, "read"],
    ]);
    expect(pdfOutcome(r, "big-frame.pdf").full).toBe(false);
  }, 60_000);
});

describe("Random mutations of the fixtures", () => {
  // Seeded, so a failure can be run again: POMPOM_PDF_FUZZ_SEED and POMPOM_PDF_FUZZ_RUNS.
  const seed = Number(process.env.POMPOM_PDF_FUZZ_SEED ?? 20261105);
  const runs = Number(process.env.POMPOM_PDF_FUZZ_RUNS ?? 200);

  test(
    `${runs} mutated PDFs (seed ${seed}): each answered within its limits, never thrown`,
    async () => {
      const rnd = new Random(seed);
      const bases = Object.values(fixtures).filter((b): b is Buffer => Buffer.isBuffer(b));
      const limits = { pageMs: 1_000, openMs: 1_000, pdfMs: 5_000, firstPageMs: 1_000 };
      // A PDF's time, its restarts' starts and the lane: well past 5 seconds only if a limit failed.
      const most = (5_000 + 4 * 1_500) * busyAllowance();
      for (let i = 0; i < runs; i++) {
        const base = bases[rnd.int(0, bases.length - 1)] as Buffer;
        const b = Buffer.from(base);
        const how = rnd.int(0, 3);
        if (how === 0)
          for (let k = rnd.int(1, 20); k > 0; k--) b[rnd.int(0, b.length - 1)] = rnd.int(0, 255);
        const bytes =
          how === 1
            ? b.subarray(0, rnd.int(0, b.length))
            : how === 2
              ? Buffer.concat([
                  b.subarray(0, rnd.int(0, b.length)),
                  b.subarray(rnd.int(0, b.length)),
                ])
              : how === 3
                ? Buffer.concat([b, b.subarray(rnd.int(0, b.length - 1))])
                : b;
        const file = fileOf(`fuzz-${i}`, bytes);
        const started = Date.now();
        const r = await readPdf(file, { picture: rnd.chance(0.1), limits });
        const took = Date.now() - started;
        expect(took, `run ${i} (seed ${seed}) took ${took} ms`).toBeLessThan(most);
        expect(Array.isArray(r.read)).toBe(true);
        expect(() => pdfOutcome(r, `fuzz-${i}.pdf`)).not.toThrow();
        rmSync(file, { force: true });
      }
    },
    Math.max(900_000, runs * 5_000),
  );
});

describe("Past the page limit", () => {
  test("pages past the limit are never read, and said so (here 5 of 8; 500 in Pompom)", async () => {
    const r = await readPdf(fileOf("past-limit", textPdf(8)), {
      picture: false,
      limits: { pages: 5 },
    });
    expect(r.pages).toBe(8);
    expect(r.read.map((p) => p.n)).toEqual([1, 2, 3, 4, 5]);
    expect(r.unreached).toEqual([6, 7, 8]);
    expect(pdfOutcome(r, "past-limit.pdf").full).toBe(false);
  }, 60_000);
});

describe("The reader's lane", () => {
  test("a job stopped while it waits gives up its place at once, starting nothing", async () => {
    const lane = new Lane();
    let free = () => {};
    const held = lane.run(false, () => new Promise<void>((r) => (free = r)));
    const stop = new AbortController();
    let ran = 0;
    const waiting = lane.run(false, async () => ++ran, stop.signal);
    await Promise.resolve();
    expect(ran).toBe(0);
    stop.abort();
    // Codex recheck of part D: before, it waited until the lane was free, however long.
    await expect(waiting).resolves.toBe(1);
    // The lane is still the first job's: a third waits for it, not for the stopped one.
    let third = 0;
    const after = lane.run(false, async () => ++third);
    await Promise.resolve();
    expect(third).toBe(0);
    free();
    await held;
    await expect(after).resolves.toBe(1);
  });
});
