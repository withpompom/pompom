// A picture's words through the strong boundary (docs/capture-step5-plan.md, part B item 3, merge 2c
// piece 2): guests' `note search` and context bundles carry the words Pompom Read found in a picture
// as a passage, labelled "<name>, in the picture", from outside and untrusted (rule 9), with the
// picture as its source ({ kind: "picture", path, hash }), checked again as an attachment as a PDF's
// page is. Only a guest and the terminal receive them: no cloud model (until the screenshots
// setting, merge 2d) and no handover. For an audience without the Private grant, only the notes
// that make a file public are read again, so a private note's edits change nothing it is told.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { pdfJobStep } from "../capture/pdf/pdf-job.ts";
import type { PdfRead } from "../capture/pdf/pdf-reader.ts";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import type { PictureReading } from "../capture/read/picture-capture.ts";
import { noteSearch } from "../commands/client-commands.ts";
import { Context } from "../commands/context.ts";
import { contextCommand } from "../commands/context-commands.ts";
import { depsOf } from "../models/ask-chain.ts";
import { bundleText, contextBundle } from "../models/context.ts";
import { RESTRICTED_PDFS, SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { captureInput, picturesFor, type Source, send, stillSendable, today } from "./boundary.ts";
import { approveClient, requestClient, setClientPrivate } from "./clients.ts";
import { runForClient } from "./egress.ts";

// The switch that keeps every PDF and picture here in 0.1 (`staysHere`), set the other way: these are
// the checks behind it, for when such files go. files-stay-here.test.ts holds the switch itself.
vi.mock("../search/file-type.ts", async (original) => ({
  ...(await original<typeof import("../search/file-type.ts")>()),
  staysHere: () => false,
}));

// test/setup.ts sets this for every file: put that value back, never delete it (platform/test-guard.ts).
const grantsDirBefore = process.env.POMPOM_GRANTS_DIR;

const VAULT_ID = "p7kv4c1t0k2yyyyy";
let dir: string;
let root: string;
const put = (p: string, body: string | Buffer) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), body);
};

/** A PNG's signature and header, then the words the stub reader "reads" in it, lines split by |. */
function png(words: string): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "latin1");
  head.writeUInt32BE(400, 16);
  head.writeUInt32BE(300, 20);
  return Buffer.concat([head, Buffer.from(`WORDS:${words}`)]);
}

/** Pompom Read stubbed: a staged picture's words are the text after its header. */
function stubReading(): PictureReading {
  const staged = new Map<string, Buffer>();
  let n = 0;
  return {
    stage: (path) => {
      const name = `job-${n++}`;
      staged.set(name, readFileSync(path));
      return name;
    },
    stageBytes: () => "unused",
    drop: (name) => {
      staged.delete(name);
    },
    read: async (name) => {
      const b = staged.get(name) ?? Buffer.alloc(0);
      const words = b.subarray(b.indexOf("WORDS:") + 6).toString("utf8");
      return {
        ok: true,
        lines: words
          .split("|")
          .filter(Boolean)
          .map((text, i) => ({ text, box: [0.1, 0.1 * i, 0.5, 0.05], confidence: 1 })),
        codes: [],
        width: 400,
        height: 300,
        frames: 1,
        complete: true,
      };
    },
  };
}

/** A "PDF" whose pages are its lines after the first. */
const pdfOf = (pages: string[]) => Buffer.from(`%PDF-1.7\n${pages.join("\n")}\n`);
async function readPdf(file: string): Promise<PdfRead> {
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

/** Bring the index up to date and read every PDF and picture into the store, as the job does. */
async function readFiles(index: SearchIndex) {
  index.sync();
  const store = PdfStore.open(index.cacheDir);
  const skip = new Set<string>();
  const refused = new Map<string, string>();
  const pictures = stubReading();
  for (let i = 0; i < 50; i++)
    if (
      !(await pdfJobStep({
        index,
        store,
        vaultRoot: root,
        tmp: join(dir, "tmp"),
        read: readPdf,
        skip,
        refused,
        pictures,
      }))
    )
      break;
  store.close();
  index.sync();
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-boundary-picture-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  put("Shots/Board.png", png("Kestrel grasp success doubles|with longer chunks"));
  put("Lab.md", "# Lab\n\nThe whiteboard:\n\n![[Shots/Board.png]]\n");
  // Private by the only note that shows it.
  put("Shots/Bank.png", png("Ospreyfund account balance"));
  put("Money.md", "# Money\n\n![[Shots/Bank.png]] #secret\n");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.env.POMPOM_GRANTS_DIR = grantsDirBefore;
});

let made = 0;
async function guest(privateToo = false) {
  made += 1;
  const { client } = requestClient(VAULT_ID, { name: `Looker ${made}`, scope: "read" });
  approveClient(VAULT_ID, client.id);
  if (privateToo) setClientPrivate(VAULT_ID, client.id, true);
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "guest",
    guest: { id: client.id },
  });
  await readFiles(ctx.index());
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
    link: string;
    text: string;
  }[];
};
const find = async (ctx: Context, query: string, limit = 10) => {
  ctx.beforeWrite.length = 0;
  return (await runForClient(noteSearch, ctx, noteSearch.input.parse({ query, limit })))
    .output as Found;
};

describe("Who may have a picture's words", () => {
  test("a guest and the terminal; no cloud model, handover, notification or log", () => {
    expect(picturesFor({ kind: "client", id: "x", granted: false })).toBe(true);
    expect(picturesFor({ kind: "cli", granted: false })).toBe(true);
    expect(picturesFor({ kind: "cloud-model" })).toBe(false);
    expect(picturesFor({ kind: "handover" })).toBe(false);
    expect(picturesFor({ kind: "local-model" })).toBe(false);
    expect(picturesFor({ kind: "notification" })).toBe(false);
    expect(picturesFor({ kind: "log" })).toBe(false);
  });
});

describe("A guest's search", () => {
  test("finds a public picture's words, labelled as from outside, untrusted, in the picture", async () => {
    const ctx = await guest();
    try {
      const got = await find(ctx, "kestrel");
      expect(got.results).toEqual([
        expect.objectContaining({
          note: "Shots/Board.png",
          title: "Board",
          heading: "in the picture",
          from: "outside",
          untrusted: true,
          kind: "picture",
          link: "[[Shots/Board.png]]",
          text: "Kestrel grasp success doubles\nwith longer chunks",
        }),
      ]);
      expect(got.results[0]?.page).toBeUndefined();
      expect(noteSearch.format?.(got as never)).toContain("1. Board, in the picture");
    } finally {
      ctx.close();
    }
  });

  test("a private picture is found by no guest without the grant, and by one with it", async () => {
    const ctx = await guest();
    try {
      expect((await find(ctx, "ospreyfund")).results).toEqual([]);
    } finally {
      ctx.close();
    }
    const granted = await guest(true);
    try {
      expect((await find(granted, "ospreyfund")).results.map((r) => r.note)).toEqual([
        "Shots/Bank.png",
      ]);
    } finally {
      granted.close();
    }
  });

  test("the note showing it made private on disk, not yet indexed, holds the search", async () => {
    const ctx = await guest();
    try {
      expect((await find(ctx, "kestrel")).results).toHaveLength(1);
      put("Lab.md", "# Lab\n\nThe whiteboard:\n\n![[Shots/Board.png]] #secret\n");
      const held = await find(ctx, "kestrel").catch((e) => e);
      expect(held).toMatchObject({
        code: "conflict",
        message: "Pompom is still taking in a change. Try again in a moment.",
      });
    } finally {
      ctx.close();
    }
  });

  test("the note showing it no longer showing it, or gone, holds the search", async () => {
    const ctx = await guest();
    try {
      put("Lab.md", "# Lab\n\nThe whiteboard was wiped.\n");
      expect(await find(ctx, "kestrel").catch((e) => e)).toMatchObject({ code: "conflict" });
      rmSync(join(root, "Lab.md"));
      expect(await find(ctx, "kestrel").catch((e) => e)).toMatchObject({ code: "conflict" });
    } finally {
      ctx.close();
    }
  });

  test("a picture moved into Private is passed over, saying nothing", async () => {
    const ctx = await guest();
    try {
      mkdirSync(join(root, "Private"), { recursive: true });
      writeFileSync(join(root, "Private/Board.png"), readFileSync(join(root, "Shots/Board.png")));
      rmSync(join(root, "Shots/Board.png"));
      expect((await find(ctx, "kestrel")).results).toEqual([]);
    } finally {
      ctx.close();
    }
  });

  test("a picture moved into Private with a link left where it was reads as gone", async () => {
    const ctx = await guest();
    try {
      mkdirSync(join(root, "Private"), { recursive: true });
      // A rename keeps the size and the time, so only the link gives it away.
      renameSync(join(root, "Shots/Board.png"), join(root, "Private/Board.png"));
      symlinkSync("../Private/Board.png", join(root, "Shots/Board.png"));
      expect((await find(ctx, "kestrel")).results).toEqual([]);
    } finally {
      ctx.close();
    }
  });

  test("a picture whose bytes changed since the index read them holds the search", async () => {
    const ctx = await guest();
    try {
      put("Shots/Board.png", png("Kestrel says something else now|and more"));
      const held = await find(ctx, "kestrel").catch((e) => e);
      expect(held).toMatchObject({ code: "conflict" });
    } finally {
      ctx.close();
    }
  });

  test("a private note's edits hold a guest without the grant until the index has read them, then change nothing it is told", async () => {
    // The public picture is also shown in a private note; that note changes on disk.
    put("Diary.md", "# Diary\n\n![[Shots/Board.png]] #secret\n");
    put("Papers/Grasp.pdf", pdfOf(["The appendix says it plainly."]));
    put("Reading.md", "# Reading\n\n[[Papers/Grasp.pdf]]\n");
    put("Secret.md", "# Secret\n\n[[Papers/Grasp.pdf]] #secret\n");
    const ctx = await guest();
    try {
      const before = await find(ctx, "kestrel");
      const pdf = await find(ctx, "appendix");
      expect(before.results).toHaveLength(1);
      expect(pdf.results).toHaveLength(1);
      put("Diary.md", "# Diary\n\nNo picture here any more. #secret\n");
      put("Secret.md", "# Secret\n\nNothing linked now. #secret\n");
      // Every note linking a file is read before it is given, private ones too (docs/decisions.md,
      // 6 December 2026, replacing merge 2c's choice): withheld, never judged on the older index...
      expect(await find(ctx, "kestrel").catch((e) => e)).toMatchObject({ code: "conflict" });
      expect(await find(ctx, "appendix").catch((e) => e)).toMatchObject({ code: "conflict" });
      // ...until the index has read them (the watcher, here by hand): then the same answers.
      ctx.index().syncPaths(["Diary.md", "Secret.md"]);
      expect(await find(ctx, "kestrel")).toEqual(before);
      expect(await find(ctx, "appendix")).toEqual(pdf);
    } finally {
      ctx.close();
    }
    // With the grant, every note that refers to it is read again: the private edit holds.
    put("Diary.md", "# Diary\n\n![[Shots/Board.png]] #secret\n");
    const granted = await guest(true);
    try {
      put("Diary.md", "# Diary\n\n![[Shots/Board.png]] edited again #secret\n");
      expect(await find(granted, "kestrel").catch((e) => e)).toMatchObject({ code: "conflict" });
    } finally {
      granted.close();
    }
  });

  test("a picture made private between reading and hand-over is withheld", async () => {
    const ctx = await guest();
    const run = noteSearch.run.bind(noteSearch);
    let written: unknown;
    const err = await runForClient(
      {
        ...noteSearch,
        run: async (c, i) => {
          const out = await run(c, i);
          put("Lab.md", "# Lab\n\nThe whiteboard:\n\n![[Shots/Board.png]] #secret\n");
          return out;
        },
      },
      ctx,
      noteSearch.input.parse({ query: "kestrel" }),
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
  test("carries a public picture's words, marked untrusted, and a delivery check catches it turning private", async () => {
    const vault = new Vault(root);
    const index = new SearchIndex(vault, join(dir, "bundle"));
    await readFiles(index);
    try {
      const b = await contextBundle({
        topic: "kestrel",
        maxChars: 5000,
        max: 10,
        vault,
        index,
        vaultId: VAULT_ID,
        granted: false,
      });
      expect(b.passages).toEqual([
        expect.objectContaining({
          note: "Shots/Board.png",
          from: "outside",
          untrusted: true,
          kind: "picture",
          heading: "in the picture",
        }),
      ]);
      const text = bundleText(b);
      expect(text).toContain('trust="untrusted"');
      expect(text).toContain('heading="in the picture" kind="picture"');
      expect(text).toContain("Kestrel grasp success doubles");
      b.check();
      const none = await contextBundle({
        topic: "ospreyfund",
        maxChars: 5000,
        max: 10,
        vault,
        index,
        vaultId: VAULT_ID,
        granted: false,
      });
      expect(none.passages).toEqual([]);
      put("Lab.md", "# Lab\n\nThe whiteboard:\n\n![[Shots/Board.png]] #secret\n");
      expect(() => b.check()).toThrow(/changed/);
    } finally {
      index.close();
    }
  });
});

describe("Routes closed to a picture's words", () => {
  let index: SearchIndex;
  let vault: Vault;
  let source: Source;
  beforeEach(async () => {
    vault = new Vault(root);
    index = new SearchIndex(vault, join(dir, "closed"));
    await readFiles(index);
    const hash = (
      index.db.prepare("select hash from files where path = ?").get("Shots/Board.png") as {
        hash: string;
      }
    ).hash;
    source = { path: "Shots/Board.png", hash, kind: "picture" };
  });
  afterEach(() => index.close());

  test("an old source is refused once the picture is changed and read again", async () => {
    put("Shots/Board.png", png("Kestrel board rewritten|entirely new"));
    await readFiles(index);
    const now = (
      index.db.prepare("select hash from files where path = ?").get("Shots/Board.png") as {
        hash: string;
      }
    ).hash;
    expect(now).not.toBe(source.hash);
    expect(stillSendable(vault, { kind: "cli", granted: false }, [source], index)).toBe(false);
    expect(
      stillSendable(vault, { kind: "cli", granted: false }, [{ ...source, hash: now }], index),
    ).toBe(true);
  });

  test("its source turns bad once a link stands where the picture was", () => {
    expect(stillSendable(vault, { kind: "cli", granted: false }, [source], index)).toBe(true);
    mkdirSync(join(root, "Private"), { recursive: true });
    renameSync(join(root, "Shots/Board.png"), join(root, "Private/Board.png"));
    symlinkSync("../Private/Board.png", join(root, "Shots/Board.png"));
    expect(stillSendable(vault, { kind: "cli", granted: false }, [source], index)).toBe(false);
  });

  test("public as search counts it, path by path, for the quick check", () => {
    put("Loose.png", png("nothing"));
    put("Shots/Both.png", png("both"));
    put("Both.md", "# Both\n\n![[Shots/Both.png]]\n");
    put("Both secret.md", "# Both secret\n\n![[Shots/Both.png]] #secret\n");
    index.sync();
    const counted = index.db.prepare(`select 1 from (${RESTRICTED_PDFS} and f.path = ?) limit 1`);
    for (const path of ["Shots/Board.png", "Shots/Bank.png", "Loose.png", "Shots/Both.png"])
      expect(index.attachmentLeaving(path) === "public", path).toBe(
        counted.get(path) !== undefined,
      );
    expect(index.attachmentLeaving("Shots/Bank.png")).not.toBe("public");
    expect(index.attachmentLeaving("Shots/Both.png")).toBe("public");
  });

  test("the context command keeps a picture's kind in what it answers", async () => {
    const b = await contextBundle({
      topic: "kestrel",
      maxChars: 5000,
      max: 10,
      vault,
      index,
      vaultId: VAULT_ID,
      granted: false,
    });
    const out = contextCommand.output.parse(b);
    expect(out.passages[0]).toMatchObject({ kind: "picture", note: "Shots/Board.png" });
  });

  test("its source is good for the terminal, never for a cloud model or a handover", () => {
    expect(stillSendable(vault, { kind: "cli", granted: false }, [source], index)).toBe(true);
    expect(stillSendable(vault, { kind: "cloud-model" }, [source], index)).toBe(false);
    expect(stillSendable(vault, { kind: "handover" }, [source], index)).toBe(false);
    // Never read as a note: another hash is refused.
    expect(
      stillSendable(
        vault,
        { kind: "cli", granted: false },
        [{ ...source, hash: "0".repeat(64) }],
        index,
      ),
    ).toBe(false);
  });

  test("a cloud model's bundle or Ask passages never hold a picture's words", async () => {
    let bundle: unknown[] | undefined;
    let ask: { kind?: string; passage: unknown }[] | undefined;
    await send({
      audience: { kind: "cloud-model" },
      vault,
      index,
      request: "ask.answer",
      build: (reads) => {
        ask = reads.askPassages(["kestrel"], { max: 8, perNote: 3, maxChars: 10_000 });
        bundle =
          reads.contextPassages(["kestrel"], {
            max: 8,
            perNote: 3,
            maxChars: 10_000,
            marker: "MARKER0000",
          }) ?? [];
        return {
          question: captureInput("question", "What does the whiteboard say?"),
          passages: ask.map((p) => p.passage),
          today: today(Date.now(), "UTC"),
        };
      },
      sink: () => {},
    }).catch(() => {});
    // Built (so the reads ran), and nothing from the picture chosen.
    expect(bundle).toEqual([]);
    expect(ask).toEqual([]);
    // The terminal's own bundle has it.
    let cli: unknown[] = [];
    await send({
      audience: { kind: "cli", granted: false },
      vault,
      index,
      request: "bundle",
      build: (reads) => {
        cli =
          reads.contextPassages(["kestrel"], {
            max: 8,
            perNote: 3,
            maxChars: 10_000,
            marker: "MARKER0000",
          }) ?? [];
        return { passages: cli as never };
      },
      sink: (_bytes, receipt) => {
        expect(receipt.sources).toEqual([source]);
      },
    });
    expect(cli).toHaveLength(1);
  });

  test("a picture named in Ask's history is refused, never read as a note", async () => {
    // As a note, the picture's bytes would be judged by a note's rule (no private tag: public).
    expect(
      depsOf({
        items: [{ field: "passages", n: 1, sources: [source] }],
        sources: [source],
      }),
    ).toBeNull();
    let err: unknown;
    await send({
      audience: { kind: "cloud-model" },
      vault,
      index,
      request: "ask.answer",
      build: (reads) => {
        try {
          reads.history([
            { turn: 1, part: "question", text: "What?", deps: [{ ...source }] } as never,
          ]);
        } catch (e) {
          err = e;
        }
        throw err;
      },
      sink: () => {},
    }).catch(() => {});
    expect(err).toMatchObject({ reason: "refused" });
  });

  test("a handover's added passages never hold a picture's words", async () => {
    let added: unknown[] | null = [];
    await send({
      audience: { kind: "cli", granted: false },
      vault,
      index,
      request: "bundle",
      build: (reads) => {
        added = reads.contextPassages(["kestrel"], {
          max: 8,
          perNote: 3,
          maxChars: 10_000,
          marker: "MARKER0000",
          handover: true,
        });
        return { passages: [] };
      },
      sink: () => {},
    });
    expect(added).toEqual([]);
  });
});
