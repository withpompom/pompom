// No PDF or picture leaves Pompom's own screens in 0.1 (12 December 2026; docs/decisions.md):
// not its words, name, size or count, to a connected agent or a terminal without the Private grant, a
// context bundle or Ask's cloud model, whichever notes show it. One switch, `staysHere`
// (search/file-type.ts). Every file here is as public as one can be: the user's own public note shows it,
// and the user's own screen and a guest with the grant still find it. The finer checks behind the
// switch, for when such files go, keep their tests beside this one with the switch set the other way.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { pdfJobStep } from "../capture/pdf/pdf-job.ts";
import type { PdfRead } from "../capture/pdf/pdf-reader.ts";
import { PdfStore } from "../capture/pdf/pdf-store.ts";
import { endingOf } from "../capture/picture-bytes.ts";
import type { PictureReading } from "../capture/read/picture-capture.ts";
import { noteSearch } from "../commands/client-commands.ts";
import { Context } from "../commands/context.ts";
import { noteFiles } from "../commands/note-files-command.ts";
import { freshlyPublic } from "../files/pin-writes.ts";
import { listTrash, publicTrash, type TrashReader } from "../files/trash.ts";
import { folderState, listFolder } from "../files/tree.ts";
import { askInThread } from "../models/ask-thread.ts";
import { type ModelTransport, useTicket } from "../models/call.ts";
import { contextBundle } from "../models/context.ts";
import { staysHere } from "../search/file-type.ts";
import { search } from "../search/search.ts";
import { SearchIndex } from "../search/store.ts";
import { Vault } from "../vault/vault.ts";
import { VaultWriter } from "../write/writer.ts";
import { citesFor } from "./answers.ts";
import { addedText, depPrivacy, privacyNow, type Source, send, stillSendable } from "./boundary.ts";
import { readPolicy } from "./classify.ts";
import { approveClient, requestClient, setClientPrivate } from "./clients.ts";
import { runForClient } from "./egress.ts";
import { Scope } from "./scope.ts";
import { windowTitle } from "./window-title.ts";

const VAULT_ID = "p7kv4c1t0k2bbbbb";
const NOW = Date.UTC(2026, 11, 12, 18, 0);
const grantsBefore = process.env.POMPOM_GRANTS_DIR;
let dir: string;
let root: string;
const put = (p: string, body: string | Buffer) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), body);
};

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

const PNG = Buffer.alloc(24);
Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(PNG, 0);
PNG.writeUInt32BE(13, 8);
PNG.write("IHDR", 12, "latin1");
PNG.writeUInt32BE(400, 16);
PNG.writeUInt32BE(300, 20);

/** Pompom Read stubbed: every picture says the same words. */
const pictures: PictureReading = {
  stage: () => "job",
  stageBytes: () => "unused",
  drop: () => {},
  read: async () => ({
    ok: true,
    lines: [{ text: "Numbat tracks by the waterhole", box: [0.1, 0.1, 0.5, 0.05], confidence: 1 }],
    codes: [],
    width: 400,
    height: 300,
    frames: 1,
    complete: true,
  }),
};

async function readPdfs(index: SearchIndex) {
  index.sync();
  const store = PdfStore.open(index.cacheDir);
  const skip = new Set<string>();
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
      pictures,
    })
  );
  store.close();
}

const ANSWER = "Answers/How many.md";
const FILES = ["Survey.pdf", "Board.png", "Field.heif", "Old.jfif"];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pompom-files-stay-"));
  process.env.POMPOM_GRANTS_DIR = join(dir, "grants");
  root = join(dir, "vault");
  put("pompom.yaml", `version: 1\nid: ${VAULT_ID}\nprivate_tags: [secret]\n`);
  put("Papers/Survey.pdf", Buffer.from("%PDF-1.7\nThe numbat count doubled.\n"));
  for (const f of FILES.slice(1)) put(`Papers/${f}`, Buffer.from(`bytes of ${f}`));
  // A real one by its first bytes, so its words are read: 400 by 300.
  put("Papers/Board.png", PNG);
  put("Papers/Talk.m4a", Buffer.from("audio"));
  put(
    "Reading.md",
    `# Reading\n\n${[...FILES, "Talk.m4a"].map((f) => `![[Papers/${f}]]`).join("\n\n")}\n`,
  );
  put("Papers/Plain.md", "# Plain\n\nThe osprey nests here.\n");
  // Kept from a question whose passage came from the PDF: it holds the PDF's words.
  put(
    ANSWER,
    '---\nkind: answer\ncites_version: 2\ncites:\n  - "[[Papers/Survey.pdf]]"\n---\n\n# How many\n\nThe osprey osprey report: the count doubled.\n',
  );
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (grantsBefore === undefined) delete process.env.POMPOM_GRANTS_DIR;
  else process.env.POMPOM_GRANTS_DIR = grantsBefore;
});

let made = 0;
async function guest(granted = false) {
  made += 1;
  const { client } = requestClient(VAULT_ID, { name: `Finder ${made}`, scope: "read" });
  approveClient(VAULT_ID, client.id);
  if (granted) setClientPrivate(VAULT_ID, client.id, true);
  const ctx = new Context({
    vault: root,
    cacheDir: join(dir, "cache"),
    client: "guest",
    guest: { id: client.id },
  });
  await readPdfs(ctx.index());
  return ctx;
}
const find = async (ctx: Context, query: string, limit = 10) => {
  ctx.beforeWrite.length = 0;
  const { output } = await runForClient(noteSearch, ctx, noteSearch.input.parse({ query, limit }));
  return (output as { results: { note: string }[] }).results.map((r) => r.note);
};
/** An index of the vault with its PDFs read, closed after `use`. */
async function withIndex(use: (index: SearchIndex, vault: Vault) => void | Promise<void>) {
  const vault = new Vault(root);
  const index = new SearchIndex(vault, join(dir, "own"));
  await readPdfs(index);
  try {
    await use(index, vault);
  } finally {
    index.close();
  }
}

test("a PDF, and every picture Pompom draws, in any case; no other file", () => {
  for (const f of ["a.pdf", "A.PDF", "a.png", "a.JPG", "a.jpeg", "a.jfif", "a.gif", "a.webp"])
    expect(staysHere(f), f).toBe(true);
  for (const f of ["a.heic", "a.HEIF", "a.avif", "a.bmp", "a.tif", "a.tiff", "a.svg"])
    expect(staysHere(f), f).toBe(true);
  for (const f of ["a.md", "a.m4a", "a.mp4", "a.csv", "pdf", "a.pdf.txt"])
    expect(staysHere(f), f).toBe(false);
});

describe("A connected agent", () => {
  test("never finds one, and one given the Private grant still does", async () => {
    const ctx = await guest();
    try {
      expect(await find(ctx, "numbat")).toEqual([]);
    } finally {
      ctx.close();
    }
    const granted = await guest(true);
    try {
      expect((await find(granted, "numbat")).sort()).toEqual([
        "Papers/Board.png",
        "Papers/Survey.pdf",
      ]);
    } finally {
      granted.close();
    }
  });

  test("never finds a saved answer that cites one, which takes no place from another note", async () => {
    const ctx = await guest();
    try {
      expect(await find(ctx, "osprey", 1)).toEqual(["Papers/Plain.md"]);
      expect(await find(ctx, "doubled")).toEqual([]);
    } finally {
      ctx.close();
    }
  });
});

describe("A terminal without the grant", () => {
  test("finds neither the file nor the answer, nor looks inside the answer", () =>
    withIndex((index, vault) => {
      const scope = new Scope(index, vault);
      const o = { limit: 10, pdfs: true, pictures: true };
      expect(scope.search("numbat", o)).toEqual([]);
      expect(scope.search("osprey", { ...o, limit: 1 }).map((r) => r.path)).toEqual([
        "Papers/Plain.md",
      ]);
      expect(scope.matchesInNote("doubled", ANSWER, 10)).toEqual({ matches: [], total: 0 });
    }));

  test("sees none in Files: no name, size or count; a sound it does", () =>
    withIndex((index, vault) => {
      const listed = (side: "full" | "public") =>
        JSON.stringify(
          listFolder(index, vault, side, NOW, {
            folder: "Papers",
            sort: "name",
            limit: 100,
            files: true,
          }),
        );
      for (const f of FILES) {
        expect(listed("full"), f).toContain(f);
        expect(listed("public"), f).not.toContain(f);
      }
      expect(listed("public")).toContain("Talk.m4a");
      expect(listed("public")).not.toMatch(/\d+ (PDF|picture)/);
    }));

  test("is told of none among a note's own files, nor may pin one", async () => {
    const ctx = new Context({ vault: root, cacheDir: join(dir, "cli"), client: "cli" });
    try {
      ctx.index().sync();
      const asked = noteFiles.input.parse({ path: "Reading.md" });
      const { files } = (await runForClient(noteFiles, ctx, asked)).output as {
        files: { name: string }[];
      };
      expect(files.map((f) => f.name)).toEqual(["Talk.m4a"]);
      for (const f of FILES) {
        const at = `Papers/${f}`;
        expect(freshlyPublic(ctx.index(), ctx.vault(), at, { leaving: true }), f).toBe(false);
        // The user's own pins go by the notes that show it, as before.
        expect(freshlyPublic(ctx.index(), ctx.vault(), at), f).toBe(true);
      }
    } finally {
      ctx.close();
    }
  });

  test("sees none in the trash, though judged public the day it went there", () =>
    withIndex((index, vault) => {
      for (const [i, f] of [...FILES, "Talk.m4a"].entries())
        put(
          `.trash/20261212-09000${i}-ab12/manifest.yaml`,
          JSON.stringify({
            path: `Papers/${f}`,
            hash: "0".repeat(64),
            deletedAt: NOW,
            private: false,
            author: "you",
            attachments: "judged",
          }),
        );
      const reader: TrashReader = { vault: { root }, read: (p) => readFileSync(join(root, p)) };
      expect(listTrash(reader)).toHaveLength(5);
      const shown = publicTrash(reader, readPolicy(vault), (p) => index.attachmentLeaving(p));
      expect(shown.map((d) => d.path)).toEqual(["Papers/Talk.m4a"]);
    }));
});

describe("Ask and a context bundle", () => {
  test("a bundle holds none", () =>
    withIndex(async (index, vault) => {
      const b = await contextBundle({
        topic: "numbat doubled",
        maxChars: 5000,
        max: 10,
        vault,
        index,
        vaultId: VAULT_ID,
        granted: false,
      });
      expect(b.passages).toEqual([]);
    }));

  test("Ask's cloud model is sent none, nor an answer that cites one", () =>
    withIndex(async (index, vault) => {
      let paths: string[] = ["not asked"];
      await send({
        audience: { kind: "cloud-model" },
        vault,
        index,
        request: "bundle",
        build: (reads) => {
          paths = reads
            .askPassages(["numbat", "doubled", "osprey"], { max: 12, perNote: 3, maxChars: 40_000 })
            .map((p) => p.path);
          return { passages: [] };
        },
        sink: () => {},
      });
      expect(paths).toEqual(["Papers/Plain.md"]);
    }));

  test("a question asked: the request the model gets holds neither's words, though search finds both", () =>
    withIndex(async (index, vault) => {
      expect(
        search(index, "numbat", { limit: 10, pdfs: true, pictures: true })
          .map((r) => r.path)
          .sort(),
      ).toEqual(["Papers/Board.png", "Papers/Survey.pdf"]);
      const seen: { purpose: string; bytes: string }[] = [];
      const transport: ModelTransport = {
        async send({ purpose, bytes, ticket }) {
          if (!useTicket(ticket)) throw new Error("no ticket");
          seen.push({ purpose, bytes: bytes.toString("utf8") });
          const text = purpose === "ask.searches" ? "numbat doubled\nosprey nests" : "Here [1].";
          return { text, tokensIn: 10, tokensOut: 5, stop: "finished" };
        },
      };
      const writer = new VaultWriter(vault, join(dir, "own"));
      try {
        await askInThread({
          threads: writer.records.threads,
          owner: { vault: root, client: "browser" },
          question: "Where does the osprey nest?",
          vault,
          index,
          keychain: { get: async () => ["sk-ant", "TESTKEYabcdefghijklmnopqrstuvwxyz"].join("-") },
          transport,
          records: writer.records,
        });
      } finally {
        writer.close();
      }
      const answer = seen.find((s) => s.purpose === "ask.answer")?.bytes ?? "";
      expect(answer).toContain("The osprey nests here.");
      expect(answer).not.toMatch(/numbat|count doubled|waterhole/i);
    }));

  test("one named as a source, or carried by an older conversation, is refused", () =>
    withIndex((index, vault) => {
      const { hash } = index.db
        .prepare("select hash from files where path = 'Papers/Survey.pdf'")
        .get() as { hash: string };
      const source: Source = { path: "Papers/Survey.pdf", hash, kind: "pdf" };
      expect(stillSendable(vault, { kind: "cloud-model" }, [source], index)).toBe(false);
      expect(stillSendable(vault, { kind: "cli", granted: false }, [source], index)).toBe(false);
      expect(stillSendable(vault, { kind: "cli", granted: true }, [source], index)).toBe(true);
      expect(depPrivacy(vault, { path: source.path, hash, kind: "pdf" }, index)).toBe("unknown");
    }));
});

describe("The user's own screens", () => {
  test("find the words in it, and show the file as public as before", () =>
    withIndex((index) => {
      expect(search(index, "numbat", { limit: 10, pdfs: true })).toEqual([
        expect.objectContaining({ path: "Papers/Survey.pdf", kind: "pdf", private: false }),
      ]);
      for (const f of FILES) expect(index.attachmentPrivacy(`Papers/${f}`), f).toBe("public");
    }));

  test("find the answer that cites it, marked as staying here", () =>
    withIndex((index, vault) => {
      expect(search(index, "report", { limit: 10 }).map((r) => [r.path, r.private])).toEqual([
        [ANSWER, true],
      ]);
      expect(privacyNow(vault, ANSWER, vault.read(ANSWER), index)).toBe("unknown");
      expect(windowTitle(vault, ANSWER, index)).toBe("Pompom");
    }));

  test("an index made before works every such answer out again when opened", async () => {
    await withIndex((index) => {
      index.db.prepare("update notes set private = 0 where path = ?").run(ANSWER);
      index.db.prepare("update meta set v = '31' where k = 'schema'").run();
    });
    const index = new SearchIndex(new Vault(root), join(dir, "own"));
    try {
      const listed = () =>
        new Scope(index, new Vault(root)).search("osprey", { limit: 10 }).map((r) => r.path);
      expect(listed()).toEqual(["Papers/Plain.md"]);
      index.sync();
      expect(listed()).toEqual(["Papers/Plain.md"]);
      expect(index.privacyOf(ANSWER)).toBe("unknown");
    } finally {
      index.close();
    }
  });
});

describe("Codex's findings, 12 December 2026", () => {
  test("an answer citing a PDF since gone is not taken for one citing the note of its name", () => {
    rmSync(join(root, "Papers/Survey.pdf"));
    put("Papers/Survey.pdf.md", "# Survey.pdf\n\nMy notes on it.\n");
    return withIndex((index) => {
      expect(index.privacyOf("Papers/Survey.pdf.md")).toBe("public");
      expect(index.privacyOf(ANSWER)).toBe("unknown");
    });
  });

  test("an answer from that note cites it by its whole name, and is public as the note is", () => {
    put("Papers/Survey.pdf.md", "# Survey.pdf\n\nMy notes on it.\n");
    const { cites, exact } = citesFor(["Papers/Survey.pdf.md", "Reading.md"]);
    expect({ cites, exact }).toEqual({
      cites: ["[[Papers/Survey.pdf.md]]", "[[Reading]]"],
      exact: true,
    });
    put(
      "Answers/Notes.md",
      `---\nkind: answer\ncites_version: 2\ncites:\n  - "${cites[0]}"\n---\n\n# Notes\n`,
    );
    return withIndex((index) => expect(index.privacyOf("Answers/Notes.md")).toBe("public"));
  });

  test("a folder that holds only such files is not shown to a terminal without the grant", () => {
    put("Scans/Alone.pdf", Buffer.from("%PDF-1.7\nalone\n"));
    put("Sounds/Alone.m4a", Buffer.from("audio"));
    return withIndex((index) => {
      expect(folderState(index, "Scans", "full")).toBe("shown");
      expect(folderState(index, "Sounds", "public")).toBe("shown");
      expect(folderState(index, "Scans", "public")).toBe("hidden");
    });
  });

  test("an index an older version built is known as one when it is only looked at", () =>
    withIndex((index, vault) => {
      const look = () => {
        const i = new SearchIndex(vault, join(dir, "own"), { lookOnly: true });
        const { current } = i;
        i.close();
        return current;
      };
      expect(look()).toBe(true);
      index.db.prepare("update meta set v = '31' where k = 'schema'").run();
      expect(look()).toBe(false);
    }));

  test("a picture or PDF that came without its ending is given one the switch knows", () => {
    const bytes = (head: string) =>
      Buffer.concat([Buffer.from(head, "latin1"), Buffer.alloc(30, 20)]);
    for (const head of [
      "II*\0",
      "MM\0*",
      "BM",
      "%PDF-1.7",
      "\0\0\0\x18ftypavif",
      "\0\0\0\x18ftypheic",
    ])
      expect(staysHere(`x.${endingOf(bytes(head))}`), head).toBe(true);
    for (const head of ["ID3", "PK\x03\x04", "words"])
      expect(endingOf(bytes(head)), head).toBe(null);
  });

  test("a note's own words stay whole in a passage copied for another assistant", () => {
    const text = "# Plan\n\nThe Survey asked forty people, see [Survey](Papers/Survey.pdf).\n";
    put("Plan.md", text);
    return withIndex((index, vault) => {
      const shown = { text: "The Survey asked forty people, see Survey.", heading: "Plan" };
      expect(addedText(vault, index, readPolicy(vault), "Plan.md", text, shown)).toEqual(shown);
    });
  });
});
