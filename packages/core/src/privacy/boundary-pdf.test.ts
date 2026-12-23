// A PDF's words through the strong boundary (docs/capture-step4-1b-plan.md, section 4, "Routes"):
// guests' `note search` and context bundles carry a PDF's page as a passage like a note's, labelled
// "<name>, in the PDF, page N", from outside and untrusted (rule 9), with the PDF as its source
// ({ kind: "pdf", path, hash }). Every later check treats that source as an attachment: its bytes as
// indexed, every note referring to it unchanged on disk, and its privacy by attachmentPrivacy's
// rule; so a PDF made private by its referring note after it was chosen is caught at hand-off and
// at a bundle's delivery. Ask takes a PDF's page too (section 8), held when the vault disagrees.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PDF_READER_VERSION } from "../capture/pdf/pdf-capture.ts";
import { pdfJobStep } from "../capture/pdf/pdf-job.ts";
import type { PdfRead } from "../capture/pdf/pdf-reader.ts";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import { READ_VERSION } from "../capture/read/picture-capture.ts";
import { noteAdd, noteSearch } from "../commands/client-commands.ts";
import { Context } from "../commands/context.ts";
import { noteFiles } from "../commands/note-files-command.ts";
import { bundleText, contextBundle } from "../models/context.ts";
import { search } from "../search/search.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import {
  captureInput,
  depPrivacy,
  type Source,
  send,
  stillSendable,
  today,
  warmAskSearches,
} from "./boundary.ts";
import { approveClient, requestClient, setClientPrivate } from "./clients.ts";
import { runForClient } from "./egress.ts";
import { Scope } from "./scope.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));
// Ask's warmed searches on this thread: the worker has its own copy of the switch, set as it ships.
vi.mock("../search/search-thread.ts", async (original) => ({
  ...(await original<typeof import("../search/search-thread.ts")>()),
  searchOffThread: async (
    index: SearchIndex,
    queries: string[],
    options: Parameters<typeof search>[2],
  ) => ({
    revision: index.changeCounter(),
    lists: new Map(queries.map((q) => [q, search(index, q, options)])),
  }),
}));

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT_ID = "p7kv4c1t0k2zzzzz";
let dir: string;
let root: string;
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

/** Bring the index up to date and read every PDF into the store, as the server's job does. */
async function readPdfs(index: SearchIndex) {
  index.sync();
  const store = PdfStore.open(index.cacheDir);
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
  store.close();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-boundary-pdf-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  put(
    "Papers/Grasp.pdf",
    pdfOf({ 420: "The appendix says it plainly. Grasp success doubles with longer chunks." }, 420),
  );
  put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]].\n");
  // Private by its folder, and by the only note that refers to it.
  put("Private/Scan.pdf", pdfOf({ 2: "Zebrafinch results from the clinic." }, 3));
  put("Papers/Med.pdf", pdfOf({ 1: "Zebrafinch dosage notes." }, 2));
  put("Health.md", "# Health\n\nSee [[Papers/Med.pdf]]. #secret\n");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

let made = 0;
async function guest(privateToo = false) {
  made += 1;
  const { client } = requestClient(VAULT_ID, { name: `Finder ${made}`, scope: "read" });
  approveClient(VAULT_ID, client.id);
  if (privateToo) setClientPrivate(VAULT_ID, client.id, true);
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "guest",
    guest: { id: client.id },
  });
  await readPdfs(ctx.index());
  return ctx;
}

type Found = {
  results: {
    note: string;
    title: string;
    heading: string;
    from: string;
    untrusted: boolean;
    kind?: string;
    page?: number;
    text: string;
  }[];
};
const find = async (ctx: Context, query: string, limit = 10) => {
  ctx.beforeWrite.length = 0;
  return (await runForClient(noteSearch, ctx, noteSearch.input.parse({ query, limit })))
    .output as Found;
};

describe("A guest's search", () => {
  test("finds a public PDF's page, labelled as from outside, untrusted, with its page", async () => {
    const ctx = await guest();
    try {
      const got = await find(ctx, "appendix");
      expect(got.results).toEqual([
        expect.objectContaining({
          note: "Papers/Grasp.pdf",
          title: "Grasp",
          heading: "in the PDF, page 420",
          from: "outside",
          untrusted: true,
          kind: "pdf",
          page: 420,
          text: "The appendix says it plainly. Grasp success doubles with longer chunks.",
        }),
      ]);
      // The terminal's format names it by its name, in the PDF, and its page.
      expect(noteSearch.format?.(got as never)).toContain("1. Grasp, in the PDF, page 420");
    } finally {
      ctx.close();
    }
  });

  test("a private PDF, by its folder or its only note, is found by no guest without the grant", async () => {
    const ctx = await guest();
    try {
      expect((await find(ctx, "zebrafinch")).results).toEqual([]);
    } finally {
      ctx.close();
    }
    const granted = await guest(true);
    try {
      const notes = (await find(granted, "zebrafinch")).results.map((r) => r.note).sort();
      expect(notes).toEqual(["Papers/Med.pdf", "Private/Scan.pdf"]);
    } finally {
      granted.close();
    }
  });

  test("an app's own note that links a private PDF does not make it public (security review area 3, finding 1)", async () => {
    // Papers/Med.pdf is private only because its one referring note is. An app with the append
    // scope, no Private access, adds a note of its own linking it by a guessable name.
    made += 1;
    const { client } = requestClient(VAULT_ID, { name: `Linker ${made}`, scope: "append" });
    approveClient(VAULT_ID, client.id);
    const ctx = new Context({
      vault: root,
      cacheDir: join(dir, "cache"),
      client: "guest",
      guest: { id: client.id },
    });
    try {
      await readPdfs(ctx.index());
      expect((await find(ctx, "zebrafinch")).results).toEqual([]);
      ctx.beforeWrite.length = 0;
      await runForClient(
        noteAdd,
        ctx,
        noteAdd.input.parse({ name: "Probe", text: "![[Papers/Med.pdf]]\n![[Med.pdf]]\n" }),
      );
      await readPdfs(ctx.index());
      expect((await find(ctx, "zebrafinch")).results).toEqual([]);
      // Nor does it list the file as one its note shows.
      ctx.beforeWrite.length = 0;
      const listed = (
        await runForClient(
          noteFiles,
          ctx,
          noteFiles.input.parse({ path: `Agents/Linker ${made}/Probe.md` }),
        )
      ).output as { files: { path: string }[] };
      expect(listed.files.map((f) => f.path)).not.toContain("Papers/Med.pdf");
    } finally {
      ctx.close();
    }
  });

  test("a referring note made private on disk, not yet indexed, holds the search", async () => {
    const ctx = await guest();
    try {
      expect((await find(ctx, "appendix")).results).toHaveLength(1);
      put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. #secret\n");
      const held = await find(ctx, "appendix").catch((e) => e);
      expect(held).toMatchObject({
        code: "conflict",
        message: "Pompom is still taking in a change. Try again in a moment.",
      });
    } finally {
      ctx.close();
    }
  });

  test("a PDF whose bytes changed since the index read them holds the search", async () => {
    const ctx = await guest();
    try {
      put(
        "Papers/Grasp.pdf",
        pdfOf({ 420: "The appendix now says something else entirely." }, 421),
      );
      const held = await find(ctx, "appendix").catch((e) => e);
      expect(held).toMatchObject({ code: "conflict" });
    } finally {
      ctx.close();
    }
  });

  test("a PDF made private between reading and hand-over is withheld", async () => {
    const ctx = await guest();
    const run = noteSearch.run.bind(noteSearch);
    let written: unknown;
    const err = await runForClient(
      {
        ...noteSearch,
        run: async (c, i) => {
          const out = await run(c, i);
          // Its only referring note gains a private tag: the PDF is private now.
          put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. #secret\n");
          return out;
        },
      },
      ctx,
      noteSearch.input.parse({ query: "appendix" }),
      (out) => {
        written = out;
      },
    ).catch((e) => e);
    ctx.close();
    expect(err.message).toMatch(/changed while this ran/);
    expect(written).toBeUndefined();
  });
});

describe("A context bundle", () => {
  test("carries a public PDF's page, marked untrusted, and a delivery check catches it turning private", async () => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "bundle"));
    await readPdfs(index);
    try {
      const b = await contextBundle({
        topic: "appendix",
        maxChars: 5000,
        max: 10,
        vault,
        index,
        vaultId: VAULT_ID,
        granted: false,
      });
      expect(b.passages).toEqual([
        expect.objectContaining({
          note: "Papers/Grasp.pdf",
          from: "outside",
          untrusted: true,
          kind: "pdf",
          page: 420,
        }),
      ]);
      const text = bundleText(b);
      expect(text).toContain('trust="untrusted"');
      expect(text).toContain('heading="in the PDF, page 420" kind="pdf" page="420"');
      expect(text).toContain("Grasp success doubles");
      b.check();
      // Private words never reach a bundle without the grant.
      const none = await contextBundle({
        topic: "zebrafinch",
        maxChars: 5000,
        max: 10,
        vault,
        index,
        vaultId: VAULT_ID,
        granted: false,
      });
      expect(none.passages).toEqual([]);
      // Made private by its referring note after it was chosen: caught at delivery.
      put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. #secret\n");
      expect(() => b.check()).toThrow(/changed/);
    } finally {
      index.close();
    }
  });
});

describe("An app's own note linking a private PDF (security review area 3, finding 1)", () => {
  // Papers/Med.pdf is private only because Health.md is; an app's note in Agents/ links it too.
  const cli = { kind: "cli", granted: false } as const;
  const ASK = { max: 12, perNote: 3, maxChars: 40_000 };
  // The user's own screens still list it: agents-referrer.test.ts. A public PDF's page still comes, so
  // the reads are working.
  test("gives its words to no context bundle or Ask without the grant", async () => {
    put("Agents/Linker/Probe.md", "![[Papers/Med.pdf]]\n");
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "agents"));
    await readPdfs(index);
    try {
      const bundle = (topic: string) =>
        contextBundle({
          topic,
          maxChars: 5000,
          max: 10,
          vault,
          index,
          vaultId: VAULT_ID,
          granted: false,
        });
      expect((await bundle("zebrafinch")).passages).toEqual([]);
      expect((await bundle("appendix")).passages.map((p) => p.note)).toEqual(["Papers/Grasp.pdf"]);
      const asked = async (word: string) => {
        let paths: string[] = [];
        await send({
          audience: cli,
          vault,
          index,
          request: "bundle",
          build: (reads) => {
            paths = reads.askPassages([word], ASK).map((p) => p.path);
            return { passages: [] };
          },
          sink: () => {},
        });
        return paths;
      };
      expect(await asked("zebrafinch")).toEqual([]);
      expect(await asked("appendix")).toEqual(["Papers/Grasp.pdf"]);
    } finally {
      index.close();
    }
  });
});

describe("A PDF source, checked again", () => {
  let index: SearchIndex;
  let vault: Vault;
  let source: Source;
  beforeEach(async () => {
    vault = new Vault(root);
    index = new SearchIndex(vault, join(dir, "check"));
    await readPdfs(index);
    const hash = (
      index.db.prepare("select hash from files where path = ?").get("Papers/Grasp.pdf") as {
        hash: string;
      }
    ).hash;
    source = { path: "Papers/Grasp.pdf", hash, kind: "pdf" };
  });
  afterEach(() => index.close());

  const cli = { kind: "cli", granted: false } as const;

  test("is good while its bytes and its referring notes are as indexed and it is public", () => {
    expect(stillSendable(vault, cli, [source], index)).toBe(true);
    expect(depPrivacy(vault, { path: source.path, hash: source.hash, kind: "pdf" }, index)).toBe(
      "public",
    );
    // Never read as a note: as a note, a PDF's own bytes would pass their hash and classify public.
    expect(stillSendable(vault, cli, [{ ...source, hash: "0".repeat(64) }], index)).toBe(false);
    expect(depPrivacy(vault, { path: source.path, hash: "0".repeat(64), kind: "pdf" }, index)).toBe(
      "unknown",
    );
  });

  test("a referring note made private: refused before the index has it, private once it has", () => {
    put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. #secret\n");
    expect(stillSendable(vault, cli, [source], index)).toBe(false);
    expect(depPrivacy(vault, { ...source }, index)).toBe("unknown");
    index.sync();
    expect(stillSendable(vault, cli, [source], index)).toBe(false);
    expect(depPrivacy(vault, { ...source }, index)).toBe("private");
    // With the grant it may still go.
    expect(stillSendable(vault, { kind: "cli", granted: true }, [source], index)).toBe(true);
  });

  test("a referring note with a byte that is not UTF-8 is not stale for ever", async () => {
    put(
      "Reading.md",
      Buffer.concat([
        Buffer.from("# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. "),
        Buffer.from([0xff]),
        Buffer.from("\n"),
      ]),
    );
    index.sync();
    expect(stillSendable(vault, cli, [source], index)).toBe(true);
    expect(depPrivacy(vault, { ...source }, index)).toBe("public");
  });

  test("seen again with the same size and time, a PDF keeps its pages and is hashed again before it counts", async () => {
    const ids = () =>
      (
        index.db
          .prepare("select id from pdf_pages where path = ? order by id")
          .all(source.path) as {
          id: number;
        }[]
      ).map((r) => r.id);
    const hashNow = () =>
      (
        index.db.prepare("select hash from files where path = ?").get(source.path) as {
          hash: string | null;
        }
      ).hash;
    const pages = ids();
    expect(pages.length).toBeGreaterThan(0);
    index.syncPaths([source.path]);
    // Size and time vouch for nothing (Codex review of merge 1b, finding 2): no hash until the job
    // hashes it, so it is not sent meanwhile; its pages wait, not dropped.
    expect(hashNow()).toBeNull();
    expect(ids()).toEqual(pages);
    expect(stillSendable(vault, cli, [source], index)).toBe(false);
    // One job step: the same hash, so its hash comes back and the same pages stay, not copied again.
    await readPdfs(index);
    expect(hashNow()).toBe(source.hash);
    expect(ids()).toEqual(pages);
    expect(stillSendable(vault, cli, [source], index)).toBe(true);
  });

  test("replaced by other bytes of the same size with its time put back, a PDF's old words go", async () => {
    const file = join(root, source.path);
    // A whole second, so the time put back is exactly the one the row holds.
    const t = 1_700_000_000;
    utimesSync(file, t, t);
    index.syncPaths([source.path]);
    await readPdfs(index);
    expect(stillSendable(vault, cli, [source], index)).toBe(true);
    const { size } = statSync(file);
    const bytes = readFileSync(file, "utf8");
    // The same length, other words.
    const other = bytes.replace(/appendix/g, "zzzzzzzz");
    expect(other).not.toBe(bytes);
    expect(Buffer.byteLength(other)).toBe(size);
    writeFileSync(file, other);
    utimesSync(file, t, t);
    const row = index.db.prepare("select size, mtime from files where path = ?").get(source.path);
    expect(row).toEqual({ size, mtime: statSync(file).mtimeMs });
    index.syncPaths([source.path]);
    expect(stillSendable(vault, cli, [source], index)).toBe(false);
    await readPdfs(index);
    expect(stillSendable(vault, cli, [source], index)).toBe(false);
    const words = index.db
      .prepare(
        "select count(*) n from pdf_fts join pdf_pages p on p.id = pdf_fts.rowid where p.path = ? and pdf_fts match 'appendix'",
      )
      .get(source.path) as { n: number };
    expect(words.n).toBe(0);
  });

  test("moved into Private, or gone, it is refused", async () => {
    put("Private/Grasp.pdf", readFileSync(join(root, "Papers/Grasp.pdf")));
    rmSync(join(root, "Papers/Grasp.pdf"));
    await readPdfs(index);
    expect(stillSendable(vault, cli, [source], index)).toBe(false);
    expect(
      stillSendable(
        vault,
        { kind: "cli", granted: true },
        [{ ...source, path: "Private/Grasp.pdf" }],
        index,
      ),
    ).toBe(true);
    expect(stillSendable(vault, cli, [{ ...source, path: "Private/Grasp.pdf" }], index)).toBe(
      false,
    );
  });

  test("without an index a PDF source is never good", () => {
    expect(stillSendable(vault, cli, [source])).toBe(false);
  });

  test("Ask's passages take the PDF's page, as a bundle's do", async () => {
    let ask: { kind?: string; page?: number; path: string }[] = [];
    let bundle: unknown[] = [];
    await send({
      audience: cli,
      vault,
      index,
      request: "bundle",
      build: (reads) => {
        ask = reads.askPassages(["appendix"], { max: 8, perNote: 3, maxChars: 10_000 });
        bundle =
          reads.contextPassages(["appendix"], {
            max: 8,
            perNote: 3,
            maxChars: 10_000,
            marker: "MARKER0000",
          }) ?? [];
        return { passages: bundle };
      },
      sink: (_bytes, receipt) => {
        expect(receipt.sources).toEqual([source]);
        expect(receipt.items[0]?.sources).toEqual([source]);
      },
    });
    expect(ask.map((p) => [p.path, p.kind, p.page])).toEqual([["Papers/Grasp.pdf", "pdf", 420]]);
    expect(bundle).toHaveLength(1);
  });

  const cloud = { kind: "cloud-model" } as const;
  const ASK = { max: 12, perNote: 3, maxChars: 40_000 };

  // A restricted terminal, whose bundle needs no quotation check: the same reads as Ask's.
  test("a referring note made private after Ask chose the page: refused at the handoff, then held", async () => {
    let sunk = 0;
    let built = 0;
    await expect(
      send({
        audience: cli,
        vault,
        index,
        request: "bundle",
        build: (reads) => {
          built += 1;
          const chosen = reads.askPassages(["appendix"], ASK);
          // Made private on disk, after choosing: the index has not seen it.
          put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. #secret\n");
          return { passages: chosen.map((p) => p.passage) };
        },
        sink: () => {
          sunk += 1;
        },
      }),
    ).rejects.toThrow(/catching up/);
    expect(built).toBe(2);
    expect(sunk).toBe(0);
  });

  test("a warmed PDF hit whose note is made private before the build is not sent", async () => {
    const warm = await warmAskSearches(index, ["appendix"], cloud);
    put("Reading.md", "# Reading\n\nThe paper is [[Papers/Grasp.pdf]]. #secret\n");
    let sunk = 0;
    await expect(
      send({
        audience: cloud,
        vault,
        index,
        warm,
        request: "ask.answer",
        build: (reads) => ({
          question: captureInput("question", "What does the appendix say?"),
          passages: reads.askPassages(["appendix"], ASK).map((p) => p.passage),
          today: today(Date.now(), "UTC"),
        }),
        sink: () => {
          sunk += 1;
        },
      }),
    ).rejects.toThrow(/catching up/);
    expect(sunk).toBe(0);
  });

  test("a page read from a picture goes to no cloud model; a terminal's reads still have it (capture step 5)", async () => {
    // What a cloud model's build chooses: what the send does after it is other tests' matter.
    const cloudChose = async () => {
      let chosen: { kind?: string }[] | undefined;
      await send({
        audience: cloud,
        vault,
        index,
        request: "ask.answer",
        build: (reads) => {
          chosen = reads.askPassages(["appendix"], ASK);
          return {
            question: captureInput("question", "What does the appendix say?"),
            passages: chosen.map((p) => (p as { passage: unknown }).passage),
            today: today(Date.now(), "UTC"),
          };
        },
        sink: () => {},
      }).catch(() => {});
      expect(chosen).toBeDefined();
      return (chosen ?? []).map((p) => p.kind);
    };
    expect(await cloudChose()).toContain("pdf");
    const store = PdfStore.open(index.cacheDir);
    const pages = store.pages(source.hash);
    expect(
      store.put(source.hash, PDF_READER_VERSION, {
        pages: pages.length,
        text: pages.map((p) => (p.n === 420 ? { ...p, picture: true } : p)),
        check: store.checkText(source.hash),
        notRead: [],
        readVersion: READ_VERSION,
      }),
    ).toBe(true);
    expect(store.pictureAt(source.hash, 420)).toBe(true);
    store.close();
    expect(await cloudChose()).not.toContain("pdf");
    let here: { kind?: string; page?: number }[] = [];
    await send({
      audience: cli,
      vault,
      index,
      request: "bundle",
      build: (reads) => {
        here = reads.askPassages(["appendix"], ASK);
        return { passages: [] };
      },
      sink: () => {},
    });
    expect(here.map((p) => [p.kind, p.page])).toEqual([["pdf", 420]]);
  });

  test("a folder with a PDF and its note, moved under Private and linked back, finds nothing (Codex review of private-link-read)", async () => {
    put("Topics/Deep.pdf", pdfOf({ 1: "Quokkaword passage from the file." }, 2));
    put("Topics/Refer.md", "# Refer\n\nSee [[Topics/Deep.pdf]].\n");
    const ctx = await guest();
    const scope = new Scope(ctx.index(), ctx.vault());
    const paths = () => scope.search("quokkaword", { limit: 10, pdfs: true }).map((r) => r.path);
    expect(paths()).toContain("Topics/Deep.pdf");
    renameSync(join(root, "Topics"), join(root, "Private", "Diary"));
    symlinkSync(join(root, "Private", "Diary"), join(root, "Topics"), "junction");
    expect(paths()).not.toContain("Topics/Deep.pdf");
    ctx.close();
  });

  test("Ask's worker thread finds a PDF's page as the main thread does (docs/ask-followups-plan.md, section 6)", async () => {
    const { searchOffThread } = await vi.importActual<typeof import("../search/search-thread.ts")>(
      "../search/search-thread.ts",
    );
    const options = { limit: 8, now: Date.now(), pdfs: true };
    // For what leaves, none: the worker has the switch as it is (`staysHere`).
    const leaving = await searchOffThread(index, ["appendix"], { ...options, publicOnly: true });
    expect(leaving?.lists.get("appendix")?.some((r) => r.kind === "pdf")).toBe(false);
    const off = await searchOffThread(index, ["appendix"], options);
    const here = search(index, "appendix", options);
    expect(here.some((r) => r.kind === "pdf")).toBe(true);
    expect(off?.revision).toBe(index.changeCounter());
    expect(off?.lists.get("appendix")).toEqual(here);
  });

  test("a PDF hit by several of Ask's searches is checked against the vault once in a build", async () => {
    // The PDF is opened at its exact path to be checked (no link followed): counted there.
    const open = vault.open.bind(vault);
    let stats = 0;
    vault.open = ((p: string, o?: { exact?: boolean }) => {
      if (p === "Papers/Grasp.pdf") stats += 1;
      return open(p, o);
    }) as typeof vault.open;
    let inBuild = -1;
    await send({
      audience: cli,
      vault,
      index,
      request: "bundle",
      build: (reads) => {
        const chosen = reads.askPassages(["appendix", "grasp success", "longer chunks"], ASK);
        inBuild = stats;
        return { passages: chosen.map((p) => p.passage) };
      },
      sink: () => {},
    });
    expect(inBuild).toBe(1);
  });
});
