// A PDF's words in search (docs/capture-step4-1b-plan.md, section 4, build step 2): one hit per PDF
// at its best page, its passage the sentence around the match; Chinese on a page; a note whose
// title matches above every PDF; no double hit for a page a kept note holds; and for a restricted
// audience, private PDFs left out before matching, so they change no hit, count, order or score,
// with the set in SQL checked against attachmentPrivacy path by path over generated vaults.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test, vi } from "vitest";
import { pdfJobStep } from "../capture/pdf/pdf-job.ts";
import type { PdfRead } from "../capture/pdf/pdf-reader.ts";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import { Context } from "../commands/context.ts";
import { search as searchCommand } from "../commands/search-command.ts";
import { Scope } from "../privacy/scope.ts";
import { Vault } from "../vault/vault.ts";
import { search } from "./search.ts";
import { SearchIndex } from "./store.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("./file-type.ts", async (original) => ({
  ...(await original<typeof import("./file-type.ts")>()),
  staysHere: () => false,
}));

const work = mkdtempSync(join(tmpdir(), "pompom-pdf-search-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** A "PDF" whose pages are its lines after the first; `page(n, words)` puts words on page n. */
const pdfOf = (
  pages: Record<number, string>,
  count = Math.max(...Object.keys(pages).map(Number)),
) =>
  Buffer.from(
    `%PDF-1.7\n${Array.from({ length: count }, (_, i) => pages[i + 1] ?? `Filler page ${i + 1} of plain text.`).join("\n")}\n`,
  );

/** How many times the stubbed reader has read a PDF. */
let readings = 0;

/** The reader stubbed: each line after the first is a page. */
async function read(file: string): Promise<PdfRead> {
  readings += 1;
  const lines = readFileSync(file, "utf8").split("\n").slice(1, -1);
  return {
    pages: lines.length,
    title: "",
    check: "",
    embedded: false,
    xfa: false,
    read: lines.map((text, i) => ({
      n: i + 1,
      lines: [{ text, y: 700, size: 10 }],
      check: "",
      state: "read" as const,
    })),
    unreached: [],
  };
}

let n = 0;
async function vaultWith(files: Record<string, string | Buffer>) {
  const dir = join(work, String(n++));
  const root = join(dir, "vault");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "pompom.yaml"), "version: 1\nprivate_tags: [secret]\n");
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  const cache = join(dir, "cache");
  const index = new SearchIndex(new Vault(root), cache);
  index.sync();
  const store = PdfStore.open(cache);
  const drain = async () => {
    const skip = new Set<string>();
    // Kept between steps: a PDF refused (too large) is not taken again.
    const refused = new Map<string, string>();
    while (
      await pdfJobStep({
        index,
        store,
        vaultRoot: root,
        tmp: join(dir, "tmp"),
        read,
        skip,
        refused,
      })
    );
  };
  await drain();
  const put = (path: string, body: string | Buffer) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  };
  return { root, index, store, drain, put };
}

const NOW = Date.UTC(2026, 10, 6);
const pdfHits = (index: SearchIndex, q: string, publicOnly = false) =>
  search(index, q, { pdfs: true, now: NOW, ...(publicOnly ? { publicOnly: true } : {}) }).filter(
    (r) => r.kind === "pdf",
  );

describe("A PDF's words in search", () => {
  test("a word on page 420 is found as the PDF's hit at that page, with its sentence and a count", async () => {
    const t = await vaultWith({
      "Papers/Grasp success.pdf": pdfOf(
        {
          3: "Chunk length matters. Grasp success rises with longer chunks here. Then more words.",
          420: "The appendix says it plainly. Grasp success on page four hundred twenty. End.",
        },
        420,
      ),
    });
    const hits = pdfHits(t.index, "grasp success");
    expect(hits).toHaveLength(1);
    const h = hits[0];
    expect(h?.title).toBe("Grasp success");
    expect(h?.folder).toBe("Papers");
    expect(h?.why).toBe("pdf");
    expect(h?.matches).toBe(2);
    expect([3, 420]).toContain(h?.page);
    // Its passage is one sentence, the match highlighted in it.
    const passage = h?.passage.text ?? "";
    expect(passage.startsWith("Grasp success")).toBe(true);
    expect(passage.endsWith(".")).toBe(true);
    const [s, e] = h?.passage.highlights[0] ?? [0, 0];
    expect(passage.slice(s, e).toLowerCase()).toBe("grasp");
    // A word only on page 420.
    const deep = pdfHits(t.index, "appendix");
    expect(deep.map((r) => [r.path, r.page])).toEqual([["Papers/Grasp success.pdf", 420]]);
    // Without asking, no caller gets a PDF hit.
    expect(search(t.index, "appendix", { now: NOW })).toEqual([]);
  });

  test("Chinese and mixed words on a page", async () => {
    const t = await vaultWith({
      "论文.pdf": pdfOf({ 1: "前言。", 2: "机器人的抓取成功率提高了。PyTorch训练很快。" }),
    });
    expect(pdfHits(t.index, "抓取成功率").map((r) => r.page)).toEqual([2]);
    expect(pdfHits(t.index, "PyTorch 训练").map((r) => r.page)).toEqual([2]);
    expect(pdfHits(t.index, '"成功率提高"').map((r) => r.page)).toEqual([2]);
  });

  test("a note whose title matches stays above every PDF hit", async () => {
    const t = await vaultWith({
      "Heron.md": "# Heron\n\nA short note.\n",
      "Birds.pdf": pdfOf({ 1: "Heron heron heron heron heron heron, the heron again." }),
    });
    const all = search(t.index, "heron", { pdfs: true, now: NOW });
    expect(all.map((r) => r.kind ?? "note")).toEqual(["note", "pdf"]);
  });

  test("no double hit: a page a kept note holds is the note's, a page it does not is the PDF's", async () => {
    const t = await vaultWith({
      "Paper.pdf": pdfOf({ 2: "Ocelot on the second page.", 9: "Margay on the ninth page." }, 9),
      "Paper.md":
        "# Paper\n\n![[Paper.pdf]]\n\n### Page 2\n\nOcelot on the second page.\n\n> Pages 3 to 9 are not in this note.\n",
    });
    const ocelot = search(t.index, "ocelot", { pdfs: true, now: NOW });
    expect(ocelot.map((r) => [r.kind ?? "note", r.path])).toEqual([["note", "Paper.md"]]);
    const margay = search(t.index, "margay", { pdfs: true, now: NOW });
    expect(margay.map((r) => [r.kind ?? "note", r.path, r.page])).toEqual([
      ["pdf", "Paper.pdf", 9],
    ]);
  });
});

// SQLite's contentless_delete removes a row from matching and from its per-row sizes, but not from
// the table's totals that bm25 reads (found here, 6 November 2026: three rows left, seven counted),
// so scores after deletes are not a fresh index's. Matching is: that is what this checks. The
// totals' drift touches only the ranking on the user's own screens (a restricted audience's PDF hits use
// no bm25); the 1b plan, choice 21, says how it is mended.
test("removed, moved and copied again: the PDF tables match as a fresh index's do", async () => {
  const scores = (index: SearchIndex) =>
    index.db
      .prepare(
        `select p.path, p.n from pdf_fts join pdf_pages p on p.id = pdf_fts.rowid
         where pdf_fts match 'kestrel' order by p.path, p.n`,
      )
      .all();
  const final = {
    "Birds/a.pdf": pdfOf({ 1: "Kestrel over the field, a kestrel hovering.", 2: "Kestrel." }),
    "c.pdf": pdfOf({ 1: "One kestrel, and many other words about the weather today." }),
  };
  const t = await vaultWith({
    "a.pdf": final["Birds/a.pdf"],
    "b.pdf": pdfOf({ 1: "Kestrel kestrel kestrel kestrel in a PDF that goes." }),
  });
  // b removed; a moved; c copied in, removed and copied in again.
  rmSync(join(t.root, "b.pdf"));
  t.put("Birds/a.pdf", final["Birds/a.pdf"]);
  rmSync(join(t.root, "a.pdf"));
  t.put("c.pdf", final["c.pdf"]);
  t.index.sync();
  await t.drain();
  rmSync(join(t.root, "c.pdf"));
  t.index.sync();
  t.put("c.pdf", final["c.pdf"]);
  t.index.sync();
  await t.drain();
  const fresh = await vaultWith(final);
  expect(scores(t.index)).toHaveLength(3);
  expect(scores(t.index)).toEqual(scores(fresh.index));
  expect(t.index.db.prepare("select count(*) c from pdf_fts_docsize").get()).toEqual({ c: 3 });
});

describe("A restricted audience's PDF hits", () => {
  test("a private PDF's sentinel is found on the user's own screen and by no restricted search", async () => {
    const t = await vaultWith({
      "Private/Scan.pdf": pdfOf({ 420: "The sentinel quokkazebra lives here." }, 420),
      "Linked.pdf": pdfOf({ 1: "Another quokkazebra on a PDF a private note links." }),
      "Diary.md": "Today. #secret\n\n![[Linked.pdf]]\n",
    });
    const own = pdfHits(t.index, "quokkazebra");
    expect(own.map((r) => [r.path, r.private]).sort()).toEqual([
      ["Linked.pdf", true],
      ["Private/Scan.pdf", true],
    ]);
    expect(pdfHits(t.index, "quokkazebra", true)).toEqual([]);
    // A public note linking it too: now it is public.
    t.put("Open.md", "Open words.\n\n[[Linked.pdf]]\n");
    t.index.sync();
    expect(pdfHits(t.index, "quokkazebra", true).map((r) => [r.path, r.private])).toEqual([
      ["Linked.pdf", false],
    ]);
    // Made private by a private tag on that note: gone at once.
    t.put("Open.md", "Open words. #secret\n\n[[Linked.pdf]]\n");
    t.index.sync();
    expect(pdfHits(t.index, "quokkazebra", true)).toEqual([]);
  });

  test("a private PDF with a perfect match leaves a public search's hits, order and scores unchanged", async () => {
    const files = {
      "A.pdf": pdfOf({ 1: "Lemur facts. A lemur page.", 2: "More lemur." }),
      "B.pdf": pdfOf({ 1: "One lemur." }),
      "Note.md": "A lemur note.\n",
    };
    const plain = await vaultWith(files);
    const withPrivate = await vaultWith({
      ...files,
      "Private/Lemurs.pdf": pdfOf({ 1: "Lemur lemur lemur lemur lemur.", 2: "Lemur." }),
      "Secret.pdf": pdfOf({ 1: "Lemur lemur lemur, in a PDF only a private note links." }),
      "Hidden.md": "#secret\n\n![[Secret.pdf]]\n",
    });
    const strip = (rs: ReturnType<typeof search>) =>
      rs.map((r) => ({ path: r.path, score: r.score, matches: r.matches, page: r.page }));
    expect(
      strip(search(withPrivate.index, "lemur", { pdfs: true, publicOnly: true, now: NOW })),
    ).toEqual(strip(search(plain.index, "lemur", { pdfs: true, publicOnly: true, now: NOW })));
  });

  test("the SQL set is attachmentPrivacy's rule, path by path, over generated vaults", async () => {
    // mulberry32: every bit of it random, unlike a plain LCG's low bits.
    let seed = 20261106;
    const rnd = (k: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) % k;
    };
    // Each way a PDF can be in or out, seen at least once over the rounds.
    const seen = { in: 0, out: 0, heldPdf: 0, incomplete: 0, unreferenced: 0 };
    for (let round = 0; round < 60; round++) {
      const files: Record<string, string | Buffer> = {};
      const pdfs = Array.from({ length: 8 }, (_, i) =>
        rnd(4) === 0 ? `Private/p${i}.pdf` : rnd(3) === 0 ? `Sub/p${i}.pdf` : `p${i}.pdf`,
      );
      for (const p of pdfs) files[p] = pdfOf({ 1: "Words." });
      for (let k = 0; k < 6; k++) {
        const links = pdfs.filter(() => rnd(3) === 0).map((p) => `![[${p}]]`);
        const kind = rnd(4);
        const path = kind === 0 ? `Private/n${k}.md` : `n${k}.md`;
        files[path] =
          kind === 1
            ? `Note. #secret\n\n${links.join("\n")}\n`
            : kind === 2
              ? `---\ntags: [secret\n---\n${links.join("\n")}\n`
              : `Note.\n\n${links.join("\n")}\n`;
      }
      const t = await vaultWith(files);
      const db = t.index.db;
      // Held and failed rows, and an incomplete index, set as the index would mark them.
      const notes = (db.prepare("select path from notes").all() as { path: string }[]).map(
        (r) => r.path,
      );
      for (const p of [...notes, ...pdfs])
        if (rnd(8) === 0) db.prepare("insert or ignore into held(path) values (?)").run(p);
      for (const p of notes)
        if (rnd(10) === 0) db.prepare("insert or ignore into failed(path) values (?)").run(p);
      if (rnd(3) === 0) db.prepare("update meta set v = '0' where k = 'complete'").run();
      const set = t.index.publicPdfPaths();
      const held = new Set(
        (db.prepare("select path from held").all() as { path: string }[]).map((r) => r.path),
      );
      for (const p of pdfs) {
        expect([p, set.has(p)]).toEqual([p, t.index.attachmentPrivacy(p) === "public"]);
        seen[set.has(p) ? "in" : "out"]++;
        if (held.has(p) && !p.startsWith("Private/")) seen.heldPdf++;
        const refs = db.prepare("select 1 from links where dest = ?").get(p);
        if (!refs && !p.startsWith("Private/")) {
          seen.unreferenced++;
          if (!t.index.complete()) seen.incomplete++;
        }
      }
      t.store.close();
      t.index.close();
    }
    for (const [k, v] of Object.entries(seen)) expect([k, v > 3]).toEqual([k, true]);
    // 60 generated vaults, each indexed afresh: about 4 s alone (this Mac and the cloud Mac, 23 November
    // 2026), 52 to 60 s inside the cloud Mac's whole unit stage, where it timed out on about half the
    // runs. No speed budget of Pompom's is timed here, so the time allowed only has to cover a busy
    // machine (the flaky-test rule).
  }, 180_000);
});

describe("Scope's search with PDFs: each PDF hit checked against the vault before it is answered", () => {
  const scoped = (t: { index: SearchIndex; root: string }, q: string) =>
    new Scope(t.index, new Vault(t.root))
      .search(q, { limit: 20, now: NOW, pdfs: true })
      .filter((r) => r.kind === "pdf")
      .map((r) => r.path);

  test("a public PDF is answered; its referring note made private on disk, not yet indexed, it is not", async () => {
    const t = await vaultWith({
      "Talk.pdf": pdfOf({ 1: "Wombatfern on the slide." }),
      "Open.md": "Open words.\n\n![[Talk.pdf]]\n",
    });
    expect(scoped(t, "wombatfern")).toEqual(["Talk.pdf"]);
    // Private on disk; the index has not seen it.
    writeFileSync(join(t.root, "Open.md"), "Open words. #secret\n\n![[Talk.pdf]]\n");
    expect(t.index.attachmentPrivacy("Talk.pdf")).toBe("public");
    expect(scoped(t, "wombatfern")).toEqual([]);
    // And the index was brought up to date by the check.
    expect(t.index.attachmentPrivacy("Talk.pdf")).toBe("private");
  });

  test("a referring note whose link was removed on disk: the PDF is judged afresh", async () => {
    const t = await vaultWith({
      "Talk.pdf": pdfOf({ 1: "Wombatfern on the slide." }),
      "Open.md": "Open words.\n\n![[Talk.pdf]]\n",
      "Diary.md": "Mine. #secret\n\n![[Talk.pdf]]\n",
    });
    expect(scoped(t, "wombatfern")).toEqual(["Talk.pdf"]);
    writeFileSync(join(t.root, "Open.md"), "Open words, the link gone.\n");
    expect(scoped(t, "wombatfern")).toEqual([]);
  });

  test("a PDF swapped for other bytes between indexing and answering is left out", async () => {
    const t = await vaultWith({
      "Talk.pdf": pdfOf({ 1: "Wombatfern on the slide." }),
      "Open.md": "Open words.\n\n![[Talk.pdf]]\n",
    });
    writeFileSync(join(t.root, "Talk.pdf"), pdfOf({ 1: "Other words entirely, and longer too." }));
    expect(scoped(t, "wombatfern")).toEqual([]);
  });
});

describe("More of step 2's cases", () => {
  test("after the index is rebuilt a PDF hit is missing, never wrong, until the job finds its text again without reading it", async () => {
    const t = await vaultWith({
      "Talk.pdf": pdfOf({ 1: "Capybaraquill on the first slide." }),
      "Open.md": "Open words.\n\n![[Talk.pdf]]\n",
    });
    expect(pdfHits(t.index, "capybaraquill").map((r) => r.path)).toEqual(["Talk.pdf"]);
    // The index deleted and made again; the store kept.
    t.index.close();
    rmSync(join(t.index.cacheDir, "index.db"), { force: true });
    rmSync(join(t.index.cacheDir, "index.db-wal"), { force: true });
    rmSync(join(t.index.cacheDir, "index.db-shm"), { force: true });
    const index = new SearchIndex(new Vault(t.root), t.index.cacheDir);
    index.sync();
    expect(pdfHits(index, "capybaraquill")).toEqual([]);
    expect(pdfHits(index, "capybaraquill", true)).toEqual([]);
    const before = readings;
    const skip = new Set<string>();
    // Kept between steps: a PDF refused (too large) is not taken again.
    const refused = new Map<string, string>();
    while (
      await pdfJobStep({
        index,
        store: t.store,
        vaultRoot: t.root,
        tmp: join(t.root, "..", "tmp"),
        read,
        skip,
        refused,
      })
    );
    expect(readings).toBe(before);
    expect(pdfHits(index, "capybaraquill", true).map((r) => r.path)).toEqual(["Talk.pdf"]);
    index.close();
  });

  test("the same bytes at a public and a private path: a restricted search sees the public one only", async () => {
    const bytes = pdfOf({ 2: "Narwhalbloom appears on page two." }, 3);
    const before = readings;
    const t = await vaultWith({
      "Talks/Open.pdf": bytes,
      "Private/Copy.pdf": bytes,
      "Mine.pdf": bytes,
      "Diary.md": "Mine. #secret\n\n![[Mine.pdf]]\n",
    });
    expect(
      pdfHits(t.index, "narwhalbloom")
        .map((r) => r.path)
        .sort(),
    ).toEqual(["Mine.pdf", "Private/Copy.pdf", "Talks/Open.pdf"]);
    expect(pdfHits(t.index, "narwhalbloom", true).map((r) => r.path)).toEqual(["Talks/Open.pdf"]);
    // Read once, though at three paths.
    expect(readings - before).toBe(1);
  });

  test("an unreferenced PDF is public; a private note linking it, or a note that fails to index, takes it out", async () => {
    const t = await vaultWith({ "Loose.pdf": pdfOf({ 1: "Okapimarsh in a loose PDF." }) });
    expect(pdfHits(t.index, "okapimarsh", true).map((r) => r.path)).toEqual(["Loose.pdf"]);
    t.put("Diary.md", "Mine. #secret\n\n![[Loose.pdf]]\n");
    t.index.sync();
    expect(pdfHits(t.index, "okapimarsh", true)).toEqual([]);
    expect(t.index.attachmentPrivacy("Loose.pdf")).toBe("private");
    // The private note gone; a note that failed to index: its links may be missing, so the
    // loose PDF's privacy is unknown and it is left out.
    rmSync(join(t.root, "Diary.md"));
    t.index.sync();
    expect(pdfHits(t.index, "okapimarsh", true).map((r) => r.path)).toEqual(["Loose.pdf"]);
    t.index.db.prepare("insert into failed(path) values (?)").run("Broken.md");
    expect(t.index.attachmentPrivacy("Loose.pdf")).toBe("unknown");
    expect(pdfHits(t.index, "okapimarsh", true)).toEqual([]);
  });

  test("a PDF dropped into a note's text is searchable once the job has read it", async () => {
    const t = await vaultWith({ "Notes.md": "# Notes\n\nNothing yet.\n" });
    t.put("Slides/Deck.pdf", pdfOf({ 5: "Quetzalfrond on slide five." }, 6));
    t.put("Notes.md", "# Notes\n\nThe deck:\n\n![[Slides/Deck.pdf]]\n");
    t.index.sync();
    expect(pdfHits(t.index, "quetzalfrond")).toEqual([]);
    await t.drain();
    expect(pdfHits(t.index, "quetzalfrond", true).map((r) => [r.path, r.page])).toEqual([
      ["Slides/Deck.pdf", 5],
    ]);
  });
});

describe("Which screens get PDF hits (build step 5)", () => {
  test("the bar and search page ask for them; a screen that picks a note never gets one; the terminal always", async () => {
    const t = await vaultWith({
      "Papers/Grasp.pdf": pdfOf({ 3: "The okapi gripper held." }),
      "Note.md": "# Note\n\nNothing here.\n",
    });
    const hits = async (client: "browser" | "cli", input: Record<string, unknown>) => {
      const ctx = new Context({ vault: t.root, cacheDir: join(t.root, "..", "cache"), client });
      try {
        const out = await searchCommand.run(
          ctx,
          searchCommand.input.parse({ query: "okapi", ...input }) as never,
        );
        return (out as { results: { kind?: string; page?: number }[] }).results
          .filter((r) => r.kind === "pdf")
          .map((r) => r.page);
      } finally {
        ctx.close();
      }
    };
    expect(await hits("browser", {})).toEqual([]);
    expect(await hits("browser", { pdfs: true })).toEqual([3]);
    expect(await hits("cli", {})).toEqual([3]);
  });
});
