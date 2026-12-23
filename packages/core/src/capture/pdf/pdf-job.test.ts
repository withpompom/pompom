// Reading the vault's PDFs into the store (docs/capture-step4-1b-plan.md, section 3), with the
// reader stubbed to read the words straight from the bytes it is given: one snapshot hashed and
// read, so a PDF replaced while it is read keeps the snapshot's text; a PDF moved, renamed or
// copied read once; a changed one read again; a link refused; a stop keeping nothing; a PDF too
// large not read; two processes on one store never reading one PDF twice; and, with the real
// reader, the job giving way to a capture's PDF in the shared lane.
import { spawn } from "node:child_process";
import {
  closeSync,
  cpSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makePdf, textPdf } from "@pompom/testkit";
import { afterAll, describe, expect, test } from "vitest";
import { MOST_PDF_BYTES, readIntoStore, snapshotPdf } from "./pdf-job.ts";
import { type PdfRead, readPdf } from "./pdf-reader.ts";
import { PdfStore } from "./pdf-store.ts";

const work = mkdtempSync(join(tmpdir(), "pompom-pdf-job-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A "PDF" whose one page's words follow its first line. */
const pdfWith = (words: string) => Buffer.from(`%PDF-1.7\n${words}\n`);

/** A reader that reads the words from the file it is handed, counting its readings. */
function stubReader(during?: (file: string) => void) {
  const calls: string[] = [];
  const options: Parameters<typeof readPdf>[1][] = [];
  const read = async (file: string, o?: Parameters<typeof readPdf>[1]): Promise<PdfRead> => {
    calls.push(file);
    options.push(o);
    during?.(file);
    const words = readFileSync(file, "utf8").split("\n")[1] ?? "";
    return {
      pages: 1,
      title: "",
      check: "Author: test",
      embedded: false,
      xfa: false,
      read: [{ n: 1, lines: [{ text: words, y: 700, size: 10 }], check: "", state: "read" }],
      unreached: [],
    };
  };
  return { read, calls, options };
}

let n = 0;
function setup() {
  const dir = join(work, String(n++));
  const vault = join(dir, "vault");
  mkdirSync(vault, { recursive: true });
  const cache = join(dir, "cache");
  const store = PdfStore.open(cache);
  const tmp = join(dir, "tmp");
  return { dir, vault, cache, store, tmp };
}

describe("Reading the vault's PDFs into the store", () => {
  test("a PDF read once; moved, renamed and copied, never read again; changed, read again", async () => {
    const { vault, store, tmp } = setup();
    const r = stubReader();
    const a = join(vault, "paper.pdf");
    writeFileSync(a, pdfWith("Grasp success rises with chunk length."));
    const first = await readIntoStore(store, a, { tmp, read: r.read });
    expect(first.done).toBe("stored");
    const hash = first.hash ?? "";
    expect(store.pages(hash)).toEqual([{ n: 1, text: "Grasp success rises with chunk length." }]);
    expect(store.checkText(hash)).toContain("Author: test");
    mkdirSync(join(vault, "Papers"));
    renameSync(a, join(vault, "Papers", "renamed.pdf"));
    cpSync(join(vault, "Papers", "renamed.pdf"), join(vault, "copy.pdf"));
    expect(
      (await readIntoStore(store, join(vault, "Papers", "renamed.pdf"), { tmp, read: r.read }))
        .done,
    ).toBe("known");
    expect((await readIntoStore(store, join(vault, "copy.pdf"), { tmp, read: r.read })).done).toBe(
      "known",
    );
    expect(r.calls).toHaveLength(1);
    writeFileSync(join(vault, "copy.pdf"), pdfWith("A second edition."));
    const changed = await readIntoStore(store, join(vault, "copy.pdf"), { tmp, read: r.read });
    expect(changed.done).toBe("stored");
    expect(changed.hash).not.toBe(hash);
    expect(r.calls).toHaveLength(2);
    // A newer reader reads it again; the snapshots are all gone.
    expect(
      (await readIntoStore(store, join(vault, "copy.pdf"), { tmp, read: r.read, reader: 99 })).done,
    ).toBe("stored");
    expect(r.calls).toHaveLength(3);
    for (const f of r.calls) expect(() => readFileSync(f)).toThrow();
    // The store keeps text only: no reading draws the first page's picture.
    for (const o of r.options) expect(o?.picture).toBe(false);
    store.close();
  });

  test("a PDF replaced while it is read keeps the snapshot's text under the snapshot's hash", async () => {
    const { vault, store, tmp } = setup();
    const a = join(vault, "paper.pdf");
    writeFileSync(a, pdfWith("The words that were hashed."));
    // Replaced with other bytes of the same size while the reader runs.
    const r = stubReader(() => writeFileSync(a, pdfWith("The words swapped in later.")));
    const done = await readIntoStore(store, a, { tmp, read: r.read });
    expect(done.done).toBe("stored");
    expect(store.pages(done.hash ?? "")[0]?.text).toBe("The words that were hashed.");
    const snap = await snapshotPdf(a, tmp);
    if (typeof snap === "string") throw new Error(snap);
    expect(snap.hash).not.toBe(done.hash);
    rmSync(snap.file);
    store.close();
  });

  test("a PDF that changes while it is copied is not taken: the snapshot is thrown away", async () => {
    const { vault, tmp } = setup();
    const a = join(vault, "paper.pdf");
    writeFileSync(a, pdfWith("Words before."));
    const snap = await snapshotPdf(a, tmp, () =>
      writeFileSync(a, pdfWith("Words after, a different length.")),
    );
    expect(snap).toBe("changed");
  });

  test("a link swapped in after opening, and swapped back, is never followed by the copy", async () => {
    const { vault, tmp } = setup();
    const a = join(vault, "paper.pdf");
    const words = pdfWith("The paper's own words.");
    writeFileSync(a, words);
    const outside = join(work, `secret-${n}.pdf`);
    writeFileSync(outside, pdfWith("Words from outside the vault"));
    const aside = join(vault, "aside.pdf");
    const snap = await snapshotPdf(
      a,
      tmp,
      // Swapped back before the file is looked at again: same place, size and time.
      () => {
        rmSync(a);
        renameSync(aside, a);
      },
      () => {
        renameSync(a, aside);
        symlinkSync(outside, a);
      },
    );
    if (typeof snap === "string") throw new Error(snap);
    expect(readFileSync(snap.file)).toEqual(words);
    rmSync(snap.file);
  });

  test("a symbolic link is refused, and so is a folder", async () => {
    const { vault, store, tmp } = setup();
    const real = join(work, `outside-${n}.pdf`);
    writeFileSync(real, pdfWith("Outside the vault."));
    symlinkSync(real, join(vault, "link.pdf"));
    mkdirSync(join(vault, "folder.pdf"));
    const r = stubReader();
    expect((await readIntoStore(store, join(vault, "link.pdf"), { tmp, read: r.read })).done).toBe(
      "link",
    );
    expect(
      (await readIntoStore(store, join(vault, "folder.pdf"), { tmp, read: r.read })).done,
    ).toBe("not-a-file");
    expect((await readIntoStore(store, join(vault, "none.pdf"), { tmp, read: r.read })).done).toBe(
      "gone",
    );
    expect(r.calls).toHaveLength(0);
    store.close();
  });

  test("a PDF over 200 MB is not read", async () => {
    const { vault, store, tmp } = setup();
    const big = join(vault, "big.pdf");
    const fd = openSync(big, "w");
    ftruncateSync(fd, MOST_PDF_BYTES + 1);
    closeSync(fd);
    const r = stubReader();
    expect((await readIntoStore(store, big, { tmp, read: r.read })).done).toBe("too-large");
    expect(r.calls).toHaveLength(0);
    store.close();
  });

  test("a stop keeps nothing, and the PDF is read again from the start next time", async () => {
    const { vault, store, tmp } = setup();
    const a = join(vault, "paper.pdf");
    writeFileSync(a, pdfWith("Read twice."));
    const stop = new AbortController();
    const r = stubReader(() => stop.abort());
    const cut = await readIntoStore(store, a, { tmp, read: r.read, signal: stop.signal });
    expect(cut.done).toBe("lost");
    expect(store.get(cut.hash ?? "")).toBeUndefined();
    const again = await readIntoStore(store, a, { tmp, read: stubReader().read });
    expect(again.done).toBe("stored");
    store.close();
  });

  test("the server's job and a CLI run, two processes on one store: only one reads a PDF", async () => {
    const { dir, vault, cache, store, tmp } = setup();
    const a = join(vault, "paper.pdf");
    writeFileSync(a, pdfWith("Read by one process only."));
    const go = join(dir, "go");
    // The other process (as a CLI run) takes the claim and reads, slowly, until told to finish.
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "--conditions=source",
        "--import",
        new URL("../../../../../test/windows-child.ts", import.meta.url).href,
        join(import.meta.dirname, "pdf-job-child.ts"),
        cache,
        a,
        join(dir, "tmp-child"),
        go,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let out = "";
    child.stdout.on("data", (d) => (out += String(d)));
    const ended = new Promise<number | null>((resolve) => child.on("close", resolve));
    try {
      const end = Date.now() + 30_000;
      while (!out.includes("reading")) {
        if (Date.now() > end) throw new Error(`the other process did not start reading: ${out}`);
        await new Promise((r) => setTimeout(r, 20));
      }
      // This process (as the server's job) finds the PDF being read elsewhere, and reads nothing.
      const r = stubReader();
      const here = await readIntoStore(store, a, { tmp, read: r.read });
      expect(here.done).toBe("elsewhere");
      expect(r.calls).toHaveLength(0);
      writeFileSync(go, "");
      expect(await ended).toBe(0);
      expect(out).toContain('{"done":"stored"}');
      // Once the other process has stored it, it is known here, still never read here.
      const after = await readIntoStore(store, a, { tmp, read: r.read });
      expect(after.done).toBe("known");
      expect(r.calls).toHaveLength(0);
      expect(store.pages(after.hash ?? "")[0]?.text).toBe("Read by one process only.");
    } finally {
      writeFileSync(go, "");
      child.kill();
    }
    store.close();
  }, 60_000);
});

describe("The job and captures share one reader lane", () => {
  test("the job's long PDF gives way to a capture's PDF after the page it is on", async () => {
    const { vault, store, tmp } = setup();
    const long = join(vault, "long.pdf");
    // Each page's words its own, so none is taken for a running head and left out.
    const WORDS = ["heron", "lynx", "otter", "badger", "marten", "plover"];
    writeFileSync(
      long,
      makePdf({
        pages: Array.from({ length: 60 }, (_, i) => ({
          lines: [`Section ${i + 1}: the ${WORDS[i % 6]} notes, part ${Math.floor(i / 6) + 1}.`],
        })),
      }),
    );
    const short = join(vault, "capture.pdf");
    writeFileSync(short, textPdf(1));
    const events: string[] = [];
    let captured: Promise<PdfRead> | undefined;
    // The job's reading is the real reader, watched page by page; on its third page a capture's
    // PDF arrives and is read as the checker reads it.
    const job = readIntoStore(store, long, {
      tmp,
      read: (file, o) =>
        readPdf(file, {
          ...o,
          onPage: (page, of) => {
            o?.onPage?.(page, of);
            events.push(`job ${page}`);
            if (page === 3 && !captured)
              captured = readPdf(short, {
                picture: false,
                onPage: (p) => events.push(`capture ${p}`),
              });
          },
        }),
    });
    const done = await job;
    expect(done.done).toBe("stored");
    expect(store.pages(done.hash ?? "")).toHaveLength(60);
    await captured;
    const at = events.indexOf("capture 1");
    expect(at).toBeGreaterThan(events.indexOf("job 3"));
    // Within a page or two of arriving, never after the job's 60.
    expect(at - events.indexOf("job 3")).toBeLessThanOrEqual(3);
    store.close();
  }, 120_000);
});
