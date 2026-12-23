// Ask's PDF passages (docs/capture-step4-1b-plan.md, section 8): a public PDF's page is found,
// sent labelled as from outside and untrusted, cited, and its source names the page; a private PDF's
// words are never sent; a PDF made private, replaced or changed after the answer withholds it before
// it is shown or saved; a stale index holds; a follow-up carries a PDF's page and closes when the
// PDF is private; the command's output and a saved answer name the page in plain words.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { pdfJobStep } from "../capture/pdf/pdf-job.ts";
import type { PdfRead } from "../capture/pdf/pdf-reader.ts";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import { askCommand } from "../commands/ask-commands.ts";
import { pdfPassage, pdfPassageHash, pdfPassageShown, pdfUnits } from "../privacy/boundary.ts";
import { QuoteFingerprints } from "../privacy/quotes.ts";
import { sentenceAround } from "../search/search.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import type { ThreadOwner } from "../write/ask-threads.ts";
import { VaultWriter } from "../write/writer.ts";
import { AskChanged, type AskSource, answerCheck, answerMarkdown, saveAnswer } from "./ask.ts";
import { askInThread, ThreadClosed } from "./ask-thread.ts";
import { type ModelTransport, useTicket } from "./call.ts";

// Its searches on this thread: the worker's own copy of the switch below is not set the other way.
vi.mock("../search/search-thread.ts", async (original) => ({
  ...(await original<typeof import("../search/search-thread.ts")>()),
  warmSearchThread: () => {},
  searchOffThread: async () => undefined,
}));

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));

const KEY = ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-");
const VAULT_ID = "a5kpdfc1t0k2zzzz";
let dir: string;
let root: string;
let writer: VaultWriter;
let index: SearchIndex;
let fp: QuoteFingerprints;
const keys = { get: async () => KEY };
const owner = (): ThreadOwner => ({ vault: root, client: "browser" });

const put = (p: string, body: string | Buffer) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), body);
};

/** A "PDF" whose pages are its lines after the first. */
const pdfOf = (pages: Record<number, string>, count: number) =>
  Buffer.from(
    `%PDF-1.7\n${Array.from({ length: count }, (_, i) => pages[i + 1] ?? `Filler page ${i + 1} of plain text.`).join("\n")}\n`,
  );

/** The reader stubbed: each line after the first is a page. */
async function read(file: string): Promise<PdfRead> {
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

/** Bring the index up to date, read every PDF into the store, and update the quotation check. */
async function readPdfs() {
  index.sync();
  const store = PdfStore.open(index.cacheDir);
  const skip = new Set<string>();
  const refused = new Map<string, string>();
  while (
    await pdfJobStep({ index, store, vaultRoot: root, tmp: join(dir, "tmp"), read, skip, refused })
  );
  store.close();
  index.sync();
  await fp.update({ vault: new Vault(root), index, records: writer.records });
}

/** The PDF's text in the store replaced under the same bytes, as a newer reader's reading is. */
async function rereadPage(n: number, text: string) {
  const { hash } = index.db
    .prepare("select hash from files where path = 'Papers/Grasp.pdf'")
    .get() as { hash: string };
  const store = PdfStore.open(index.cacheDir);
  const old = store.get(hash);
  store.put(hash, (old?.reader ?? 1) + 1, {
    pages: 420,
    text: [{ n, text }],
    check: text,
    notRead: [],
  });
  store.close();
  await fp.update({ vault: new Vault(root), index, records: writer.records });
}

const GRASP = "The appendix says it plainly. Grasp success doubles with longer chunks.";

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pompom-ask-pdf-"));
  root = join(dir, "vault");
  mkdirSync(root);
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  put("Papers/Grasp.pdf", pdfOf({ 420: GRASP }, 420));
  put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]].\n");
  // Private by its folder, and by the only note that refers to it.
  put("Private/Scan.pdf", pdfOf({ 2: "Grasp success ZEBRAFINCH results from the clinic." }, 3));
  put("Papers/Med.pdf", pdfOf({ 1: "Grasp success QUOKKADOSE notes." }, 2));
  put("Health.md", "# Health\n\nSee [[Papers/Med.pdf]]. #secret\n");
  writer = new VaultWriter(new Vault(root), join(dir, "cache"));
  index = new SearchIndex(new Vault(root), join(dir, "cache"));
  const store = new Map<string, string>();
  fp = await QuoteFingerprints.open({
    vault: new Vault(root),
    vaultId: VAULT_ID,
    cacheDir: join(dir, "cache"),
    keychain: {
      get: async (a) => store.get(a) ?? null,
      set: async (a, v) => void store.set(a, String(v)),
    },
  });
  await readPdfs();
});

afterEach(() => {
  fp.close();
  index.close();
  writer.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A fake model: phrases for searches, a chosen answer for the answer call; records both. */
function model(answer: string | ((bytes: string) => string), phrases = "grasp success") {
  const seen: { purpose: string; bytes: string }[] = [];
  const t: ModelTransport = {
    async send({ purpose, bytes, ticket }) {
      if (!useTicket(ticket)) throw new Error("no ticket");
      const b = bytes.toString("utf8");
      seen.push({ purpose, bytes: b });
      const text =
        purpose === "ask.searches" ? phrases : typeof answer === "string" ? answer : answer(b);
      return { text, tokensIn: 10, tokensOut: 5, stop: "finished" };
    },
  };
  return { seen, t };
}

const run = (t: ModelTransport, question = "What raises grasp success?", thread?: string) =>
  askInThread({
    threads: writer.records.threads,
    owner: owner(),
    ...(thread ? { thread } : {}),
    question,
    vault: new Vault(root),
    index,
    keychain: keys,
    transport: t,
    records: writer.records,
  });

type Sent = { text: string; from: string; untrusted?: boolean };
const passages = (bytes: string) => (JSON.parse(bytes) as { passages?: Sent[] }).passages ?? [];

describe("Ask finds a PDF's page", () => {
  test("a public PDF's page is sent labelled untrusted, cited, and its source names the page", async () => {
    const { seen, t } = model("It doubles with longer chunks [1].");
    const a = await run(t);
    const sent = passages(seen[1]?.bytes ?? "{}");
    const pdf = sent.find((p) => p.text.includes("Grasp success doubles"));
    expect(pdf?.text).toBe(`Grasp › in the PDF, page 420\n\n${GRASP}`);
    expect(pdf?.from).toBe("outside");
    expect(pdf?.untrusted).toBe(true);
    // Neither private PDF: one in the Private folder, one referred to only by a private note.
    expect(seen[1]?.bytes).not.toMatch(/ZEBRAFINCH|QUOKKADOSE/);
    expect(a.removed).toBe(0);
    const n = sent.indexOf(pdf as Sent) + 1;
    expect(a.segments).toContainEqual({ cite: n });
    const src = a.sources.find((s) => s.n === n);
    expect(src).toMatchObject({ path: "Papers/Grasp.pdf", kind: "pdf", page: 420, title: "Grasp" });
  });

  test("a private PDF's matching page changes nothing Ask sends", async () => {
    const first = model("It doubles [1].");
    await run(first.t);
    // The private PDF now matches the question far better: the request is the same.
    put(
      "Private/Scan.pdf",
      pdfOf({ 2: "Grasp success grasp success grasp success ZEBRAFINCH." }, 3),
    );
    await readPdfs();
    const second = model("It doubles [1].");
    await run(second.t);
    expect(second.seen[1]?.bytes).toBe(first.seen[1]?.bytes);
  });

  test("a note referring to the PDF made private on disk, not yet indexed, holds the question", async () => {
    put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. #secret\n");
    const { seen, t } = model("It doubles [1].");
    await expect(run(t)).rejects.toThrow(/catching up/);
    expect(seen.some((s) => s.purpose === "ask.answer")).toBe(false);
  });

  test("the PDF replaced after the answer is written withholds it before it is shown", async () => {
    const { t } = model(() => {
      put("Papers/Grasp.pdf", pdfOf({ 420: "Replaced words entirely here." }, 420));
      return "It doubles [1].";
    });
    await expect(run(t)).rejects.toBeInstanceOf(AskChanged);
  });

  test("the PDF made private after the answer withholds saving it and the terminal's check", async () => {
    // Searched for words only the PDF holds: the note that refers to it is not itself a passage.
    const { seen, t } = model("It doubles [1].", "appendix");
    const a = await run(t);
    const sentPdf = a.sources.find((x) => x.kind === "pdf");
    expect(sentPdf?.page).toBe(420);
    put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. #secret\n");
    index.sync();
    // The PDF's own check, apart from the note that refers to it (also a passage here).
    const { hash } = index.db
      .prepare("select hash from files where path = 'Papers/Grasp.pdf'")
      .get() as { hash: string };
    const at = {
      path: "Papers/Grasp.pdf",
      hash,
      page: 420,
      para: pdfPassageHash(GRASP),
    };
    expect(pdfPassageShown(new Vault(root), index, at)).toBe(false);
    const check = answerCheck(new Vault(root), index, a.id);
    expect(check).toThrow(AskChanged);
    expect(() => saveAnswer({ id: a.id, vault: new Vault(root), index, writer })).toThrow(
      AskChanged,
    );
  });

  test("its page read again with other words (a newer reader) withholds saving", async () => {
    const { t } = model("It doubles [1].", "appendix");
    const a = await run(t);
    await rereadPage(420, "The appendix, read again, now says something else.");
    expect(() => saveAnswer({ id: a.id, vault: new Vault(root), index, writer })).toThrow(
      AskChanged,
    );
  });

  test("its page gone from the store (a reader upgrade reading it again) withholds saving", async () => {
    const { t } = model("It doubles [1].");
    const a = await run(t);
    const hash = index.db
      .prepare("select hash from files where path = 'Papers/Grasp.pdf'")
      .get() as { hash: string };
    const store = PdfStore.open(index.cacheDir);
    store.drop([hash.hash]);
    store.close();
    expect(() => saveAnswer({ id: a.id, vault: new Vault(root), index, writer })).toThrow(
      AskChanged,
    );
  });

  test("a saved answer links the PDF and says its page in plain words", async () => {
    const { t } = model("It doubles [1].");
    const a = await run(t);
    const n = a.sources.find((s) => s.kind === "pdf")?.n;
    const { path } = saveAnswer({ id: a.id, vault: new Vault(root), index, writer });
    const text = readFileSync(join(root, path), "utf8");
    expect(text).toContain(`- [${n}] [[Papers/Grasp.pdf]], page 420`);
    expect(text).toContain("[[Papers/Grasp.pdf]]");
  });

  test("at most three pages of one PDF, and half the passages from PDFs", async () => {
    const pages: Record<number, string> = {};
    for (let p = 1; p <= 6; p++) pages[p] = `Grasp success chapter ${p} of the long report.`;
    put("Papers/Long.pdf", pdfOf(pages, 6));
    for (let i = 1; i <= 6; i++)
      put(`Papers/Short ${i}.pdf`, pdfOf({ 1: `Grasp success in short paper ${i}.` }, 1));
    put(
      "Reading.md",
      `# Reading\n\n${["Grasp", "Long", ...[1, 2, 3, 4, 5, 6].map((i) => `Short ${i}`)].map((n) => `[[Papers/${n}.pdf]]`).join(" ")}\n`,
    );
    await readPdfs();
    const { seen, t } = model("It doubles [1].", "grasp success\nchapter\nshort paper");
    await run(t);
    const sent = passages(seen[1]?.bytes ?? "{}");
    const fromPdfs = sent.filter((p) => / › in the PDF, page \d+\n/.test(p.text));
    expect(fromPdfs.length).toBeLessThanOrEqual(6);
    expect(fromPdfs.filter((p) => p.text.startsWith("Long ›")).length).toBeLessThanOrEqual(3);
    expect(fromPdfs.length).toBeGreaterThan(3);
  });
});

describe("a follow-up", () => {
  test("carries the PDF's page, and closes when the PDF is made private", async () => {
    const { seen, t } = model("It doubles [1].");
    const first = await run(t);
    const second = await run(t, "Why does it double?", first.thread as string);
    expect(second.thread).toBe(first.thread);
    // The cited page is carried (or found afresh) into the follow-up's answer call.
    expect(
      passages(seen[3]?.bytes ?? "{}").some((p) => p.text.includes("Grasp success doubles")),
    ).toBe(true);
    put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. #secret\n");
    index.sync();
    await expect(run(t, "And then?", first.thread as string)).rejects.toBeInstanceOf(ThreadClosed);
  });
});

describe("a follow-up that finds nothing afresh", () => {
  test("carries two cited pages of one PDF, each read again as the PDF's, each with its own number", async () => {
    put(
      "Papers/Grasp.pdf",
      pdfOf({ 7: "Grasp success rose with the wider gripper.", 420: GRASP }, 420),
    );
    await readPdfs();
    const first = model((bytes) => {
      const sent = passages(bytes);
      const nums = sent
        .map((p, i) => (p.text.startsWith("Grasp › in the PDF") ? i + 1 : 0))
        .filter((n) => n > 0);
      return `Two reasons ${nums.map((n) => `[${n}]`).join(" ")}.`;
      // One hit per PDF for each search, at its best page: one search for each page.
    }, "wider gripper\nappendix");
    const a = await run(first.t);
    expect(
      a.sources
        .filter((s) => s.kind === "pdf")
        .map((s) => s.page)
        .sort((x, y) => (x ?? 0) - (y ?? 0)),
    ).toEqual([7, 420]);
    // The follow-up's own searches find nothing: only what is carried can be sent.
    const second = model("Carried [1] [2].", "nothing matches this zzqqx");
    const b = await run(second.t, "Say more?", a.thread as string);
    const sent = passages(second.seen[1]?.bytes ?? "{}");
    const pdfTexts = sent.filter((p) => p.text.startsWith("Grasp › in the PDF")).map((p) => p.text);
    expect(pdfTexts).toEqual(
      expect.arrayContaining([
        "Grasp › in the PDF, page 7\n\nGrasp success rose with the wider gripper.",
        `Grasp › in the PDF, page 420\n\n${GRASP}`,
      ]),
    );
    expect(pdfTexts).toHaveLength(2);
    expect(
      b.sources
        .filter((s) => s.kind === "pdf")
        .map((s) => s.page)
        .sort((x, y) => (x ?? 0) - (y ?? 0)),
    ).toEqual([7, 420]);
  });

  test("a carried page whose text a newer reader changed is not carried", async () => {
    const first = model("It doubles [1].", "appendix");
    const a = await run(first.t);
    await rereadPage(420, "The appendix, read again, now says something else.");
    // A note found afresh, so the follow-up runs; the page must not come with it.
    put("Other.md", "# Other\n\nThe zzqqx gripper note.\n");
    index.sync();
    const second = model("Carried [1].", "zzqqx");
    await run(second.t, "Say more?", a.thread as string);
    const sent = passages(second.seen[1]?.bytes ?? "{}");
    expect(sent.some((p) => p.text.includes("zzqqx gripper"))).toBe(true);
    expect(sent.some((p) => p.text.startsWith("Grasp › in the PDF"))).toBe(false);
  });

  test("a PDF whose bytes changed closes the thread, as a changed note does", async () => {
    const first = model("It doubles [1].", "appendix");
    const a = await run(first.t);
    put("Papers/Grasp.pdf", pdfOf({ 420: "Other words on the appendix page now." }, 420));
    await readPdfs();
    const second = model("Carried [1].", "appendix");
    await expect(run(second.t, "Say more?", a.thread as string)).rejects.toBeInstanceOf(
      ThreadClosed,
    );
    expect(second.seen).toEqual([]);
  });
});

describe("what is shown of a PDF source", () => {
  const src: AskSource = {
    n: 1,
    path: "Papers/a]]b|c.pdf",
    title: "a]]b|c",
    headingPath: [],
    pos: 3,
    status: "verified",
    kind: "pdf",
    page: 3,
  };

  test("a hostile file name writes no link, only plain text", () => {
    const { body, list } = answerMarkdown([{ text: "Yes " }, { cite: 1 }], [src]);
    expect(`${body}\n${list}`).not.toMatch(/\[\[[^\]]*\|/);
    expect(list).toContain("page 3");
    expect(list).not.toContain("[[");
  });

  test("the command prints the file and page, from outside, and its JSON keeps them", () => {
    const out = {
      found: true as const,
      id: "x",
      question: "q",
      phrases: [],
      segments: [{ cite: 1 }],
      sources: [{ ...src, path: "Papers/Grasp.pdf", title: "Grasp" }],
      removed: 0,
      notesSent: 1,
    };
    const parsed = askCommand.output.parse(out) as typeof out;
    expect(parsed.sources[0]).toMatchObject({ kind: "pdf", page: 3 });
    expect(askCommand.format?.(parsed as never)).toContain(
      "[1] Papers/Grasp.pdf, page 3, from outside",
    );
  });
});

describe("the numbers sources are shown by (Ask finding (c), 7 December 2026)", () => {
  const fourth: AskSource = {
    n: 4,
    path: "Notes/Alpha.md",
    title: "Alpha",
    headingPath: [],
    pos: 0,
    status: "verified",
    kind: "yours",
  };

  test("an answer citing only the fourth note sent says [1], in its words and in its list", () => {
    const { body, list } = answerMarkdown([{ text: "Yes " }, { cite: 4 }, { text: "." }], [fourth]);
    expect(body).toBe("Yes [[[Notes/Alpha|1]]].");
    expect(list).toMatch(/^- \[1\] /);
  });

  test("the command prints [1] for it too, and its JSON keeps the number it was sent under", () => {
    const out = {
      found: true as const,
      id: "x",
      question: "q",
      phrases: [],
      segments: [{ text: "Yes " }, { cite: 4 }],
      sources: [fourth],
      removed: 0,
      notesSent: 7,
    };
    const parsed = askCommand.output.parse(out) as typeof out;
    expect(parsed.sources[0]?.n).toBe(4);
    const text = askCommand.format?.(parsed as never) ?? "";
    expect(text).toContain("Yes [1]");
    expect(text).toContain("[1] Notes/Alpha.md");
    expect(text).not.toContain("[4]");
  });

  test("words after a citation keep the space before them in the saved Markdown", () => {
    const { body } = answerMarkdown(
      [{ text: "Yes " }, { cite: 4 }, { text: " and so on." }],
      [fourth],
    );
    expect(body).toBe("Yes [[[Notes/Alpha|1]]] and so on.");
  });

  test("two cited sources keep their order and are shown 1 and 2", () => {
    const second: AskSource = { ...fourth, n: 2, path: "Notes/Beta.md", title: "Beta" };
    const { body, list } = answerMarkdown(
      [{ cite: 4 }, { text: " and " }, { cite: 2 }],
      [second, fourth],
    );
    expect(body).toBe("[[[Notes/Alpha|2]]] and [[[Notes/Beta|1]]]");
    expect(list.split("\n").map((l) => l.slice(0, 5))).toEqual(["- [1]", "- [2]"]);
    expect(list.split("\n")[0]).toContain("Beta");
  });
});

describe("forgetting PDF text", () => {
  test("text no PDF has held for 30 days goes; a PDF still in the vault keeps its text", async () => {
    const old = Date.now() - 31 * 24 * 3600_000;
    const { hash } = index.db
      .prepare("select hash from files where path = 'Papers/Grasp.pdf'")
      .get() as { hash: string };
    const gone = "a".repeat(64);
    const store = PdfStore.open(index.cacheDir);
    store.put(
      gone,
      1,
      { pages: 1, text: [{ n: 1, text: "Long gone words." }], check: "", notRead: [] },
      undefined,
      old,
    );
    store.seen([hash], old);
    store.close();
    await fp.update({ vault: new Vault(root), index, records: writer.records });
    const after = PdfStore.open(index.cacheDir);
    expect(after.get(gone)).toBeUndefined();
    expect(after.get(hash)).toBeDefined();
    expect(after.page(hash, 420)).toBe(GRASP);
    after.close();
  });
});

describe("a PDF page's passages", () => {
  test("a long paragraph is cut at its sentences into parts of the page's own text, the same each time", () => {
    const sentence = (i: number) =>
      `Sentence ${i} says something about grasping, at some length here. `;
    const long = Array.from({ length: 80 }, (_, i) => sentence(i))
      .join("")
      .trim();
    const zh = "长句子没有句号".repeat(400);
    const page = `A short first paragraph.\n\n${long}\n\n${zh}`;
    const units = pdfUnits(page);
    expect(units[0]).toBe("A short first paragraph.");
    for (const u of units) {
      expect(u.length).toBeLessThanOrEqual(1500);
      expect(page).toContain(u);
    }
    // Every sentence of the long paragraph is in exactly one part, none split.
    for (let i = 0; i < 80; i++)
      expect(units.filter((u) => u.includes(sentence(i).trim())).length).toBe(1);
    // A run with no sentence end is cut at the length, nothing lost.
    expect(units.filter((u) => /^[一-鿿]+$/u.test(u)).join("")).toBe(zh);
    expect(pdfUnits(page)).toEqual(units);
  });

  test("a hit's passage is the part holding its match, even when search's sentence crosses a break", () => {
    // The match near the start of a long sentence: search's window reaches back over the break.
    const long = `Then the wombat grip held firm and on it went ${"with more words ".repeat(16)}to the end.`;
    const page = `A short opening line here.\n\n${long}`;
    const at = page.indexOf("wombat");
    const passage = { ...sentenceAround(page, [[at, at + 6]]), headingPath: [], line: 0 };
    expect(passage.text).toContain("\n\n");
    const sent = pdfPassage(page, passage);
    expect(sent).toContain("wombat grip");
    expect(sent).toBe(long);
  });

  test("a long paragraph is never cut inside 3.14", () => {
    const filler = "Words that go on for a while to make this paragraph long enough. ".repeat(30);
    const page = `${filler}The value is 3.14 roughly for a wombat circle. ${filler}`;
    const units = pdfUnits(page);
    expect(units.some((u) => u.includes("The value is 3.14 roughly for a wombat circle."))).toBe(
      true,
    );
    const at = page.indexOf("wombat");
    const passage = { ...sentenceAround(page, [[at, at + 6]]), headingPath: [], line: 0 };
    expect(pdfPassage(page, passage)).toContain("3.14 roughly for a wombat");
  });
});
